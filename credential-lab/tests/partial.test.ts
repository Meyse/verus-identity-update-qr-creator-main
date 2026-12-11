/**
 * Partial answers (PARTIAL_DATA), checked the way the partial sharing contract v1.2 section 4 says. The credential is
 * a real one, signed on VRSCTEST by verification@ and saved from `pnpm make --template proof-of-personhood`
 * (tests/fixtures/proof-of-personhood.hex, 17 leaves, issued to iQFjCvAounDn37KZxFoZNLkETcts2JU3Lc). Only the
 * daemon's verdict on the issuer signature is faked; the hash list, root, key and search checks run for real.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  BigNumber, CompactIAddressObject, DataDescriptor, DataResponseDetails, DataResponseOrdinalVDXFObject, EHashTypes,
  GenericRequest, GenericResponse, UserDataRequestOrdinalVDXFObject, VerifiableSignatureData,
} from "verus-typescript-primitives";
import { decodePacket, packetOf, partialMmr, RECIPIENT_KEY } from "../src/attestation.js";
import { attestationProblems } from "../src/check.js";
import { VRSCTEST_SYSTEM_ID } from "../src/config.js";
import { keyId } from "../src/keys.js";
import type { Manifest } from "../src/make.js";
import { newRequestId, responseURIsFor, userDataDetails } from "../src/request.js";
import { verifyResponse, type Check, type ResponseDaemon } from "../src/response.js";

const PACKET = Buffer.from(fs.readFileSync(path.join(__dirname, "fixtures", "proof-of-personhood.hex"), "utf8").trim(), "hex");
const ISSUER = "iLDXrgGXHxQRaQ9x7AAWKortf7T98YZ1Tn"; // verification@, signed the fixture
const HOLDER = "iQFjCvAounDn37KZxFoZNLkETcts2JU3Lc"; // the fixture's recipient, answers the request
const OTHER = "iCX6T7r8VMMfr94aEKHSWKmKRnjtin9XH9"; // test3@
const GOOD_SIG = Buffer.alloc(72, 1);
const TITLE = keyId("ATTESTATION_NAME"), FIRST = keyId("IDENTITY_FIRSTNAME"), LAST = keyId("IDENTITY_LASTNAME"), BIRTH = keyId("IDENTITY_DATEOFBIRTH");
const compact = (a: string) => CompactIAddressObject.fromAddress(a, "VRSCTEST");

/** Monkins's request: the name from a credential titled "Proof of personhood", signed by `issuer`. */
function nameRequest(opts: { issuer?: string; requested?: string[]; title?: string } = {}) {
  const request = new GenericRequest({
    flags: GenericRequest.FLAG_IS_TESTNET, requestID: newRequestId("test"), createdAt: new BigNumber(1_800_000_000),
    details: userDataDetails({
      requestType: "ATTESTATION", dataType: "PARTIAL_DATA", auth: true, issuer: opts.issuer ?? ISSUER,
      search: [{ key: TITLE, value: opts.title ?? "Proof of personhood" }], requestedKeys: opts.requested ?? [TITLE, FIRST, LAST],
    }),
    responseURIs: responseURIsFor("post", "http://127.0.0.1:3100/response/t"),
  } as any);
  request.setFlags();
  const manifest = {
    id: "t", type: "ask", template: "personhood-name", badCase: "none", expected: { pass: true }, issuer: ISSUER, deeplink: request.toWalletDeeplinkUri(),
    createdAt: 1, deeplinkChars: 0, requestType: "ATTESTATION", dataType: "PARTIAL_DATA", response: "post",
  } as Manifest;
  return { request, manifest };
}

/** The wallet's answer: one DataResponse with the given packet, bound to the request, signed by the holder. */
function answer(request: GenericRequest, packet: Buffer, detailRequestID?: CompactIAddressObject): Buffer {
  const detail = request.details.find((d) => d instanceof UserDataRequestOrdinalVDXFObject) as UserDataRequestOrdinalVDXFObject;
  const data = new DataDescriptor(); data.fromBuffer(packet);
  const r = new GenericResponse();
  r.setIsTestnet();
  r.details = [new DataResponseOrdinalVDXFObject({ data: new DataResponseDetails({ requestID: detailRequestID ?? detail.data.requestID, data } as any) })];
  r.signature = new VerifiableSignatureData({ systemID: compact(VRSCTEST_SYSTEM_ID), identityID: compact(HOLDER) } as any);
  r.setSigned();
  r.requestID = request.requestID; r.requestHash = request.getRawDataSha256(); r.requestHashType = new BigNumber(EHashTypes.HASH_SHA256);
  r.createdAt = new BigNumber(1_800_000_000);
  r.setFlags();
  r.signature!.signatureAsVch = GOOD_SIG;
  return r.toBuffer();
}

/** A partial packet of the saved credential: only the leaves whose key is in `keys` (contract section 3). */
const sharing = (keys: string[], edit?: (mmr: any) => void) => {
  const { mmr, signature } = decodePacket(PACKET);
  const part = partialMmr(mmr, (k) => keys.includes(k));
  edit?.(part);
  return packetOf(part, signature);
};

/** The daemon boundary: the response and issuer signatures count as verified; everything else is the lab's real check. */
const daemon: ResponseDaemon = {
  verifySignature: async (_id, _hash, sig) => sig === GOOD_SIG.toString("base64"),
  verifyEnvelope: async (r) => r.signature!.signatureAsVch.equals(GOOD_SIG),
  identityName: async () => null,
  decrypt: async () => { throw new Error("not encrypted in this test"); },
  checkCredential: async (packet, mode) => {
    const reasons: string[] = []; const notes: string[] = [];
    const decoded = decodePacket(packet);
    const hashProblems = attestationProblems(decoded, mode, reasons, notes);
    return { reasons, notes, hashProblems, issuer: decoded.signature.identityID, leaves: decoded.leaves, signedFields: 17 };
  },
};

const verify = (bytes: Buffer, m: Manifest) => verifyResponse(bytes, m, "post", daemon);
const notPassed = (checks: Check[]) => checks.filter((c) => c.pass !== true).map((c) => `${c.name}: ${c.pass === null ? "not checked" : "fail"}${c.detail ? ` (${c.detail})` : ""}`);

describe("partial answer, checked per contract v1.2 section 4", () => {
  it("passes the answer the contract describes: only the requested leaves, the full hash list, the issuer signature", async () => {
    const { request, manifest } = nameRequest();
    const r = await verify(answer(request, sharing([TITLE, FIRST, LAST])), manifest);
    const c = r.credentials[0];
    expect(c.partial).toBe(true);
    expect(c.fields.map((f) => [f.label, f.value])).toEqual([["Title", "Proof of personhood"], ["First name", "Alex"], ["Last name", "Sample"]]);
    // The recipient was not asked for, so it is not checked, and that does not stop "all checks pass".
    expect(notPassed(c.checks)).toEqual(["Issued to the signer: not checked (not asked: the request does not ask for the recipient field)"]);
    expect(c.checks.map((x) => x.name)).toEqual(expect.arrayContaining(["Signed by the requested issuer", "Matches the search (Title)", "Shares every requested field", "Shares no field that was not asked for"]));
    expect(r.allPass).toBe(true);
  });

  it("fails an answer that reveals a field that was not asked for (extra leaf)", async () => {
    const { request, manifest } = nameRequest();
    const r = await verify(answer(request, sharing([TITLE, FIRST, LAST, BIRTH])), manifest);
    expect(notPassed(r.credentials[0].checks)).toContain("Shares no field that was not asked for: fail (also shares Date of birth)");
    expect(r.allPass).toBe(false);
  });

  it("fails an answer that shares the recipient when it was not asked for (v1.2: no automatic recipient leaf)", async () => {
    const { request, manifest } = nameRequest();
    const r = await verify(answer(request, sharing([TITLE, FIRST, LAST, RECIPIENT_KEY()])), manifest);
    expect(notPassed(r.credentials[0].checks)).toContain("Shares no field that was not asked for: fail (also shares Recipient)");
  });

  it("fails an answer without a requested field (missing leaf)", async () => {
    const { request, manifest } = nameRequest();
    const r = await verify(answer(request, sharing([TITLE, FIRST])), manifest);
    expect(notPassed(r.credentials[0].checks)).toContain("Shares every requested field: fail (missing: Last name)");
    expect(r.allPass).toBe(false);
  });

  it("fails a whole credential sent to a partial request (every other field is extra)", async () => {
    const { request, manifest } = nameRequest();
    const r = await verify(answer(request, PACKET), manifest);
    expect(notPassed(r.credentials[0].checks).find((x) => x.startsWith("Shares no field"))).toMatch(/also shares .*Date of birth/);
  });

  it("fails a wrong root: the signature is not over it, and the hash list does not give it", async () => {
    const { request, manifest } = nameRequest();
    const r = await verify(answer(request, sharing([TITLE, FIRST, LAST], (mmr) => { mmr.mmrRoot = new DataDescriptor({ ...mmr.mmrRoot, objectdata: Buffer.alloc(32, 7) } as any); })), manifest);
    const bad = notPassed(r.credentials[0].checks);
    expect(bad).toContain("Issuer signature: fail (signature-hash-not-root)");
    expect(bad).toContain("Shared fields are in the signed hash list, and the list gives the signed root: fail (the MMR root built from the signed hash list differs from the root in the answer)");
  });

  it("fails a shared leaf whose hash is not in the signed list (a changed salt)", async () => {
    const { request, manifest } = nameRequest();
    const r = await verify(answer(request, sharing([TITLE, FIRST, LAST], (mmr) => { mmr.dataDescriptors[1].salt = Buffer.alloc(32, 0); })), manifest);
    expect(notPassed(r.credentials[0].checks)).toContain("Shared fields are in the signed hash list, and the list gives the signed root: fail (First name: its hash is not in the signed hash list)");
  });

  it("fails a credential from another issuer than the request names (wrong issuer)", async () => {
    const { request, manifest } = nameRequest({ issuer: OTHER });
    const r = await verify(answer(request, sharing([TITLE, FIRST, LAST])), manifest);
    expect(notPassed(r.credentials[0].checks)).toContain(`Signed by the requested issuer: fail (signed by ${ISSUER}, the request asks for ${OTHER})`);
  });

  it("fails an answer whose DataResponse names another data request (wrong request ID)", async () => {
    const { request, manifest } = nameRequest();
    const r = await verify(answer(request, sharing([TITLE, FIRST, LAST]), newRequestId("other")), manifest);
    expect(notPassed(r.credentials[0].checks)[0]).toMatch(/^Answers the data request \(detail request ID\): fail \(names i/);
  });

  it("fails a shared title that differs from the search title", async () => {
    const { request, manifest } = nameRequest({ title: "Proof of humanity" });
    const r = await verify(answer(request, sharing([TITLE, FIRST, LAST])), manifest);
    expect(notPassed(r.credentials[0].checks)).toContain('Matches the search (Title): fail (the answer has "Proof of personhood", the request asks for "Proof of humanity")');
  });

  it("checks the recipient when the request asks for it: it must be the responder", async () => {
    const { request, manifest } = nameRequest({ requested: [FIRST, RECIPIENT_KEY()] });
    const ok = await verify(answer(request, sharing([FIRST, RECIPIENT_KEY()])), manifest);
    expect(ok.credentials[0].checks.find((c) => c.name === "Issued to the signer")?.pass).toBe(true);
    expect(ok.allPass).toBe(true);
    // The title was searched but not shared: a note says it cannot be confirmed.
    expect(ok.credentials[0].notes).toContain('The request searches Title = "Proof of personhood", but the answer does not share that field, so this tool cannot confirm it.');
  });
});
