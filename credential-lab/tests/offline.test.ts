import { describe, expect, it } from "vitest";
import { GenericRequest, DataPacketRequestOrdinalVDXFObject, AuthenticationRequestOrdinalVDXFObject } from "verus-typescript-primitives";
import { buildLeaves, decodePacket, encodePacket, leafHashProblems, sha256 } from "../src/attestation.js";
import { ASKS, askKeyProblems, partialWalletAccepts, resolveAsk, walletAccepts } from "../src/asks.js";
import http from "node:http";
import { checkManifest, fetchHosted, isConnectionRefused, judge } from "../src/check.js";
import { assertSaplingAddress, parseBadCase, pickEncryptAddress, wrongRecipientFor } from "../src/make.js";
import { keyId } from "../src/keys.js";
import { credentialOfferDetails } from "../src/request.js";
import { getTemplate, TEMPLATES } from "../src/templates.js";
import { DEFAULT_VISUALS } from "../src/visuals.js";
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { issuerLogoPng, logoFile, logoImageProblems, LOGO_ISSUERS, LOGO_MAX_BYTES } from "../src/logos.js";

// Captured daemon signdata output for a two-leaf MMR (VRSCTEST, verification@). No daemon needed.
const MMR = {
  version: 1, objecthashtype: 5, mmrhashtype: 1,
  mmrroot: { version: 1, flags: 0, objectdata: "933bda116b9e2a60e4b77c190e5ec8e303ea092af32952d1d075f3e0961f3766" },
  mmrhashes: { version: 1, flags: 0, objectdata: "41d826d3c6cbbc3a96992670d2f604e959fd1a8c01410244e69ec51e8f6509c3b2a4fb41a78a4d4b5057bcd0ae1219310d9571c6486d3ac79e520c49ff9e2309c7d45bc800dfb10a90181e3bcf5afefaf29dbb54504835" },
  datadescriptors: [
    { version: 1, flags: 98, mimetype: "text/plain", objectdata: { message: "Alice" }, label: "iLB8SG7ErJtTYcG1f4w9RLuMJPpAsjFkiL", salt: "75cce84823d3e57becd5484644ad4ce0b4fccdcf280173653c48487be2d134ee" },
    { version: 1, flags: 98, mimetype: "text/plain", objectdata: { message: "Test" }, label: "iKRmfy4xgjWQyPdXYie6dJezRXF4aKdbHB", salt: "bd78b697290cac3d039683397b9f2228948434f1f2682c389837694bb265578f" },
  ],
};
const SIG = { version: 1, systemid: "iJhCezBExJHvtyH3fGhNnt2NhU4Ztkf2yq", hashtype: 1, signaturehash: "66371f96e0f375d0d15229f32a09ea03e3c85e0e197cb7e4602a9e6b11da3b93", identityid: "iLDXrgGXHxQRaQ9x7AAWKortf7T98YZ1Tn", signaturetype: 1, signature: "AgWArBQAAUEfeQVEy8r9ELwscg0gmZxg0GhudwFO8vnwMlSCE7BFcfsUpUsIfg9z0kyBy42c3k8/XZmVjqIt/+ZCxy0ucaH0kg==" };

describe("hosted attestation packet", () => {
  it("round-trips the daemon's MMR and signature through the wallet's parse path", () => {
    const d = decodePacket(encodePacket(MMR, SIG, "UK driving licence (test)"));
    expect(d.leaves.map((l) => [l.key, l.message])).toEqual([["iLB8SG7ErJtTYcG1f4w9RLuMJPpAsjFkiL", "Alice"], ["iKRmfy4xgjWQyPdXYie6dJezRXF4aKdbHB", "Test"]]);
    expect(d.signature.identityID).toBe("iLDXrgGXHxQRaQ9x7AAWKortf7T98YZ1Tn");
    expect(d.descriptor.mimeType ?? "").toBe(""); // the wallet treats a descriptor with a mimetype as content, not an attestation
  });
});

describe("offer request", () => {
  it("puts the recipient constraint first and carries the URL and the exact data hash", () => {
    const hash = sha256(Buffer.from("packet"));
    const details = credentialOfferDetails("iQjVunnXvHswZhmNnqT4ucbRmvDkr5hBAg", "http://127.0.0.1:8790/data/x", hash);
    const req = new GenericRequest({ details } as any);
    const back = new GenericRequest(); back.fromBuffer(req.toBuffer());
    expect(back.details[0]).toBeInstanceOf(AuthenticationRequestOrdinalVDXFObject);
    expect((back.details[0] as any).data.recipientConstraints[0].identity.toIAddress()).toBe("iQjVunnXvHswZhmNnqT4ucbRmvDkr5hBAg");
    const packet = back.details[1] as DataPacketRequestOrdinalVDXFObject;
    expect(packet.data.flags.toNumber() & (16 | 32)).toBe(16 | 32); // transmittal to user + URL for download
  });
});

describe("templates", () => {
  it("every template yields the five labels the wallet requires, and no duplicate keys", () => {
    const required = ["ATTESTATION_NAME", "ATTESTATION_TYPE", "ATTESTATION_ID", "IDENTITY_ATTESTOR", "IDENTITY_ATTESTATION_RECIPIENT"].map((k) => keyId(k as any));
    for (const t of TEMPLATES) {
      const leaves = buildLeaves({ template: t, fields: t.fields, issuer: { address: t.defaultIssuer.address, fqn: t.defaultIssuer.name }, recipientLeaf: "x", issueDate: "2026-01-01", expiryDate: "2027-01-01", visuals: DEFAULT_VISUALS[t.id] }, "id");
      const keys = leaves.map((l) => l.key);
      expect(required.every((k) => keys.includes(k)), t.id).toBe(true);
      expect(new Set(keys).size, t.id).toBe(keys.length);
      expect(t.issuerName).toMatch(/TEST/);
    }
  });
  it("a pass is marked by its attestation type", () => {
    const t = getTemplate("humanpass");
    const leaves = buildLeaves({ template: t, fields: t.fields, issuer: { address: "a", fqn: "a@" }, recipientLeaf: "x", issueDate: "", expiryDate: "", visuals: DEFAULT_VISUALS.humanpass }, "id");
    expect(leaves.find((l) => l.key === keyId("ATTESTATION_TYPE"))?.message).toBe("pass/humanpass");
  });
});

// Captured daemon signdata output for two NESTED leaves (vdxfdata DataDescriptor: the key is inside the hashed bytes).
const NESTED = {"MMR":{"version":1,"objecthashtype":5,"mmrhashtype":1,"mmrroot":{"version":1,"flags":0,"objectdata":"d04964871ff690781f325ec0ce8a4d801ea68537414356b0d23418ebae6438b2"},"mmrhashes":{"version":1,"flags":0,"objectdata":"41d826d3c6cbbc3a96992670d2f604e959fd1a8c0141027c88ad43a87269a7cbbe82beab48ed20f27d026578564c094eec340b1c8e24147fb0fda199881d09fd56ea4088ddbf5efb939698e9c2f7274100b541c8251595"},"datadescriptors":[{"version":1,"flags":2,"objectdata":{"i4GC1YGEVD21afWudGoFJVdnfjJ5XWnCQv":{"version":1,"flags":96,"mimetype":"text/plain","objectdata":{"message":"Alice"},"label":"iLB8SG7ErJtTYcG1f4w9RLuMJPpAsjFkiL"}},"salt":"2f7146c63e578b1d434357c22182bae549ad1845235791a107ea8f9b92f78446"},{"version":1,"flags":2,"objectdata":{"i4GC1YGEVD21afWudGoFJVdnfjJ5XWnCQv":{"version":1,"flags":96,"mimetype":"text/plain","objectdata":{"message":"Test"},"label":"iKRmfy4xgjWQyPdXYie6dJezRXF4aKdbHB"}},"salt":"39851fd1c553b70d2a823e96baa3ce047467d2cccc35d0f53347af37d374d921"}]},"SIG":{"version":1,"systemid":"iJhCezBExJHvtyH3fGhNnt2NhU4Ztkf2yq","hashtype":1,"signaturehash":"b23864aeeb1834d2b05643413785a61e804d8acec05e321f7890f61f876449d0","identityid":"iLDXrgGXHxQRaQ9x7AAWKortf7T98YZ1Tn","signaturetype":1,"signature":"AgWTrBQAAUEgKGrUEXtjO48VIWeQ5oXe0O7oM698XEpzAPWI1jxmKh96Q4czrKSPlOk0z4h90/f6Q+SjgJkyffYfZ5z8IfqPKA=="}};

describe("field binding (finding 11)", () => {
  it("reads nested leaves: the VDXF key is part of the hashed leaf bytes", () => {
    const d = decodePacket(encodePacket(NESTED.MMR, NESTED.SIG, "x"));
    expect(d.leaves.map((l) => [l.key, l.message, l.keySigned])).toEqual([["iLB8SG7ErJtTYcG1f4w9RLuMJPpAsjFkiL", "Alice", true], ["iKRmfy4xgjWQyPdXYie6dJezRXF4aKdbHB", "Test", true]]);
    expect(leafHashProblems(d.mmr)).toEqual([]);
  });
  it("flags a flat leaf as key not signed, and a changed salt as a leaf-hash mismatch", () => {
    const flat = decodePacket(encodePacket(MMR, SIG, "x"));
    expect(flat.leaves.every((l) => l.keySigned === false)).toBe(true);
    const tampered = JSON.parse(JSON.stringify(NESTED.MMR));
    tampered.datadescriptors[1].salt = "00".repeat(32);
    expect(leafHashProblems(decodePacket(encodePacket(tampered, NESTED.SIG, "x")).mmr)).toEqual(["leaf 1 hash differs from the stored MMR hash"]);
  });
});

describe("issuer logo image", () => {
  const leavesOf = (t: ReturnType<typeof getTemplate>, logoImage: boolean) =>
    buildLeaves({ template: t, fields: t.fields, issuer: { address: t.defaultIssuer.address, fqn: t.defaultIssuer.name }, recipientLeaf: "x", issueDate: "", expiryDate: "", visuals: { ...DEFAULT_VISUALS[t.id], logoImage } }, "id");
  it("every template carries a signed image/png leaf under visual.issuerlogoimage by default, next to the logo text", () => {
    for (const t of TEMPLATES) {
      const leaves = leavesOf(t, DEFAULT_VISUALS[t.id].logoImage);
      const logo = leaves.find((l) => l.key === keyId("visual.issuerlogoimage"));
      expect(logo?.mimetype, t.id).toBe("image/png");
      expect(logoImageProblems(logo?.mimetype, Buffer.from(logo!.base64!, "base64")), t.id).toEqual([]);
      expect(leaves.find((l) => l.key === keyId("visual.issuerlogo"))?.message, t.id).toBeTruthy();
    }
  });
  it("the no-logo-image option leaves the image out and keeps the logo text", () => {
    const leaves = leavesOf(getTemplate("uk-passport"), false);
    expect(leaves.some((l) => l.key === keyId("visual.issuerlogoimage"))).toBe(false);
    expect(leaves.some((l) => l.key === keyId("visual.issuerlogo"))).toBe(true);
    expect(parseBadCase("no-logo-image")).toBe("no-logo-image");
  });
  it("each of the five default issuers has its own small 96x96 PNG, all different, equal to the files in logos/", () => {
    expect(LOGO_ISSUERS.length).toBe(5);
    const seen = new Set<string>();
    for (const a of LOGO_ISSUERS) {
      const png = issuerLogoPng(a, a);
      expect(png.length).toBeLessThanOrEqual(LOGO_MAX_BYTES);
      const read = PNG.sync.read(png);
      expect([read.width, read.height]).toEqual([96, 96]);
      expect(read.data.some((_, i) => i % 4 === 3 && read.data[i] === 0)).toBe(true); // transparent parts
      seen.add(png.toString("base64"));
      expect(fs.readFileSync(path.join(__dirname, "..", "logos", `${logoFile(a)}.png`)).equals(png), `run pnpm logos: ${logoFile(a)}`).toBe(true);
    }
    expect(seen.size).toBe(5);
  });
  it("an issuer without a mark gets the template default issuer's mark", () => {
    const [a, b] = LOGO_ISSUERS;
    expect(issuerLogoPng("iNotAKnownIssuer", a).equals(issuerLogoPng(a, b))).toBe(true);
  });
  it("the check flags a logo that is not a small 96x96 PNG with alpha", () => {
    const good = issuerLogoPng(LOGO_ISSUERS[0], LOGO_ISSUERS[0]);
    expect(logoImageProblems("image/png", good)).toEqual([]);
    expect(logoImageProblems("image/jpeg", good)).toHaveLength(1);
    expect(logoImageProblems("image/png", Buffer.from("not a png"))).toEqual(["logo image is not a readable PNG"]);
    expect(logoImageProblems("image/png", Buffer.concat([good, Buffer.alloc(LOGO_MAX_BYTES)]))[0]).toMatch(/over/);
    const small = new PNG({ width: 48, height: 48 });
    expect(logoImageProblems("image/png", PNG.sync.write(small))[0]).toMatch(/48x48/);
  });
});

describe("passes (finding 5)", () => {
  it("every pass carries a pass.kind leaf equal to its attestation type kind", () => {
    for (const t of TEMPLATES.filter((x) => x.kind === "pass")) {
      const leaves = buildLeaves({ template: t, fields: t.fields, issuer: { address: "a", fqn: "a@" }, recipientLeaf: "x", issueDate: "", expiryDate: "", visuals: DEFAULT_VISUALS[t.id] }, "id");
      expect(leaves.find((l) => l.key === keyId("pass.kind"))?.message, t.id).toBe(t.id);
    }
  });
});

describe("share requests (finding 6)", () => {
  it("every preset names only keys its matching credential really has, and partial requests name at least one key", () => {
    for (const a of ASKS) for (const dataType of ["FULL_DATA", "PARTIAL_DATA"] as const) {
      const k = resolveAsk({ template: a.id, dataType });
      expect(k.search.length, a.id).toBeGreaterThan(0);
      if (dataType === "PARTIAL_DATA") expect(k.requested.length, a.id).toBeGreaterThan(0);
      expect(askKeyProblems(a.matches, k.search.map((e) => e.key), k.requested), `${a.id} ${dataType}`).toEqual([]);
    }
  });
  it("Monkins's example: the name from a credential titled Proof of personhood, signed by its issuer (contract variants C and D)", () => {
    const k = resolveAsk({ template: "personhood-name" });
    expect(k).toMatchObject({ requestType: "ATTESTATION", dataType: "PARTIAL_DATA", credential: "proof-of-personhood", issuer: "iLDXrgGXHxQRaQ9x7AAWKortf7T98YZ1Tn", auth: true });
    expect(k.search).toEqual([{ key: keyId("ATTESTATION_NAME"), value: "Proof of personhood" }]);
    expect(k.requested).toEqual([keyId("ATTESTATION_NAME"), keyId("IDENTITY_FIRSTNAME"), keyId("IDENTITY_LASTNAME")]);
    // The page's form: a template, a title, selected fields by key name; no title finds the credential type.
    expect(resolveAsk({ credential: "uk-passport", fields: ["vrsc::identity.firstname", "IDENTITY_LASTNAME"], issuer: "" })).toMatchObject({ dataType: "PARTIAL_DATA", requested: [keyId("IDENTITY_FIRSTNAME"), keyId("IDENTITY_LASTNAME")] });
    expect(resolveAsk({ credential: "uk-passport", title: "" }).search).toEqual([{ key: keyId("ATTESTATION_TYPE"), value: "credential/uk-passport" }]);
  });
  it("refuses what the contract refuses to build (section 5)", () => {
    expect(() => resolveAsk({ credential: "uk-passport", dataType: "PARTIAL_DATA" })).toThrow(/at least one field/);
    expect(() => resolveAsk({ credential: "uk-passport", fields: ["IDENTITY_FIRSTNAME", "vrsc::identity.firstname"] })).toThrow(/twice/);
    expect(() => resolveAsk({ credential: "uk-passport", fields: ["IDENTITY_FIRSTNAME"], dataType: "FULL_DATA" })).toThrow(/only for selected fields/);
    expect(() => resolveAsk({ credential: "humanpass", fields: ["IDENTITY_FIRSTNAME"] })).toThrow(/is not in humanpass/);
  });
  it("knows which wallet accepts which variant", () => {
    const v = (requestType: any, dataType: any, requested: string[] = []) => [walletAccepts({ requestType, dataType }), partialWalletAccepts({ requestType, dataType, requested })];
    expect(v("CREDENTIAL", "FULL_DATA")).toEqual([true, true]);
    expect(v("ATTESTATION", "FULL_DATA")).toEqual([false, true]);
    expect(v("ATTESTATION", "PARTIAL_DATA", ["a"])).toEqual([false, true]);
    expect(v("CREDENTIAL", "PARTIAL_DATA", ["a"])).toEqual([false, true]);
    expect(v("CLAIM", "FULL_DATA")).toEqual([false, false]);
    expect(v("ATTESTATION", "COLLECTION")).toEqual([false, false]);
    expect(v("ATTESTATION", "PARTIAL_DATA", ["a", "a"])).toEqual([false, false]);
  });
});

describe("inputs that must be refused", () => {
  it("a bad case name must be a known one (finding 3)", () => {
    expect(parseBadCase("expired")).toBe("expired");
    expect(() => parseBadCase("../../etc")).toThrow(/Unknown bad case/);
    expect(() => parseBadCase("expird")).toThrow(/Unknown bad case/);
  });
  it("the wrong recipient always differs from the intended one (finding 10)", () => {
    for (const r of ["i5f5njYtso65186mo5WHMkRme9YG6hrZE2", "iQjVunnXvHswZhmNnqT4ucbRmvDkr5hBAg", "iCX6T7r8VMMfr94aEKHSWKmKRnjtin9XH9"]) expect(wrongRecipientFor(r)).not.toBe(r);
  });
  it("a data request needs a Sapling address to encrypt the response to (finding 7)", () => {
    expect(() => pickEncryptAddress([])).toThrow(/no Sapling address/);
    expect(pickEncryptAddress(["zs1abc"])).toBe("zs1abc");
  });
});

describe("check verdict (finding 8a)", () => {
  it("a bad case is as expected only when it fails for exactly its intended reason", () => {
    expect(judge(["expired"], { pass: false, reason: "expired" })).toBe(true);
    expect(judge(["expired", "qr-mismatch"], { pass: false, reason: "expired" })).toBe(false);
    expect(judge(["verifier-error:daemon"], { pass: false, reason: "credential-signature-invalid" })).toBe(false);
    expect(judge([], { pass: true })).toBe(true);
  });
});

describe("review fixes", () => {
  it("a request key missing from the saved credential is a problem, even when the default template has it", () => {
    const k = { search: [keyId("IDENTITY_FIRSTNAME"), keyId("IDENTITY_LASTNAME")], requested: [] };
    const t = getTemplate("uk-passport");
    const saved = buildLeaves({ template: t, fields: t.fields.filter((f) => f.ref !== "IDENTITY_LASTNAME"), issuer: { address: "a", fqn: "a@" }, recipientLeaf: "x", issueDate: "", expiryDate: "", visuals: DEFAULT_VISUALS["uk-passport"] }, "id").map((l) => l.key);
    expect(askKeyProblems("uk-passport", k.search, k.requested, saved)).toEqual([`search key ${keyId("IDENTITY_LASTNAME")} is not in uk-passport`]);
  });
  it("a cleared field is not a leaf, so only the saved credential can tell", () => {
    const t = getTemplate("uk-passport");
    const keys = buildLeaves({ template: t, fields: t.fields.map((f) => (f.ref === "IDENTITY_LASTNAME" ? { ...f, value: "" } : f)), issuer: { address: "a", fqn: "a@" }, recipientLeaf: "x", issueDate: "", expiryDate: "", visuals: DEFAULT_VISUALS[t.id] }, "id").map((l) => l.key);
    expect(keys).not.toContain(keyId("IDENTITY_LASTNAME"));
  });
  it("an explicit encryptTo must be a Sapling address", () => {
    expect(() => assertSaplingAddress("RAddr123")).toThrow(/Sapling/);
    expect(() => assertSaplingAddress("zs1abc; x")).toThrow(/Sapling/);
    expect(assertSaplingAddress("zs1abc")).toBe("zs1abc");
  });
  it("only a complete HTTP 200 answer passes the download; a timeout never reads the local copy", async () => {
    let status = 200;
    const srv = http.createServer((_q, r) => { r.writeHead(status); r.end("00ff"); });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(srv.address() as any).port}/data/x`;
    const m: any = { id: "x", dataUrl: url };
    try {
      let reasons: string[] = []; expect((await fetchHosted(url, m, reasons, []))?.toString("hex")).toBe("00ff"); expect(reasons).toEqual([]);
      for (status of [206, 404]) { reasons = []; expect(await fetchHosted(url, m, reasons, [])).toBeNull(); expect(reasons).toEqual(["data-download-failed"]); }
    } finally { srv.close(); }
    expect(isConnectionRefused(Object.assign(new Error("x"), { cause: { code: "ECONNREFUSED" } }))).toBe(true);
    expect(isConnectionRefused(new DOMException("timed out", "TimeoutError"))).toBe(false);
  });
  it("a manifest whose id is not its directory name, or not a valid id, fails check before any path use", async () => {
    for (const [id, dir] of [["../../etc", "../../etc"], ["a-b", "c-d"], ["a-b", undefined]] as const) {
      const r = await checkManifest({ id, dir, type: "offer", template: "humanpass", badCase: "none", expected: { pass: true }, issuer: "i", deeplink: "x", createdAt: 0, deeplinkChars: 1 } as any);
      expect(r.reasons).toEqual(["manifest-id-invalid"]);
    }
  });
});
