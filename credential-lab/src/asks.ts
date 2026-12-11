import { buildLeaves } from "./attestation.js";
import { keyId, keyName, type KeyRef } from "./keys.js";
import { attestationType } from "./pass-format.js";
import { getTemplate, type Template } from "./templates.js";
import { DEFAULT_VISUALS } from "./visuals.js";

/**
 * Share requests (UserDataRequest): a verifier asks the wallet to share a stored credential, whole or some of
 * its fields. Formats follow the partial sharing contract (v1, 2026-12-11):
 *  - requestType ATTESTATION (CREDENTIAL accepted with the same meaning; CLAIM is refused by both wallets);
 *  - dataType FULL_DATA (no requested keys) or PARTIAL_DATA (1 or more requested keys, no duplicates);
 *    COLLECTION is refused by both wallets;
 *  - searchDataKey: {key: Buffer}; empty = the credential has this key, else the UTF-8 leaf text;
 *  - signer: the issuer that must have signed the credential (not the answering ID).
 */
export const REQUEST_TYPES = ["ATTESTATION", "CREDENTIAL", "CLAIM"] as const;
export const DATA_TYPES = ["FULL_DATA", "PARTIAL_DATA", "COLLECTION"] as const;
export type RequestType = (typeof REQUEST_TYPES)[number];
export type DataType = (typeof DATA_TYPES)[number];

/** A search entry: the key's i-address, and the leaf text it must have (absent = any value). */
export type SearchEntry = { key: string; value?: string };

/**
 * Preset requests (`make --ask <id>`, `make --all`). `matches` names the credential template that answers.
 * `search` keys find the credential (any value); `searchTitle` adds a search on the title (ATTESTATION_NAME);
 * `partial` keys are the requested keys of the PARTIAL_DATA variant; `requireIssuer` sets the request's signer
 * to the issuer of the credential (the template's default issuer, or `--issuer`).
 */
export type AskTemplate = {
  id: string; title: string; defaultSigner: string; matches: string; search: KeyRef[]; partial: KeyRef[];
  ask: { requestType: RequestType; dataType: DataType }; searchTitle?: string; requireIssuer?: boolean;
  /** Put an Authentication detail first (Monkins's spec, section 7). The first presets keep their earlier form. */
  auth?: true;
};

const VERIFIER = "iLDXrgGXHxQRaQ9x7AAWKortf7T98YZ1Tn";

export const ASKS: AskTemplate[] = [
  { id: "prove-18", title: "Prove you are 18+", defaultSigner: VERIFIER, matches: "humanpass",
    search: ["IDENTITY_OVER18"], partial: ["IDENTITY_OVER18"], ask: { requestType: "CREDENTIAL", dataType: "FULL_DATA" } },
  { id: "first-last-name", title: "Share first name and last name", defaultSigner: VERIFIER, matches: "uk-passport",
    search: ["IDENTITY_FIRSTNAME", "IDENTITY_LASTNAME"], partial: ["IDENTITY_FIRSTNAME", "IDENTITY_LASTNAME"], ask: { requestType: "CREDENTIAL", dataType: "FULL_DATA" } },
  { id: "whole-driving-licence", title: "Share the whole driving licence", defaultSigner: VERIFIER, matches: "uk-driving-licence",
    search: ["IDENTITY_DRIVINGLICENCE_IDNUMBER"], partial: ["IDENTITY_FIRSTNAME", "IDENTITY_LASTNAME", "IDENTITY_DRIVINGLICENCE_DATEOFBIRTH", "IDENTITY_DRIVINGLICENCE_IDNUMBER"],
    ask: { requestType: "CREDENTIAL", dataType: "FULL_DATA" } },
  // Monkins's example: the name from a credential titled "Proof of personhood", signed by a given issuer.
  { id: "personhood-name", title: "Name from a proof of personhood", defaultSigner: VERIFIER, matches: "proof-of-personhood",
    search: [], searchTitle: "Proof of personhood", requireIssuer: true, auth: true, partial: ["ATTESTATION_NAME", "IDENTITY_FIRSTNAME", "IDENTITY_LASTNAME"],
    ask: { requestType: "ATTESTATION", dataType: "PARTIAL_DATA" } },
];

/** Every request variant `make --all` writes for each preset. */
export const ASK_VARIANTS = [
  { requestType: "CREDENTIAL", dataType: "FULL_DATA" },
  { requestType: "ATTESTATION", dataType: "FULL_DATA" },
  { requestType: "ATTESTATION", dataType: "PARTIAL_DATA" },
  { requestType: "CREDENTIAL", dataType: "PARTIAL_DATA" },
] as const;

/** Variants `make --all` writes once (on the first preset), to test the refusals of both wallets. */
export const REFUSED_VARIANTS = [
  { requestType: "CLAIM", dataType: "FULL_DATA" },
  { requestType: "ATTESTATION", dataType: "COLLECTION" },
] as const;

type Variant = { requestType: RequestType; dataType: DataType; requested?: string[] };
/** Today's Valu Wallet (userDataRequestValidator.js on main): CREDENTIAL + FULL_DATA only. */
export const walletAccepts = (a: Variant) => a.requestType === "CREDENTIAL" && a.dataType === "FULL_DATA";
/** The wallet with partial sharing (contract section 5): ATTESTATION or CREDENTIAL; FULL_DATA without, PARTIAL_DATA with requested keys. */
export const partialWalletAccepts = (a: Variant) => {
  const n = a.requested?.length ?? 0;
  if (a.requestType !== "ATTESTATION" && a.requestType !== "CREDENTIAL") return false;
  if (new Set(a.requested ?? []).size !== n) return false;
  return (a.dataType === "FULL_DATA" && n === 0) || (a.dataType === "PARTIAL_DATA" && n > 0);
};
/** The two wallets the lab knows. `pnpm compat --expect` picks one. */
export const WALLETS = { today: "today's wallet", partial: "wallet with partial sharing" } as const;
export type WalletKind = keyof typeof WALLETS;
export const accepts = (wallet: WalletKind, a: Variant) => (wallet === "today" ? walletAccepts(a) : partialWalletAccepts(a));

export function getAsk(id: string): AskTemplate {
  const a = ASKS.find((x) => x.id === id);
  if (!a) throw new Error(`Unknown request template ${id}. Known: ${ASKS.map((x) => x.id).join(", ")}`);
  return a;
}

/** The signed leaves of a template's credential, in signing order, with their key, key name and label. */
export function templateLeaves(t: Template): { key: string; ref: KeyRef; name: string; label: string }[] {
  return buildLeaves({ template: t, fields: t.fields, issuer: { address: "", fqn: "" }, recipientLeaf: "", issueDate: "", expiryDate: "", visuals: DEFAULT_VISUALS[t.id] }, "")
    .map((l) => ({ key: l.key, ref: l.ref, name: keyName(l.ref), label: l.label }));
}

const I_ADDRESS = /^i[1-9A-HJ-NP-Za-km-z]{33}$/;
/** A field key as given: a key name (IDENTITY_FIRSTNAME, membership.number, vrsc::identity.firstname) or an i-address. */
export function parseKey(text: string, t: Template): string {
  const s = text.trim();
  if (I_ADDRESS.test(s)) return s;
  const byName = templateLeaves(t).find((l) => l.name === s || l.ref === s);
  if (byName) return byName.key;
  return keyId(s as KeyRef);
}

/** What a share request asks, before the IDs are resolved. */
export type AskSpec = {
  preset?: string; credential: string; title?: string; issuer?: string; auth: boolean;
  requestType: RequestType; dataType: DataType; search: SearchEntry[]; requested: string[];
};
export type AskOptions = {
  template?: string; credential?: string; title?: string; issuer?: string; fields?: string[];
  requestType?: string; dataType?: string;
};

/**
 * Resolves the options of the page or the CLI into one request. A preset gives the defaults; every option
 * overrides it. Refuses what the contract refuses to build: selected fields without PARTIAL_DATA, PARTIAL_DATA
 * without fields, duplicate fields, and keys the credential does not have.
 */
export function resolveAsk(o: AskOptions): AskSpec {
  const preset = o.template ? getAsk(o.template) : undefined;
  const t = getTemplate(o.credential || preset?.matches || "");
  const requestType = (o.requestType || preset?.ask.requestType || "ATTESTATION") as RequestType;
  if (!REQUEST_TYPES.includes(requestType)) throw new Error(`Unknown request type ${requestType}. Use ${REQUEST_TYPES.join(", ")}.`);
  const fields = (o.fields ?? []).map((f) => parseKey(f, t));
  const dataType = (o.dataType || (fields.length ? "PARTIAL_DATA" : preset?.ask.dataType) || "FULL_DATA") as DataType;
  if (!DATA_TYPES.includes(dataType)) throw new Error(`Unknown data type ${dataType}. Use ${DATA_TYPES.join(", ")}.`);
  let requested: string[] = [];
  if (dataType === "PARTIAL_DATA") {
    requested = fields.length ? fields : (preset?.partial ?? []).map(keyId);
    if (!requested.length) throw new Error("Selected fields: tick at least one field.");
    if (new Set(requested).size !== requested.length) throw new Error("A field is selected twice.");
  } else if (fields.length) {
    throw new Error(`Fields are only for selected fields (PARTIAL_DATA), not ${dataType}.`);
  }
  const title = (o.title !== undefined ? o.title : preset?.searchTitle)?.trim() || undefined;
  const search: SearchEntry[] = [
    ...(title ? [{ key: keyId("ATTESTATION_NAME"), value: title }] : []),
    ...(preset?.search ?? []).map((k) => ({ key: keyId(k) })),
  ];
  // Without a title or preset keys, the credential type finds it (ATTESTATION_TYPE, e.g. "credential/uk-passport").
  if (!search.length) search.push({ key: keyId("ATTESTATION_TYPE"), value: attestationType(t.kind, t.id) });
  const issuer = o.issuer !== undefined ? (o.issuer.trim() === "any" ? "" : o.issuer.trim()) : preset?.requireIssuer ? t.defaultIssuer.address : "";
  const problems = askKeyProblems(t.id, search.map((s) => s.key), requested);
  if (problems.length) throw new Error(problems.join("; "));
  return { ...(preset ? { preset: preset.id } : {}), auth: !preset || preset.auth === true, credential: t.id, ...(title ? { title } : {}), ...(issuer ? { issuer } : {}), requestType, dataType, search, requested };
}

/**
 * Keys of a request that its credential does not contain. Empty when the request can be answered.
 * `leafKeys` are the keys of the saved credential (`check` passes them); without them the template's default leaves are used.
 */
export function askKeyProblems(credential: string, search: string[], requested: string[], leafKeys?: Iterable<string>): string[] {
  const t = getTemplate(credential);
  const have = new Set(leafKeys ?? templateLeaves(t).map((l) => l.key));
  return [...search.map((k) => ["search", k]), ...requested.map((k) => ["requested", k])].filter(([, k]) => !have.has(k)).map(([kind, k]) => `${kind} key ${k} is not in ${t.id}`);
}
