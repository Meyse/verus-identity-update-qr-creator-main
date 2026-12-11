import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import {
  DataDescriptor, DataDescriptorKey, MMRDescriptor, MMRDescriptorKey, SignatureData, SignatureDataKey, VdxfUniValue, VectorUint256Key,
} from "verus-typescript-primitives";
import { DERIVED_KEYS, keyId, type KeyRef } from "./keys.js";
import { attestationType, PASS_KIND_KEY } from "./pass-format.js";
import { rpc } from "./rpc.js";
import type { Field, Template } from "./templates.js";
import { issuerLogoPng } from "./logos.js";
import { placeholderPhotoPng, type Visuals } from "./visuals.js";

export type Leaf = { key: string; ref: KeyRef; label: string; mimetype: string; message?: string; base64?: string };

export type AttestationInput = {
  template: Template;
  fields: Field[];
  issuer: { address: string; fqn: string };
  /** Recipient i-address written into the IDENTITY_ATTESTATION_RECIPIENT leaf. */
  recipientLeaf: string;
  issueDate: string;
  expiryDate: string;
  visuals: Visuals;
  /** The credential's title (ATTESTATION_NAME leaf). Default: the template's title. */
  title?: string;
};

export const sha256 = (b: Buffer) => createHash("sha256").update(b).digest();

/** Leaves in signing order. The five labels the wallet requires come first. */
export function buildLeaves(input: AttestationInput, attestationId: string): Leaf[] {
  const t = input.template;
  const text = (ref: KeyRef, label: string, message: string): Leaf => ({ key: keyId(ref), ref, label, mimetype: "text/plain", message });
  const leaves: Leaf[] = [
    text("ATTESTATION_NAME", "Title", input.title || t.title),
    text("ATTESTATION_TYPE", "Attestation type", attestationType(t.kind, t.id)),
    text("ATTESTATION_ID", "Attestation ID", attestationId),
    text("IDENTITY_ATTESTOR", "Attestor", input.issuer.fqn),
    text("IDENTITY_ATTESTATION_RECIPIENT", "Recipient", input.recipientLeaf),
    text("credential.issuername", "Issuer name", t.issuerName),
    text("credential.templateid", "Template", t.id),
    text("credential.issuedate", "Issue date", input.issueDate),
    text("credential.expirydate", "Expiry date", input.expiryDate),
    ...(t.kind === "pass" ? [text(PASS_KIND_KEY, "Pass kind", t.id)] : []),
    ...input.fields.filter((f) => f.value !== "").map((f) => text(f.ref, f.label, f.value)),
    text("visual.cardcolour", "Card colour", input.visuals.colour),
    text("visual.issuerlogo", "Issuer logo", input.visuals.logo),
  ];
  if (input.visuals.photo && t.photoKey) {
    leaves.push({ key: keyId(t.photoKey), ref: t.photoKey, label: "Photo", mimetype: "image/png", base64: placeholderPhotoPng().toString("base64") });
  }
  if (input.visuals.logoImage) {
    leaves.push({ key: keyId("visual.issuerlogoimage"), ref: "visual.issuerlogoimage", label: "Issuer logo image", mimetype: "image/png", base64: issuerLogoPng(input.issuer.address, t.defaultIssuer.address).toString("base64") });
  }
  return leaves;
}

export type SignedAttestation = {
  attestationId: string;
  leaves: Leaf[];
  mmrJson: any;
  signatureJson: any;
  /** The hosted bytes: one DataDescriptor (no mimetype) holding a VdxfUniValue [MMRDescriptor, SignatureData]. */
  packet: Buffer;
};

/**
 * One `signdata` mmrdata entry per leaf, NESTED: the leaf's object data is a whole VDXF DataDescriptor
 * {label: <VDXF key>, mimetype, objectdata}. The daemon hashes each leaf as SHA256(objectdata + salt), so the
 * nested shape puts the key and mimetype inside the signed bytes. A flat entry ({label, message}) would keep the
 * key outside the hash: a shared leaf would then not prove which field its value belongs to.
 */
export function mmrEntry(l: Leaf) {
  const objectdata = l.base64 !== undefined ? Buffer.from(l.base64, "base64").toString("hex") : { message: l.message };
  return { vdxfdata: { [DataDescriptorKey.vdxfid]: { version: 1, flags: 0, label: l.key, mimetype: l.mimetype, objectdata } } };
}

/** Signs the leaves as an MMR with the issuer identity through daemon `signdata` (free; no transaction). */
export async function signAttestation(input: AttestationInput): Promise<SignedAttestation> {
  const attestationId = randomBytes(16).toString("hex");
  const leaves = buildLeaves(input, attestationId);
  const mmrdata = leaves.map(mmrEntry);
  const result = await rpc<any>("signdata", [{ address: input.issuer.address, createmmr: true, mmrdata }], 120_000);
  if (!result?.mmrdescriptor || !result?.signaturedata) throw new Error("signdata returned no MMR descriptor or signature data");
  return { attestationId, leaves, mmrJson: result.mmrdescriptor, signatureJson: result.signaturedata, packet: encodePacket(result.mmrdescriptor, result.signaturedata, input.title || input.template.title) };
}

export function encodePacket(mmrJson: any, signatureJson: any, label: string): Buffer {
  const uni = new VdxfUniValue({ values: [
    { [MMRDescriptorKey.vdxfid]: MMRDescriptor.fromJson(mmrJson) },
    { [SignatureDataKey.vdxfid]: SignatureData.fromJson(signatureJson) },
  ] as any });
  return DataDescriptor.fromJson({ version: 1, label, objectdata: uni.toBuffer().toString("hex") } as any).toBuffer();
}

/** `data`: the leaf bytes as base64 when the leaf is not text (a photo). */
export type DecodedLeaf = { key: string; mimetype: string; message?: string; bytes?: number; data?: string; salt: string; keySigned: boolean };
export type DecodedPacket = { descriptor: DataDescriptor; mmr: MMRDescriptor; signature: SignatureData; leaves: DecodedLeaf[] };

/** Parses hosted bytes the way the wallet does (DataDescriptor -> VdxfUniValue -> MMR + signature). Reads nested and flat leaves. */
export function decodePacket(bytes: Buffer, lib: any = { DataDescriptor, DataDescriptorKey, VdxfUniValue, MMRDescriptorKey, SignatureDataKey }): DecodedPacket {
  const descriptor = new lib.DataDescriptor();
  descriptor.fromBuffer(bytes);
  if (descriptor.mimeType) throw new Error("hosted descriptor has a mimetype; the wallet treats it as content, not an attestation");
  const uni = new lib.VdxfUniValue();
  uni.fromBuffer(Buffer.from(descriptor.objectdata));
  // Exactly one MMR descriptor and one signature, and nothing else: a second credential must not ride along.
  const mmrs = uni.values.map((v: any) => v[lib.MMRDescriptorKey.vdxfid]).filter(Boolean);
  const signatures = uni.values.map((v: any) => v[lib.SignatureDataKey.vdxfid]).filter(Boolean);
  if (!mmrs.length || !signatures.length) throw new Error("hosted packet has no MMR descriptor and signature pair");
  if (mmrs.length !== 1 || signatures.length !== 1 || uni.values.length !== 2) {
    throw new Error(`the packet holds ${uni.values.length} values (${mmrs.length} MMR descriptors, ${signatures.length} signatures); it must hold exactly one of each`);
  }
  const [mmr] = mmrs; const [signature] = signatures;
  const leaves = (mmr.dataDescriptors as any[]).map((d): DecodedLeaf => {
    const j = d.toJson();
    const nested = j?.objectdata?.[lib.DataDescriptorKey.vdxfid];
    const salt = Buffer.from(d.salt ?? []).toString("hex");
    if (nested) {
      const message = nested.objectdata?.message;
      const raw = message === undefined ? Buffer.from(typeof nested.objectdata === "string" ? nested.objectdata : "", "hex") : undefined;
      return { key: nested.label, mimetype: nested.mimetype, message, bytes: raw?.length, data: raw?.toString("base64"), salt, keySigned: true };
    }
    const message = j?.objectdata?.message;
    const raw = message === undefined ? Buffer.from(d.objectdata) : undefined;
    return { key: j.label, mimetype: j.mimetype, message, bytes: raw?.length, data: raw?.toString("base64"), salt, keySigned: false };
  });
  return { descriptor, mmr, signature, leaves };
}

export const RECIPIENT_KEY = () => keyId("IDENTITY_ATTESTATION_RECIPIENT");
export const EXPIRY_KEY = DERIVED_KEYS["credential.expirydate"];

const require = createRequire(import.meta.url);

/** Reads the stored hash vector (a VDXF VectorUint256) and the MMR root built from all its hashes. */
export function storedHashes(mmr: any): { hashes: Buffer[]; rootFromHashes: string } | { problem: string } {
  const { primitives } = require("verusid-ts-client");
  const vec = new primitives.VDXFData();
  try { vec.fromBuffer(Buffer.from(mmr.mmrHashes.objectdata)); } catch { return { problem: "the stored MMR hash list cannot be read" }; }
  if (vec.vdxfkey !== VectorUint256Key.vdxfid) return { problem: "stored MMR hashes are not a VectorUint256" };
  const data = Buffer.from(vec.data);
  // Compact size: one byte under 253; 0xfd then a 16-bit count up to 65535 (more leaves are not realistic).
  const wide = data[0] === 0xfd && data.length >= 3;
  const count = wide ? data.readUInt16LE(1) : data[0] ?? 0;
  const head = wide ? 3 : 1;
  if (!count || (!wide && count >= 253) || (wide && count < 253) || data.length !== head + 32 * count) return { problem: "stored MMR hash vector has an unexpected size" };
  const hashes = Array.from({ length: count }, (_, i) => data.subarray(head + 32 * i, head + 32 + 32 * i));
  const range = new primitives.MerkleMountainRange();
  for (const h of hashes) range.add(new primitives.MMRNode(h));
  return { hashes, rootFromHashes: Buffer.from(new primitives.MerkleMountainView(range).getRoot()).toString("hex") };
}

const leafHash = (d: any) => createHash("sha256").update(Buffer.concat([Buffer.from(d.objectdata), Buffer.from(d.salt ?? [])])).digest();

/**
 * Checks the stored leaf-hash vector the way the wallet does (valu-wallet src/utils/attestations/validateMmr.js):
 * mmrhashes must be a VectorUint256 with one hash per leaf, each leaf hash must equal SHA256(objectdata + salt),
 * and the MMR built from those hashes must give the stored root. Returns the problems found.
 */
export function leafHashProblems(mmr: any): string[] {
  const stored = storedHashes(mmr);
  if ("problem" in stored) return [stored.problem];
  const { hashes } = stored;
  const problems: string[] = [];
  if (hashes.length !== mmr.dataDescriptors.length) problems.push(`stored MMR has ${hashes.length} hashes for ${mmr.dataDescriptors.length} leaves`);
  mmr.dataDescriptors.forEach((d: any, i: number) => {
    if (!hashes[i] || !leafHash(d).equals(hashes[i])) problems.push(`leaf ${i} hash differs from the stored MMR hash`);
  });
  if (stored.rootFromHashes !== Buffer.from(mmr.mmrRoot.objectdata).toString("hex")) problems.push("MMR root built from the stored hashes differs from the stored root");
  return problems;
}

/**
 * The partial-answer proof (contract section 4, steps 4 and 5): the MMR built from ALL stored hashes gives the
 * stored root, and each shared leaf's SHA256(objectdata + salt) is one of those hashes, each at a different index.
 * There is no count check: a partial answer has fewer leaves than hashes. `label(i)` names leaf i in a problem.
 */
export function partialLeafProblems(mmr: any, label: (i: number) => string = (i) => `leaf ${i}`): string[] {
  const stored = storedHashes(mmr);
  if ("problem" in stored) return [stored.problem];
  const problems: string[] = [];
  if (stored.rootFromHashes !== Buffer.from(mmr.mmrRoot.objectdata).toString("hex")) problems.push("the MMR root built from the signed hash list differs from the root in the answer");
  // The shared leaves come in their original order: each at a later index than the one before (so each at its own index).
  let last = -1;
  mmr.dataDescriptors.forEach((d: any, i: number) => {
    const h = leafHash(d);
    const at = stored.hashes.findIndex((x, j) => j > last && x.equals(h));
    if (at >= 0) last = at;
    else if (stored.hashes.some((x) => x.equals(h))) problems.push(`${label(i)}: it is out of the signed order, or a leaf before it uses the same hash`);
    else problems.push(`${label(i)}: its hash is not in the signed hash list`);
  });
  if (mmr.dataDescriptors.length > stored.hashes.length) problems.push(`${mmr.dataDescriptors.length} leaves for ${stored.hashes.length} hashes`);
  problems.push(...partialFormatProblems(mmr, label));
  return problems;
}

/**
 * Contract v1.3, section 3: the root and the hash vector are object data only; a leaf is its object data and salt,
 * and a flat leaf may also keep its label and mimetype. Anything more (a label on the root, an extra field) could
 * carry data outside the requested fields. Checked by rebuilding each descriptor from the allowed fields only.
 */
function partialFormatProblems(mmr: any, label: (i: number) => string): string[] {
  const problems: string[] = [];
  const same = (d: any, allowed: any) => Buffer.from(d.toBuffer()).equals(Buffer.from(new DataDescriptor(allowed).toBuffer()));
  const bare = (d: any) => ({ version: d.version, objectdata: Buffer.from(d.objectdata) });
  if (!same(mmr.mmrRoot, bare(mmr.mmrRoot))) problems.push("the MMR root carries more than its object data");
  if (!same(mmr.mmrHashes, bare(mmr.mmrHashes))) problems.push("the hash list carries more than its object data");
  mmr.dataDescriptors.forEach((d: any, i: number) => {
    const nested = !!d.toJson()?.objectdata?.[DataDescriptorKey.vdxfid];
    const allowed = { ...bare(d), salt: Buffer.from(d.salt ?? []), ...(nested ? {} : { ...(d.label ? { label: d.label } : {}), ...(d.mimeType ? { mimeType: d.mimeType } : {}) }) };
    if (!same(d, allowed)) problems.push(`${label(i)}: it carries more than its object data and salt`);
  });
  return problems;
}

/**
 * Builds a partial answer from a stored credential (contract v1.3, section 3): the same version and hash types;
 * the root and the full hash vector as object data only; only the leaves whose key is in `keep`, in their original
 * order, each as its object data and salt (a flat leaf also keeps its label and mimetype). The lab's reference
 * responder for `pnpm respond`; `lib` is the library copy the caller works with.
 */
export function partialMmr(mmr: any, keep: (key: string) => boolean, lib: any = { MMRDescriptor, DataDescriptor, DataDescriptorKey }): any {
  const nestedKey = (d: any) => d.toJson()?.objectdata?.[lib.DataDescriptorKey.vdxfid]?.label;
  const bare = (d: any) => new lib.DataDescriptor({ version: d.version, objectdata: Buffer.from(d.objectdata) });
  const leaf = (d: any) => new lib.DataDescriptor({
    version: d.version, objectdata: Buffer.from(d.objectdata), salt: Buffer.from(d.salt ?? []),
    ...(nestedKey(d) ? {} : { label: d.label, ...(d.mimeType ? { mimeType: d.mimeType } : {}) }),
  });
  // Refuse before choosing any field: a hidden leaf with a missing, short or shared salt lets its hash show its value.
  const salts = (mmr.dataDescriptors as any[]).map((d) => Buffer.from(d.salt ?? []).toString("hex"));
  salts.forEach((s, i) => {
    if (s.length < 32) throw new Error(`leaf ${i} has ${s ? "a salt under 16 bytes" : "no salt"}; a partial answer is refused`);
    if (salts.indexOf(s) !== i) throw new Error(`leaf ${i} has the same salt as leaf ${salts.indexOf(s)}; a partial answer is refused`);
  });
  return new lib.MMRDescriptor({
    version: mmr.version, objectHashType: mmr.objectHashType, mmrHashType: mmr.mmrHashType,
    mmrRoot: bare(mmr.mmrRoot), mmrHashes: bare(mmr.mmrHashes),
    dataDescriptors: mmr.dataDescriptors.filter((d: any) => keep(nestedKey(d) ?? d.label)).map(leaf),
  });
}

/** The hosted-packet bytes of an MMR descriptor and signature (the shape a share answer carries). */
export function packetOf(mmr: any, signature: any, label = ""): Buffer {
  const uni = new VdxfUniValue({ values: [{ [MMRDescriptorKey.vdxfid]: mmr }, { [SignatureDataKey.vdxfid]: signature }] as any });
  return DataDescriptor.fromJson({ version: 1, ...(label ? { label } : {}), objectdata: uni.toBuffer().toString("hex") } as any).toBuffer();
}
