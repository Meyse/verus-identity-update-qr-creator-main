import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// A daemon config whose port has no daemon: the lab must say the daemon does not answer (503), not refuse the caller (403).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-daemon-down-"));
const closed = await new Promise<number>((r) => { const s = http.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as any).port; s.close(() => r(p)); }); });
fs.writeFileSync(path.join(dir, "vrsctest.conf"), `rpcuser=u\nrpcpassword=p\nrpcport=${closed}\n`);
process.env.VRSCTEST_CONF = path.join(dir, "vrsctest.conf");
const { handler } = await import("../src/server.js");
const server = http.createServer(handler);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as any).port;
afterAll(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

describe("daemon that does not answer", () => {
  it("answers 503 daemon-unreachable, so the page can offer Try again", async () => {
    const r = await fetch(`http://127.0.0.1:${port}/api/options`);
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: "The VRSCTEST daemon does not answer. Start it on this computer.", code: "daemon-unreachable" });
  });
});
