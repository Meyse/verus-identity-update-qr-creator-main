/**
 * The hosted lab: LAB_PUBLIC=1 behind a proxy with a path prefix (BASE_PATH), as on
 * https://showcase.valu.earth/qr-code-generator-app. Runs the real server (src/server.ts) against a fake
 * VRSCTEST daemon. Without the switch, the lab keeps refusing forwarded callers.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");
const fixtures = require("./fixtures/rpc-signdata.json");

const PREFIX = "/qr-code-generator-app";
const SIGNER = "iLDXrgGXHxQRaQ9x7AAWKortf7T98YZ1Tn";
const ZADDR = "zs1qrtc883vft6fa7ytafqtmrm67hvh3lwtdt0y0ysakz03fnmysy2g5m9zp2yahydup7vru7nn9qh";
const VRSCTEST = "iJhCezBExJHvtyH3fGhNnt2NhU4Ztkf2yq";

const freePort = () => new Promise((resolve) => {
  const s = http.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const identity = (address, name) => ({ identity: { identityaddress: address, name }, fullyqualifiedname: `${name}.VRSCTEST@`, cansignfor: true, status: "active" });

function fakeDaemon(chainid) {
  return http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const { method, params = [] } = JSON.parse(body);
      const results = {
        getinfo: () => ({ chainid }),
        listidentities: () => [identity(SIGNER, "verification")],
        getidentity: () => identity(/^i[1-9A-HJ-NP-Za-km-z]{33}$/.test(params[0]) ? params[0] : SIGNER, "test"),
        z_listaddresses: () => [ZADDR],
        signdata: () => (params[0] && params[0].createmmr ? fixtures.mmr : { signature: fixtures.messagehex.signature })
      };
      const result = results[method] ? results[method]() : undefined;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result === undefined ? { result: null, error: { message: `unexpected ${method}` } } : { result, error: null }));
    });
  });
}

/** Starts the server with `env`; resolves with its port and log once it listens, or once it exits. */
async function start(env, chainid = VRSCTEST) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "qr-lab-public-"));
  const daemon = fakeDaemon(chainid);
  await new Promise((resolve) => daemon.listen(0, "127.0.0.1", resolve));
  const conf = path.join(tmp, "vrsctest.conf");
  fs.writeFileSync(conf, `rpcuser=test\nrpcpassword=test\nrpcport=${daemon.address().port}\n`);
  const port = await freePort();
  const full = { ...process.env, UI_PORT: String(port), UI_HOST: "127.0.0.1", VRSCTEST_CONF: conf, CREDENTIAL_LAB_OUT_DIR: path.join(tmp, "out"), ...env(port) };
  delete full.PORT;
  for (const k of Object.keys(full)) if (full[k] === undefined) delete full[k];
  const child = spawn(path.resolve(__dirname, "..", "node_modules", ".bin", "tsx"), ["src/server.ts"], { cwd: path.resolve(__dirname, ".."), env: full, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", (c) => { log += c; });
  child.stderr.on("data", (c) => { log += c; });
  const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)));
  const started = await Promise.race([
    (async () => { while (!/running at/.test(log)) await new Promise((r) => setTimeout(r, 50)); return true; })(),
    exited.then(() => false),
    new Promise((r) => setTimeout(() => r(false), 20000))
  ]);
  const stop = async () => { child.kill(); await new Promise((r) => daemon.close(r)); fs.rmSync(tmp, { recursive: true, force: true }); };
  return { port, started, exited, log: () => log, stop };
}

const forwarded = { "X-Forwarded-For": "203.0.113.9", "X-Forwarded-Host": "showcase.valu.earth", "X-Forwarded-Proto": "https" };

describe("hosted lab (LAB_PUBLIC=1, BASE_PATH, PUBLIC_ORIGIN with the prefix)", () => {
  let s;
  let origin;
  beforeAll(async () => {
    s = await start((port) => ({ LAB_PUBLIC: "1", BASE_PATH: PREFIX, PUBLIC_ORIGIN: `http://127.0.0.1:${port}${PREFIX}` }));
    expect(s.started).toBe(true);
    origin = `http://127.0.0.1:${s.port}`;
  }, 30000);
  afterAll(() => s && s.stop());

  it("serves the page under the prefix, with the prefix as its base", async () => {
    const html = await (await fetch(`${origin}${PREFIX}/`)).text();
    expect(html).toContain(`<base href="${PREFIX}/" />`);
    expect(html).toContain('data-lab-public="true"');
  });

  it("answers a forwarded caller, with or without the prefix still in the path", async () => {
    for (const p of [`${PREFIX}/lab/api/options`, "/lab/api/options"]) {
      const r = await fetch(`${origin}${p}`, { headers: forwarded });
      expect(r.status).toBe(200);
      expect((await r.json()).publicOrigin).toBe(`${origin}${PREFIX}`);
    }
  });

  it("makes a credential and a partial request whose QR addresses carry the prefix", async () => {
    const post = (p, body) => fetch(`${origin}${PREFIX}/lab/api/${p}`, { method: "POST", headers: { ...forwarded, Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const offer = await (await post("offer", { template: "proof-of-personhood", recipient: SIGNER, issuer: SIGNER })).json();
    expect(offer.dataUrl).toBe(`${origin}${PREFIX}/data/${offer.id}`);
    const hosted = await fetch(`${origin}${PREFIX}/data/${offer.id}`);
    expect(hosted.status).toBe(200);
    const ask = await (await post("ask", { credential: "proof-of-personhood", title: "Proof of personhood", issuer: SIGNER, fields: ["ATTESTATION_NAME", "IDENTITY_FIRSTNAME"], signer: SIGNER, response: "post" })).json();
    expect(ask.responseUrl).toBe(`${origin}${PREFIX}/response/${ask.id}`);
    expect((await fetch(`${origin}${PREFIX}/lab/out/${ask.id}/qr.png`, { headers: forwarded })).status).toBe(200);
  }, 30000);

  it("refuses a signing call from another site", async () => {
    const r = await fetch(`${origin}${PREFIX}/lab/api/ask`, { method: "POST", headers: { ...forwarded, Origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}" });
    expect(r.status).toBe(403);
  });

  it("refuses a body over the size limit", async () => {
    const r = await fetch(`${origin}${PREFIX}/lab/api/ask`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify({ title: "x".repeat(200000) }) });
    expect(r.status).toBe(413);
  });
});

describe("lab without the switch", () => {
  it("refuses a forwarded caller (403), and the page is not marked public", async () => {
    const s = await start(() => ({ LAB_PUBLIC: undefined, BASE_PATH: PREFIX, PUBLIC_ORIGIN: undefined }));
    try {
      expect(s.started).toBe(true);
      const r = await fetch(`http://127.0.0.1:${s.port}/lab/api/options`, { headers: forwarded });
      expect(r.status).toBe(403);
      expect((await r.json()).error).toBe("forwarded request");
      expect(await (await fetch(`http://127.0.0.1:${s.port}/`)).text()).not.toContain('data-lab-public="true"');
    } finally { await s.stop(); }
  }, 30000);
});

describe("public lab start guard", () => {
  it("refuses to start when the daemon is not VRSCTEST", async () => {
    const s = await start((port) => ({ LAB_PUBLIC: "1", PUBLIC_ORIGIN: `http://127.0.0.1:${port}` }), "i5w5MuNik5NtLcYmNzcvaoixooEebB6MGV");
    try {
      expect(s.started).toBe(false);
      expect(await s.exited).not.toBe(0);
      expect(s.log()).toMatch(/not VRSCTEST/);
    } finally { await s.stop(); }
  }, 30000);

  it("refuses to start without PUBLIC_ORIGIN", async () => {
    const s = await start(() => ({ LAB_PUBLIC: "1", PUBLIC_ORIGIN: undefined }));
    try {
      expect(s.started).toBe(false);
      expect(s.log()).toMatch(/PUBLIC_ORIGIN/);
    } finally { await s.stop(); }
  }, 30000);
});
