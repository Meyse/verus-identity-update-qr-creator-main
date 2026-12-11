#!/usr/bin/env node
// Moves the Verus libraries to the newest official VerusCoin commits.
// Rewrites the pins in package.json, credential-lab/package.json and the
// pnpm-workspace.yaml overrides, then runs pnpm install to update pnpm-lock.yaml.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIBS = [
  { name: "verus-typescript-primitives", repo: "VerusCoin/verus-typescript-primitives", ref: "HEAD" },
  { name: "verusid-ts-client", repo: "VerusCoin/verusid-ts-client", ref: "HEAD" },
  { name: "verusd-rpc-ts-client", repo: "VerusCoin/verusd-rpc-ts-client", ref: "HEAD" },
  { name: "@bitgo/utxo-lib", repo: "VerusCoin/BitGoJS", ref: "refs/heads/utxo-lib-verus" }
];

const pins = {};
for (const lib of LIBS) {
  const out = execFileSync("git", ["ls-remote", `https://github.com/${lib.repo}.git`, lib.ref], { encoding: "utf8", timeout: 30_000 });
  const sha = out.split("\t")[0].trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`No commit found for ${lib.repo} ${lib.ref}`);
  pins[lib.name] = `github:${lib.repo}#${sha}`;
  console.log(`${lib.name} -> ${sha}`);
}

// Prepare every rewrite first, so a missing override leaves all files unchanged.
const writes = [];
for (const file of ["package.json", "credential-lab/package.json"]) {
  const p = path.join(root, file);
  const pkg = JSON.parse(fs.readFileSync(p, "utf8"));
  for (const [name, spec] of Object.entries(pins)) {
    for (const field of ["dependencies", "devDependencies"]) {
      if (pkg[field]?.[name]) pkg[field][name] = spec;
    }
  }
  writes.push([p, JSON.stringify(pkg, null, 2) + "\n"]);
}

const wsPath = path.join(root, "pnpm-workspace.yaml");
let ws = fs.readFileSync(wsPath, "utf8");
for (const [name, spec] of Object.entries(pins)) {
  const key = name.startsWith("@") ? `"${name}"` : name;
  const line = new RegExp(`^(  ${key.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}: ).*$`, "m");
  if (!line.test(ws)) throw new Error(`No override for ${name} in pnpm-workspace.yaml`);
  ws = ws.replace(line, `$1"${spec}"`);
}
writes.push([wsPath, ws]);
for (const [p, text] of writes) fs.writeFileSync(p, text);

execFileSync("pnpm", ["install", "--no-frozen-lockfile"], { cwd: root, stdio: "inherit" });
