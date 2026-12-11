/**
 * Every "Start from an example" button must give a working request.
 *
 * The test serves the real page and routes, runs the page scripts in jsdom,
 * clicks each example, submits the form and expects a deeplink. Only the
 * daemon RPC client is replaced, with signdata results recorded on VRSCTEST.
 */
const http = require("http");
const { JSDOM, ResourceLoader } = require("jsdom");

// The in-process server cannot load the lab (an ES module) under Jest; its page skips lab files.
class SkipLabFiles extends ResourceLoader {
  fetch(url, options) {
    return new URL(url).pathname.startsWith("/lab/") ? null : super.fetch(url, options);
  }
}

const SIGNER = "i5f5njYtso65186mo5WHMkRme9YG6hrZE2";
const ZADDR = "zs1qrtc883vft6fa7ytafqtmrm67hvh3lwtdt0y0ysakz03fnmysy2g5m9zp2yahydup7vru7nn9qh";

jest.mock("verusid-ts-client", () => {
  const actual = jest.requireActual("verusid-ts-client");
  const fixtures = require("./fixtures/rpc-signdata.json");
  const rpc = {
    signData: async () => ({ result: { signature: fixtures.messagehex.signature } }),
    listCurrencies: async () => ({ result: [] }),
    getAddressBalance: async () => ({ result: { balance: 0, currencybalance: {} } }),
    request: async ({ cmd, getParams }) => {
      const params = getParams ? getParams() : [];
      switch (cmd) {
        case "listidentities":
          return { result: [{ identity: { name: "alice", identityaddress: "i5f5njYtso65186mo5WHMkRme9YG6hrZE2" } }] };
        case "listaddressgroupings":
          return { result: [] };
        case "z_listaddresses":
          return { result: ["zs1qrtc883vft6fa7ytafqtmrm67hvh3lwtdt0y0ysakz03fnmysy2g5m9zp2yahydup7vru7nn9qh"] };
        case "signdata":
          return { result: params[0] && params[0].mmrdata ? fixtures.mmr : fixtures.messagehex };
        default:
          return { error: { message: `Unexpected RPC ${cmd} in test` } };
      }
    }
  };
  class FakeVerusIdInterface {
    constructor() {
      this.interface = rpc;
    }
    async verifyGenericRequest() {
      return true;
    }
  }
  return { ...actual, VerusIdInterface: FakeVerusIdInterface };
});

const { app } = require("../src/server");
const examples = require("../public/examples.js");

const PREFIX = {
  update: "update",
  auth: "auth",
  invoice: "invoice",
  "app-encryption": "app-encryption",
  "data-packet": "data-packet",
  "user-data": "user-data",
  "create-attestation": "ca"
};

let server;
let base;
let dom;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, label, timeoutMs = 10000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = check();
    if (value) return value;
    await wait(20);
  }
  throw new Error(`Timed out: ${label}`);
}

beforeAll(async () => {
  jest.spyOn(console, "log").mockImplementation(() => {});
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}/`;

  const html = await (await fetch(base)).text();
  dom = new JSDOM(html, {
    url: base,
    runScripts: "dangerously",
    resources: new SkipLabFiles(),
    pretendToBeVisual: true,
    beforeParse(window) {
      window.fetch = (input, init) => fetch(new URL(String(input), window.document.baseURI), init);
      window.HTMLElement.prototype.scrollIntoView = () => {};
      window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    }
  });
  await new Promise((resolve) => dom.window.addEventListener("load", resolve));
  const doc = dom.window.document;
  await until(
    () => [...doc.querySelectorAll("#global-signing-id-select option")].some((o) => o.value === SIGNER),
    "signer list"
  );
  doc.getElementById("global-signing-id").value = SIGNER;
}, 30000);

afterAll(async () => {
  if (dom) dom.window.close();
  if (server) await new Promise((resolve) => server.close(resolve));
});

const cases = Object.entries(examples).flatMap(([kind, list]) =>
  list.map((example, index) => [kind, index, example.name])
);

// Open a kind and apply an example through the visible controls.
async function openExample(doc, kind, index) {
  if (doc.getElementById("step1-body").hidden) doc.querySelector('#step1-sum [data-goto="kind"]').click();
  expect(doc.getElementById("step1-body").hidden).toBe(false);
  doc.querySelector(`.kind[data-kind="${kind}"]`).click();
  expect(doc.getElementById("step2-body").hidden).toBe(false);
  const row = doc.querySelector(`[data-examples="${kind}"]`);
  const buttons = row.querySelectorAll(".ex");
  expect(buttons.length).toBe(examples[kind].length);
  buttons[index].click();
  await wait(0);
  await until(() => !row.hasAttribute("aria-busy"), "example applied");
  await wait(50);
}

test.each(cases)("%s example %i (%s) gives a deeplink", async (kind, index) => {
  const doc = dom.window.document;
  const p = PREFIX[kind];
  await openExample(doc, kind, index);

  if (kind === "create-attestation") {
    await until(() => doc.getElementById("ca-z-address").value, "z-address list");
    doc.getElementById("ca-create-attestation-btn").click();
    await until(() => doc.getElementById("ca-download-url").value, "attestation download URL");
    doc.getElementById("ca-datahash").value = "";
    doc.getElementById("ca-fetch-hash-btn").click();
    await until(() => doc.getElementById("ca-datahash").value, "data hash");
  }

  const result = doc.getElementById(`${p}-result`);
  const error = doc.getElementById(`${p}-error`);
  result.hidden = true;
  error.hidden = true;
  doc.querySelector(`[data-kind-panel="${kind}"] form`).requestSubmit();
  await until(() => !result.hidden || !error.hidden, `${kind} result`);

  expect(error.hidden ? "" : error.textContent).toBe("");
  expect(doc.getElementById(`${p}-deeplink`).value).toMatch(/^verus:\/\/1\//);
  // The QR step is open and shows this kind's result.
  expect(doc.getElementById("step3-body").hidden).toBe(false);
  expect(doc.querySelector(`[data-kind-result="${kind}"]`).hidden).toBe(false);
}, 30000);

test("user data request carries the encrypt-to z-address", async () => {
  const { primitives } = require("verusid-ts-client");
  const doc = dom.window.document;
  await openExample(doc, "user-data", 0);
  expect(doc.getElementById("user-data-zaddress").value).toBe(ZADDR);
  const result = doc.getElementById("user-data-result");
  result.hidden = true;
  doc.getElementById("user-data-form").requestSubmit();
  await until(() => !result.hidden, "user data result");

  const request = primitives.GenericRequest.fromWalletDeeplinkUri(doc.getElementById("user-data-deeplink").value);
  expect(request.hasEncryptResponseToAddress()).toBe(true);
  expect(request.encryptResponseToAddress.toAddressString()).toBe(ZADDR);
}, 30000);

// ── Credential lab ───────────────────────────────────────────────────
// The lab is an ES module, which Jest cannot load. So these cases start the real
// server (src/server.ts with tsx) as a child process. Its lab talks to a fake
// VRSCTEST daemon here, which answers with the recorded signdata results.
// The requests API (/api/*) still goes to the in-process server above.
test("basePath only sets a base on this origin", async () => {
  const baseHref = async (value) => {
    const response = await fetch(new URL(`?basePath=${encodeURIComponent(value)}`, base));
    expect(response.headers.get("content-security-policy")).toBe("base-uri 'self'");
    return /<base href="([^"]*)"/.exec(await response.text())[1];
  };
  expect(await baseHref("monkins/qr")).toBe("/monkins/qr/");
  expect(await baseHref("/qr/")).toBe("/qr/");
  expect(await baseHref("\\evil.example")).toBe("/");
  expect(await baseHref("//evil.example")).toBe("/evil.example/");
  expect(await baseHref("a/../b")).toBe("/");
  expect(await baseHref("https://evil.example")).toBe("/");
});

describe("credential lab", () => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const { spawn } = require("child_process");
  const fixtures = require("./fixtures/rpc-signdata.json");
  const labExamples = require("../public/lab-examples.js");
  const RECIPIENT = "iQjVunnXvHswZhmNnqT4ucbRmvDkr5hBAg";

  let daemon;
  let child;
  let labBase;
  let labDom;
  let tmp;

  const freePort = () => new Promise((resolve) => {
    const s = http.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });

  const identity = (address, name) => ({
    identity: { identityaddress: address, name }, fullyqualifiedname: `${name}.VRSCTEST@`, cansignfor: true, status: "active"
  });

  function fakeDaemon(req, res) {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const { method, params = [] } = JSON.parse(body);
      const results = {
        getinfo: () => ({ chainid: "iJhCezBExJHvtyH3fGhNnt2NhU4Ztkf2yq" }),
        listidentities: () => [identity(SIGNER, "alice")],
        getidentity: () => identity(/^i[1-9A-HJ-NP-Za-km-z]{33}$/.test(params[0]) ? params[0] : SIGNER, "test"),
        z_listaddresses: () => [ZADDR],
        signdata: () => (params[0] && params[0].createmmr ? fixtures.mmr : { signature: fixtures.messagehex.signature })
      };
      const result = results[method] ? results[method]() : undefined;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result === undefined ? { result: null, error: { message: `unexpected ${method}` } } : { result, error: null }));
    });
  }

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "qr-lab-test-"));
    daemon = http.createServer(fakeDaemon);
    await new Promise((resolve) => daemon.listen(0, "127.0.0.1", resolve));
    const conf = path.join(tmp, "vrsctest.conf");
    fs.writeFileSync(conf, `rpcuser=test\nrpcpassword=test\nrpcport=${daemon.address().port}\n`);
    const port = await freePort();
    labBase = `http://127.0.0.1:${port}/`;
    const tsx = path.resolve(__dirname, "..", "node_modules", ".bin", "tsx");
    const env = { ...process.env, UI_PORT: String(port), VRSCTEST_CONF: conf, CREDENTIAL_LAB_OUT_DIR: path.join(tmp, "out"), UI_HOST: "127.0.0.1" };
    delete env.PUBLIC_ORIGIN;
    delete env.PORT;
    child = spawn(tsx, ["src/server.ts"], { cwd: path.resolve(__dirname, ".."), env, stdio: ["ignore", "pipe", "pipe"] });
    let log = "";
    child.stdout.on("data", (c) => { log += c; });
    child.stderr.on("data", (c) => { log += c; });
    await until(() => /running at/.test(log), `server start: ${log}`, 20000);

    const html = await (await fetch(labBase)).text();
    labDom = new JSDOM(html, {
      url: `${labBase}#lab`,
      runScripts: "dangerously",
      resources: "usable",
      pretendToBeVisual: true,
      beforeParse(window) {
        // Lab routes go to the child server; the requests API to the in-process one (mocked RPC).
        window.fetch = (input, init) => {
          const url = new URL(String(input), window.document.baseURI);
          const target = url.pathname.startsWith("/api/") ? new URL(url.pathname + url.search, base) : url;
          return fetch(target, init);
        };
        window.HTMLElement.prototype.scrollIntoView = () => {};
        window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
      }
    });
    await new Promise((resolve) => labDom.window.addEventListener("load", resolve));
    const doc = labDom.window.document;
    // The kind buttons work once the lab has its options and recent requests.
    await until(() => doc.querySelector("[data-lab-kind]") && !doc.querySelector("[data-lab-kind]").disabled, "lab options", 20000);
  }, 40000);

  afterAll(async () => {
    if (labDom) labDom.window.close();
    if (child) child.kill();
    if (daemon) await new Promise((resolve) => daemon.close(resolve));
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  const labCases = Object.entries(labExamples).flatMap(([kind, list]) =>
    list.map((example, index) => [kind, index, example.name])
  );

  // What each example must make: the ID starts with template, case (or request type and data), and
  // share requests name their response mode.
  const labExpected = {
    "UK driving licence": { id: "uk-driving-licence-none-" },
    "Proof of personhood": { id: "proof-of-personhood-none-" },
    "Expired UK passport": { id: "uk-passport-expired-" },
    "Wrong recipient": { id: "nl-passport-wrong-recipient-" },
    HumanPass: { id: "humanpass-none-" },
    "Gym pass": { id: "gym-pass-none-" },
    "Pass without logo image": { id: "student-pass-no-logo-image-" },
    "Name from a proof of personhood signed by verification@": {
      id: "proof-of-personhood-attestation-partial-",
      extra: "Today's wallet refuses. The wallet with partial sharing accepts.",
      step2: "Proof of personhood: 3 fields"
    },
    "Whole HumanPass": { id: "humanpass-credential-full-", extra: "Response by POST" },
    "UK passport, by redirect": { id: "uk-passport-credential-full-", extra: "Response by redirect" },
    "Whole driving licence as Attestation": { id: "uk-driving-licence-attestation-full-", extra: "Today's wallet refuses" }
  };

  test.each(labCases)("lab %s example %i (%s) gives a deeplink", async (kind, index, name) => {
    const doc = labDom.window.document;
    expect(doc.getElementById("view-lab").hidden).toBe(false);
    if (doc.getElementById("lab-step1-body").hidden) doc.querySelector('#lab-step1-sum [data-lab-goto="kind"]').click();
    doc.querySelector(`[data-lab-kind="${kind}"]`).click();
    const buttons = doc.querySelectorAll("#lab-examples .ex");
    expect(buttons.length).toBe(labExamples[kind].length);
    buttons[index].click();
    if (kind !== "ask") doc.getElementById("lab-recipient").value = RECIPIENT;

    const result = doc.getElementById("lab-result");
    const errorBox = doc.getElementById("lab-err-box");
    doc.getElementById(kind === "ask" ? "lab-ask-form" : "lab-offer-form").requestSubmit();
    await until(() => (!result.hidden && doc.getElementById("lab-deeplink").value) || !errorBox.hidden, `lab ${kind} result`, 20000);

    expect(errorBox.hidden ? "" : doc.getElementById("lab-error").textContent).toBe("");
    expect(doc.getElementById("lab-deeplink").value).toMatch(/^verus:\/\/1\//);
    expect(doc.getElementById("lab-step3-body").hidden).toBe(false);
    const expected = labExpected[name];
    expect(expected).toBeDefined();
    expect(doc.getElementById("lab-meta").textContent.startsWith(expected.id)).toBe(true);
    if (expected.extra) expect(doc.getElementById("lab-extra").textContent).toContain(expected.extra);
    if (expected.step2) expect(doc.getElementById("lab-step2-sum-text").textContent).toBe(expected.step2);
    doc.getElementById("lab-deeplink").value = "";
  }, 30000);

  test("a daemon that does not answer shows that, and Try again recovers", async () => {
    const { port } = daemon.address();
    await new Promise((resolve) => daemon.close(resolve));
    const html = await (await fetch(labBase)).text();
    const dom = new JSDOM(html, {
      url: `${labBase}#lab`, runScripts: "dangerously", resources: "usable", pretendToBeVisual: true,
      beforeParse(window) {
        // As above: the requests API goes to the in-process server (mocked RPC), not to the real daemon.
        window.fetch = (input, init) => {
          const url = new URL(String(input), window.document.baseURI);
          return fetch(url.pathname.startsWith("/api/") ? new URL(url.pathname + url.search, base) : url, init);
        };
        window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
      }
    });
    try {
      await new Promise((resolve) => dom.window.addEventListener("load", resolve));
      const doc = dom.window.document;
      await until(() => !doc.getElementById("lab-unavailable").hidden, "daemon message", 20000);
      expect(doc.getElementById("lab-unavailable-title").textContent).toBe("The Verus daemon does not answer");
      expect(doc.getElementById("lab-unavailable-actions").hidden).toBe(false);
      daemon = http.createServer(fakeDaemon);
      await new Promise((resolve) => daemon.listen(port, "127.0.0.1", resolve));
      doc.getElementById("lab-reload").click();
      await until(() => doc.getElementById("lab-unavailable").hidden && !doc.querySelector("[data-lab-kind]").disabled, "lab after Try again", 20000);
    } finally {
      dom.window.close();
    }
  }, 40000);

  // fetch() removes dot segments, so this sends the request line as written.
  const rawStatus = (line) => new Promise((resolve) => {
    const { port } = new URL(labBase);
    const socket = require("net").connect(Number(port), "127.0.0.1", () => socket.write(`${line}\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`));
    let out = "";
    socket.on("data", (c) => { out += c; });
    socket.on("end", () => resolve(Number(out.split(" ")[1])));
    socket.on("error", () => resolve(0));
  });

  test("the lab keeps its guards on the shared server", async () => {
    const offer = (headers) => fetch(new URL("lab/api/offer", labBase), {
      method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ template: "humanpass", recipient: RECIPIENT })
    });
    expect((await offer({ Origin: "https://evil.example" })).status).toBe(403);
    expect((await offer({ "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    // The lab's own management page is not served; the phone routes are open.
    expect((await fetch(new URL("lab/", labBase))).status).toBe(404);
    // A dot segment must not reach the lab's own page either.
    expect(await rawStatus("GET /lab/api/../ HTTP/1.1")).toBe(404);
    const hosted = fs.readdirSync(path.join(tmp, "out")).find((d) => fs.existsSync(path.join(tmp, "out", d, "data.hex")));
    expect((await fetch(new URL(`data/${hosted}`, labBase))).status).toBe(200);
  });
});
