// Updated: add invoice slippage quick buttons and "Same as signer" helper.
(() => {
  // ── Helpers ──────────────────────────────────────────────────────────

  const getInputValue = (id) => {
    const input = document.getElementById(id);
    if (!input) return "";
    return input.value ?? "";
  };

  const isChecked = (id) => {
    const input = document.getElementById(id);
    return Boolean(input && input.checked);
  };

  const setDisabled = (id, disabled) => {
    const input = document.getElementById(id);
    if (input) {
      input.disabled = disabled;
    }
  };

  const setHidden = (id, hidden) => {
    const el = document.getElementById(id);
    if (el) {
      el.hidden = hidden;
    }
  };

  const setStatus = (statusEl, message) => {
    statusEl.textContent = message;
  };

  const showError = (errorEl, message) => {
    errorEl.textContent = message;
    errorEl.hidden = false;
  };

  const clearError = (errorEl) => {
    errorEl.textContent = "";
    errorEl.hidden = true;
  };

  const parseJsonField = (value, fieldName, required) => {
    const trimmed = value.trim();
    if (!trimmed) {
      if (required) {
        throw new Error(`${fieldName} is required.`);
      }
      return undefined;
    }
    try {
      return JSON.parse(trimmed);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Invalid JSON";
      throw new Error(`Invalid JSON in ${fieldName}: ${message}`);
    }
  };

  const validatePrimaryAddresses = (addresses) => {
    const invalid = addresses.filter((address) => !address.startsWith("R"));
    if (invalid.length > 0) {
      throw new Error("Primary addresses must start with 'R'.");
    }
  };

  const parseAddressList = (value, fieldName) => {
    const trimmed = value.trim();
    if (!trimmed) {
      throw new Error(`${fieldName} is required.`);
    }

    if (trimmed.startsWith("[") || trimmed.startsWith("\"")) {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const list = parsed.map((entry) => String(entry).trim()).filter(Boolean);
        if (list.length === 0) {
          throw new Error(`${fieldName} must include at least one address.`);
        }
        return list;
      }
      if (typeof parsed === "string" && parsed.trim()) {
        return [parsed.trim()];
      }
      throw new Error(`${fieldName} must be a JSON array or string.`);
    }

    const list = trimmed
      .split(/[,\n]+/)
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (list.length === 0) {
      throw new Error(`${fieldName} must include at least one address.`);
    }
    return list;
  };

  /**
   * Convert a decimal amount string (e.g. "0.5", "100") to a satoshi string
   * using integer arithmetic only (no floating-point loss). Assumes 8 decimals.
   */
  const SATOSHI_DECIMALS = 8;
  const SATOSHI_MULTIPLIER = 10 ** SATOSHI_DECIMALS; // 100_000_000

  const decimalToSatoshis = (input) => {
    const trimmed = input.trim();
    if (!/^\d+(\.\d+)?$/.test(trimmed)) {
      throw new Error("Amount must be a positive number (e.g. 0.5 or 100).");
    }

    const parts = trimmed.split(".");
    const wholePart = parts[0] || "0";
    let fracPart = parts[1] || "";

    if (fracPart.length > SATOSHI_DECIMALS) {
      throw new Error(`Amount cannot have more than ${SATOSHI_DECIMALS} decimal places.`);
    }

    // Pad fractional part to exactly 8 digits
    fracPart = fracPart.padEnd(SATOSHI_DECIMALS, "0");

    // Combine as integer string and strip leading zeros (keep at least "0")
    const combined = (wholePart + fracPart).replace(/^0+/, "") || "0";

    if (combined === "0") {
      throw new Error("Amount must be greater than zero.");
    }

    return combined;
  };

  /**
   * Convert a percent string (e.g. "5") to base-unit slippage string.
   * 100% = 100_000_000 (same scale as amount). So 1% = 1_000_000.
   */
  const percentToSlippageUnits = (input) => {
    const trimmed = input.trim();
    if (!/^\d+(\.\d+)?$/.test(trimmed)) {
      throw new Error("Slippage must be a positive number (e.g. 5 for 5%).");
    }

    const value = Number(trimmed);
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error("Slippage must be a positive number.");
    }
    if (value > 100) {
      throw new Error("Slippage cannot exceed 100%.");
    }

    // 1% = 1_000_000 base units (same 8-decimal scale as amount)
    const units = Math.round(value * 1_000_000);
    if (units <= 0) {
      throw new Error("Slippage must be a positive number.");
    }
    return units.toString();
  };

  const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const I_ADDR_VERSION = 102;
  const REQUEST_ID_BYTES = 20;

  const concatBytes = (...arrays) => {
    const total = arrays.reduce((sum, arr) => sum + arr.length, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    arrays.forEach((arr) => {
      merged.set(arr, offset);
      offset += arr.length;
    });
    return merged;
  };

  const sha256 = async (data) => {
    const cryptoObj = globalThis.crypto;
    if (!cryptoObj?.subtle) {
      throw new Error("Secure crypto is not available in this browser.");
    }
    const hashBuffer = await cryptoObj.subtle.digest("SHA-256", data);
    return new Uint8Array(hashBuffer);
  };

  const base58Encode = (bytes) => {
    let num = 0n;
    bytes.forEach((byte) => {
      num = (num << 8n) + BigInt(byte);
    });

    let encoded = "";
    while (num > 0n) {
      const remainder = num % 58n;
      encoded = BASE58_ALPHABET[Number(remainder)] + encoded;
      num = num / 58n;
    }

    let leadingZeros = 0;
    for (const byte of bytes) {
      if (byte === 0) leadingZeros += 1;
      else break;
    }

    return "1".repeat(leadingZeros) + (encoded || "");
  };

  const base58CheckEncode = async (version, payload) => {
    if (!Number.isInteger(version) || version < 0 || version > 0xffff) {
      throw new Error("Invalid address version.");
    }
    const versionBytes =
      version > 0xff ? new Uint8Array([version >> 8, version & 0xff]) : new Uint8Array([version]);
    const body = concatBytes(versionBytes, payload);
    const first = await sha256(body);
    const second = await sha256(first);
    const checksum = second.slice(0, 4);
    const full = concatBytes(body, checksum);
    return base58Encode(full);
  };

  const generateRequestId = async () => {
    const cryptoObj = globalThis.crypto;
    if (cryptoObj?.getRandomValues && cryptoObj?.subtle) {
      const payload = new Uint8Array(REQUEST_ID_BYTES);
      cryptoObj.getRandomValues(payload);
      return base58CheckEncode(I_ADDR_VERSION, payload);
    }
    // Fallback: ask the server to generate the request ID
    const resp = await fetch("api/generate-request-id");
    if (!resp.ok) throw new Error("Failed to generate request ID from server.");
    const data = await resp.json();
    return data.requestId;
  };

  const setupRequestIdGenerator = (inputEl, buttonEl, statusEl, errorEl) => {
    if (!inputEl || !buttonEl) return;

    buttonEl.addEventListener("click", async () => {
      clearError(errorEl);
      setStatus(statusEl, "Generating request ID...");
      buttonEl.disabled = true;

      try {
        inputEl.value = await generateRequestId();
        setStatus(statusEl, "Request ID generated.");
        setTimeout(() => setStatus(statusEl, ""), 2000);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to generate request ID.";
        showError(errorEl, message);
        setStatus(statusEl, "");
      } finally {
        buttonEl.disabled = false;
      }
    });
  };

  // ── Global Signing ID ─────────────────────────────────────────────

  const getGlobalSigningId = () => getInputValue("global-signing-id").trim();

  const loadIdentities = async () => {
    const select = document.getElementById("global-signing-id-select");
    if (!select) return;

    try {
      const res = await fetch("api/identities");
      const data = await res.json();
      const identities = Array.isArray(data.identities) ? data.identities : [];

      select.innerHTML = "";

      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = identities.length > 0
        ? "Select an identity..."
        : "No identities found";
      select.appendChild(placeholder);

      identities.forEach((id) => {
        const opt = document.createElement("option");
        opt.value = id.iAddress;
        opt.textContent = `${id.name}@ (${id.iAddress})`;
        select.appendChild(opt);
      });
    } catch {
      select.innerHTML = "";
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "Could not load identities";
      select.appendChild(opt);
    }
  };

  const wireGlobalSigningIdDropdown = () => {
    const select = document.getElementById("global-signing-id-select");
    const input = document.getElementById("global-signing-id");
    if (!select || !input) return;

    select.addEventListener("change", () => {
      if (select.value) {
        input.value = select.value;
      }
    });
  };

  // ── Currency List (Invoice) ────────────────────────────────────────

  let cachedCurrencies = [];

  const filterCurrencies = (query) => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return cachedCurrencies;

    return cachedCurrencies.filter((currency) => {
      const haystack = [
        currency.name,
        currency.currencyId,
        currency.fullyQualifiedName,
        currency.launchstate,
        currency.systemtype,
        currency.hasBalance ? "wallet" : ""
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(trimmed);
    });
  };

  const renderCurrencyOptions = (query = "") => {
    const select = document.getElementById("invoice-currency-id-select");
    if (!select) return;

    const filtered = filterCurrencies(query);
    const previousValue = select.value;

    select.innerHTML = "";
    const placeholder = document.createElement("option");
    placeholder.value = "";
    if (cachedCurrencies.length === 0) {
      placeholder.textContent = "No currencies available";
    } else if (filtered.length === 0) {
      placeholder.textContent = "No matches";
    } else {
      placeholder.textContent = "Select a currency...";
    }
    select.appendChild(placeholder);

    filtered.forEach((currency) => {
      const opt = document.createElement("option");
      const stateLabel = currency.launchstate === "prelaunch"
        ? "preconvert"
        : currency.launchstate;
      const systemLabel = currency.systemtype ? `/${currency.systemtype}` : "";
      const walletLabel = currency.hasBalance ? "wallet" : "";
      const meta = [stateLabel ? `${stateLabel}${systemLabel}` : null, walletLabel]
        .filter(Boolean)
        .join(", ");
      opt.value = currency.currencyId;
      opt.textContent = meta
        ? `${currency.name} (${meta}) — ${currency.currencyId}`
        : `${currency.name} — ${currency.currencyId}`;
      select.appendChild(opt);
    });

    select.disabled = cachedCurrencies.length === 0;

    if (previousValue && filtered.some((currency) => currency.currencyId === previousValue)) {
      select.value = previousValue;
    }
  };

  const loadCurrencies = async () => {
    const select = document.getElementById("invoice-currency-id-select");
    if (!select) return;

    try {
      const res = await fetch("api/currencies");
      const data = await res.json();
      cachedCurrencies = Array.isArray(data.currencies) ? data.currencies : [];
      renderCurrencyOptions(getInputValue("invoice-currency-search"));
    } catch {
      cachedCurrencies = [];
      renderCurrencyOptions(getInputValue("invoice-currency-search"));
    }
  };

  const wireCurrencySearch = () => {
    const searchInput = document.getElementById("invoice-currency-search");
    if (!searchInput) return;

    searchInput.addEventListener("input", () => {
      renderCurrencyOptions(searchInput.value);
    });
  };

  // ── Reference Card Copy Buttons ─────────────────────────────────────

  const setupCopyButtons = () => {
    document.querySelectorAll("[data-copy]").forEach((button) => {
      button.addEventListener("click", async () => {
        const text = button.getAttribute("data-copy");
        if (!text) return;

        try {
          await navigator.clipboard.writeText(text);
          const original = button.textContent;
          button.textContent = "Copied!";
          button.classList.add("copied");
          setTimeout(() => {
            button.textContent = original;
            button.classList.remove("copied");
          }, 1500);
        } catch {
          button.textContent = "Failed";
          setTimeout(() => {
            button.textContent = "Copy";
          }, 1500);
        }
      });
    });
  };

  // ── Tabs ─────────────────────────────────────────────────────────────

  const setupTabs = () => {
    const buttons = Array.from(document.querySelectorAll(".tab-button"));
    const panels = Array.from(document.querySelectorAll("[data-tab-panel]"));
    if (buttons.length === 0 || panels.length === 0) return;

    const setActive = (tabId) => {
      buttons.forEach((button) => {
        const active = button.dataset.tab === tabId;
        button.setAttribute("aria-pressed", String(active));
      });
      panels.forEach((panel) => {
        const active = panel.dataset.tabPanel === tabId;
        panel.hidden = !active;
      });
    };

    buttons.forEach((button) => {
      button.addEventListener("click", () => setActive(button.dataset.tab));
    });

    setActive(buttons[0].dataset.tab);
  };

  // ── Update Identity Form ─────────────────────────────────────────────

  const setupUpdateForm = () => {
    const form = document.getElementById("update-form");
    const statusEl = document.getElementById("update-status");
    const errorEl = document.getElementById("update-error");
    const resultEl = document.getElementById("update-result");
    const qrImage = document.getElementById("update-qr-image");
    const deeplinkEl = document.getElementById("update-deeplink");
    const copyButton = document.getElementById("update-copy-button");
    const submitButton = document.getElementById("update-submit-button");
    const requestIdInput = document.getElementById("update-request-id");
    const requestIdGenerateButton = document.getElementById("update-request-id-generate");

    if (
      !form ||
      !statusEl ||
      !errorEl ||
      !resultEl ||
      !qrImage ||
      !deeplinkEl ||
      !copyButton ||
      !submitButton
    ) {
      return;
    }

    const toggleOptionalFields = () => {
      setDisabled("update-content-multimap", !isChecked("update-enable-content-multimap"));
      setDisabled("update-primary-addresses", !isChecked("update-enable-primary-addresses"));
      setDisabled("update-revocation-authority", !isChecked("update-enable-revocation-authority"));
      setDisabled("update-recovery-authority", !isChecked("update-enable-recovery-authority"));
    };

    [
      "update-enable-content-multimap",
      "update-enable-primary-addresses",
      "update-enable-revocation-authority",
      "update-enable-recovery-authority"
    ].forEach((id) => {
      const checkbox = document.getElementById(id);
      if (checkbox) {
        checkbox.addEventListener("change", toggleOptionalFields);
      }
    });
    toggleOptionalFields();
    setupRequestIdGenerator(requestIdInput, requestIdGenerateButton, statusEl, errorEl);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      clearError(errorEl);
      resultEl.hidden = true;
      setStatus(statusEl, "Generating QR code...");
      submitButton.disabled = true;

      try {
        const signingId = getGlobalSigningId();
        if (!signingId) {
          throw new Error("Signing ID is required (set in the global header above).");
        }
        const requestId = getInputValue("update-request-id").trim();
        const identityChangesText = getInputValue("update-identity-changes");
        const redirectsText = getInputValue("update-redirects");

        const identityChanges = parseJsonField(
          identityChangesText,
          "Identity changes JSON",
          true
        );
        if (!identityChanges || typeof identityChanges !== "object" || Array.isArray(identityChanges)) {
          throw new Error("Identity changes JSON must be an object.");
        }

        if (isChecked("update-enable-content-multimap")) {
          const contentMultimap = parseJsonField(
            getInputValue("update-content-multimap"),
            "Content multimap JSON",
            true
          );
          if (!contentMultimap || typeof contentMultimap !== "object" || Array.isArray(contentMultimap)) {
            throw new Error("Content multimap JSON must be an object.");
          }
          identityChanges.contentmultimap = contentMultimap;
        } else if (Object.prototype.hasOwnProperty.call(identityChanges, "contentmultimap")) {
          delete identityChanges.contentmultimap;
        }

        if (isChecked("update-enable-primary-addresses")) {
          const list = parseAddressList(
            getInputValue("update-primary-addresses"),
            "Primary addresses"
          );
          validatePrimaryAddresses(list);
          identityChanges.primaryaddresses = list;
        }

        if (isChecked("update-enable-revocation-authority")) {
          const value = getInputValue("update-revocation-authority").trim();
          if (!value) {
            throw new Error("Revocation authority is required.");
          }
          identityChanges.revocationauthority = value;
        }

        if (isChecked("update-enable-recovery-authority")) {
          const value = getInputValue("update-recovery-authority").trim();
          if (!value) {
            throw new Error("Recovery authority is required.");
          }
          identityChanges.recoveryauthority = value;
        }
        const redirects = parseJsonField(redirectsText, "Redirects JSON", false);

        const payload = {
          signingId,
          requestId: requestId || undefined,
          identityChanges,
          redirects
        };

        const response = await fetch("api/generate-qr", {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify(payload)
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(data.error || "Failed to generate QR.");
        }

        qrImage.src = data.qrDataUrl;
        qrImage.alt = "QR Code for request";
        deeplinkEl.value = data.deeplink;
        resultEl.hidden = false;
        setStatus(statusEl, "QR generated.");
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unexpected error.";
        showError(errorEl, message);
        setStatus(statusEl, "");
      } finally {
        submitButton.disabled = false;
      }
    });

    copyButton.addEventListener("click", async () => {
      if (!deeplinkEl.value) return;
      try {
        await navigator.clipboard.writeText(deeplinkEl.value);
        setStatus(statusEl, "Deeplink copied.");
        setTimeout(() => setStatus(statusEl, ""), 2000);
      } catch (error) {
        setStatus(statusEl, "Copy failed. Select and copy manually.");
      }
    });
  };

  // ── Authentication Form ──────────────────────────────────────────────

  const setupAuthForm = () => {
    const form = document.getElementById("auth-form");
    const statusEl = document.getElementById("auth-status");
    const errorEl = document.getElementById("auth-error");
    const resultEl = document.getElementById("auth-result");
    const qrImage = document.getElementById("auth-qr-image");
    const deeplinkEl = document.getElementById("auth-deeplink");
    const copyButton = document.getElementById("auth-copy-button");
    const submitButton = document.getElementById("auth-submit-button");
    const constraintTypeEl = document.getElementById("auth-recipient-constraint-type");
    const constraintIdentityEl = document.getElementById("auth-recipient-constraint-identity");
    const requestIdInput = document.getElementById("auth-request-id");
    const requestIdGenerateButton = document.getElementById("auth-request-id-generate");

    if (
      !form ||
      !statusEl ||
      !errorEl ||
      !resultEl ||
      !qrImage ||
      !deeplinkEl ||
      !copyButton ||
      !submitButton ||
      !constraintTypeEl ||
      !constraintIdentityEl
    ) {
      return;
    }

    const toggleConstraintIdentity = () => {
      const hasType = constraintTypeEl.value !== "";
      constraintIdentityEl.disabled = !hasType;
      if (!hasType) {
        constraintIdentityEl.value = "";
      }
    };

    constraintTypeEl.addEventListener("change", toggleConstraintIdentity);
    toggleConstraintIdentity();
    setupRequestIdGenerator(requestIdInput, requestIdGenerateButton, statusEl, errorEl);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      clearError(errorEl);
      resultEl.hidden = true;
      setStatus(statusEl, "Generating QR code...");
      submitButton.disabled = true;

      try {
        const signingId = getGlobalSigningId();
        if (!signingId) {
          throw new Error("Signing ID is required (set in the global header above).");
        }

        const requestId = getInputValue("auth-request-id").trim();
        if (!requestId) {
          throw new Error("Request ID is required.");
        }
        const expiryTimeRaw = getInputValue("auth-expiry-time").trim();
        const recipientConstraintType = constraintTypeEl.value.trim();
        const recipientConstraintIdentity = getInputValue("auth-recipient-constraint-identity").trim();
        const redirectsText = getInputValue("auth-redirects");

        let expiryTime;
        if (expiryTimeRaw) {
          const parsed = Number(expiryTimeRaw);
          if (!Number.isFinite(parsed) || parsed <= 0) {
            throw new Error("Expiry time must be a positive unix timestamp.");
          }
          expiryTime = Math.floor(parsed);
        }

        if (recipientConstraintType && !recipientConstraintIdentity) {
          throw new Error("Recipient constraint identity is required when a constraint type is set.");
        }

        const redirects = parseJsonField(redirectsText, "Redirects JSON", false);

        const payload = {
          signingId,
          requestId,
          expiryTime,
          recipientConstraintType: recipientConstraintType || undefined,
          recipientConstraintIdentity: recipientConstraintIdentity || undefined,
          redirects
        };

        const response = await fetch("api/generate-auth-qr", {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify(payload)
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(data.error || "Failed to generate QR.");
        }

        qrImage.src = data.qrDataUrl;
        qrImage.alt = "QR Code for request";
        deeplinkEl.value = data.deeplink;
        resultEl.hidden = false;
        setStatus(statusEl, "QR generated.");
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unexpected error.";
        showError(errorEl, message);
        setStatus(statusEl, "");
      } finally {
        submitButton.disabled = false;
      }
    });

    copyButton.addEventListener("click", async () => {
      if (!deeplinkEl.value) return;
      try {
        await navigator.clipboard.writeText(deeplinkEl.value);
        setStatus(statusEl, "Deeplink copied.");
        setTimeout(() => setStatus(statusEl, ""), 2000);
      } catch (error) {
        setStatus(statusEl, "Copy failed. Select and copy manually.");
      }
    });
  };

  // ── Invoice Form ────────────────────────────────────────────────────

  const setupInvoiceForm = () => {
    const form = document.getElementById("invoice-form");
    const statusEl = document.getElementById("invoice-status");
    const errorEl = document.getElementById("invoice-error");
    const resultEl = document.getElementById("invoice-result");
    const qrImage = document.getElementById("invoice-qr-image");
    const deeplinkEl = document.getElementById("invoice-deeplink");
    const copyButton = document.getElementById("invoice-copy-button");
    const submitButton = document.getElementById("invoice-submit-button");
    const sameAsSignerButton = document.getElementById("invoice-destination-same-as-signer");
    const slippageInput = document.getElementById("invoice-max-slippage");

    if (
      !form ||
      !statusEl ||
      !errorEl ||
      !resultEl ||
      !qrImage ||
      !deeplinkEl ||
      !copyButton ||
      !submitButton
    ) {
      return;
    }

    // Toggle conditional fields based on flag checkboxes
    const toggleInvoiceFields = () => {
      const anyAmount = isChecked("invoice-accepts-any-amount");
      setDisabled("invoice-amount", anyAmount);

      const anyDest = isChecked("invoice-accepts-any-destination");
      setDisabled("invoice-destination-type", anyDest);
      setDisabled("invoice-destination-address", anyDest);

      setHidden("invoice-slippage-group", !isChecked("invoice-accepts-conversion"));
      setHidden("invoice-expiry-group", !isChecked("invoice-expires"));
      setHidden("invoice-accepted-systems-group", !isChecked("invoice-accepts-non-verus"));
      setHidden("invoice-tag-group", !isChecked("invoice-is-tagged"));
      setDisabled("invoice-destination-same-as-signer", anyDest);
    };

    [
      "invoice-accepts-any-amount",
      "invoice-accepts-any-destination",
      "invoice-accepts-conversion",
      "invoice-expires",
      "invoice-accepts-non-verus",
      "invoice-is-tagged"
    ].forEach((id) => {
      const checkbox = document.getElementById(id);
      if (checkbox) {
        checkbox.addEventListener("change", toggleInvoiceFields);
      }
    });
    toggleInvoiceFields();

    if (slippageInput) {
      const slippageButtons = form.querySelectorAll("[data-slippage-value]");
      slippageButtons.forEach((button) => {
        button.addEventListener("click", () => {
          const value = button.getAttribute("data-slippage-value") || "";
          slippageInput.value = value;
          slippageInput.focus();
        });
      });
    }

    if (sameAsSignerButton) {
      sameAsSignerButton.addEventListener("click", () => {
        clearError(errorEl);
        const signingId = getGlobalSigningId();
        if (!signingId) {
          showError(errorEl, "Signing ID is required to use \"Same as signer\".");
          return;
        }

        const destinationType = document.getElementById("invoice-destination-type");
        const destinationAddress = document.getElementById("invoice-destination-address");
        if (destinationType) {
          destinationType.value = "id";
        }
        if (destinationAddress) {
          destinationAddress.value = signingId;
          destinationAddress.focus();
        }
      });
    }

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      clearError(errorEl);
      resultEl.hidden = true;
      setStatus(statusEl, "Generating QR code...");
      submitButton.disabled = true;

      try {
        const signed = isChecked("invoice-signed");

        let signingId;
        if (signed) {
          signingId = getGlobalSigningId();
          if (!signingId) {
            throw new Error("Signing ID is required for signed invoices (set in the global header above).");
          }
        }

        const requestedCurrencyId = getInputValue("invoice-currency-id-select").trim();
        if (!requestedCurrencyId) {
          throw new Error("Requested Currency ID is required.");
        }

        const acceptsAnyAmount = isChecked("invoice-accepts-any-amount");
        const acceptsAnyDestination = isChecked("invoice-accepts-any-destination");

        let amount;
        if (!acceptsAnyAmount) {
          const amountInput = getInputValue("invoice-amount").trim();
          if (!amountInput) {
            throw new Error("Amount is required when 'accepts any amount' is off.");
          }
          amount = decimalToSatoshis(amountInput);
        }

        let destinationType;
        let destinationAddress;
        if (!acceptsAnyDestination) {
          destinationType = getInputValue("invoice-destination-type");
          destinationAddress = getInputValue("invoice-destination-address").trim();
          if (!destinationAddress) {
            throw new Error("Destination address is required when 'accepts any destination' is off.");
          }
        }

        const redirectsText = getInputValue("invoice-redirects");
        const redirects = parseJsonField(redirectsText, "Redirects JSON", false);

        const payload = {
          signed,
          signingId: signingId || undefined,
          requestedCurrencyId,
          amount: amount || undefined,
          destinationType: destinationType || undefined,
          destinationAddress: destinationAddress || undefined,
          acceptsAnyAmount,
          acceptsAnyDestination,
          acceptsConversion: isChecked("invoice-accepts-conversion"),
          maxEstimatedSlippage: (() => {
            const raw = getInputValue("invoice-max-slippage").trim();
            return raw ? percentToSlippageUnits(raw) : undefined;
          })(),
          expires: isChecked("invoice-expires"),
          expiryHeight: getInputValue("invoice-expiry-height").trim() || undefined,
          acceptsNonVerusSystems: isChecked("invoice-accepts-non-verus"),
          acceptedSystems: getInputValue("invoice-accepted-systems").trim() || undefined,
          isTestnet: isChecked("invoice-is-testnet"),
          isPreconvert: isChecked("invoice-is-preconvert"),
          isTagged: isChecked("invoice-is-tagged"),
          tagAddress: getInputValue("invoice-tag-address").trim() || undefined,
          redirects
        };

        const response = await fetch("api/generate-invoice-qr", {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify(payload)
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(data.error || "Failed to generate QR.");
        }

        qrImage.src = data.qrDataUrl;
        qrImage.alt = "QR Code for invoice";
        deeplinkEl.value = data.deeplink;
        resultEl.hidden = false;
        setStatus(statusEl, "QR generated.");
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unexpected error.";
        showError(errorEl, message);
        setStatus(statusEl, "");
      } finally {
        submitButton.disabled = false;
      }
    });

    copyButton.addEventListener("click", async () => {
      if (!deeplinkEl.value) return;
      try {
        await navigator.clipboard.writeText(deeplinkEl.value);
        setStatus(statusEl, "Deeplink copied.");
        setTimeout(() => setStatus(statusEl, ""), 2000);
      } catch (error) {
        setStatus(statusEl, "Copy failed. Select and copy manually.");
      }
    });
  };

  // ── App Encryption Form ─────────────────────────────────────────────

  const setupAppEncryptionForm = () => {
    const form = document.getElementById("app-encryption-form");
    const statusEl = document.getElementById("app-encryption-status");
    const errorEl = document.getElementById("app-encryption-error");
    const resultEl = document.getElementById("app-encryption-result");
    const qrImage = document.getElementById("app-encryption-qr-image");
    const deeplinkEl = document.getElementById("app-encryption-deeplink");
    const copyButton = document.getElementById("app-encryption-copy-button");
    const submitButton = document.getElementById("app-encryption-submit-button");
    const requestIdInput = document.getElementById("app-encryption-request-id");
    const requestIdGenerateButton = document.getElementById("app-encryption-request-id-generate");

    if (
      !form ||
      !statusEl ||
      !errorEl ||
      !resultEl ||
      !qrImage ||
      !deeplinkEl ||
      !copyButton ||
      !submitButton
    ) {
      return;
    }

    setupRequestIdGenerator(requestIdInput, requestIdGenerateButton, statusEl, errorEl);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      clearError(errorEl);
      resultEl.hidden = true;
      setStatus(statusEl, "Generating QR code...");
      submitButton.disabled = true;

      try {
        const signingId = getGlobalSigningId();
        if (!signingId) {
          throw new Error("Signing ID is required (set in the global header above).");
        }

        const encryptToZAddress = getInputValue("app-encryption-zaddress").trim() || undefined;
        const derivationNumberRaw = getInputValue("app-encryption-derivation-number").trim();
        const derivationID = getInputValue("app-encryption-derivation-id").trim() || undefined;
        const requestId = getInputValue("app-encryption-request-id").trim() || undefined;
        const returnEsk = isChecked("app-encryption-return-esk");
        const redirectsText = getInputValue("app-encryption-redirects");

        let derivationNumber = 0;
        if (derivationNumberRaw) {
          const parsed = Number(derivationNumberRaw);
          if (!Number.isFinite(parsed) || parsed < 0 || !Number.isInteger(parsed)) {
            throw new Error("Derivation number must be a non-negative integer.");
          }
          derivationNumber = parsed;
        }

        if (encryptToZAddress && !encryptToZAddress.startsWith("zs1")) {
          throw new Error("Z-address must start with 'zs1'.");
        }

        const redirects = parseJsonField(redirectsText, "Redirects JSON", true);
        if (!Array.isArray(redirects) || redirects.length === 0) {
          throw new Error("Redirects JSON must be a non-empty array.");
        }

        const payload = {
          signingId,
          encryptToZAddress,
          derivationNumber,
          derivationID,
          requestId,
          returnEsk,
          redirects
        };

        const response = await fetch("api/generate-app-encryption-qr", {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify(payload)
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(data.error || "Failed to generate QR.");
        }

        qrImage.src = data.qrDataUrl;
        qrImage.alt = "QR Code for app encryption request";
        deeplinkEl.value = data.deeplink;
        // Display parsed GenericRequest JSON
        const parsedJsonEl = document.getElementById("app-encryption-parsed-json");
        if (parsedJsonEl && data.parsedRequest) {
          parsedJsonEl.textContent = JSON.stringify(data.parsedRequest, null, 2);
        }
        resultEl.hidden = false;
        setStatus(statusEl, "QR generated.");
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unexpected error.";
        showError(errorEl, message);
        setStatus(statusEl, "");
      } finally {
        submitButton.disabled = false;
      }
    });

    copyButton.addEventListener("click", async () => {
      if (!deeplinkEl.value) return;
      try {
        await navigator.clipboard.writeText(deeplinkEl.value);
        setStatus(statusEl, "Deeplink copied.");
        setTimeout(() => setStatus(statusEl, ""), 2000);
      } catch (error) {
        setStatus(statusEl, "Copy failed. Select and copy manually.");
      }
    });
  };

  // ── Data Packet Form ────────────────────────────────────────────────

  const setupDataPacketForm = () => {
    const form = document.getElementById("data-packet-form");
    const statusEl = document.getElementById("data-packet-status");
    const errorEl = document.getElementById("data-packet-error");
    const resultEl = document.getElementById("data-packet-result");
    const qrImage = document.getElementById("data-packet-qr-image");
    const deeplinkEl = document.getElementById("data-packet-deeplink");
    const copyButton = document.getElementById("data-packet-copy-button");
    const submitButton = document.getElementById("data-packet-submit-button");
    const requestIdInput = document.getElementById("data-packet-request-id");
    const requestIdGenerateButton = document.getElementById("data-packet-request-id-generate");
    const flagHasRequestIdCheckbox = document.getElementById("data-packet-flag-has-request-id");
    const flagHasStatementsCheckbox = document.getElementById("data-packet-flag-has-statements");
    const flagHasSignatureCheckbox = document.getElementById("data-packet-flag-has-signature");
    const flagForUsersSignatureCheckbox = document.getElementById("data-packet-flag-for-users-signature");
    const flagHasUrlCheckbox = document.getElementById("data-packet-flag-has-url");
    const requestIdGroup = document.getElementById("data-packet-request-id-group");
    const statementsGroup = document.getElementById("data-packet-statements-group");
    const signatureGroup = document.getElementById("data-packet-signature-group");
    const urlGroup = document.getElementById("data-packet-url-group");
    const downloadUrlInput = document.getElementById("data-packet-download-url");
    const datahashGroup = document.getElementById("data-packet-datahash-group");
    const datahashInput = document.getElementById("data-packet-datahash");
    const signableObjectsTextarea = document.getElementById("data-packet-signable-objects");
    const signableObjectsTag = document.getElementById("data-packet-signable-objects-tag");
    const signableObjectsHelp = document.getElementById("data-packet-signable-objects-help");
    const signButton = document.getElementById("data-packet-sign-button");
    const signStatus = document.getElementById("data-packet-sign-status");
    const signatureResult = document.getElementById("data-packet-signature-result");
    const signatureJsonEl = document.getElementById("data-packet-signature-json");
    const flagForTransmittalCheckbox = document.getElementById("data-packet-flag-for-transmittal");
    const recipientGroup = document.getElementById("data-packet-recipient-group");
    const recipientIdentityInput = document.getElementById("data-packet-recipient-identity");

    // Track signature state
    let dataPacketSignatureData = null;
    // Store original signable objects value when URL mode is enabled
    let originalSignableObjectsValue = "";

    if (
      !form ||
      !statusEl ||
      !errorEl ||
      !resultEl ||
      !qrImage ||
      !deeplinkEl ||
      !copyButton ||
      !submitButton
    ) {
      return;
    }

    // Reset signature when any relevant input changes
    const resetSignature = () => {
      dataPacketSignatureData = null;
      if (signatureResult) signatureResult.hidden = true;
      if (signatureJsonEl) signatureJsonEl.value = "";
    };

    // Generate URL descriptor and update signable objects
    const updateSignableObjectsWithUrl = () => {
      if (!downloadUrlInput || !signableObjectsTextarea) return;
      const url = downloadUrlInput.value.trim();
      const datahash = datahashInput?.value.trim() || "";
      if (!url) {
        signableObjectsTextarea.value = "[]";
        return;
      }
      // Show the expected structure (actual generation happens on backend)
      const preview = JSON.stringify([{
        "version": 1,
        "objectdata": {
          "iP3euVSzNcXUrLNHnQnR9G6q8jeYuGSxgw": {
            "version": 1,
            "flags": 0,
            "datahash": datahash,
            "url": url,
            "type": 2
          }
        }
      }], null, 2);
      signableObjectsTextarea.value = preview;
    };

    const fetchHashButton = document.getElementById("data-packet-fetch-hash-button");
    const fetchHashStatus = document.getElementById("data-packet-fetch-hash-status");
    const fetchHashError = document.getElementById("data-packet-fetch-hash-error");

    // Toggle datahash visibility based on Has URL flag
    const toggleDatahashVisibility = () => {
      if (datahashGroup) {
        datahashGroup.hidden = !flagHasUrlCheckbox?.checked;
      }
    };

    // Fetch data from URL, hash it with SHA256, and populate datahash field
    if (fetchHashButton) {
      fetchHashButton.addEventListener("click", async () => {
        if (fetchHashError) { fetchHashError.textContent = ""; fetchHashError.hidden = true; }
        if (fetchHashStatus) setStatus(fetchHashStatus, "");

        const url = downloadUrlInput?.value.trim();
        if (!url) {
          if (fetchHashError) { fetchHashError.textContent = "Enter a Download URL first."; fetchHashError.hidden = false; }
          return;
        }

        fetchHashButton.disabled = true;
        if (fetchHashStatus) setStatus(fetchHashStatus, "Fetching & hashing...");

        try {
          const response = await fetch("api/fetch-and-hash-url", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url })
          });
          const data = await response.json().catch(() => ({}));
          if (!response.ok) {
            throw new Error(data.error || "Failed to fetch and hash URL.");
          }
          if (datahashInput) {
            datahashInput.value = data.dataHash;
            // Trigger input event so signable objects preview updates
            datahashInput.dispatchEvent(new Event("input"));
          }
          if (fetchHashStatus) setStatus(fetchHashStatus, "Hash generated.");
          setTimeout(() => { if (fetchHashStatus) setStatus(fetchHashStatus, ""); }, 3000);
        } catch (error) {
          const message = error instanceof Error ? error.message : "Unexpected error.";
          if (fetchHashError) { fetchHashError.textContent = message; fetchHashError.hidden = false; }
          if (fetchHashStatus) setStatus(fetchHashStatus, "");
        } finally {
          fetchHashButton.disabled = false;
        }
      });
    }

    // Toggle conditional fields based on flag checkboxes
    const toggleConditionalFields = () => {
      if (requestIdGroup) {
        requestIdGroup.hidden = !flagHasRequestIdCheckbox?.checked;
      }
      if (statementsGroup) {
        statementsGroup.hidden = !flagHasStatementsCheckbox?.checked;
      }
      if (signatureGroup) {
        signatureGroup.hidden = !flagHasSignatureCheckbox?.checked;
        // Reset signature when flag is toggled off
        if (!flagHasSignatureCheckbox?.checked) {
          resetSignature();
        }
      }
      if (urlGroup) {
        urlGroup.hidden = !flagHasUrlCheckbox?.checked;
      }
      // Handle signable objects readonly state based on URL flag
      if (signableObjectsTextarea) {
        const urlMode = flagHasUrlCheckbox?.checked;
        signableObjectsTextarea.readOnly = urlMode;
        if (urlMode) {
          // Save original value and update with URL descriptor
          if (!signableObjectsTextarea.hasAttribute("data-url-mode")) {
            originalSignableObjectsValue = signableObjectsTextarea.value;
            signableObjectsTextarea.setAttribute("data-url-mode", "true");
          }
          updateSignableObjectsWithUrl();
        } else {
          // Restore original value
          if (signableObjectsTextarea.hasAttribute("data-url-mode")) {
            signableObjectsTextarea.value = originalSignableObjectsValue;
            signableObjectsTextarea.removeAttribute("data-url-mode");
          }
        }
        // Update tag and help text
        if (signableObjectsTag) {
          signableObjectsTag.textContent = urlMode ? "auto-generated" : "optional";
          signableObjectsTag.className = urlMode ? "tag" : "tag optional";
        }
        if (signableObjectsHelp) {
          signableObjectsHelp.textContent = urlMode 
            ? "Auto-generated from the Download URL above. Contains a CrossChainDataRef with the URL."
            : "Array of DataDescriptor objects. Each needs: version, label, objectdata (hex), flags.";
        }
      }
    };

    if (flagHasRequestIdCheckbox) {
      flagHasRequestIdCheckbox.addEventListener("change", toggleConditionalFields);
    }
    if (flagHasStatementsCheckbox) {
      flagHasStatementsCheckbox.addEventListener("change", toggleConditionalFields);
    }
    if (flagHasSignatureCheckbox) {
      flagHasSignatureCheckbox.addEventListener("change", () => {
        toggleConditionalFields();
        toggleDatahashVisibility();
        if (flagHasUrlCheckbox?.checked) {
          updateSignableObjectsWithUrl();
        }
        resetSignature();
      });
    }
    if (flagForUsersSignatureCheckbox) {
      flagForUsersSignatureCheckbox.addEventListener("change", () => {
        toggleConditionalFields();
        toggleDatahashVisibility();
      });
    }

    // Recipient: show/hide recipient input when transmittal flag changes
    const toggleRecipientVisibility = () => {
      const transmittalChecked = flagForTransmittalCheckbox?.checked;
      if (recipientGroup) {
        recipientGroup.hidden = !transmittalChecked;
      }
      // If transmittal unchecked, clear the recipient input
      if (!transmittalChecked) {
        if (recipientIdentityInput) recipientIdentityInput.value = "";
      }
    };
    if (flagForTransmittalCheckbox) {
      flagForTransmittalCheckbox.addEventListener("change", () => {
        toggleRecipientVisibility();
      });
    }
    toggleRecipientVisibility();

    // ── Attestation Builder ──────────────────────────────────────────────
    const attestationLabel = document.getElementById("data-packet-attestation-label");
    const zAddressSelect = document.getElementById("data-packet-z-address");
    const zAddressRefresh = document.getElementById("data-packet-z-address-refresh");
    const mmrdataContainer = document.getElementById("data-packet-mmrdata-entries");
    const mmrdataAddBtn = document.getElementById("data-packet-mmrdata-add");
    const createAttestationBtn = document.getElementById("data-packet-create-attestation");
    const attestationStatus = document.getElementById("data-packet-attestation-status");
    const attestationError = document.getElementById("data-packet-attestation-error");

    // Load z-addresses into dropdown
    const loadZAddresses = async () => {
      if (!zAddressSelect) return;
      zAddressSelect.innerHTML = '<option value="">Loading...</option>';
      try {
        const resp = await fetch("api/z-addresses");
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Failed to load z-addresses.");
        const addresses = data.addresses || [];
        if (addresses.length === 0) {
          zAddressSelect.innerHTML = '<option value="">No z-addresses available</option>';
        } else {
          zAddressSelect.innerHTML = addresses.map(
            (addr) => `<option value="${addr}">${addr}</option>`
          ).join("");
        }
      } catch (err) {
        zAddressSelect.innerHTML = '<option value="">Error loading addresses</option>';
        console.error("Failed to load z-addresses:", err);
      }
    };
    loadZAddresses();
    if (zAddressRefresh) {
      zAddressRefresh.addEventListener("click", loadZAddresses);
    }

    // Add MMR data entry
    let mmrdataIndex = 1;
    const updateRemoveButtons = () => {
      if (!mmrdataContainer) return;
      const entries = mmrdataContainer.querySelectorAll(".mmrdata-entry");
      entries.forEach((entry) => {
        const removeBtn = entry.querySelector(".mmrdata-remove");
        if (removeBtn) removeBtn.hidden = entries.length <= 1;
      });
    };

    if (mmrdataAddBtn && mmrdataContainer) {
      mmrdataAddBtn.addEventListener("click", () => {
        const entry = document.createElement("div");
        entry.className = "mmrdata-entry";
        entry.setAttribute("data-index", String(mmrdataIndex++));
        entry.innerHTML = `
          <div style="display: flex; gap: 0.5rem; align-items: flex-start; flex-wrap: wrap; margin-top: 0.5rem;">
            <label style="flex: 1; min-width: 200px;">
              Label (VDXF key)
              <input class="mmrdata-label" type="text" placeholder="e.g. iEEjVkvM9Niz4u2WCr6QQzx1zpVSvDFub1" required />
            </label>
            <label style="flex: 0 0 120px;">
              Mimetype
              <input class="mmrdata-mimetype" type="text" value="text/plain" />
            </label>
            <label style="flex: 1; min-width: 200px;">
              Message
              <input class="mmrdata-message" type="text" placeholder="e.g. value" required />
            </label>
            <button type="button" class="mmrdata-remove" title="Remove entry" style="align-self: flex-end; margin-bottom: 0.25rem;">&times;</button>
          </div>
        `;
        mmrdataContainer.appendChild(entry);
        updateRemoveButtons();
      });
    }

    // Remove MMR data entry (event delegation)
    if (mmrdataContainer) {
      mmrdataContainer.addEventListener("click", (e) => {
        if (e.target && e.target.classList && e.target.classList.contains("mmrdata-remove")) {
          e.target.closest(".mmrdata-entry").remove();
          updateRemoveButtons();
        }
      });
    }

    // Create Attestation button handler
    if (createAttestationBtn) {
      createAttestationBtn.addEventListener("click", async () => {
        if (attestationError) { attestationError.textContent = ""; attestationError.hidden = true; }
        if (attestationStatus) setStatus(attestationStatus, "");

        try {
          const signingId = getGlobalSigningId();
          if (!signingId) {
            throw new Error("Signing ID is required (set in the global header above).");
          }

          const label = attestationLabel ? attestationLabel.value.trim() : "";
          if (!label) {
            throw new Error("Attestation Label is required.");
          }

          const encryptToAddress = zAddressSelect ? zAddressSelect.value : "";
          if (!encryptToAddress) {
            throw new Error("Select an encrypt-to z-address. Click Refresh if the list is empty.");
          }

          // Gather mmrdata entries
          const entries = mmrdataContainer ? mmrdataContainer.querySelectorAll(".mmrdata-entry") : [];
          if (entries.length === 0) {
            throw new Error("At least one MMR data entry is required.");
          }

          const mmrdata = [];
          entries.forEach((entry, i) => {
            const labelInput = entry.querySelector(".mmrdata-label");
            const mimetypeInput = entry.querySelector(".mmrdata-mimetype");
            const messageInput = entry.querySelector(".mmrdata-message");
            const entryLabel = labelInput ? labelInput.value.trim() : "";
            const entryMimetype = mimetypeInput ? mimetypeInput.value.trim() : "text/plain";
            const entryMessage = messageInput ? messageInput.value.trim() : "";

            if (!entryLabel) throw new Error(`Entry ${i + 1}: Label (VDXF key) is required.`);
            if (!entryMessage) throw new Error(`Entry ${i + 1}: Message is required.`);

            mmrdata.push({
              flags: 0,
              label: entryLabel,
              mimetype: entryMimetype || "text/plain",
              message: entryMessage
            });
          });

          createAttestationBtn.disabled = true;
          if (attestationStatus) setStatus(attestationStatus, "Creating attestation...");

          const response = await fetch("api/create-attestation", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              signingId,
              encryptToAddress,
              attestationLabel: label,
              mmrdata
            })
          });

          const data = await response.json().catch(() => ({}));
          if (!response.ok) {
            throw new Error(data.error || "Failed to create attestation.");
          }

          // Put the resulting DataDescriptor into the Signable Objects field
          if (signableObjectsTextarea) {
            const currentText = signableObjectsTextarea.value.trim();
            let currentArray = [];
            if (currentText && currentText !== "[]") {
              try {
                const parsed = JSON.parse(currentText);
                if (Array.isArray(parsed)) currentArray = parsed;
              } catch (_) {
                // If current content isn't valid JSON array, replace it entirely
              }
            }
            currentArray.push(data.signableObject);
            signableObjectsTextarea.value = JSON.stringify(currentArray, null, 2);
          }

          if (attestationStatus) setStatus(attestationStatus, "Attestation created and added to Signable Objects.");
          setTimeout(() => { if (attestationStatus) setStatus(attestationStatus, ""); }, 4000);
          resetSignature();
        } catch (err) {
          const message = err instanceof Error ? err.message : "Unexpected error.";
          if (attestationError) { attestationError.textContent = message; attestationError.hidden = false; }
          if (attestationStatus) setStatus(attestationStatus, "");
        } finally {
          createAttestationBtn.disabled = false;
        }
      });
    }
    // ── End Attestation Builder ──────────────────────────────────────────

    if (flagHasUrlCheckbox) {
      flagHasUrlCheckbox.addEventListener("change", () => {
        toggleConditionalFields();
        toggleDatahashVisibility();
        resetSignature();
      });
    }
    if (downloadUrlInput) {
      downloadUrlInput.addEventListener("input", () => {
        if (flagHasUrlCheckbox?.checked) {
          updateSignableObjectsWithUrl();
        }
        resetSignature();
      });
    }
    if (datahashInput) {
      datahashInput.addEventListener("input", () => {
        if (flagHasUrlCheckbox?.checked) {
          updateSignableObjectsWithUrl();
        }
        resetSignature();
      });
    }
    toggleConditionalFields();
    toggleDatahashVisibility();

    // Reset signature when inputs change
    const inputsToWatch = [
      "data-packet-signable-objects",
      "data-packet-statements",
      "data-packet-request-id",
      "data-packet-download-url",
      "data-packet-datahash",
      "data-packet-recipient-identity"
    ];
    inputsToWatch.forEach((id) => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener("input", resetSignature);
      }
    });

    // Also reset when flag checkboxes change (except has-signature itself)
    const flagsToWatch = [
      "data-packet-flag-has-request-id",
      "data-packet-flag-has-statements",
      "data-packet-flag-for-users-signature",
      "data-packet-flag-for-transmittal",
      "data-packet-flag-has-url"
    ];
    flagsToWatch.forEach((id) => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener("change", resetSignature);
      }
    });

    // Sign button handler
    if (signButton) {
      signButton.addEventListener("click", async () => {
        clearError(errorEl);
        if (signStatus) setStatus(signStatus, "Signing...");
        signButton.disabled = true;

        try {
          const signingId = getGlobalSigningId();
          if (!signingId) {
            throw new Error("Signing ID is required (set in the global header above).");
          }

          const flagHasRequestId = isChecked("data-packet-flag-has-request-id");
          const flagHasStatements = isChecked("data-packet-flag-has-statements");
          const flagHasSignature = isChecked("data-packet-flag-has-signature");
          const flagForUsersSignature = isChecked("data-packet-flag-for-users-signature");
          const flagForTransmittalToUser = isChecked("data-packet-flag-for-transmittal");
          const flagHasUrlForDownload = isChecked("data-packet-flag-has-url");

          const signableObjectsText = getInputValue("data-packet-signable-objects");
          const statementsText = getInputValue("data-packet-statements");
          const requestId = getInputValue("data-packet-request-id").trim() || undefined;
          const downloadUrl = getInputValue("data-packet-download-url").trim() || undefined;
          const dataHash = getInputValue("data-packet-datahash").trim() || undefined;

          const signableObjects = parseJsonField(signableObjectsText, "Signable Objects JSON", false);
          const statements = parseJsonField(statementsText, "Statements JSON", false);

          if (flagHasStatements && (!statements || !Array.isArray(statements) || statements.length === 0)) {
            throw new Error("Statements are required when 'Has Statements' flag is checked.");
          }

          if (flagHasRequestId && !requestId) {
            throw new Error("Request ID is required when 'Has Request ID' flag is checked.");
          }

          if (flagHasUrlForDownload && !downloadUrl) {
            throw new Error("Download URL is required when 'Has URL for Download' flag is checked.");
          }

          // Validate dataHash if provided
          if (dataHash && !/^[0-9a-fA-F]{64}$/.test(dataHash)) {
            throw new Error("Data hash must be exactly 32 bytes (64 hex characters).");
          }

          const payload = {
            signingId,
            flagHasRequestId,
            flagHasStatements,
            flagHasSignature,
            flagForUsersSignature,
            flagForTransmittalToUser,
            flagHasUrlForDownload,
            signableObjects,
            statements,
            requestId,
            downloadUrl,
            dataHash
          };

          const response = await fetch("api/sign-data-packet", {
            method: "POST",
            headers: {
              "Content-Type": "application/json"
            },
            body: JSON.stringify(payload)
          });

          const data = await response.json().catch(() => ({}));
          if (!response.ok) {
            throw new Error(data.error || "Failed to sign data packet.");
          }

          dataPacketSignatureData = data.signatureData;
          if (signatureJsonEl) {
            signatureJsonEl.value = JSON.stringify(data.signatureData, null, 2);
          }
          if (signatureResult) {
            signatureResult.hidden = false;
          }
          if (signStatus) setStatus(signStatus, "");
        } catch (error) {
          const message = error instanceof Error ? error.message : "Unexpected error.";
          showError(errorEl, message);
          if (signStatus) setStatus(signStatus, "");
        } finally {
          signButton.disabled = false;
        }
      });
    }

    setupRequestIdGenerator(requestIdInput, requestIdGenerateButton, statusEl, errorEl);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      clearError(errorEl);
      resultEl.hidden = true;
      setStatus(statusEl, "Generating QR code...");
      submitButton.disabled = true;

      try {
        // Check if signature is required but not present
        const flagHasSignature = isChecked("data-packet-flag-has-signature");
        if (flagHasSignature && !dataPacketSignatureData) {
          throw new Error("You must sign the DataPacket before generating the QR code when 'Has Signature' is checked.");
        }
        const signingId = getGlobalSigningId();
        if (!signingId) {
          throw new Error("Signing ID is required (set in the global header above).");
        }

        const flagHasRequestId = isChecked("data-packet-flag-has-request-id");
        const flagHasStatements = isChecked("data-packet-flag-has-statements");
        const flagForUsersSignature = isChecked("data-packet-flag-for-users-signature");
        const flagForTransmittalToUser = isChecked("data-packet-flag-for-transmittal");
        const flagHasUrlForDownload = isChecked("data-packet-flag-has-url");

        const signableObjectsText = getInputValue("data-packet-signable-objects");
        const statementsText = getInputValue("data-packet-statements");
        const requestId = getInputValue("data-packet-request-id").trim() || undefined;
        const redirectsText = getInputValue("data-packet-redirects");
        const downloadUrl = getInputValue("data-packet-download-url").trim() || undefined;
        const dataHash = getInputValue("data-packet-datahash").trim() || undefined;

        const signableObjects = parseJsonField(signableObjectsText, "Signable Objects JSON", false);
        const statements = parseJsonField(statementsText, "Statements JSON", false);
        const redirects = parseJsonField(redirectsText, "Redirects JSON", false);

        if (flagHasStatements && (!statements || !Array.isArray(statements) || statements.length === 0)) {
          throw new Error("Statements are required when 'Has Statements' flag is checked.");
        }

        if (flagHasRequestId && !requestId) {
          throw new Error("Request ID is required when 'Has Request ID' flag is checked.");
        }

        if (flagHasUrlForDownload && !downloadUrl) {
          throw new Error("Download URL is required when 'Has URL for Download' flag is checked.");
        }

        if (flagForTransmittalToUser && !getInputValue("data-packet-recipient-identity").trim()) {
          throw new Error("Recipient Identity is required when 'For Transmittal to User' flag is checked.");
        }
        if (dataHash && !/^[0-9a-fA-F]{64}$/.test(dataHash)) {
          throw new Error("Data hash must be exactly 32 bytes (64 hex characters).");
        }

        const payload = {
          signingId,
          flagHasRequestId,
          flagHasStatements,
          flagHasSignature,
          flagForUsersSignature,
          flagForTransmittalToUser,
          flagHasUrlForDownload,
          signableObjects,
          statements,
          requestId,
          redirects,
          downloadUrl,
          dataHash,
          signature: flagHasSignature ? dataPacketSignatureData : undefined,
          recipientIdentity: flagForTransmittalToUser ? getInputValue("data-packet-recipient-identity").trim() : undefined
        };

        const response = await fetch("api/generate-data-packet-qr", {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify(payload)
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(data.error || "Failed to generate QR.");
        }

        qrImage.src = data.qrDataUrl;
        qrImage.alt = "QR Code for data packet request";
        deeplinkEl.value = data.deeplink;
        // Display parsed GenericRequest JSON
        const parsedJsonEl = document.getElementById("data-packet-parsed-json");
        if (parsedJsonEl && data.parsedRequest) {
          parsedJsonEl.textContent = JSON.stringify(data.parsedRequest, null, 2);
        }
        resultEl.hidden = false;
        setStatus(statusEl, "QR generated.");
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unexpected error.";
        showError(errorEl, message);
        setStatus(statusEl, "");
      } finally {
        submitButton.disabled = false;
      }
    });

    copyButton.addEventListener("click", async () => {
      if (!deeplinkEl.value) return;
      try {
        await navigator.clipboard.writeText(deeplinkEl.value);
        setStatus(statusEl, "Deeplink copied.");
        setTimeout(() => setStatus(statusEl, ""), 2000);
      } catch (error) {
        setStatus(statusEl, "Copy failed. Select and copy manually.");
      }
    });
  };

  // ── User Data Form ───────────────────────────────────────────────────

  const setupUserDataForm = () => {
    const form = document.getElementById("user-data-form");
    const statusEl = document.getElementById("user-data-status");
    const errorEl = document.getElementById("user-data-error");
    const resultEl = document.getElementById("user-data-result");
    const qrImage = document.getElementById("user-data-qr-image");
    const deeplinkEl = document.getElementById("user-data-deeplink");
    const copyButton = document.getElementById("user-data-copy-button");
    const submitButton = document.getElementById("user-data-submit-button");
    const requestIdInput = document.getElementById("user-data-request-id");
    const requestIdGenerateButton = document.getElementById("user-data-request-id-generate");
    const requestedKeysGroup = document.getElementById("user-data-requested-keys-group");
    const parsedJsonEl = document.getElementById("user-data-parsed-json");

    if (
      !form ||
      !statusEl ||
      !errorEl ||
      !resultEl ||
      !qrImage ||
      !deeplinkEl ||
      !copyButton ||
      !submitButton
    ) {
      return;
    }

    // Toggle requested keys visibility based on data type selection
    const toggleRequestedKeysVisibility = () => {
      const selectedDataType = form.querySelector('input[name="dataType"]:checked');
      const isPartialData = selectedDataType && selectedDataType.value === "2";
      if (requestedKeysGroup) {
        requestedKeysGroup.hidden = !isPartialData;
      }
    };

    // Add event listeners for data type radio buttons
    const dataTypeRadios = form.querySelectorAll('input[name="dataType"]');
    dataTypeRadios.forEach((radio) => {
      radio.addEventListener("change", toggleRequestedKeysVisibility);
    });
    toggleRequestedKeysVisibility();

    setupRequestIdGenerator(requestIdInput, requestIdGenerateButton, statusEl, errorEl);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      clearError(errorEl);
      resultEl.hidden = true;
      setStatus(statusEl, "Generating QR code...");
      submitButton.disabled = true;

      try {
        const signingId = getGlobalSigningId();
        if (!signingId) {
          throw new Error("Signing ID is required (set in the global header above).");
        }

        const selectedDataType = form.querySelector('input[name="dataType"]:checked');
        const selectedRequestType = form.querySelector('input[name="requestType"]:checked');
        
        const dataType = selectedDataType ? Number(selectedDataType.value) : 1;
        const requestType = selectedRequestType ? Number(selectedRequestType.value) : 1;
        
        const searchDataKey = getInputValue("user-data-search-key").trim();
        if (!searchDataKey) {
          throw new Error("Search Data Key is required. Provide the i-address of the VDXF key to search for.");
        }

        const recipientIdentity = getInputValue("user-data-recipient-identity").trim();
        if (!recipientIdentity) {
          throw new Error("Recipient Identity is required. Enter the VerusID (e.g. user@) whose data you want.");
        }

        const searchDataValue = getInputValue("user-data-search-value").trim();
        const signer = getInputValue("user-data-signer").trim() || undefined;
        const requestedKeysText = getInputValue("user-data-requested-keys");
        const requestId = getInputValue("user-data-request-id").trim() || undefined;
        const redirectsText = getInputValue("user-data-redirects");
        const encryptToZAddress = getInputValue("user-data-zaddress").trim() || undefined;
        if (encryptToZAddress && !encryptToZAddress.startsWith("zs1")) {
          throw new Error("Z-address must start with 'zs1'.");
        }

        const requestedKeys = parseJsonField(requestedKeysText, "Requested Keys JSON", false);
        const redirects = parseJsonField(redirectsText, "Redirects JSON", false);

        // Validate redirects are present
        if (!redirects || !Array.isArray(redirects) || redirects.length === 0) {
          throw new Error("At least one Redirect URI is required. The wallet sends the user's data back to this URL.");
        }

        // Validate requested keys for Partial Data
        if (dataType === 2) {
          if (!requestedKeys || !Array.isArray(requestedKeys) || requestedKeys.length === 0) {
            throw new Error("Requested Keys are required for Partial Data. Provide a JSON array of VDXF key i-addresses.");
          }
        }
        if (dataType !== 2 && requestedKeys && Array.isArray(requestedKeys) && requestedKeys.length > 0) {
          throw new Error("Requested Keys can only be used with Partial Data type.");
        }

        const payload = {
          signingId,
          dataType,
          requestType,
          searchDataKey,
          searchDataValue: searchDataKey ? searchDataValue : undefined,
          signer,
          requestedKeys: dataType === 2 ? requestedKeys : undefined,
          requestId,
          redirects,
          recipientIdentity,
          encryptToZAddress
        };

        const response = await fetch("api/generate-user-data-qr", {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify(payload)
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(data.error || "Failed to generate QR.");
        }

        qrImage.src = data.qrDataUrl;
        qrImage.alt = "QR Code for user data request";
        deeplinkEl.value = data.deeplink;
        if (parsedJsonEl) {
          parsedJsonEl.textContent = JSON.stringify(data.parsedRequest, null, 2);
        }
        resultEl.hidden = false;
        setStatus(statusEl, "QR generated.");
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unexpected error.";
        showError(errorEl, message);
        setStatus(statusEl, "");
      } finally {
        submitButton.disabled = false;
      }
    });

    copyButton.addEventListener("click", async () => {
      if (!deeplinkEl.value) return;
      try {
        await navigator.clipboard.writeText(deeplinkEl.value);
        setStatus(statusEl, "Deeplink copied.");
        setTimeout(() => setStatus(statusEl, ""), 2000);
      } catch (error) {
        setStatus(statusEl, "Copy failed. Select and copy manually.");
      }
    });
  };

  // ── Create Attestation Tab ────────────────────────────────────────────

  const setupCreateAttestationForm = () => {
    const form = document.getElementById("create-attestation-form");
    const statusEl = document.getElementById("ca-status");
    const errorEl = document.getElementById("ca-error");
    const resultEl = document.getElementById("ca-result");
    const qrImage = document.getElementById("ca-qr-image");
    const deeplinkEl = document.getElementById("ca-deeplink");
    const copyButton = document.getElementById("ca-copy-btn");
    const submitButton = document.getElementById("ca-submit-btn");
    const requestIdInput = document.getElementById("ca-request-id");
    const requestIdGenerateButton = document.getElementById("ca-request-id-generate");
    const recipientIdentityInput = document.getElementById("ca-recipient-identity");
    const attestationLabelInput = document.getElementById("ca-attestation-label");
    const zAddressSelect = document.getElementById("ca-z-address");
    const zAddressRefresh = document.getElementById("ca-z-address-refresh");
    const signableObjectsTextarea = document.getElementById("ca-signable-objects");
    const downloadUrlInput = document.getElementById("ca-download-url");
    const datahashInput = document.getElementById("ca-datahash");
    const fetchHashButton = document.getElementById("ca-fetch-hash-btn");
    const fetchHashStatus = document.getElementById("ca-fetch-hash-status");
    const fetchHashError = document.getElementById("ca-fetch-hash-error");
    const createAttestationBtn = document.getElementById("ca-create-attestation-btn");
    const attestationStatus = document.getElementById("ca-attestation-status");
    const attestationError = document.getElementById("ca-attestation-error");
    const extraFieldSelect = document.getElementById("ca-extra-field-select");
    const addExtraFieldBtn = document.getElementById("ca-add-extra-field");
    const extraFieldsContainer = document.getElementById("ca-extra-fields-container");
    // Pastebin data display elements
    const pastebinDataSection = document.getElementById("ca-pastebin-data-section");
    const pastebinJsonEl = document.getElementById("ca-pastebin-json");
    const pastebinHexEl = document.getElementById("ca-pastebin-hex");
    const pastebinHashEl = document.getElementById("ca-pastebin-hash");
    const copyPastebinHexBtn = document.getElementById("ca-copy-pastebin-hex");
    const copyPastebinHashBtn = document.getElementById("ca-copy-pastebin-hash");


    if (!form || !statusEl || !errorEl || !resultEl || !qrImage || !deeplinkEl || !copyButton || !submitButton) {
      return;
    }

    // Auto-generate request ID on load
    const autoGenerateRequestId = async () => {
      if (requestIdInput && !requestIdInput.value.trim()) {
        try {
          requestIdInput.value = await generateRequestId();
        } catch (e) {
          console.error("Failed to auto-generate request ID:", e);
        }
      }
    };
    autoGenerateRequestId();

    // Setup request ID regeneration
    setupRequestIdGenerator(requestIdInput, requestIdGenerateButton, statusEl, errorEl);

    // Load z-addresses
    const loadZAddresses = async () => {
      if (!zAddressSelect) return;
      zAddressSelect.innerHTML = '<option value="">Loading...</option>';
      try {
        const resp = await fetch("api/z-addresses");
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Failed to load z-addresses.");
        const addresses = data.addresses || [];
        if (addresses.length === 0) {
          zAddressSelect.innerHTML = '<option value="">No z-addresses available</option>';
        } else {
          zAddressSelect.innerHTML = addresses.map(
            (addr) => `<option value="${addr}">${addr}</option>`
          ).join("");
        }
      } catch (err) {
        zAddressSelect.innerHTML = '<option value="">Error loading addresses</option>';
        console.error("Failed to load z-addresses:", err);
      }
    };
    loadZAddresses();
    if (zAddressRefresh) {
      zAddressRefresh.addEventListener("click", loadZAddresses);
    }

    // Auto-fill Attestor (from global Signing ID) and Recipient fields
    const caFieldAttestor = document.getElementById("ca-field-attestor");
    const caFieldRecipient = document.getElementById("ca-field-recipient");
    const globalSigningIdSelect = document.getElementById("global-signing-id-select");
    const globalSigningIdInput = document.getElementById("global-signing-id");

    const getSigningIdFullyQualifiedName = () => {
      if (globalSigningIdSelect && globalSigningIdSelect.value) {
        const selectedOption = globalSigningIdSelect.options[globalSigningIdSelect.selectedIndex];
        if (selectedOption && selectedOption.textContent) {
          // Option text is "name@ (iAddress)" — extract the "name@" part
          const match = selectedOption.textContent.match(/^(.+@)\s*\(/);
          if (match) return match[1];
        }
      }
      // Fallback: return the raw input value (i-address) if no dropdown match
      return getGlobalSigningId();
    };

    const syncAutoFields = () => {
      if (caFieldAttestor) caFieldAttestor.value = getSigningIdFullyQualifiedName();
      if (caFieldRecipient && recipientIdentityInput) caFieldRecipient.value = recipientIdentityInput.value.trim();
    };
    // Sync on load
    syncAutoFields();
    // Sync when global signing ID or recipient changes
    if (globalSigningIdSelect) globalSigningIdSelect.addEventListener("change", syncAutoFields);
    if (globalSigningIdInput) globalSigningIdInput.addEventListener("input", syncAutoFields);
    if (recipientIdentityInput) recipientIdentityInput.addEventListener("input", syncAutoFields);

    // Extra field name mappings
    const extraFieldNames = {
      "iLB8SG7ErJtTYcG1f4w9RLuMJPpAsjFkiL": "First Name",
      "iKRmfy4xgjWQyPdXYie6dJezRXF4aKdbHB": "Last Name",
      "iHG6ALRUPyRcgJMsPqBmvUCZxe4PrMfgej": "Middle Name",
      "iAQY8o4HwupzcJAw9aBtFwgrvWZGQStkge": "Phone Number",
      "iJ4pq4DCymfbu8SAuXyNhasLeSHFNKPr23": "Email",
      "iEUYNTkw6kFhZWto7vyTpQqtdRL7eoKZY2": "Nationality",
      "i9jHPJokwnLoCQ83P6jqezCcEZUD1g34B9": "Ethnicity",
      "iMzGK44r6SNkzi3N3AmcZBtuysPvgYiRiT": "Weight",
      "i9A1fD5sVwFFXzEmCJWSRDqN94PXp9oNaS": "Home Address",
      "i5BJAwQbrP4Bht8gUpoqSrovuBwfRc6jiv": "Home Address Street1",
      "iMx71C14hrBoWD3yyhYChmhJEw4Kqw1zj4": "Home Address Street2",
      "i75ZpW5T6wgQEMVxyvqHT9ZaV4fjsQ7kws": "Home Address City",
      "iRkYck3JowdFWmrM6VUAS8Wtpmxds2fLXS": "Home Address Region",
      "iAL2FRG8PVi18fN8MatjXhV1YkuZr7PM4T": "Home Address Postcode",
      "iABYGvas6uUDk9ejCkfCVLvE9PPJXgyCKX": "Home Address Country",
      "iQrnvbCNWMaG6PjTmeXzrcuAXKsMzmNJWA": "ID Number Value",
      "iSSZX5yUdQh7zLf1gUewH5rVfbXtSq2c4s": "ID Number Type",
      "i5Xgd7Aqds922eE8FDBUsKHSgiig39AnfS": "Account ID",
      "iNKVUvr5GzdCHgybMauK11DdZZUyWE3pe3": "Account UserID",
      "i42uTbJmVBcPacY3Ak1g95LBg5rBBntQby": "Account Created At",
      "iRJTZj7osY5EYA7pd7K3UcJVAApkvodDjZ": "Account Completed At",
      "iGU6RCWyjU1sscCPLN77XhTESJ21JCTNxF": "Account Previous Attempt ID",
      "i92YkV3FVGZfp5Ep3j1sfQUgqUS37M9v82": "Account Shareable URL",
      "iL5diuVsHAG5DLVeyc8XYdEXR6fFro5G7s": "Account Template ID",
      "i7eBZNzKrgFov6c2Sx2QecyEmPq2Mc4BGe": "Account Template Version",
      "iJf3EbihEtdEpJjbQ6PgUaL3GxDgZRzSWk": "Account Status",
      "iHPD8vB7jhtbuqPkUqzheqcZdfAfHUFVzM": "Over 18",
      "iDuForPTZFeFBAgDX1HyrP3d6of7wzrRaS": "Over 25",
      "iShgSBdiYDQnVwgNcDnSbNYHGU6CTwBDb1": "Gender",
      "iLmLmsFMTUm4dd2iMuMe4xaMC8VSZN9soP": "Height",
      "iRo2XT8tcMtLTpuPJ6V5WxbnVWa2CrcdsJ": "Eye Color",
      "i8MhqW3ejupmV1M5UyhyhG13dkS8A7g7zg": "Verification Status",
      "i8SSgM1z7XVoCtoP9CCsMms3zCndaNjtCe": "Personal Details",
      "iRLT8V9NN178CvZQusJSHuyuFC2fD2QmE3": "Contact Details",
      "iGmiLZ7J6GjxjZ4rkSMsDzyyvWtmMBjnbo": "Location",
      "i8DUrZJJRjNQMJNeJ3Ti6pbpKPJ55LECyJ": "Banking Details",
      "iCm3ERZoUw2ze1P11QyRUtvhKYovCWFXbT": "Documents",
      "i4uE1EvnDbq9WGhF5UbBr6fbxNLsgk1eZ3": "Requesting IP Address"
    };

    // Add extra field button
    if (addExtraFieldBtn && extraFieldSelect && extraFieldsContainer) {
      addExtraFieldBtn.addEventListener("click", () => {
        const selectedKey = extraFieldSelect.value;
        if (!selectedKey) return;
        const fieldName = extraFieldNames[selectedKey] || selectedKey;

        // Check if already added
        if (extraFieldsContainer.querySelector(`[data-vdxf-key="${selectedKey}"]`)) {
          return; // Already exists
        }

        const entry = document.createElement("div");
        entry.className = "ca-field-entry ca-extra-field";
        entry.setAttribute("data-vdxf-key", selectedKey);
        entry.innerHTML = `
          <label style="display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap;">
            <span style="min-width: 180px;">${fieldName}</span>
            <input class="ca-field-value" type="text" placeholder="Enter value" style="flex: 1; min-width: 200px;" />
            <button type="button" class="ca-remove-extra" title="Remove" style="flex: 0 0 auto;">&times;</button>
          </label>
          <span class="help" style="margin-left: 0;">${selectedKey}</span>
        `;
        extraFieldsContainer.appendChild(entry);

        // Reset the dropdown
        extraFieldSelect.value = "";
      });

      // Remove extra field (event delegation)
      extraFieldsContainer.addEventListener("click", (e) => {
        if (e.target && e.target.classList && e.target.classList.contains("ca-remove-extra")) {
          e.target.closest(".ca-extra-field").remove();
        }
      });
    }

    // Fetch & Hash button
    if (fetchHashButton) {
      fetchHashButton.addEventListener("click", async () => {
        if (fetchHashError) { fetchHashError.textContent = ""; fetchHashError.hidden = true; }
        if (fetchHashStatus) setStatus(fetchHashStatus, "");

        const url = downloadUrlInput?.value.trim();
        if (!url) {
          if (fetchHashError) { fetchHashError.textContent = "Enter a Download URL first."; fetchHashError.hidden = false; }
          return;
        }

        fetchHashButton.disabled = true;
        if (fetchHashStatus) setStatus(fetchHashStatus, "Fetching & hashing...");

        try {
          const response = await fetch("api/fetch-and-hash-url", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url })
          });
          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(data.error || "Failed to fetch and hash URL.");

          if (datahashInput) {
            datahashInput.value = data.dataHash;
          }
          if (fetchHashStatus) setStatus(fetchHashStatus, "Hash generated.");
          setTimeout(() => { if (fetchHashStatus) setStatus(fetchHashStatus, ""); }, 3000);
        } catch (error) {
          const message = error instanceof Error ? error.message : "Unexpected error.";
          if (fetchHashError) { fetchHashError.textContent = message; fetchHashError.hidden = false; }
          if (fetchHashStatus) setStatus(fetchHashStatus, "");
        } finally {
          fetchHashButton.disabled = false;
        }
      });
    }

    // Create Attestation button
    if (createAttestationBtn) {
      createAttestationBtn.addEventListener("click", async () => {
        if (attestationError) { attestationError.textContent = ""; attestationError.hidden = true; }
        if (attestationStatus) setStatus(attestationStatus, "");

        // Sync auto-filled fields before submitting
        syncAutoFields();

        try {
          const signingId = getGlobalSigningId();
          if (!signingId) throw new Error("Signing ID is required (set in the global header above).");

          const label = attestationLabelInput ? attestationLabelInput.value.trim() : "";
          if (!label) throw new Error("Attestation Label is required.");

          const encryptToAddress = zAddressSelect ? zAddressSelect.value : "";
          if (!encryptToAddress) throw new Error("Select an encrypt-to z-address. Click Refresh if the list is empty.");

          // Gather all fields (default + extra)
          const allFieldEntries = form.querySelectorAll(".ca-field-entry");
          const mmrdata = [];
          allFieldEntries.forEach((entry, i) => {
            const vdxfKey = entry.getAttribute("data-vdxf-key");
            const valueInput = entry.querySelector(".ca-field-value");
            const value = valueInput ? valueInput.value.trim() : "";

            if (value && vdxfKey) {
              mmrdata.push({
                flags: 0,
                label: vdxfKey,
                mimetype: "text/plain",
                message: value
              });
            }
          });

          if (mmrdata.length === 0) {
            throw new Error("At least one identity field must be filled in.");
          }

          createAttestationBtn.disabled = true;
          if (attestationStatus) setStatus(attestationStatus, "Creating attestation...");

          const response = await fetch("api/create-attestation-tab", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              signingId,
              encryptToAddress,
              attestationLabel: label,
              mmrdata
            })
          });

          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(data.error || "Failed to create attestation.");

          // Display the pastebin data (JSON, hex, hash)
          if (pastebinJsonEl && data.pastebinJson) {
            pastebinJsonEl.textContent = JSON.stringify(data.pastebinJson, null, 2);
          }
          if (pastebinHexEl && data.pastebinHex) {
            pastebinHexEl.value = data.pastebinHex;
          }
          if (pastebinHashEl && data.pastebinHash) {
            pastebinHashEl.value = data.pastebinHash;
          }
          // Auto-fill the data hash field with the pastebin hash
          if (datahashInput && data.pastebinHash) {
            datahashInput.value = data.pastebinHash;
          }

          // Auto-store attestation hex on server and populate download URL
          if (data.pastebinHex && downloadUrlInput) {
            try {
              if (attestationStatus) setStatus(attestationStatus, "Storing attestation data...");
              const storeResp = await fetch("api/store-attestation", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ hex: data.pastebinHex })
              });
              const storeData = await storeResp.json().catch(() => ({}));
              if (storeResp.ok && storeData.id) {
                // Build the download URL using the <base href> so it works behind reverse proxies
                downloadUrlInput.value = new URL("attestation/" + storeData.id, document.baseURI).href;
              }
            } catch (storeErr) {
              console.error("Failed to auto-store attestation:", storeErr);
            }
          }

          if (pastebinDataSection) {
            pastebinDataSection.hidden = false;
          }

          // Also populate signableObjects for reference (not used in QR anymore)
          if (signableObjectsTextarea) {
            signableObjectsTextarea.value = JSON.stringify(data.pastebinJson || {}, null, 2);
          }

          if (attestationStatus) setStatus(attestationStatus, "Attestation created and added to Signable Objects.");
          setTimeout(() => { if (attestationStatus) setStatus(attestationStatus, ""); }, 4000);
        } catch (err) {
          const message = err instanceof Error ? err.message : "Unexpected error.";
          if (attestationError) { attestationError.textContent = message; attestationError.hidden = false; }
          if (attestationStatus) setStatus(attestationStatus, "");
        } finally {
          createAttestationBtn.disabled = false;
        }
      });
    }

    // Generate QR submit
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      clearError(errorEl);
      resultEl.hidden = true;
      setStatus(statusEl, "Generating QR code...");
      submitButton.disabled = true;

      try {
        const signingId = getGlobalSigningId();
        if (!signingId) throw new Error("Signing ID is required (set in the global header above).");

        const requestId = getInputValue("ca-request-id").trim();
        if (!requestId) throw new Error("Request ID is required.");

        const recipientIdentity = getInputValue("ca-recipient-identity").trim();
        if (!recipientIdentity) throw new Error("Recipient Identity is required.");

        const downloadUrl = getInputValue("ca-download-url").trim() || undefined;
        const dataHash = getInputValue("ca-datahash").trim() || undefined;
        const redirectsText = getInputValue("ca-redirects");
        const redirects = parseJsonField(redirectsText, "Redirects JSON", false);

        if (dataHash && !/^[0-9a-fA-F]{64}$/.test(dataHash)) {
          throw new Error("Data hash must be exactly 32 bytes (64 hex characters).");
        }

        const payload = {
          signingId,
          requestId,
          redirects,
          downloadUrl,
          dataHash,
          recipientIdentity
        };

        const response = await fetch("api/generate-attestation-qr", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "Failed to generate QR.");

        qrImage.src = data.qrDataUrl;
        qrImage.alt = "QR Code for attestation data packet";
        deeplinkEl.value = data.deeplink;

        const parsedJsonEl = document.getElementById("ca-parsed-json");
        if (parsedJsonEl && data.parsedRequest) {
          parsedJsonEl.textContent = JSON.stringify(data.parsedRequest, null, 2);
        }
        resultEl.hidden = false;

        const verifiedMsg = data.deeplinkVerified
          ? "QR generated. Deeplink round-trip verified."
          : "QR generated. Warning: deeplink verification not confirmed.";
        setStatus(statusEl, verifiedMsg);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unexpected error.";
        showError(errorEl, message);
        setStatus(statusEl, "");
      } finally {
        submitButton.disabled = false;
      }
    });

    // Copy deeplink
    copyButton.addEventListener("click", async () => {
      if (!deeplinkEl.value) return;
      try {
        await navigator.clipboard.writeText(deeplinkEl.value);
        setStatus(statusEl, "Deeplink copied.");
        setTimeout(() => setStatus(statusEl, ""), 2000);
      } catch (error) {
        setStatus(statusEl, "Copy failed. Select and copy manually.");
      }
    });

    // Copy pastebin hex
    if (copyPastebinHexBtn && pastebinHexEl) {
      copyPastebinHexBtn.addEventListener("click", async () => {
        if (!pastebinHexEl.value) return;
        try {
          await navigator.clipboard.writeText(pastebinHexEl.value);
          copyPastebinHexBtn.textContent = "Copied!";
          setTimeout(() => { copyPastebinHexBtn.textContent = "Copy hex"; }, 2000);
        } catch (error) {
          copyPastebinHexBtn.textContent = "Copy failed";
          setTimeout(() => { copyPastebinHexBtn.textContent = "Copy hex"; }, 2000);
        }
      });
    }

    // Copy pastebin hash
    if (copyPastebinHashBtn && pastebinHashEl) {
      copyPastebinHashBtn.addEventListener("click", async () => {
        if (!pastebinHashEl.value) return;
        try {
          await navigator.clipboard.writeText(pastebinHashEl.value);
          copyPastebinHashBtn.textContent = "Copied!";
          setTimeout(() => { copyPastebinHashBtn.textContent = "Copy hash"; }, 2000);
        } catch (error) {
          copyPastebinHashBtn.textContent = "Copy failed";
          setTimeout(() => { copyPastebinHashBtn.textContent = "Copy hash"; }, 2000);
        }
      });
    }

  };

  // ── Init ─────────────────────────────────────────────────────────────

  setupTabs();
  setupUpdateForm();
  setupAuthForm();
  setupInvoiceForm();
  setupAppEncryptionForm();
  setupDataPacketForm();
  setupUserDataForm();
  setupCreateAttestationForm();
  setupCopyButtons();
  wireGlobalSigningIdDropdown();
  loadIdentities();
  wireCurrencySearch();
  loadCurrencies();
})();
