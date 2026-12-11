/**
 * Loads plain JS files from the wallet checkout (ES module syntax, no extensions in relative imports)
 * and runs them in Node. Package imports resolve in the wallet's own node_modules, so the wallet's
 * validators see the same library classes the wallet uses. Read-only towards the wallet.
 */
import fs from "node:fs";
import Module, { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import ts from "typescript";

/** The wallet checkout: `--wallet <path>` (useWallet), else WALLET_DIR, else ~/dev/valu-wallet. */
export let WALLET = path.resolve(process.env.WALLET_DIR || path.join(os.homedir(), "dev", "valu-wallet"));
export let walletRequire = createRequire(path.join(WALLET, "package.json"));

const cache = new Map<string, any>();

/**
 * Loads the wallet code from another checkout (for example a worktree of the wallet branch with partial sharing).
 * Call it before any wallet file is loaded. The checkout needs its dependencies installed.
 */
export function useWallet(dir: string): void {
  const resolved = path.resolve(dir.replace(/^~(?=$|\/)/, os.homedir()));
  if (!fs.existsSync(path.join(resolved, "package.json"))) throw new Error(`${resolved} is not a wallet checkout (no package.json).`);
  if (!fs.existsSync(path.join(resolved, "node_modules"))) throw new Error(`${resolved} has no node_modules. Install its dependencies first.`);
  WALLET = resolved;
  walletRequire = createRequire(path.join(WALLET, "package.json"));
  cache.clear();
}

/** The wallet checkout's branch and commit, for the report (read from .git; no git command). */
export function walletVersion(): string {
  try {
    let gitDir = path.join(WALLET, ".git");
    if (fs.statSync(gitDir).isFile()) gitDir = path.resolve(WALLET, fs.readFileSync(gitDir, "utf8").replace(/^gitdir:\s*/, "").trim());
    const head = fs.readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
    if (!head.startsWith("ref: ")) return head.slice(0, 8);
    const ref = head.slice(5);
    const common = fs.existsSync(path.join(gitDir, "commondir")) ? path.resolve(gitDir, fs.readFileSync(path.join(gitDir, "commondir"), "utf8").trim()) : gitDir;
    const file = [path.join(gitDir, ref), path.join(common, ref)].find((f) => fs.existsSync(f));
    const sha = file ? fs.readFileSync(file, "utf8").trim() : (fs.readFileSync(path.join(common, "packed-refs"), "utf8").split("\n").find((l) => l.endsWith(` ${ref}`)) ?? "").split(" ")[0];
    return `${ref.replace("refs/heads/", "")} ${sha.slice(0, 8)}`;
  } catch { return "unknown version"; }
}

/**
 * Replaces one wallet file with a stand-in before anything loads it (used by `pnpm respond` for the
 * native encrypt call only). Read-only towards the wallet checkout.
 */
export function stubWalletFile(rel: string, exports: any): void {
  cache.set(path.resolve(WALLET, rel.endsWith(".js") ? rel : `${rel}.js`), exports);
}

export function loadWalletFile(rel: string): any {
  const file = path.resolve(WALLET, rel.endsWith(".js") ? rel : `${rel}.js`);
  if (!file.startsWith(WALLET + path.sep)) throw new Error(`not a wallet file: ${rel}`);
  const hit = cache.get(file); if (hit) return hit;
  const js = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, allowJs: true } }).outputText;
  const m = new Module(file) as any;
  m.filename = file;
  m.paths = (Module as any)._nodeModulePaths(path.dirname(file));
  const req = createRequire(file);
  m.require = (id: string) => (id.startsWith(".") ? loadWalletFile(path.relative(WALLET, path.resolve(path.dirname(file), id))) : req(id));
  cache.set(file, m.exports);
  m._compile(js, file);
  cache.set(file, m.exports);
  return m.exports;
}
