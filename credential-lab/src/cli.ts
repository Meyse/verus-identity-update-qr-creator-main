import { parseArgs } from "node:util";
import { ASK_VARIANTS, ASKS, DATA_TYPES, REFUSED_VARIANTS, REQUEST_TYPES } from "./asks.js";
import { checkDerivedKeys, checkManifest } from "./check.js";
import { BAD_CASES, listManifests, makeAsk, makeOffer, parseBadCase, readManifest } from "./make.js";
import { parseResponseMode } from "./request.js";
import { assertTestnet } from "./rpc.js";
import { DEFAULT_RECIPIENT, TEMPLATES } from "./templates.js";

const usage = `Usage:
  pnpm make --template <id> [--recipient <id>] [--issuer <id>] [--title <text>] [--bad <case>] [--set KEY=value ...]
  pnpm make --credential <template> [--title <text>] [--issuer <id>|any] [--fields KEY,KEY,...] [--signer <id>]
            [--request-type ${REQUEST_TYPES.join("|")}] [--data-type ${DATA_TYPES.join("|")}] [--response post|redirect|none]
                                         a share request: the credential found by its title (and its issuer);
                                         --fields asks for those fields only (PARTIAL_DATA), else the whole credential
  pnpm make --ask <preset> [the same options]   a preset share request; options override it
  pnpm make --all [--recipient <id>] [--issuer <id>] [--signer <id>] [--response post|redirect|none]
                                         every template (good) + every bad case + every preset in each variant
                                         + the refused variants; --issuer signs every credential, is the required
                                         issuer of the presets that name one and, without --signer, signs every request
  pnpm check [--id <output id> ...]      check outputs (default: all in out/)
Field keys: a key name (IDENTITY_FIRSTNAME, vrsc::identity.firstname, membership.number) or an i-address.
Templates: ${TEMPLATES.map((t) => t.id).join(", ")}
Presets:   ${ASKS.map((a) => a.id).join(", ")}
Bad cases: ${BAD_CASES.join(", ")}`;

const verdicts = (m: any) => m.walletAccepts === undefined ? "" : `  (today's wallet ${m.walletAccepts ? "accepts" : "refuses"}; wallet with partial sharing ${m.walletAcceptsPartial ? "accepts" : "refuses"})`;

async function make(v: Record<string, any>) {
  const recipient = v.recipient ?? DEFAULT_RECIPIENT;
  if (v.response !== undefined) parseResponseMode(v.response);
  const fields = v.fields === undefined ? undefined : (v.fields as string[]).flatMap((f) => f.split(",")).map((f) => f.trim()).filter(Boolean);
  const out: any[] = [];
  if (v.all) {
    for (const t of TEMPLATES) out.push(await makeOffer({ template: t.id, issuer: v.issuer, recipient }));
    for (const bad of BAD_CASES.filter((b) => b !== "none")) out.push(await makeOffer({ template: bad === "no-photo" || bad === "no-logo-image" || bad === "long-names" ? "uk-passport" : "uk-driving-licence", issuer: v.issuer, recipient, badCase: bad }));
    for (const a of ASKS) for (const variant of ASK_VARIANTS) out.push(await makeAsk({ template: a.id, signer: v.signer ?? v.issuer, ...variant, ...(a.requireIssuer && v.issuer ? { issuer: v.issuer } : {}), response: v.response }));
    for (const variant of REFUSED_VARIANTS) out.push(await makeAsk({ template: ASKS[0].id, signer: v.signer ?? v.issuer, ...variant, response: v.response }));
  } else if (v.ask || v.credential) {
    out.push(await makeAsk({ template: v.ask, credential: v.credential, title: v.title, issuer: v.issuer, fields, signer: v.signer, requestType: v["request-type"], dataType: v["data-type"], response: v.response }));
  } else if (v.template) {
    const values = Object.fromEntries((v.set ?? []).map((s: string) => s.split(/=(.*)/s).slice(0, 2)));
    out.push(await makeOffer({ template: v.template, issuer: v.issuer, recipient, title: v.title, badCase: parseBadCase(v.bad ?? "none"), values }));
  } else { console.log(usage); return; }
  for (const m of out) console.log(`${m.id}${verdicts(m)}\n  qr: ${m.qrFile}\n  deeplink (${m.deeplinkChars} chars): ${m.deeplink.slice(0, 72)}…${m.dataUrl ? `\n  data: ${m.dataUrl}` : ""}${m.type === "ask" ? `\n  asks: ${m.label}${m.requiredIssuer ? `, signed by ${m.requiredIssuer}` : ""}\n  response: ${m.response}${m.responseUrl ? ` to ${m.responseUrl}` : " (the wallet signs and sends nothing)"}` : ""}`);
}

async function check(v: Record<string, any>) {
  await assertTestnet();
  const keyProblems = await checkDerivedKeys();
  console.log(keyProblems.length ? `DERIVED KEYS MISMATCH:\n  ${keyProblems.join("\n  ")}` : "derived keys: all match daemon getvdxfid");
  const manifests = v.id?.length ? v.id.map(readManifest) : listManifests();
  let wrong = keyProblems.length;
  for (const m of manifests) {
    const r = await checkManifest(m);
    if (!r.asExpected) wrong++;
    const want = r.expected.pass ? "pass" : `fail(${r.expected.reason})`;
    console.log(`${r.asExpected ? "OK " : "BAD"} ${r.id}  result=${r.pass ? "pass" : `fail(${r.reasons.join(",")})`}  expected=${want}`);
    for (const n of r.notes) console.log(`      ${n}`);
  }
  console.log(`${manifests.length} outputs checked, ${wrong} not as expected`);
  if (wrong) process.exitCode = 1;
}

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  template: { type: "string" }, ask: { type: "string" }, all: { type: "boolean" }, recipient: { type: "string" }, issuer: { type: "string" },
  signer: { type: "string" }, bad: { type: "string" }, credential: { type: "string" }, title: { type: "string" }, fields: { type: "string", multiple: true }, set: { type: "string", multiple: true }, "data-type": { type: "string" }, "request-type": { type: "string" }, response: { type: "string" }, id: { type: "string", multiple: true },
} });
const cmd = positionals[0];
(cmd === "make" ? make(values) : cmd === "check" ? check(values) : Promise.resolve(console.log(usage)))
  .catch((e: Error) => { console.error(e.message); process.exitCode = 1; });
