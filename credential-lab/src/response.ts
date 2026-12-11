/**
 * Reads a share response (a signed GenericResponse the wallet sends to a request's response address)
 * and proves it: parse, binding to the request this tool made, the responder's signature, decryption of
 * the details, and each shared credential. The daemon calls sit behind `ResponseDaemon` (the system
 * boundary), so the parsing and binding logic is unit-tested without a daemon.
 */
import {
  DataDescriptor, DataDescriptorKey, DataDescriptorOrdinalVDXFObject, DataResponseOrdinalVDXFObject, EHashTypes, GenericRequest,
  GenericResponse, OrdinalVDXFObject, UserDataRequestDetails, UserDataRequestOrdinalVDXFObject, VdxfUniValue,
} from "verus-typescript-primitives";
import { createHash } from "node:crypto";
import { buildLeaves, RECIPIENT_KEY, type DecodedLeaf } from "./attestation.js";
import type { Manifest } from "./make.js";
import { STRESS_FIELDS, TEMPLATES } from "./templates.js";
import { DEFAULT_VISUALS } from "./visuals.js";
import { keyId } from "./keys.js";

/**
 * pass: true = passed, false = failed, null = could not be checked (the detail says why).
 * optional: a check the request did not ask for; "not checked" then does not stop "all checks pass".
 */
export type Check = { name: string; pass: boolean | null; detail?: string; optional?: true };
export type SharedField = { key: string; label: string; mimetype: string; value?: string; image?: string };
/**
 * One shared credential. `partial`: the request asked for selected fields (PARTIAL_DATA); `signedFields` is the
 * number of signed leaves (hashes in the signed list), so the page can say "3 of 17 fields".
 */
export type SharedCredential = {
  issuer: { address: string; name: string | null }; title?: string; checks: Check[]; fields: SharedField[];
  partial?: boolean; signedFields?: number; notes?: string[];
};
export type ResponseResult = {
  id: string; state: "received"; receivedAt: number; via: "post" | "redirect"; bytes: number;
  signer: { address: string; name: string | null } | null;
  encryption: "decrypted" | "not-encrypted" | "cannot-decrypt";
  checks: Check[]; credentials: SharedCredential[]; notes: string[]; allPass: boolean;
};

/**
 * Credential checks the daemon does (signature, MMR); returns failure reasons (check.ts names), the decoded leaves,
 * the hash-list problems in words, and the number of hashes in the signed list.
 */
export type CredentialVerdict = { reasons: string[]; notes: string[]; issuer: string | null; leaves: DecodedLeaf[] | null; hashProblems?: string[]; signedFields?: number };

/** The daemon boundary. The live version is in response-live.ts. */
export type ResponseDaemon = {
  /** Daemon `verifysignature` of the response hash against the identity at the signature height. */
  verifySignature(identity: string, hashHex: string, signatureBase64: string): Promise<boolean>;
  /** verusid-ts-client verifyGenericResponse (the signature plus the createdAt time against the signature block). */
  verifyEnvelope(response: GenericResponse): Promise<boolean>;
  identityName(address: string): Promise<string | null>;
  /** Daemon `decryptdata` with the wallet's keys: returns the plaintext the descriptor's inner DataDescriptor holds. Throws when it cannot decrypt. */
  decrypt(descriptor: DataDescriptor): Promise<Buffer>;
  /** "full": a whole credential; "partial": a PARTIAL_DATA answer (no count check, no daemon root re-computation). */
  checkCredential(packet: Buffer, mode: "full" | "partial"): Promise<CredentialVerdict>;
};

export class ResponseRefused extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/** Parses the bytes the wallet sends (POST body, or the base64url redirect parameter decoded). */
export function parseResponse(bytes: Buffer): GenericResponse {
  if (!bytes.length) throw new ResponseRefused(400, "The response is empty.");
  const r = new GenericResponse();
  try {
    const end = r.fromBuffer(bytes, 0);
    if (end !== bytes.length) throw new Error(`${bytes.length - end} bytes after the response`);
  } catch (e) {
    throw new ResponseRefused(400, `This is not a readable GenericResponse: ${(e as Error).message}`);
  }
  return r;
}

/** The request a manifest holds, and its UserDataRequest detail. */
export function requestOf(m: Manifest): { request: GenericRequest; detail: UserDataRequestOrdinalVDXFObject | undefined } {
  const request = GenericRequest.fromWalletDeeplinkUri(m.deeplink);
  return { request, detail: request.details.find((d) => d instanceof UserDataRequestOrdinalVDXFObject) as UserDataRequestOrdinalVDXFObject | undefined };
}

/**
 * Does the response answer this request? The wallet (prepareGenericResponseForSigning.js) copies the request's
 * requestID and puts the SHA-256 of the request's raw data (no signature) in requestHash. Both are inside the
 * signed bytes, so a valid signature binds them.
 */
export function bindingChecks(response: GenericResponse, request: GenericRequest): Check[] {
  const wantId = request.requestID?.toIAddress();
  const gotId = response.hasRequestID() ? response.requestID?.toIAddress() : undefined;
  const wantHash = request.getRawDataSha256().toString("hex");
  const gotHash = response.hasRequestHash() ? Buffer.from(response.requestHash!).toString("hex") : undefined;
  const sha256 = response.requestHashType?.eqn?.(EHashTypes.HASH_SHA256) ?? false;
  return [
    { name: "Answers this request (request ID)", pass: gotId === wantId, detail: gotId === wantId ? wantId : `the response names ${gotId ?? "no request ID"}, this request is ${wantId}` },
    { name: "Answers this request (request hash)", pass: gotHash === wantHash && sha256, detail: gotHash === wantHash ? (sha256 ? "SHA-256 of the request matches" : "hash type is not SHA-256") : `the response names ${gotHash ? `${gotHash.slice(0, 16)}…` : "no request hash"}` },
    { name: "Testnet response", pass: response.isTestnet() },
  ];
}

/** Reads the details buffer back into detail objects (the wallet's GenericEnvelope.getDetailsBuffer shape). */
export function parseDetailsBuffer(buf: Buffer, multi: boolean): any[] {
  let offset = 0;
  let count = 1;
  if (multi) {
    const first = buf[0];
    if (first < 0xfd) { count = first; offset = 1; }
    else if (first === 0xfd) { count = buf.readUInt16LE(1); offset = 3; }
    else throw new Error("too many details");
  }
  const out: any[] = [];
  for (let i = 0; i < count; i++) {
    const ord = OrdinalVDXFObject.createFromBuffer(buf, offset, false);
    offset = ord.offset; out.push(ord.obj);
  }
  if (offset !== buf.length) throw new Error(`${buf.length - offset} bytes after the details`);
  return out;
}

/** The wallet encrypts VdxfUniValue[{DataDescriptor: {objectdata: details}}] (encryptDataDescriptor.js). Reads the inner bytes from that plaintext. */
export function innerDetailsFromPlaintext(plain: Buffer): Buffer {
  const uni = new VdxfUniValue(); uni.fromBuffer(plain);
  const inner = uni.values.find((v: any) => v[DataDescriptorKey.vdxfid])?.[DataDescriptorKey.vdxfid] as DataDescriptor | undefined;
  if (!inner) throw new Error("decrypted data holds no DataDescriptor");
  return Buffer.from(inner.objectdata);
}

let labels: Map<string, string> | undefined;
/** Field labels by key, from the templates; unknown keys show their i-address. */
export function fieldLabel(key: string): string {
  if (!labels) {
    labels = new Map();
    for (const t of TEMPLATES) {
      const leaves = buildLeaves({ template: t, fields: [...t.fields, ...STRESS_FIELDS], issuer: { address: "", fqn: "" }, recipientLeaf: "", issueDate: "", expiryDate: "", visuals: DEFAULT_VISUALS[t.id] }, "");
      for (const l of leaves) if (!labels.has(l.key)) labels.set(l.key, l.label);
    }
  }
  return labels.get(key) ?? key;
}

/** Check names for the failure reasons of checkAttestation (check.ts), per mode. */
const CREDENTIAL_CHECKS: { name: string; partialName?: string; match: (r: string) => boolean; full?: true }[] = [
  { name: "Readable credential", match: (r) => r === "attestation-unparseable" },
  { name: "Issuer signature", match: (r) => r === "credential-signature-invalid" || r === "signature-hash-not-root" || r === "verifier-error:daemon" || r === "verifier-error:library" },
  { name: "Leaf hashes and MMR root", partialName: "Shared fields are in the signed hash list, and the list gives the signed root", match: (r) => r === "leaf-hash-mismatch" || r === "leaf-mismatch" || r === "verifier-error:root" },
  { name: "Field keys signed", match: (r) => r === "leaf-key-not-signed" },
  { name: "Required labels", match: (r) => r.startsWith("missing-required-labels") || r === "pass-kind-missing", full: true },
  { name: "Not expired", match: (r) => r === "expired" },
];

function credentialChecks(v: CredentialVerdict, partial: boolean): Check[] {
  // A partial answer is checked for expiry only when it shares the expiry date.
  const sharesExpiry = v.leaves?.some((l) => l.key === keyId("credential.expirydate")) ?? false;
  const rows = CREDENTIAL_CHECKS.filter((c) => !partial || (!c.full && (c.name !== "Not expired" || sharesExpiry)));
  const checks = rows.map((c) => {
    const hit = v.reasons.filter(c.match);
    const words = c.partialName || c.name === "Leaf hashes and MMR root" ? v.hashProblems ?? [] : [];
    return { name: partial ? c.partialName ?? c.name : c.name, pass: hit.length === 0, ...(hit.length ? { detail: (words.length ? words : hit).join("; ") } : {}) };
  });
  const other = v.reasons.filter((r) => !CREDENTIAL_CHECKS.some((c) => c.match(r)));
  if (other.length) checks.push({ name: "Other credential checks", pass: false, detail: other.join(", ") });
  return v.leaves ? checks : checks.slice(0, 1);
}

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest();

/**
 * Does a shared leaf text match a search value (contract 2.2)? The UTF-8 bytes are equal, or the value has 32 bytes
 * and equals the SHA-256 (or SHA-256D) of the leaf text.
 */
export function searchValueMatches(value: Buffer, text: string | undefined, hashType: number): boolean {
  if (!value.length) return true;
  if (text === undefined) return false;
  const bytes = Buffer.from(text, "utf8");
  if (value.equals(bytes)) return true;
  if (value.length !== 32) return false;
  const once = sha256(bytes);
  return (hashType === EHashTypes.HASH_SHA256 && value.equals(once)) || (hashType === EHashTypes.HASH_SHA256D && value.equals(sha256(once)));
}

/**
 * The key rule of a partial answer (contract v1.2, 4.6): the shared keys equal the requested keys. A missing key,
 * an extra key (the recipient leaf too, when it was not asked for) or a key shared twice fails.
 */
export function partialKeyChecks(leaves: DecodedLeaf[], requested: string[]): Check[] {
  const keys = leaves.map((l) => l.key);
  const twice = [...new Set(keys.filter((k, i) => keys.indexOf(k) !== i))];
  const missing = requested.filter((k) => !keys.includes(k));
  const extra = [...new Set(keys.filter((k) => !requested.includes(k)))];
  const names = (list: string[]) => list.map(fieldLabel).join(", ");
  return [
    { name: "Shares every requested field", pass: missing.length === 0, ...(missing.length ? { detail: `missing: ${names(missing)}` } : {}) },
    { name: "Shares no field that was not asked for", pass: extra.length === 0 && twice.length === 0,
      ...(extra.length || twice.length ? { detail: [extra.length ? `also shares ${names(extra)}` : "", twice.length ? `shares ${names(twice)} more than once` : ""].filter(Boolean).join("; ") } : {}) },
  ];
}

/**
 * Proves one share response against the request of manifest `m`. Throws ResponseRefused for bytes that are not
 * a GenericResponse (nothing is stored then). Every other problem is a failed check in the result.
 */
export async function verifyResponse(bytes: Buffer, m: Manifest, via: "post" | "redirect", daemon: ResponseDaemon, now = Date.now()): Promise<ResponseResult> {
  const response = parseResponse(bytes);
  const { request, detail } = requestOf(m);
  const checks: Check[] = [];
  const notes: string[] = [];

  let signer: ResponseResult["signer"] = null;
  if (!response.isSigned() || !response.signature) {
    checks.push({ name: "Signed by the responder", pass: false, detail: "the response has no signature" });
  } else {
    const address = response.signature.identityID.toIAddress();
    signer = { address, name: await daemon.identityName(address).catch(() => null) };
    const sig = response.signature.signatureAsVch.toString("base64");
    const run = async (f: () => Promise<boolean>) => { try { return await f(); } catch (e) { notes.push((e as Error).message); return null; } };
    const d = await run(() => daemon.verifySignature(address, response.getRawDataSha256().toString("hex"), sig));
    const lib = await run(() => daemon.verifyEnvelope(response));
    const why = (r: boolean | null, who: string, bad: string) => (r === null ? `${who} could not check it` : r ? undefined : bad);
    checks.push({ name: "Signature (daemon, identity at the signature height)", pass: d, detail: why(d, "the daemon", "the signature does not verify for this identity") });
    checks.push({ name: "Signature and time (verusid-ts-client)", pass: lib, detail: why(lib, "the library", "the signature does not verify, or the response time is too far from the signature block time") });
  }
  checks.push(...bindingChecks(response, request));

  let details: any[] | null = response.details ?? [];
  let encryption: ResponseResult["encryption"] = "not-encrypted";
  if (response.detailsAreEncrypted()) {
    try {
      const desc = response.details?.length === 1 ? response.details[0] : undefined;
      if (!(desc instanceof DataDescriptorOrdinalVDXFObject) || !desc.data.hasEncryptedData()) throw new Error("the encrypted details are not one encrypted DataDescriptor");
      details = parseDetailsBuffer(await daemon.decrypt(desc.data), response.hasMultiDetails());
      encryption = "decrypted";
      checks.push({ name: "Details decrypted", pass: true, detail: `with the daemon wallet's key for ${m.encryptTo ?? "the request's address"}` });
    } catch (e) {
      details = null; encryption = "cannot-decrypt";
      checks.push({ name: "Details decrypted", pass: null, detail: `This tool cannot decrypt the details: ${(e as Error).message}. The daemon wallet must hold the key of ${m.encryptTo ?? "the request's encryption address"}. The signature and binding checks above still hold.` });
    }
  } else if (request.hasEncryptResponseToAddress()) {
    checks.push({ name: "Details encrypted as the request asks", pass: false, detail: "the request names an encryption address, but the details are plain" });
  }

  const credentials: SharedCredential[] = [];
  if (details) {
    const answers = details.filter((d) => d instanceof DataResponseOrdinalVDXFObject) as DataResponseOrdinalVDXFObject[];
    if (!answers.length) checks.push({ name: "Shares a credential", pass: false, detail: `the details hold no DataResponse (${details.length} details)` });
    const ask = detail?.data as UserDataRequestDetails | undefined;
    const wantDetailId = ask?.requestID?.toIAddress();
    const partial = ask?.dataType?.eq(UserDataRequestDetails.PARTIAL_DATA) ?? false;
    const requested = ask?.hasRequestedKeys() ? ask.requestedKeys ?? [] : [];
    const requiredIssuer = ask?.hasSigner() ? ask.signer?.toIAddress() : undefined;
    const search = (ask?.searchDataKey ?? []).map((e) => { const key = Object.keys(e)[0]; return { key, value: Buffer.from(e[key]) }; });
    const hashType = ask?.searchDataKeyHashType?.toNumber?.() ?? EHashTypes.HASH_SHA256;
    for (const a of answers) {
      const data = (a.data as any).data as DataDescriptor;
      const packet = data instanceof DataDescriptor ? data.toBuffer() : Buffer.alloc(0);
      const v = await daemon.checkCredential(packet, partial ? "partial" : "full");
      const cc = credentialChecks(v, partial);
      const credNotes: string[] = [];
      const gotDetailId = (a.data as any).requestID?.toIAddress();
      cc.unshift({ name: "Answers the data request (detail request ID)", pass: gotDetailId === wantDetailId, detail: gotDetailId === wantDetailId ? undefined : `names ${gotDetailId ?? "no request ID"}, the data request is ${wantDetailId}` });
      if (requiredIssuer) cc.push({ name: "Signed by the requested issuer", pass: v.issuer === requiredIssuer, ...(v.issuer === requiredIssuer ? {} : { detail: `signed by ${v.issuer ?? "nobody"}, the request asks for ${requiredIssuer}` }) });
      if (v.leaves) {
        const recipient = v.leaves.find((l) => l.key === RECIPIENT_KEY())?.message;
        // A partial answer holds only the requested keys: the recipient is known only when the request asks for it.
        if (partial && !requested.includes(RECIPIENT_KEY())) cc.push({ name: "Issued to the signer", pass: null, optional: true, detail: "not asked: the request does not ask for the recipient field" });
        else cc.push({ name: "Issued to the signer", pass: !!signer && recipient === signer.address, detail: recipient === signer?.address ? undefined : `issued to ${recipient ?? "nobody"}` });
        if (partial) cc.push(...partialKeyChecks(v.leaves, requested));
        else {
          const have = new Set(v.leaves.map((l) => l.key));
          const missing = search.map((e) => e.key).filter((k) => !have.has(k));
          cc.push({ name: "Has the requested keys", pass: missing.length === 0, detail: missing.length ? `missing ${missing.map(fieldLabel).join(", ")}` : undefined });
        }
        // Search values (a title, a type): checked when the answer shares that field.
        for (const e of search.filter((x) => x.value.length)) {
          const leaf = v.leaves.find((l) => l.key === e.key);
          const want = e.value.length === 32 && !/^[\x20-\x7e]+$/.test(e.value.toString("utf8")) ? `hash ${e.value.toString("hex").slice(0, 16)}…` : `"${e.value.toString("utf8")}"`;
          if (!leaf) { credNotes.push(`The request searches ${fieldLabel(e.key)} = ${want}, but the answer does not share that field, so this tool cannot confirm it.`); continue; }
          const ok = searchValueMatches(e.value, leaf.message, hashType);
          cc.push({ name: `Matches the search (${fieldLabel(e.key)})`, pass: ok, ...(ok ? {} : { detail: `the answer has "${leaf.message ?? ""}", the request asks for ${want}` }) });
        }
        if (partial && !v.leaves.some((l) => l.key === keyId("credential.expirydate"))) credNotes.push("The answer does not share the expiry date, so this tool cannot check it.");
      }
      notes.push(...v.notes);
      credentials.push({
        issuer: { address: v.issuer ?? "", name: v.issuer ? await daemon.identityName(v.issuer).catch(() => null) : null },
        title: v.leaves?.find((l) => l.key === keyId("ATTESTATION_NAME"))?.message,
        checks: cc, partial, ...(v.signedFields ? { signedFields: v.signedFields } : {}), ...(credNotes.length ? { notes: credNotes } : {}),
        fields: (v.leaves ?? []).map((l) => ({
          key: l.key, label: fieldLabel(l.key), mimetype: l.mimetype,
          ...(l.message !== undefined ? { value: l.message } : {}),
          ...(l.data && /^image\/(png|jpeg|gif|webp)$/.test(l.mimetype) ? { image: `data:${l.mimetype};base64,${l.data}` } : l.data ? { value: `${l.bytes} bytes (${l.mimetype})` } : {}),
        })),
      });
    }
  }
  const all = [...checks, ...credentials.flatMap((c) => c.checks)];
  return {
    id: m.id, state: "received", receivedAt: now, via, bytes: bytes.length, signer, encryption, checks, credentials, notes,
    allPass: all.every((c) => c.pass === true || (c.pass === null && c.optional)) && credentials.length > 0,
  };
}
