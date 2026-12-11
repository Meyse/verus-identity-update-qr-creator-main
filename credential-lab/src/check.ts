import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { PNG } from "pngjs";
import {
  AuthenticationRequestOrdinalVDXFObject, CrossChainDataRefKey, DataPacketRequestOrdinalVDXFObject, GenericRequest,
  RecipientConstraint, ResponseURI, UserDataRequestDetails, UserDataRequestOrdinalVDXFObject, VdxfUniValue,
} from "verus-typescript-primitives";
import { readStoredResponse } from "./response-store.js";
import { askKeyProblems } from "./asks.js";
import { OUT_DIR, VRSCTEST_SYSTEM_ID } from "./config.js";
import { decodePacket, EXPIRY_KEY, leafHashProblems, partialLeafProblems, RECIPIENT_KEY, sha256, type DecodedPacket } from "./attestation.js";
import { fieldLabel } from "./response.js";
import { DERIVED_KEYS, keyId, TEST_NAMESPACE } from "./keys.js";
import { askSpecOf, pairedOffer, readHostedHex, type Manifest } from "./make.js";
import { logoImageProblems } from "./logos.js";
import { PASS_KIND_KEY, parseAttestationType } from "./pass-format.js";
import { rpc, verusIdClient } from "./rpc.js";

const jsQR: (data: Uint8ClampedArray, w: number, h: number) => { data: string } | null = createRequire(import.meta.url)("jsqr").default;

export type CheckResult = { id: string; badCase: string; pass: boolean; reasons: string[]; notes: string[]; expected: Manifest["expected"]; asExpected: boolean };

const REQUIRED = ["ATTESTATION_NAME", "ATTESTATION_TYPE", "ATTESTATION_ID", "IDENTITY_ATTESTOR", "IDENTITY_ATTESTATION_RECIPIENT"] as const;

/** A good output must have no failure reason. A bad case must fail for exactly its intended reason and no other. */
export function judge(reasons: string[], expected: Manifest["expected"]): boolean {
  return expected.pass ? reasons.length === 0 : reasons.length === 1 && reasons[0] === expected.reason;
}

/** A verifier that throws or errors is a check failure, never a signature verdict. */
async function verdict(name: string, run: () => Promise<boolean>, reasons: string[], notes: string[]): Promise<boolean | null> {
  try { return await run(); } catch (e) { notes.push(`${name} threw: ${(e as Error).message}`); reasons.push(`verifier-error:${name}`); return null; }
}

async function verifyRequestSignature(req: GenericRequest, reasons: string[], notes: string[]) {
  if (!req.isSigned() || !req.signature) { reasons.push("request-unsigned"); return; }
  const signer = req.signature.identityID.toIAddress();
  const lib = await verdict("library", async () => !!(await (await verusIdClient()).verifyGenericRequest(req)), reasons, notes);
  const daemon = await verdict("daemon", async () => (await rpc("verifysignature", [{ address: signer, datahash: req.getRawDataSha256().toString("hex"), signature: req.signature!.signatureAsVch.toString("base64") }])).signaturestatus === "verified", reasons, notes);
  notes.push(`request signature: library=${lib} daemon=${daemon}`);
  if (lib === false || daemon === false) reasons.push("request-signature-invalid");
}

/**
 * Fetches the hosted data from the URL inside the deeplink. Any HTTP answer but 200 fails.
 * Only when the tool's own server is not running (connection refused) and the URL is the manifest's
 * own data URL does it read the local copy instead.
 */
export async function fetchHosted(url: string, m: Manifest, reasons: string[], notes: string[]): Promise<Buffer | null> {
  if (url !== m.dataUrl) { reasons.push("data-url-mismatch"); return null; }
  let res: Response;
  try { res = await fetch(url, { signal: AbortSignal.timeout(5000) }); }
  catch (e) {
    if (!isConnectionRefused(e)) { reasons.push("data-download-failed"); notes.push(`data download failed: ${(e as Error).message} (a timeout or network error never reads the local copy)`); return null; }
    const hex = readHostedHex(m.id);
    if (!hex) { reasons.push("data-download-failed"); return null; }
    notes.push("data read from local copy (server not reached)");
    return Buffer.from(hex.trim(), "hex");
  }
  if (res.status !== 200) { reasons.push("data-download-failed"); notes.push(`data URL answered HTTP ${res.status}, only a complete 200 answer passes`); return null; }
  try {
    const body = (await res.text()).trim();
    notes.push("data fetched over HTTP");
    return Buffer.from(body, "hex");
  } catch (e) { reasons.push("data-download-failed"); notes.push(`data body not complete: ${(e as Error).message}`); return null; }
}

/** Only a refused connection (the tool's own server is not running) may fall back to the local copy. */
export function isConnectionRefused(e: unknown): boolean {
  const code = (e as any)?.cause?.code ?? (e as any)?.code;
  return code === "ECONNREFUSED";
}

/** Keys of the saved good credential a request pairs with (template, title, issuer), or null when none is saved. */
function pairedCredentialKeys(m: Manifest): string[] | null {
  const o = pairedOffer(m);
  const hex = o && readHostedHex(o.id);
  if (!hex) return null;
  try { return decodePacket(Buffer.from(hex.trim(), "hex")).leaves.map((l) => l.key); } catch { return null; }
}

/**
 * The response address of a data request: none when the manifest says none, else exactly one URI of the chosen
 * type whose URL is this output's own `/response/<id>` address. The recorded request ID and hash (what a response
 * must repeat) must equal the signed request's.
 */
export function responseUriProblems(req: GenericRequest, m: Manifest): string[] {
  const uris = req.hasResponseURIs() ? req.responseURIs ?? [] : [];
  const mode = m.response ?? "none";
  const out: string[] = [];
  if (m.requestHash !== undefined && m.requestHash !== req.getRawDataSha256().toString("hex")) out.push("request-hash-mismatch");
  if (m.requestID !== undefined && m.requestID !== req.requestID?.toIAddress()) out.push("request-id-mismatch");
  if (mode === "none") return uris.length ? [...out, "response-uri-unexpected"] : out;
  if (uris.length !== 1) return [...out, "response-uri-missing"];
  if (!uris[0].type.eq(mode === "post" ? ResponseURI.TYPE_POST : ResponseURI.TYPE_REDIRECT)) out.push("response-uri-type");
  if (uris[0].getUriString() !== m.responseUrl || !m.responseUrl?.endsWith(`/response/${m.id}`)) out.push("response-uri-mismatch");
  return out;
}

/** deeplink.txt and the decoded qr.png must both equal the manifest's deeplink. */
function checkFiles(m: Manifest, reasons: string[]): boolean {
  // The id becomes a path: it must match the id pattern and equal the directory the manifest was read from.
  if (typeof m.id !== "string" || !/^[a-z0-9-]+$/.test(m.id) || m.dir !== m.id) { reasons.push("manifest-id-invalid"); return false; }
  const dir = path.join(OUT_DIR, m.id);
  const file = path.join(dir, "deeplink.txt");
  if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== m.deeplink) reasons.push("deeplink-file-mismatch");
  let text: string | undefined;
  try {
    const png = PNG.sync.read(fs.readFileSync(path.join(dir, "qr.png")));
    text = jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data;
  } catch { /* unreadable PNG */ }
  if (text !== m.deeplink) reasons.push("qr-mismatch");
  return true;
}

/** Recomputes the MMR root from the hosted leaf bytes and salts with daemon signdata (a free signature, no transaction). */
async function recomputeRoot(issuer: string, decoded: ReturnType<typeof decodePacket>): Promise<string> {
  const mmrdata = decoded.mmr.dataDescriptors.map((d: any) => ({ serializedbase64: Buffer.from(d.objectdata).toString("base64") }));
  const mmrsalt = decoded.leaves.map((l) => l.salt);
  const r = await rpc<any>("signdata", [{ address: issuer, createmmr: true, mmrdata, mmrsalt }], 120_000);
  return r.mmrdescriptor.mmrroot.objectdata;
}

/** "full": a whole credential (hosted data, or a FULL_DATA answer). "partial": a PARTIAL_DATA answer (contract section 4). */
export type CheckMode = "full" | "partial";

/**
 * The checks of a credential that need no daemon: the signature hash is the MMR root, the hash list and root
 * (full: one hash per leaf, as the wallet's validateMmr.js; partial: each shared leaf is in the signed list),
 * signed keys, and, for a full credential, the required labels, pass kind and expiry. A partial answer is checked
 * for expiry only when it shares the expiry leaf. Pushes failure reasons; returns the hash-list problems.
 */
export function attestationProblems(decoded: DecodedPacket, mode: CheckMode, reasons: string[], notes: string[]): string[] {
  const sig = decoded.signature;
  if (Buffer.from(decoded.mmr.mmrRoot.objectdata).reverse().toString("hex") !== sig.toJson().signaturehash) reasons.push("signature-hash-not-root");
  const hashProblems = mode === "full" ? leafHashProblems(decoded.mmr) : partialLeafProblems(decoded.mmr, (i) => fieldLabel(decoded.leaves[i]?.key ?? ""));
  if (hashProblems.length) { reasons.push("leaf-hash-mismatch"); notes.push(...hashProblems); }
  if (decoded.leaves.some((l) => !l.keySigned)) reasons.push("leaf-key-not-signed");
  const leaf = (key: string) => decoded.leaves.find((l) => l.key === key)?.message;
  const expiry = leaf(EXPIRY_KEY);
  if (mode === "full") {
    const missing = REQUIRED.filter((k) => leaf(keyId(k)) === undefined);
    if (missing.length) reasons.push(`missing-required-labels:${missing.join(",")}`);
    const type = parseAttestationType(leaf(keyId("ATTESTATION_TYPE")) ?? "");
    if (type?.kind === "pass" && leaf(keyId(PASS_KIND_KEY)) !== type.templateId) reasons.push("pass-kind-missing");
    if (!expiry || expiry < new Date().toISOString().slice(0, 10)) reasons.push("expired");
  } else if (expiry !== undefined && expiry < new Date().toISOString().slice(0, 10)) reasons.push("expired");
  // The logo image is optional (a wallet without it shows the logo text); when present it must be a small 96x96 PNG.
  const logoKey = keyId("visual.issuerlogoimage");
  const logo = decoded.leaves.find((l) => l.key === logoKey);
  if (logo) {
    const problems = logoImageProblems(logo.mimetype, logo.data ? Buffer.from(logo.data, "base64") : undefined);
    if (problems.length) { reasons.push("logo-image-invalid"); notes.push(...problems); }
  }
  notes.push(`leaves=${decoded.leaves.length} keysSigned=${decoded.leaves.every((l) => l.keySigned)} photo=${decoded.leaves.some((l) => l.key !== logoKey && l.mimetype?.startsWith("image/")) ? "yes" : "no"} logoImage=${logo ? `${logo.bytes} bytes` : "no"}`);
  return hashProblems;
}

/**
 * Proves one attestation packet (hosted data, or the credential inside a share response): the issuer signature
 * over the MMR root (library and daemon, at the signature height), the checks of attestationProblems, and, for a
 * full credential, the root re-computed with the daemon (a partial answer lacks the other leaves, so its root is
 * built from the signed hash list instead). Pushes failure reasons and the hash-list problems; returns the decoded
 * packet, or null when it cannot be parsed. The caller checks the recipient.
 */
export async function checkAttestation(bytes: Buffer, reasons: string[], notes: string[], mode: CheckMode = "full", hashProblems: string[] = []): Promise<DecodedPacket | null> {
  let decoded: DecodedPacket;
  try { decoded = decodePacket(bytes); } catch (e) { reasons.push("attestation-unparseable"); notes.push((e as Error).message); return null; }
  const sig = decoded.signature;
  const sigB64 = sig.signatureAsVch.toString("base64");
  const root = Buffer.from(decoded.mmr.mmrRoot.objectdata).toString("hex");
  const daemon = await verdict("daemon", async () => (await rpc("verifysignature", [{ address: sig.identityID, datahash: root, signature: sigB64 }])).signaturestatus === "verified", reasons, notes);
  const lib = await verdict("library", async () => {
    const v = await verusIdClient();
    const info = await v.getSignatureInfo(sig.identityID, sigB64, VRSCTEST_SYSTEM_ID);
    return !!(await v.verifyHash(sig.identityID, sigB64, sig.getIdentityHash({ version: info.version, hash_type: info.hashtype, height: info.height }), undefined, VRSCTEST_SYSTEM_ID));
  }, reasons, notes);
  notes.push(`credential signature: library=${lib} daemon=${daemon}`);
  if (lib === false || daemon === false) reasons.push("credential-signature-invalid");
  hashProblems.push(...attestationProblems(decoded, mode, reasons, notes));
  if (mode === "full") {
    const recomputed = await verdict("root", () => recomputeRoot(sig.identityID, decoded).then((r) => r === root), reasons, notes);
    if (recomputed === false) reasons.push("leaf-mismatch");
  }
  notes.push(`bytes=${bytes.length}`);
  return decoded;
}

export async function checkManifest(m: Manifest): Promise<CheckResult> {
  const reasons: string[] = []; const notes: string[] = [];
  const done = (): CheckResult => {
    const pass = reasons.length === 0;
    return { id: m.id, badCase: m.badCase, pass, reasons, notes, expected: m.expected, asExpected: judge(reasons, m.expected) };
  };
  if (!checkFiles(m, reasons)) return done();
  let req: GenericRequest;
  try { req = GenericRequest.fromWalletDeeplinkUri(m.deeplink); } catch (e) { reasons.push("deeplink-unparseable"); return done(); }
  if (!req.isTestnet()) reasons.push("not-testnet");
  if (req.toWalletDeeplinkUri() !== m.deeplink) reasons.push("deeplink-not-canonical");
  await verifyRequestSignature(req, reasons, notes);

  if (m.type === "ask") {
    const users = req.details.filter((x) => x instanceof UserDataRequestOrdinalVDXFObject);
    const others = req.details.filter((x) => !(x instanceof UserDataRequestOrdinalVDXFObject));
    const d = users[0];
    if (users.length !== 1 || !(d instanceof UserDataRequestOrdinalVDXFObject) || !d.data.isValid()) { reasons.push("user-data-request-invalid"); return done(); }
    // At most one Authentication detail, first (Monkins's spec section 7); nothing else.
    if (others.length > 1 || (others.length === 1 && (!(others[0] instanceof AuthenticationRequestOrdinalVDXFObject) || req.details[0] !== others[0]))) reasons.push("ask-details-unexpected");
    const search = d.data.searchDataKey.map((e) => Object.keys(e)[0]);
    const requested = d.data.hasRequestedKeys() ? d.data.requestedKeys ?? [] : [];
    notes.push(`UserDataRequest requestType=${d.data.requestType.toString()} dataType=${d.data.dataType.toString()} search=${search.length} requested=${requested.length} signer=${d.data.hasSigner() ? d.data.signer?.toIAddress() : "any"} today's wallet accepts=${m.walletAccepts} wallet with partial sharing accepts=${m.walletAcceptsPartial}`);
    const spec = askSpecOf(m);
    const signedSearch = d.data.searchDataKey.map((e) => { const k = Object.keys(e)[0]; const v = Buffer.from(e[k]); return { key: k, ...(v.length ? { value: v.toString("utf8") } : {}) }; });
    if (JSON.stringify(signedSearch) !== JSON.stringify(spec.search) || JSON.stringify(requested) !== JSON.stringify(spec.requested)
      || (d.data.hasSigner() ? d.data.signer?.toIAddress() : undefined) !== spec.issuer
      || (m.requestType && !d.data.requestType.eq((UserDataRequestDetails as any)[m.requestType]))
      || (m.dataType && !d.data.dataType.eq((UserDataRequestDetails as any)[m.dataType]))
      || (m.userDataRequestID && d.data.requestID?.toIAddress() !== m.userDataRequestID)
      || (m.auth !== undefined && m.auth !== (others.length === 1))) reasons.push("ask-differs-from-manifest");
    const paired = pairedCredentialKeys(m);
    const want = `${spec.credential}${spec.title ? ` titled "${spec.title}"` : ""}${spec.issuer ? ` signed by ${spec.issuer}` : ""}`;
    const problems = paired ? askKeyProblems(spec.credential, search, requested, paired) : [`no saved ${want} to pair with`];
    if (problems.length) { reasons.push("ask-keys-not-in-credential"); notes.push(...problems); }
    if (d.data.dataType.eqn(2) && requested.length === 0) reasons.push("partial-request-without-keys");
    if (!req.hasEncryptResponseToAddress() || !req.encryptResponseToAddress) reasons.push("no-encrypt-address");
    else if (!/^zs1[0-9a-z]+$/.test(req.encryptResponseToAddress.toAddressString())) reasons.push("encrypt-address-not-sapling");
    reasons.push(...responseUriProblems(req, m));
    notes.push(`response: ${m.response ?? "none"}${m.responseUrl ? ` to ${m.responseUrl}` : ""}`);
    const received = readStoredResponse(m.id);
    if (received) notes.push(`response received ${new Date(received.receivedAt).toISOString()} from ${received.signer?.name ?? "?"}: ${received.allPass ? "all checks pass" : "some checks fail"}`);
    return done();
  }

  const auth = req.details.find((d) => d instanceof AuthenticationRequestOrdinalVDXFObject) as AuthenticationRequestOrdinalVDXFObject | undefined;
  const packet = req.details.find((d) => d instanceof DataPacketRequestOrdinalVDXFObject) as DataPacketRequestOrdinalVDXFObject | undefined;
  const constraint = auth?.data.recipientConstraints?.find((c) => c.type === RecipientConstraint.REQUIRED_ID);
  const requiredRecipient = constraint?.identity.toIAddress();
  if (!packet) { reasons.push("no-data-packet"); return done(); }
  const uni = new VdxfUniValue(); uni.fromBuffer(Buffer.from((packet.data.signableObjects[0] as any).objectdata));
  const ref = (uni.values.find((v: any) => v[CrossChainDataRefKey.vdxfid]) as any)?.[CrossChainDataRefKey.vdxfid]?.ref;
  if (!ref?.url) { reasons.push("no-url-ref"); return done(); }

  const bytes = await fetchHosted(ref.url, m, reasons, notes);
  if (!bytes) return done();
  const actual = sha256(bytes);
  if (!actual.equals((ref.dataHash ?? ref.data_hash))) reasons.push("data-hash-mismatch");
  notes.push(`data hash: url=${Buffer.from((ref.dataHash ?? ref.data_hash)).toString("hex").slice(0, 16)}… recomputed=${actual.toString("hex").slice(0, 16)}…`);

  const decoded = await checkAttestation(bytes, reasons, notes);
  if (!decoded) return done();
  if (decoded.signature.identityID !== req.signature!.identityID.toIAddress()) notes.push("credential issuer differs from request signer");
  const recipientLeaf = decoded.leaves.find((l) => l.key === RECIPIENT_KEY())?.message;
  if (!requiredRecipient || recipientLeaf !== requiredRecipient || (m.recipient && requiredRecipient !== m.recipient)) reasons.push("recipient-mismatch");
  notes.push(`deeplinkChars=${m.deeplink.length}`);
  return done();
}

/** Re-derives every test-namespace key with the daemon. */
export async function checkDerivedKeys(): Promise<string[]> {
  const bad: string[] = [];
  for (const [name, id] of Object.entries(DERIVED_KEYS)) {
    const r = await rpc<{ vdxfid: string }>("getvdxfid", [`${TEST_NAMESPACE}.${name}`]);
    if (r.vdxfid !== id) bad.push(`${name}: table ${id} daemon ${r.vdxfid}`);
  }
  return bad;
}
