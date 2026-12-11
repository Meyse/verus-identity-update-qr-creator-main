// Page flow for the three steps: request kind, details, QR code.
// app.js keeps all form logic. This file only shows and hides parts of the page,
// fills examples, and follows app.js results and errors through the DOM.
(() => {
  const $ = (id) => document.getElementById(id);
  const step1 = $("step1");
  const step2 = $("step2");
  const step3 = $("step3");
  if (!step1 || !step2 || !step3) return;

  const kindButtons = Array.from(document.querySelectorAll(".kind[data-kind]"));
  const panels = Array.from(document.querySelectorAll("[data-kind-panel]"));
  const resultBoxes = Array.from(document.querySelectorAll("[data-kind-result]"));
  const examples = window.QR_EXAMPLES || {};

  let kind = null;
  let state = "kind"; // kind | form | result | error

  const storage = {
    get(key) { try { return window.localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { window.localStorage.setItem(key, value); } catch { /* not available */ } },
    remove(key) { try { window.localStorage.removeItem(key); } catch { /* not available */ } }
  };

  // <base href> (BASE_PATH) would resolve "#icon" against another URL. Point icons at this page.
  const pageUrl = window.location.href.split("#")[0];
  document.querySelectorAll('use[href^="#"]').forEach((use) => {
    use.setAttribute("href", pageUrl + use.getAttribute("href"));
  });

  // The submission in progress: its kind and what the result must show.
  // A result or error that arrives after the user left that form is ignored.
  let pending = null;

  const kindName = (id) => {
    const button = kindButtons.find((b) => b.dataset.kind === id);
    return button ? button.querySelector("b").textContent : id;
  };
  const panelFor = (id) => panels.find((p) => p.dataset.kindPanel === id);
  const resultBoxFor = (id) => resultBoxes.find((r) => r.dataset.kindResult === id);
  const formFor = (id) => panelFor(id)?.querySelector("form");

  const summaryText = () => {
    const field = panelFor(kind)?.querySelector("[data-summary]");
    const value = field && "value" in field ? field.value.replace(/\s+/g, " ").trim() : "";
    return value;
  };

  // ── Render ─────────────────────────────────────────────────────────

  const render = () => {
    const picked = kind !== null;

    // Step 1
    step1.classList.toggle("done", state !== "kind");
    $("step1-body").hidden = state !== "kind";
    $("step1-sum").hidden = state === "kind";
    $("step1-sum-text").textContent = picked ? kindName(kind) : "";
    kindButtons.forEach((b) => b.setAttribute("aria-checked", String(b.dataset.kind === kind)));

    // Step 2
    const formOpen = state === "form";
    step2.classList.toggle("locked", state === "kind");
    step2.classList.toggle("done", state === "result" || state === "error");
    $("step2-body").hidden = !formOpen;
    $("step2-sum").hidden = !(state === "result" || state === "error");
    $("step2-sum-text").textContent = picked ? summaryText() : "";
    $("ref-open").hidden = !formOpen;
    panels.forEach((p) => { p.hidden = p.dataset.kindPanel !== kind; });

    // Step 3
    const showResult = state === "result" || state === "error";
    step3.classList.toggle("locked", !showResult);
    $("step3-hint").hidden = showResult;
    $("step3-body").hidden = !showResult;
    resultBoxes.forEach((box) => {
      const active = box.dataset.kindResult === kind && showResult;
      box.hidden = !active;
      box.querySelector("[data-err-box]").hidden = !(active && state === "error");
      box.querySelector("[data-err-actions]").hidden = !(active && state === "error");
    });
  };

  const setState = (next, focusTarget) => {
    state = next;
    render();
    if (focusTarget) focusTarget.focus({ preventScroll: false });
  };

  const pickKind = (id) => {
    pending = null;
    kind = id;
    storage.set("qr-creator.kind", id);
    setState("form");
    const first = panelFor(id)?.querySelector(".examples .ex, input:not([type=hidden]):not([disabled]), textarea, select");
    if (first) first.focus();
  };

  kindButtons.forEach((b) => b.addEventListener("click", () => pickKind(b.dataset.kind)));

  // Arrow keys move between kinds (radio group behaviour).
  step1.querySelector(".kinds")?.addEventListener("keydown", (event) => {
    const keys = ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"];
    if (!keys.includes(event.key)) return;
    const index = kindButtons.indexOf(document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    const delta = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1;
    kindButtons[(index + delta + kindButtons.length) % kindButtons.length].focus();
  });

  document.addEventListener("click", (event) => {
    const target = event.target.closest("[data-goto]");
    if (!target) return;
    const goto = target.dataset.goto;
    if (goto === "kind") pending = null;
    if (goto === "kind") setState("kind", kindButtons.find((b) => b.dataset.kind === kind) || kindButtons[0]);
    if (goto === "form") {
      setState("form");
      const submit = formFor(kind)?.querySelector("[type=submit]");
      if (submit) submit.focus();
    }
  });

  // ── Results and errors from app.js ─────────────────────────────────

  const signerLabel = () => $("signer-chip-text")?.textContent || "";

  // Capture phase: runs before app.js handles the submit.
  document.addEventListener("submit", (event) => {
    const panel = event.target.closest("[data-kind-panel]");
    if (!panel) return;
    const id = panel.dataset.kindPanel;
    const unsigned = id === "invoice" && $("invoice-signed") && !$("invoice-signed").checked;
    pending = { id, signedText: unsigned ? "Not signed" : `Signed by ${signerLabel()}` };
  }, true);

  resultBoxes.forEach((box) => {
    const id = box.dataset.kindResult;
    const result = box.querySelector(".result-wrap");
    const errorEl = box.querySelector("[data-err-box] [id$='-error']");
    const signedBy = box.querySelector("[data-signed-by]");

    const retry = box.querySelector("[data-retry]");

    new MutationObserver(() => {
      if (result.hidden || kind !== id || pending?.id !== id) return;
      if (signedBy) signedBy.textContent = pending.signedText;
      pending = null;
      setState("result", box.querySelector("[data-copy-deeplink]"));
    }).observe(result, { attributes: true, attributeFilter: ["hidden"] });

    new MutationObserver(() => {
      if (errorEl.hidden || kind !== id) return;
      // An error from a helper button (not a submission) has nothing to retry.
      const fromSubmit = pending?.id === id;
      pending = null;
      retry.hidden = !fromSubmit;
      setState("error", fromSubmit ? retry : box.querySelector("[data-err-actions] [data-goto]"));
    }).observe(errorEl, { attributes: true, attributeFilter: ["hidden"] });

    retry.addEventListener("click", () => {
      const form = formFor(id);
      if (!form) return;
      setState("form");
      form.requestSubmit();
    });

    const copy = box.querySelector("[data-copy-deeplink]");
    const deeplink = box.querySelector("textarea.dl");
    copy.addEventListener("click", () => {
      const label = copy.querySelector("span");
      const show = (text) => {
        label.textContent = text;
        setTimeout(() => { label.textContent = "Copy deeplink"; }, 2000);
      };
      if (!navigator.clipboard) { deeplink.select(); show("Select and copy"); return; }
      navigator.clipboard.writeText(deeplink.value).then(() => show("Copied"), () => { deeplink.select(); show("Copy failed"); });
    });
  });

  // ── More options ───────────────────────────────────────────────────

  document.querySelectorAll(".reveal[aria-controls]").forEach((button) => {
    const more = $(button.getAttribute("aria-controls"));
    if (!more) return;
    button.addEventListener("click", () => {
      const open = button.getAttribute("aria-expanded") !== "true";
      button.setAttribute("aria-expanded", String(open));
      more.hidden = !open;
    });
  });

  // A switch that is on by default inside More options must be visible.
  document.querySelectorAll(".more").forEach((more) => {
    if (more.querySelector(".switch input[type=checkbox]:checked")) {
      document.querySelector(`.reveal[aria-controls="${more.id}"]`)?.click();
    }
  });

  const openMoreFor = (element) => {
    const more = element.closest(".more");
    if (!more || !more.hidden) return;
    const button = document.querySelector(`.reveal[aria-controls="${more.id}"]`);
    if (button) button.click();
  };

  // ── Examples ───────────────────────────────────────────────────────

  const fire = (el) => {
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const walletZAddress = async () => {
    try {
      const response = await fetch("api/z-addresses");
      const data = await response.json();
      return Array.isArray(data.addresses) && data.addresses[0] ? data.addresses[0] : "";
    } catch {
      return "";
    }
  };

  const applyExample = async (id, example) => {
    const form = formFor(id);
    if (!form) return;
    const entries = Object.entries(example.set || {});
    const zaddr = entries.some(([, value]) => value === "@wallet-zaddr") ? await walletZAddress() : "";
    // Turn checkboxes off first, so app.js undoes what depends on them (for example URL mode).
    form.querySelectorAll("input[type=checkbox]:checked").forEach((box) => { box.checked = false; fire(box); });
    form.reset();
    // Let app.js update the fields that depend on checkboxes and selects.
    form.querySelectorAll("input[type=checkbox], input[type=radio]:checked, select").forEach(fire);

    entries.forEach(([key, rawValue]) => {
      const value = rawValue === "@wallet-zaddr" ? zaddr : rawValue;
      if (key.startsWith("radio:")) {
        const radio = form.querySelector(`input[name="${key.slice(6)}"][value="${value}"]`);
        if (radio) { radio.checked = true; fire(radio); }
        return;
      }
      const el = $(key);
      if (!el) return;
      if (el.type === "checkbox") {
        el.checked = Boolean(value);
      } else {
        if (el.tagName === "SELECT" && !Array.from(el.options).some((o) => o.value === value)) {
          el.add(new Option(value, value));
        }
        el.value = value;
      }
      fire(el);
      if (value !== "" && value !== false) openMoreFor(el);
    });
    (example.click || []).forEach((buttonId) => $(buttonId)?.click());
  };

  document.querySelectorAll("[data-examples]").forEach((row) => {
    const id = row.dataset.examples;
    const list = examples[id] || [];
    if (list.length === 0) { row.hidden = true; return; }
    const label = document.createElement("span");
    label.className = "lbl";
    label.textContent = "Start from an example";
    row.appendChild(label);
    list.forEach((example) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ex";
      button.textContent = example.name;
      button.setAttribute("aria-pressed", "false");
      button.addEventListener("click", async () => {
        row.querySelectorAll(".ex").forEach((b) => b.setAttribute("aria-pressed", String(b === button)));
        row.setAttribute("aria-busy", "true");
        try {
          await applyExample(id, example);
        } finally {
          row.removeAttribute("aria-busy");
        }
      });
      row.appendChild(button);
    });
  });

  // ── Field reference ────────────────────────────────────────────────

  $("ref-open").addEventListener("click", () => {
    const dialog = document.querySelector(`dialog[data-ref="${kind}"]`);
    if (dialog && typeof dialog.showModal === "function") dialog.showModal();
  });

  // ── Signing ID chip ────────────────────────────────────────────────

  const select = $("global-signing-id-select");
  const input = $("global-signing-id");
  const chip = $("signer-chip");
  const chipText = $("signer-chip-text");
  const signer = $("signer");

  const updateChip = () => {
    const value = input.value.trim();
    let text = value;
    const option = select.selectedOptions[0];
    if (value && option && option.value === value) {
      const match = option.textContent.match(/^(.+@)\s*\(/);
      if (match) text = match[1];
    }
    chipText.textContent = text || "Choose signing ID";
    chip.classList.toggle("empty", !text);
    if (value) storage.set("qr-creator.signer", value);
    else storage.remove("qr-creator.signer");
  };

  select.addEventListener("change", () => { setTimeout(updateChip, 0); signer.open = false; });
  input.addEventListener("input", updateChip);
  input.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); signer.open = false; } });
  document.addEventListener("click", (event) => { if (signer.open && !signer.contains(event.target)) signer.open = false; });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && signer.open) { signer.open = false; chip.focus(); } });

  // Restore the last signing ID; select it in the list when the identities arrive.
  const savedSigner = storage.get("qr-creator.signer");
  if (savedSigner && !input.value) {
    input.value = savedSigner;
    fire(input);
  }
  new MutationObserver(() => {
    const value = input.value.trim();
    if (value && Array.from(select.options).some((o) => o.value === value)) {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
    updateChip();
  }).observe(select, { childList: true });
  updateChip();

  // ── Start ──────────────────────────────────────────────────────────

  const savedKind = storage.get("qr-creator.kind");
  if (savedKind && panelFor(savedKind)) {
    kind = savedKind;
    kindButtons.forEach((b) => b.setAttribute("aria-checked", String(b.dataset.kind === kind)));
  }
  render();
})();
