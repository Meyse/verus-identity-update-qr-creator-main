// Credential lab view: the same three steps as the requests (what to make, details, QR code).
// It talks to the lab's own API under lab/api/ on this server. The lab answers only callers on
// this computer, so the view explains that when the page is opened from elsewhere.
(() => {
  const $ = (id) => document.getElementById(id);
  const view = $("view-lab");
  if (!view) return;

  const el = (tag, props = {}, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids.filter((k) => k !== null && k !== undefined && k !== ""));
    return node;
  };
  const storage = {
    get(key) { try { return window.localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { window.localStorage.setItem(key, value); } catch { /* not available */ } }
  };
  const fire = (node) => {
    node.dispatchEvent(new Event("input", { bubbles: true }));
    node.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const KIND_NAMES = { credential: "Credential", pass: "Pass", ask: "Share request" };
  const kindButtons = Array.from(view.querySelectorAll("[data-lab-kind]"));
  const offerForm = $("lab-offer-form");
  const askForm = $("lab-ask-form");
  const examples = window.QR_LAB_EXAMPLES || {};

  let options = null;
  let loading = null;
  let kind = null;
  let state = "kind"; // kind | form | result | error
  let current = null; // the manifest on show
  let retry = null; // repeats the last make action
  let watching = 0; // the current poll; a new poll or leaving the view ends the old one
  let busy = false; // a sign call is running: no second one until it ends
  let askCount = 0; // recent share requests in the list

  // ── Server calls ────────────────────────────────────────────────────

  const readJson = async (response) => {
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(body.error || `HTTP ${response.status}`), { status: response.status });
    return body;
  };
  const get = (path) => fetch(`lab/${path}`, { cache: "no-store" }).then(readJson);
  const post = (path, body) => fetch(`lab/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  }).then(readJson);

  // ── Render ──────────────────────────────────────────────────────────

  const summary = () => {
    if (kind === "ask") return askLabel();
    return $("lab-template").selectedOptions[0]?.textContent || "";
  };

  const render = () => {
    const picked = kind !== null;
    $("lab-step1").classList.toggle("done", state !== "kind");
    $("lab-step1-body").hidden = state !== "kind";
    $("lab-step1-sum").hidden = state === "kind";
    $("lab-step1-sum-text").textContent = picked ? KIND_NAMES[kind] : "";
    kindButtons.forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.labKind === kind));
      b.disabled = options === null;
    });

    const showResult = state === "result" || state === "error";
    $("lab-step2").classList.toggle("locked", state === "kind");
    $("lab-step2").classList.toggle("done", showResult);
    $("lab-step2-body").hidden = state !== "form";
    $("lab-step2-sum").hidden = !showResult;
    $("lab-step2-sum-text").textContent = picked ? summary() : "";
    offerForm.hidden = kind === "ask" || !picked;
    askForm.hidden = kind !== "ask";

    $("lab-step3").classList.toggle("locked", !showResult);
    $("lab-step3-hint").hidden = showResult;
    $("lab-step3-body").hidden = !showResult;
    $("lab-err-box").hidden = state !== "error";
    $("lab-err-actions").hidden = state !== "error";
    $("lab-result").hidden = state !== "result";
    $("lab-asks").hidden = !(kind === "ask" && askCount > 0 && $("lab-unavailable").hidden);
  };

  const setState = (next, focusTarget) => {
    state = next;
    if (next !== "result") watching += 1;
    render();
    if (focusTarget) focusTarget.focus();
  };

  const unavailable = (text, title = "The credential lab is not available here", canRetry = false) => {
    $("lab-unavailable-title").textContent = title;
    $("lab-unavailable-text").textContent = text;
    $("lab-unavailable-actions").hidden = !canRetry;
    $("lab-unavailable").hidden = false;
    ["lab-step1", "lab-step2", "lab-step3", "lab-asks"].forEach((id) => { $(id).hidden = true; });
  };
  const available = () => {
    $("lab-unavailable").hidden = true;
    ["lab-step1", "lab-step2", "lab-step3"].forEach((id) => { $(id).hidden = false; });
  };

  // ── Details ─────────────────────────────────────────────────────────

  const today = () => new Date().toISOString().slice(0, 10);
  const addYears = (n) => {
    const d = new Date();
    d.setFullYear(d.getFullYear() + n);
    d.setDate(d.getDate() - 1);
    return d.toISOString().slice(0, 10);
  };

  const fillIdentities = (select, selected) => {
    select.replaceChildren(...options.identities.map((i) => el("option", {
      value: i.address, textContent: `${i.name}@ (${i.address})`, selected: i.address === selected
    })));
  };

  const renderTemplate = () => {
    const t = options.templates.find((x) => x.id === $("lab-template").value);
    if (!t) return;
    fillIdentities($("lab-issuer"), t.defaultIssuer.address);
    $("lab-issue").value = today();
    $("lab-expiry").value = addYears(t.validYears);
    $("lab-fields").replaceChildren(...t.fields.map((f) => el("div", { className: "field" },
      el("label", { htmlFor: `lab-f-${f.ref}`, textContent: f.label }),
      el("input", { id: `lab-f-${f.ref}`, className: "input", value: f.value }),
      el("span", { className: "key", textContent: f.key }))));
    $("lab-fields").querySelectorAll("input").forEach((input, index) => { input.dataset.ref = t.fields[index].ref; });
    $("lab-make-offer").textContent = t.kind === "pass" ? "Make pass" : "Make credential";
  };

  // ── Share request details ───────────────────────────────────────────

  const askTemplate = () => options.templates.find((x) => x.id === $("lab-ask-credential").value);
  const askShare = () => view.querySelector('input[name="lab-ask-share"]:checked')?.value || "whole";
  const askFields = () => Array.from($("lab-ask-fields").querySelectorAll("input:checked")).map((input) => input.value);
  const askLabel = () => {
    const t = askTemplate();
    if (!t) return "";
    const title = $("lab-ask-title").value.trim() || t.title;
    const n = askFields().length;
    return askShare() === "fields" ? `${title}: ${n} field${n === 1 ? "" : "s"}` : `${title}: whole credential`;
  };

  const renderShare = () => { $("lab-ask-fields-set").hidden = askShare() !== "fields"; };

  // A template sets the title, the issuers to pick from and the fields (its signed leaves).
  const renderAskCredential = () => {
    const t = askTemplate();
    if (!t) return;
    $("lab-ask-title").value = t.title;
    const issuers = [...options.identities];
    if (!issuers.some((i) => i.address === t.defaultIssuer.address)) issuers.push({ address: t.defaultIssuer.address, name: t.defaultIssuer.name.replace(/@$/, "") });
    $("lab-ask-issuer").replaceChildren(el("option", { value: "", textContent: "Any issuer" }),
      ...issuers.map((i) => el("option", { value: i.address, textContent: `${i.name}@ (${i.address})` })));
    $("lab-ask-fields").replaceChildren(...t.leaves.map((leaf) => {
      const input = el("input", { type: "checkbox", value: leaf.key });
      input.dataset.ref = leaf.ref;
      // Break long key names only after a dot or "::".
      const name = el("span", { className: "key" });
      leaf.name.split(/(?<=\.|::)/).forEach((part, i) => { if (i) name.append(el("wbr")); name.append(part); });
      return el("label", { className: "check" }, input, el("span", {}, leaf.label, name));
    }));
    renderShare();
  };

  const renderAsk = () => {
    fillIdentities($("lab-signer"), options.asks[0]?.defaultSigner);
    renderAskCredential();
  };

  const fillTemplates = () => {
    const list = options.templates.filter((t) => t.kind === kind);
    $("lab-template").replaceChildren(...list.map((t) => el("option", { value: t.id, textContent: t.title })));
    renderTemplate();
  };

  const resetCase = () => {
    const first = view.querySelector('input[name="lab-case"]');
    if (first) first.checked = true;
  };

  // ── Examples ────────────────────────────────────────────────────────

  const applyExample = (example) => {
    if (kind === "ask") {
      askForm.reset();
      renderAsk();
      renderShare();
    } else {
      $("lab-template").selectedIndex = 0;
      renderTemplate();
      resetCase();
    }
    Object.entries(example.set || {}).forEach(([key, value]) => {
      if (key.startsWith("radio:")) {
        const radio = view.querySelector(`input[name="${key.slice(6)}"][value="${value}"]`);
        if (radio) { radio.checked = true; fire(radio); }
        if (value !== "none") openMore(radio);
        return;
      }
      const field = $(key);
      if (!field) return;
      field.value = value;
      fire(field);
      openMore(field);
    });
    // fields: key names (IDENTITY_FIRSTNAME, …) to tick for "Selected fields".
    (example.fields || []).forEach((ref) => {
      const box = $("lab-ask-fields").querySelector(`input[data-ref="${ref}"]`);
      if (box) box.checked = true;
    });
  };

  const openMore = (node) => {
    const more = node?.closest(".more");
    if (!more || !more.hidden) return;
    document.querySelector(`.reveal[aria-controls="${more.id}"]`)?.click();
  };

  const buildExamples = () => {
    const row = $("lab-examples");
    const list = examples[kind] || [];
    row.replaceChildren();
    row.hidden = list.length === 0;
    if (list.length === 0) return;
    row.append(el("span", { className: "lbl", textContent: "Start from an example" }));
    list.forEach((example) => {
      const button = el("button", { type: "button", className: "ex", textContent: example.name });
      button.setAttribute("aria-pressed", "false");
      button.addEventListener("click", () => {
        applyExample(example);
        row.querySelectorAll(".ex").forEach((b) => b.setAttribute("aria-pressed", String(b === button)));
      });
      row.append(button);
    });
  };

  // ── Steps ───────────────────────────────────────────────────────────

  const pickKind = (id) => {
    kind = id;
    storage.set("qr-creator.lab-kind", id);
    if (id !== "ask") fillTemplates();
    buildExamples();
    setState("form");
    const first = view.querySelector("#lab-examples .ex") || (id === "ask" ? $("lab-ask-credential") : $("lab-template"));
    first?.focus();
  };

  kindButtons.forEach((b) => b.addEventListener("click", () => pickKind(b.dataset.labKind)));

  $("lab-reload").addEventListener("click", () => {
    $("lab-reload").disabled = true;
    loading ??= load();
    loading.finally(() => { $("lab-reload").disabled = false; });
  });

  view.addEventListener("click", (event) => {
    const target = event.target.closest("[data-lab-goto]");
    if (!target) return;
    if (target.dataset.labGoto === "kind") setState("kind", kindButtons.find((b) => b.dataset.labKind === kind) || kindButtons[0]);
    if (target.dataset.labGoto === "form") setState("form", (kind === "ask" ? askForm : offerForm).querySelector("[type=submit]"));
  });

  const setBusy = (value) => {
    busy = value;
    ["lab-make-offer", "lab-make-ask", "lab-retry", "lab-again"].forEach((id) => { $(id).disabled = value; });
  };

  const showError = (message, again) => {
    $("lab-error").textContent = message;
    retry = again;
    setState("error", $("lab-retry"));
  };
  $("lab-retry").addEventListener("click", () => { if (retry) retry(); });

  // ── Result ──────────────────────────────────────────────────────────

  const showResult = (m, extra) => {
    current = m;
    $("lab-qr-image").src = `lab/out/${m.id}/qr.png?${Date.now()}`;
    $("lab-deeplink").value = m.deeplink;
    $("lab-meta").textContent = `${m.id} · ${m.deeplinkChars} characters`;
    $("lab-extra").textContent = extra;
    $("lab-check-status").textContent = "";
    $("lab-check-status").className = "status";
    $("lab-check-notes").replaceChildren();
    $("lab-again").hidden = m.type !== "offer";
    $("lab-response-panel").hidden = true;
    setState("result", $("lab-copy"));
  };

  $("lab-copy").addEventListener("click", () => {
    const label = $("lab-copy").querySelector("span");
    const show = (text) => { label.textContent = text; setTimeout(() => { label.textContent = "Copy deeplink"; }, 2000); };
    if (!navigator.clipboard) { $("lab-deeplink").select(); show("Select and copy"); return; }
    navigator.clipboard.writeText($("lab-deeplink").value).then(() => show("Copied"), () => { $("lab-deeplink").select(); show("Copy failed"); });
  });

  $("lab-check").addEventListener("click", async () => {
    if (!current) return;
    const id = current.id;
    const status = $("lab-check-status");
    $("lab-check").disabled = true;
    status.className = "status";
    status.textContent = "Checking…";
    try {
      const r = await post("api/check", { id });
      if (current?.id !== id) return; // another result is on show now
      status.className = `status ${r.asExpected ? "ok" : "bad"}`;
      status.textContent = `${r.pass ? "Pass" : `Fail: ${r.reasons.join(", ")}`} (expected ${r.expected.pass ? "pass" : `fail: ${r.expected.reason}`})`;
      $("lab-check-notes").replaceChildren(...r.notes.map((n) => el("li", { textContent: n })));
    } catch (error) {
      if (current?.id !== id) return;
      status.className = "status bad";
      status.textContent = error.message;
    } finally {
      $("lab-check").disabled = false;
    }
  });

  // Full-screen QR
  let focusReturn = null;
  const openFocus = () => {
    if (!current) return;
    focusReturn = document.activeElement;
    $("lab-focus-img").src = `lab/out/${current.id}/qr.png`;
    $("lab-focus-title").textContent = `${current.id} · ${current.deeplinkChars} characters`;
    $("lab-focus").hidden = false;
    $("lab-focus-close").focus();
  };
  const closeFocus = () => {
    if ($("lab-focus").hidden) return;
    $("lab-focus").hidden = true;
    focusReturn?.focus();
  };
  $("lab-qr-open").addEventListener("click", openFocus);
  $("lab-full").addEventListener("click", openFocus);
  $("lab-focus-close").addEventListener("click", closeFocus);
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") closeFocus(); });

  // ── Credentials and passes ─────────────────────────────────────────

  const offerBody = () => {
    const values = {};
    $("lab-fields").querySelectorAll("input").forEach((input) => { values[input.dataset.ref] = input.value; });
    return {
      template: $("lab-template").value,
      issuer: $("lab-issuer").value,
      recipient: $("lab-recipient").value.trim(),
      issueDate: $("lab-issue").value,
      expiryDate: $("lab-expiry").value,
      values,
      badCase: view.querySelector('input[name="lab-case"]:checked')?.value || "none"
    };
  };

  const makeOffer = async (body) => {
    if (busy) return;
    const status = $("lab-offer-status");
    status.textContent = "Signing with the daemon…";
    setBusy(true);
    try {
      const m = await post("api/offer", body);
      status.textContent = "";
      lastOfferBody = body;
      showResult(m, `For ${m.recipient}. Hosted data: ${m.dataUrl}`);
    } catch (error) {
      status.textContent = "";
      showError(error.message, () => makeOffer(body));
    } finally {
      setBusy(false);
    }
  };
  let lastOfferBody = null;

  offerForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const body = offerBody();
    if (!body.recipient) {
      $("lab-offer-status").textContent = "Enter the recipient.";
      $("lab-recipient").focus();
      return;
    }
    makeOffer(body);
  });

  $("lab-recipient").addEventListener("input", () => storage.set("qr-creator.lab-recipient", $("lab-recipient").value.trim()));

  $("lab-again").addEventListener("click", () => {
    if (!lastOfferBody) return;
    makeOffer({ ...lastOfferBody, recipient: $("lab-recipient").value.trim() });
  });

  // ── Share requests ──────────────────────────────────────────────────

  const ASK_STATES = { waiting: "Waiting", checking: "Checking", received: "Received" };

  const loadAsks = async () => {
    const list = await get("api/asks").catch(() => []);
    askCount = Array.isArray(list) ? list.length : 0;
    render();
    if (askCount === 0) return;
    $("lab-ask-list").replaceChildren(...list.map((m) => {
      const title = m.label ?? options.asks.find((a) => a.id === m.template)?.title ?? m.template;
      const time = new Date(m.createdAt * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const button = el("button", { type: "button" },
        el("span", { textContent: `${title} · ${time}` }),
        el("span", { className: "st", textContent: m.responseState ? ASK_STATES[m.responseState] : "No response address" }));
      button.dataset.id = m.id;
      button.setAttribute("aria-current", String(current?.id === m.id));
      button.addEventListener("click", () => openAsk(m));
      return button;
    }));
  };

  const watchResponse = async (m) => {
    watching += 1;
    const me = watching;
    const panel = $("lab-response-body");
    for (;;) {
      const s = await get(`api/response/${m.id}`).catch(() => null);
      if (watching !== me) return;
      if (s && typeof window.renderResponse === "function") panel.replaceChildren(window.renderResponse(s));
      if (s && s.state === "received") { loadAsks(); return; }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  };

  const openAsk = (m) => {
    if (kind !== "ask") { kind = "ask"; buildExamples(); }
    // Edit then shows the settings this request was made with. Requests made before partial sharing name a preset only.
    const credential = m.credential ?? options.asks.find((a) => a.id === m.template)?.matches;
    const restore = (id, value) => {
      if (value !== undefined && $(id).querySelector(`option[value="${value}"]`)) $(id).value = value;
    };
    if (credential && $("lab-ask-credential").querySelector(`option[value="${credential}"]`)) {
      $("lab-ask-credential").value = credential;
      renderAskCredential();
      $("lab-ask-title").value = m.searchTitle ?? "";
      // An issuer this daemon cannot sign for (a request made on the command line) still has to stay selected.
      const issuerSelect = $("lab-ask-issuer");
      if (m.requiredIssuer && !issuerSelect.querySelector(`option[value="${m.requiredIssuer}"]`)) {
        issuerSelect.append(el("option", { value: m.requiredIssuer, textContent: m.requiredIssuer }));
      }
      restore("lab-ask-issuer", m.requiredIssuer ?? "");
      const partial = m.dataType === "PARTIAL_DATA";
      view.querySelector(`input[name="lab-ask-share"][value="${partial ? "fields" : "whole"}"]`).checked = true;
      const keys = new Set(m.requestedKeys || []);
      $("lab-ask-fields").querySelectorAll("input").forEach((box) => { box.checked = keys.has(box.value); });
      renderShare();
    }
    restore("lab-signer", m.issuer);
    restore("lab-response", m.response || "none");
    restore("lab-request-type", m.requestType);
    const verdict = (yes) => (yes ? "accepts" : "refuses");
    // Requests made before partial sharing record only today's wallet.
    const accepts = `Today's wallet ${verdict(m.walletAccepts)}.${m.walletAcceptsPartial === undefined ? "" : ` The wallet with partial sharing ${verdict(m.walletAcceptsPartial)}.`}`;
    const reply = m.response === "none" || !m.response
      ? "No response address: the wallet signs and sends nothing."
      : `Response by ${m.response === "post" ? "POST" : "redirect"} to ${m.responseUrl}`;
    showResult(m, `${accepts} ${reply}`);
    $("lab-ask-list").querySelectorAll("button").forEach((b) => b.setAttribute("aria-current", String(b.dataset.id === m.id)));
    if (m.response && m.response !== "none") {
      $("lab-response-panel").hidden = false;
      $("lab-response-body").replaceChildren();
      watchResponse(m);
    }
  };

  const makeAsk = async () => {
    if (busy) return;
    const status = $("lab-ask-status");
    const fields = askShare() === "fields" ? askFields() : [];
    if (askShare() === "fields" && fields.length === 0) {
      status.textContent = "Tick at least one field.";
      $("lab-ask-fields").querySelector("input")?.focus();
      return;
    }
    const body = {
      credential: $("lab-ask-credential").value,
      title: $("lab-ask-title").value.trim(),
      issuer: $("lab-ask-issuer").value,
      fields,
      dataType: fields.length ? "PARTIAL_DATA" : "FULL_DATA",
      requestType: $("lab-request-type").value,
      signer: $("lab-signer").value,
      response: $("lab-response").value
    };
    status.textContent = "Signing with the daemon…";
    setBusy(true);
    try {
      const m = await post("api/ask", body);
      status.textContent = "";
      await loadAsks();
      openAsk(m);
    } catch (error) {
      status.textContent = "";
      showError(error.message, () => askForm.requestSubmit());
    } finally {
      setBusy(false);
    }
  };

  askForm.addEventListener("submit", (event) => { event.preventDefault(); makeAsk(); });
  $("lab-ask-credential").addEventListener("change", renderAskCredential);
  view.querySelectorAll('input[name="lab-ask-share"]').forEach((radio) => radio.addEventListener("change", () => { renderShare(); $("lab-ask-status").textContent = ""; }));
  $("lab-ask-fields").addEventListener("change", () => { $("lab-ask-status").textContent = ""; });
  $("lab-template").addEventListener("change", renderTemplate);

  // ── Start ───────────────────────────────────────────────────────────

  const load = async () => {
    // A local lab signs with this computer's identities: no frame (clickjacking). A public lab may be embedded.
    if (window.self !== window.top && view.dataset.labPublic !== "true") {
      unavailable("The credential lab does not run inside a frame. Open this page in its own browser tab.");
      return;
    }
    try {
      options = await get("api/options");
    } catch (error) {
      loading = null; // the next visit to the view tries again
      if (error.status === 403) {
        unavailable(`The credential lab answers only on the computer that runs it, when this page is opened directly at http://127.0.0.1 or http://localhost with the server's port. Reason: ${error.message}.`);
      } else if (error.status === 503) {
        unavailable(error.message, "The Verus daemon does not answer", true);
      } else {
        unavailable(error.message, "The credential lab could not start", true);
      }
      return;
    }
    available();
    $("lab-cases").replaceChildren(...options.badCases.map((c, index) => el("label", {},
      el("input", { type: "radio", name: "lab-case", value: c.id, checked: index === 0 }),
      c.id === "none" ? "Good" : c.id[0].toUpperCase() + c.id.slice(1).replace(/-/g, " "))));
    const group = (label, list) => el("optgroup", { label }, ...list.map((t) => el("option", { value: t.id, textContent: t.title })));
    $("lab-ask-credential").replaceChildren(
      group("Credentials", options.templates.filter((t) => t.kind === "credential")),
      group("Passes", options.templates.filter((t) => t.kind === "pass")));
    renderAsk();
    $("lab-recipient").value = storage.get("qr-creator.lab-recipient") || options.defaultRecipient || "";
    $("lab-origin").textContent = `QR codes, hosted data and responses use ${options.publicOrigin}. A phone must reach this address.`;
    await loadAsks();

    const saved = storage.get("qr-creator.lab-kind");
    if (saved && KIND_NAMES[saved]) {
      kind = saved;
      if (kind !== "ask") fillTemplates();
      buildExamples();
    }
    // #lab/ask=<id> opens that share request.
    const match = /^#lab\/ask=([a-z0-9-]+)$/.exec(window.location.hash);
    const button = match && $("lab-ask-list").querySelector(`button[data-id="${match[1]}"]`);
    if (button) button.click();
    else render();
  };

  // shell.js calls this when the lab view opens. The lab loads on first use only.
  window.labView = {
    activate() {
      loading ??= load();
      // Back in the view with a share request on show: watch its response again.
      if (state === "result" && current?.type === "ask" && current.response && current.response !== "none") watchResponse(current);
      return loading;
    },
    // shell.js calls this when another view opens: stop polling and close the full-screen QR.
    deactivate() {
      watching += 1;
      closeFocus();
    }
  };
  render();
})();
