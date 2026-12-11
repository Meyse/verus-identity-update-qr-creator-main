import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// The lab with LAB_PUBLIC=1 behind a proxy with a path prefix. The daemon config points at a closed port, so a
// request that passes the caller guard gets 503 (daemon does not answer), and a refused one gets 403.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-public-"));
const closed = await new Promise<number>((r) => { const s = http.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as any).port; s.close(() => r(p)); }); });
fs.writeFileSync(path.join(dir, "vrsctest.conf"), `rpcuser=u\nrpcpassword=p\nrpcport=${closed}\n`);
Object.assign(process.env, {
  VRSCTEST_CONF: path.join(dir, "vrsctest.conf"), CREDENTIAL_LAB_OUT_DIR: path.join(dir, "out"),
  LAB_PUBLIC: "1", LAB_MAX_OUTPUTS: "3", PUBLIC_ORIGIN: "https://showcase.valu.earth/qr-code-generator-app",
});
const { handler } = await import("../src/server.js");
const { pruneOutputs } = await import("../src/make.js");
const server = http.createServer(handler);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as any).port;
afterAll(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const proxied = (p: string, init: RequestInit & { headers?: Record<string, string> } = {}) => fetch(`http://127.0.0.1:${port}${p}`, {
  ...init, headers: { "X-Forwarded-For": "203.0.113.9", "X-Forwarded-Host": "showcase.valu.earth", ...init.headers },
});

describe("public lab (LAB_PUBLIC=1)", () => {
  it("accepts a forwarded request from the public page (it reaches the daemon: 503, not 403)", async () => {
    const r = await proxied("/api/options", { headers: { Origin: "https://showcase.valu.earth", "Sec-Fetch-Site": "same-origin" } });
    expect(r.status).toBe(503);
  });
  it("still refuses a signing call from another site", async () => {
    const r = await proxied("/api/ask", { method: "POST", headers: { Origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}" });
    expect(r.status).toBe(403);
  });
  it("the redirect landing page loads its files relative to the prefix", async () => {
    const html = await (await proxied("/response/some-id")).text();
    expect(html).toContain('href="../result.css"');
    expect(html).toContain('src="../result.js"');
  });
  it("keeps at most LAB_MAX_OUTPUTS outputs: the oldest go first", () => {
    const out = path.join(dir, "out");
    for (const [i, id] of ["a-1", "b-2", "c-3", "d-4", "e-5"].entries()) {
      fs.mkdirSync(path.join(out, id), { recursive: true });
      fs.writeFileSync(path.join(out, id, "manifest.json"), JSON.stringify({ id, createdAt: i + 1 }));
    }
    pruneOutputs();
    expect(fs.readdirSync(out).sort()).toEqual(["c-3", "d-4", "e-5"]);
  });
});
