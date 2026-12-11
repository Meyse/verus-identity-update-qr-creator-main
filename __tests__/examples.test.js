/**
 * Every "Start from an example" button must give a working request.
 *
 * The test serves the real page and routes, runs the page scripts in jsdom,
 * clicks each example, submits the form and expects a deeplink. Only the
 * daemon RPC client is replaced, with signdata results recorded on VRSCTEST.
 */
const http = require("http");
const { JSDOM } = require("jsdom");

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
    resources: "usable",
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
