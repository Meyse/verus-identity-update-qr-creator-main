/**
 * pnpm respond --id <request id> [--as <identity>] [--offer <offer id>] [--wallet <path>] [--responder wallet|lab]
 *              [--tamper signature|request|extra-field|missing-field]
 *
 * Plays the wallet without a phone: builds a share response to one of this tool's data requests with the
 * wallet's own code and library versions (WALLET_DIR must be a wallet checkout with src/redesign/credentials),
 * the same calls as shareResponse.js deliverShareResponse, and sends it to the request's response address.
 *
 * What differs from the phone:
 *  - Encryption: the wallet's encryptGenericResponseDetails.js and encryptDataDescriptor.js run unchanged; only
 *    the native call (react-native-verus Tools.encryptVerusData) is replaced by tools/response-encryptor, which
 *    calls verus_zfunc::encrypt_data from VerusCoin/librustzcash.
 *  - Signing: the daemon signs the response hash (`signdata` over getRawDataSha256) instead of the wallet's
 *    offline key signing in verusid-ts-client. Both make a VerusID signature over the same hash.
 *  - Delivery: fetch instead of axios (POST) and instead of opening a browser (redirect).
 *
 * Partial answers (PARTIAL_DATA): when the wallet code says it supports them (shareResponse.js describeAsk().supported),
 * the wallet builds the answer. Else, or with `--responder lab`, the lab's reference responder builds it as the
 * contract says (same MMR root and full hash list, only the requested leaves, issuer signature unchanged); the
 * wallet's encryption, binding and signing steps still run. `--tamper extra-field` adds one leaf that was not asked
 * for, `--tamper missing-field` drops one requested leaf (lab responder only).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { decodePacket, EXPIRY_KEY, partialMmr } from "./attestation.js";
import { ROOT, VRSCTEST_SYSTEM_ID } from "./config.js";
import { askSpecOf, pairedOffer, readHostedHex, readManifest } from "./make.js";
import { getIdentity, rpc, verusIdClient } from "./rpc.js";
import { DEFAULT_RECIPIENT } from "./templates.js";
import { loadWalletFile, stubWalletFile, useWallet, WALLET, walletRequire, walletVersion } from "./wallet-code.js";

const TAMPERS = ["signature", "request", "extra-field", "missing-field"];

export const ENCRYPTOR = process.env.RESPONSE_ENCRYPTOR || path.join(ROOT, "tools", "response-encryptor", "target", "release", "response-encryptor");

/** Stand-in for react-native-verus Tools.encryptVerusData: same output fields ({encryptedData, ephemeralPublicKey} hex). */
function nativeEncrypt(address: string, dataHex: string) {
  if (!fs.existsSync(ENCRYPTOR)) throw new Error(`Encryption helper not built. Run: cargo build --release --manifest-path tools/response-encryptor/Cargo.toml`);
  const out = JSON.parse(execFileSync(ENCRYPTOR, { input: JSON.stringify({ encryptResponseToAddress: address, plaintextHex: dataHex }) }).toString());
  return { encryptedData: out.encryptedDataHex, ephemeralPublicKey: out.ephemeralPublicKeyHex };
}

async function main() {
  const { values: v } = parseArgs({ options: { id: { type: "string" }, as: { type: "string" }, offer: { type: "string" }, tamper: { type: "string" }, wallet: { type: "string" }, responder: { type: "string" } } });
  if (!v.id) throw new Error("Usage: pnpm respond --id <request id> [--as <identity>] [--offer <offer id>] [--wallet <path>] [--responder wallet|lab] [--tamper signature|request|extra-field|missing-field]");
  if (v.tamper && !TAMPERS.includes(v.tamper)) throw new Error(`--tamper takes ${TAMPERS.join(", ")}`);
  if (v.responder && !["wallet", "lab"].includes(v.responder)) throw new Error("--responder takes wallet or lab");
  if (v.wallet) useWallet(v.wallet);
  const m = readManifest(v.id);
  if (m.type !== "ask") throw new Error(`${m.id} is not a data request`);

  const OLD = walletRequire("verus-typescript-primitives");
  if (!fs.existsSync(path.join(WALLET, "src/redesign/credentials/shareResponse.js"))) throw new Error(`The wallet checkout (${WALLET}) has no src/redesign/credentials/shareResponse.js. Pass --wallet <path> (or WALLET_DIR) of a wallet checkout with the credential redesign.`);
  stubWalletFile("src/utils/api/channels/dlight/requests/encrypt", { encryptData: async (address: string, hex: string) => nativeEncrypt(address, hex) });
  const share = loadWalletFile("src/redesign/credentials/shareResponse");
  const { encryptGenericResponseDetails } = loadWalletFile("src/utils/deeplink/genericResponse/encryptGenericResponseDetails");
  const { prepareGenericResponseForSigning } = loadWalletFile("src/utils/deeplink/genericResponse/prepareGenericResponseForSigning");
  const { serializeStoredAttestation } = loadWalletFile("src/utils/attestations/serializedAttestation");

  // The responder and the credential it holds (issued to it, signed by the requested issuer, with the requested title).
  const as = (await getIdentity(v.as ?? m.recipient ?? DEFAULT_RECIPIENT)).identity.identityaddress as string;
  const spec = askSpecOf(m);
  const offer = v.offer ? readManifest(v.offer) : pairedOffer(m, as);
  if (!offer) throw new Error(`No good ${spec.credential}${spec.title ? ` titled "${spec.title}"` : ""}${spec.issuer ? ` signed by ${spec.issuer}` : ""} made for ${as}. Make one first: pnpm make --template ${spec.credential} --recipient ${as}${spec.issuer ? ` --issuer ${spec.issuer}` : ""}${spec.title ? ` --title "${spec.title}"` : ""}`);
  const hex = readHostedHex(offer.id);
  if (!hex) throw new Error(`hosted data of ${offer.id} missing`);
  const { mmr, signature, leaves } = decodePacket(Buffer.from(hex, "hex"), OLD);
  // A saved good credential can expire later. Only an offer chosen with --offer may be expired (to test a verifier).
  const expiry = leaves.find((l) => l.key === EXPIRY_KEY)?.message;
  if (!v.offer && expiry && Date.parse(expiry) < Date.now()) throw new Error(`The saved ${offer.id} expired on ${expiry}. Make a new one: pnpm make --template ${spec.credential} --recipient ${as}`);
  const storedHex = serializeStoredAttestation(mmr, signature).toString("hex");

  // shareResponse.js: buildShareResponse, then deliverShareResponse's steps.
  const request = OLD.GenericRequest.fromWalletDeeplinkUri(m.deeplink);
  const detail = share.userDataDetailOf(request);
  const partial = detail?.dataType?.eq?.(OLD.UserDataRequestDetails.PARTIAL_DATA) ?? false;
  const walletDoesPartial = partial && share.describeAsk?.(detail)?.supported === true;
  const responder = v.responder ?? (partial && !walletDoesPartial ? "lab" : "wallet");
  if ((v.tamper === "extra-field" || v.tamper === "missing-field") && responder !== "lab") throw new Error(`--tamper ${v.tamper} needs the lab responder (--responder lab)`);
  let response: any;
  if (responder === "wallet") {
    response = share.buildShareResponse({ request, storedHex, systemID: VRSCTEST_SYSTEM_ID, identityID: as });
  } else {
    // The lab's reference responder (contract v1.2, section 3), built with the wallet's library copy.
    const requested: string[] = detail?.hasRequestedKeys?.() ? detail.requestedKeys ?? [] : [];
    const keys = new Set(partial ? requested : mmr.dataDescriptors.map((d: any) => d.toJson()?.objectdata?.[OLD.DataDescriptorKey.vdxfid]?.label));
    const leafKey = (d: any) => d.toJson()?.objectdata?.[OLD.DataDescriptorKey.vdxfid]?.label ?? d.toJson()?.label;
    if (v.tamper === "extra-field") { const extra = mmr.dataDescriptors.map(leafKey).find((k: string) => !keys.has(k)); if (extra) keys.add(extra); }
    if (v.tamper === "missing-field") keys.delete([...keys].pop());
    const shared = partial ? partialMmr(mmr, (k) => keys.has(k), OLD) : mmr;
    const data = new OLD.DataDescriptor({ version: OLD.DataDescriptor.DEFAULT_VERSION, objectdata: new OLD.VdxfUniValue({ values: [{ [OLD.MMRDescriptorKey.vdxfid]: shared }, { [OLD.SignatureDataKey.vdxfid]: signature }] }).toBuffer() });
    const { ensureGenericResponseSigner } = loadWalletFile("src/utils/deeplink/genericResponse/ensureGenericResponseSigner");
    response = new OLD.GenericResponse();
    if (request.isTestnet()) response.setIsTestnet();
    response.details = [new OLD.DataResponseOrdinalVDXFObject({ data: new OLD.DataResponseDetails({ requestID: detail.requestID, data }) })];
    ensureGenericResponseSigner({ response, systemID: VRSCTEST_SYSTEM_ID, identityID: as });
    response.setFlags();
    console.log(`lab responder: ${partial ? `partial answer, ${shared.dataDescriptors.length} of ${mmr.dataDescriptors.length} leaves` : "whole credential"}${walletDoesPartial ? "" : partial ? " (this wallet code does not support partial answers)" : ""}`);
  }
  await encryptGenericResponseDetails({ request, response });
  prepareGenericResponseForSigning({ request, response, handledBy: OLD.VERUS_MOBILE_GENERIC_REQUEST_HANDLER_ID });
  if (v.tamper === "request") response.requestHash = Buffer.alloc(32, 7); // validly signed, but for another request
  response.setSigned();
  const signed = await rpc<{ signature: string }>("signdata", [{ address: as, datahash: response.getRawDataSha256().toString("hex"), hashtype: "sha256" }]);
  response.signature.signatureAsVch = Buffer.from(signed.signature, "base64");
  if (v.tamper === "signature") response.signature.signatureAsVch[response.signature.signatureAsVch.length - 5] ^= 0xff;
  const walletVerifies = await (await verusIdClient(walletRequire("verusid-ts-client"))).verifyGenericResponse(response).catch((e: Error) => `threw: ${e.message}`);
  const bytes: Buffer = response.toBuffer();
  console.log(`wallet code: ${WALLET} (${walletVersion()}), responder: ${responder}`);
  console.log(`response for ${m.id}: ${bytes.length} bytes, signer ${as}, encrypted=${response.detailsAreEncrypted()}, credential ${offer.id}, wallet library verifies=${walletVerifies}${v.tamper ? `, tampered: ${v.tamper}` : ""}`);

  const uri = share.responseUriOf(request);
  if (!uri) { console.log("The request names no response address: the wallet signs and sends nothing."); return; }
  const base64url = walletRequire("base64url").default ?? walletRequire("base64url");
  let res: Response;
  if (uri.type.eq(OLD.ResponseURI.TYPE_POST)) {
    res = await fetch(uri.getUriString(), { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: new Uint8Array(bytes) });
    console.log(`POST ${uri.getUriString()} -> HTTP ${res.status} ${await res.text()}`);
  } else {
    const url = new URL(uri.getUriString());
    url.searchParams.set(OLD.GENERIC_RESPONSE_DEEPLINK_VDXF_KEY.vdxfid, base64url(bytes));
    res = await fetch(url);
    console.log(`GET (redirect, ${url.toString().length} characters) ${uri.getUriString()}?… -> HTTP ${res.status}`);
  }
}

main().catch((e: Error) => { console.error(e.message); process.exitCode = 1; });
