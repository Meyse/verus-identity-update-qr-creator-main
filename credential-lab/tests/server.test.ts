import http from "node:http";
import net from "node:net";
import { afterAll, describe, expect, it } from "vitest";
import { handler, refuseCaller } from "../src/server.js";

const server = http.createServer(handler);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as any).port;
afterAll(() => { server.close(); });

const post = (headers: Record<string, string>) => fetch(`http://127.0.0.1:${port}/api/offer`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ template: "humanpass", recipient: "x" }) });
const raw = (line: string) => new Promise<string>((resolve) => {
  const s = net.connect(port, "127.0.0.1", () => s.write(`${line}\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`));
  let out = ""; s.on("data", (c) => (out += c)); s.on("end", () => resolve(out)); s.on("error", () => resolve(out));
});

describe("server guards", () => {
  it("refuses a signing request from another web page (finding 2)", async () => {
    expect((await post({ Origin: "https://evil.example" })).status).toBe(403);
    expect((await post({ "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
  });
  it("refuses a request with a foreign Host header (DNS rebinding)", async () => {
    const r = await raw("GET /api/options HTTP/1.1\r\nHost: evil.example");
    expect(r).toMatch(/^HTTP\/1.1 403/);
  });
  it("refuses a request that a proxy forwarded", async () => {
    expect((await post({ "X-Forwarded-For": "203.0.113.9" })).status).toBe(403);
    const r = await raw("GET /api/options HTTP/1.1\r\nVia: 1.1 proxy");
    expect(r).toMatch(/^HTTP\/1.1 403/);
    expect(r).toContain("forwarded request");
  });
  it("forbids framing the management page", async () => {
    const r = await fetch(`http://127.0.0.1:${port}/`);
    expect(r.headers.get("x-frame-options")).toBe("DENY");
    expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });
  it("on port 80 the loopback Host has no port suffix", () => {
    const fake = (host: string, p: number) => ({ socket: { remoteAddress: "127.0.0.1", localPort: p }, headers: { host } }) as any;
    expect(refuseCaller(fake("127.0.0.1", 80), false)).toBeNull();
    expect(refuseCaller(fake("localhost:80", 80), false)).toBeNull();
    expect(refuseCaller(fake("127.0.0.1", 8790), false)).toBe("foreign Host header");
    expect(refuseCaller(fake("127.0.0.1:8790", 8790), false)).toBeNull();
  });
  it("answers a malformed request target with 400 and keeps running (finding 4)", async () => {
    expect(await raw("GET // HTTP/1.1")).toMatch(/^HTTP\/1.1 400/);
    expect((await fetch(`http://127.0.0.1:${port}/nope`)).status).toBe(404);
  });
  it("refuses a body over the size limit with 413", async () => {
    const r = await fetch(`http://127.0.0.1:${port}/api/ask`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "x".repeat(200_000) }) });
    expect(r.status).toBe(413);
  });
});

describe("public lab switch (LAB_PUBLIC)", () => {
  const caller = (remoteAddress: string, headers: Record<string, string>) => ({ socket: { remoteAddress, localPort: 3100 }, headers }) as any;
  const tailnet = { host: "100.107.73.52:3100" };
  it("off: a caller that is not on the loopback is refused", () => {
    expect(refuseCaller(caller("100.107.73.52", tailnet), true, false, "http://100.107.73.52:3100")).toBe("local only");
  });
  it("on: a caller that is not on the loopback, and a forwarded request, are accepted", () => {
    expect(refuseCaller(caller("100.107.73.52", tailnet), true, true, "http://100.107.73.52:3100")).toBeNull();
    expect(refuseCaller(caller("127.0.0.1", { host: "127.0.0.1:3100", "x-forwarded-for": "203.0.113.9", "x-forwarded-host": "showcase.valu.earth" }), true, true, "https://showcase.valu.earth/qr-code-generator-app")).toBeNull();
  });
  it("on: a browser call from another site is still refused; the public origin's own page is accepted", () => {
    const origin = "https://showcase.valu.earth/qr-code-generator-app";
    expect(refuseCaller(caller("10.0.0.5", { host: "internal:3100", origin: "https://evil.example" }), true, true, origin)).toBe("cross-origin request");
    expect(refuseCaller(caller("10.0.0.5", { host: "internal:3100", "sec-fetch-site": "cross-site" }), true, true, origin)).toBe("cross-site request");
    expect(refuseCaller(caller("10.0.0.5", { host: "internal:3100", origin: "https://showcase.valu.earth", "sec-fetch-site": "same-origin" }), true, true, origin)).toBeNull();
  });
});
