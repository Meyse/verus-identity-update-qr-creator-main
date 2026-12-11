// Examples for the "Start from an example" row, per request kind.
// Values come from the old field reference. Each example starts from the form defaults.
// set: element id -> string (value) or boolean (checkbox); "radio:<name>" -> value.
// "@wallet-zaddr" means the first z-address of the daemon's wallet.
// click: buttons to press after the values are set (for example, Generate request ID).
(function (root) {
  const REDIRECTS_BOTH = '[{"type":"1","uri":"https://www.verus.io"},{"type":"2","uri":"https://api.example.com/callback"}]';
  const ZADDR = "@wallet-zaddr";
  const MMR_MULTIMAP = JSON.stringify({
    iP2cgAhoWvJr28BhJiTQPD7KBqAXbJNYeW: {
      data: {
        createmmr: true,
        mmrdata: [{ message: '{"rail_transport": 43326.71}' }],
        mmrhashtype: "sha256",
        hashtype: "sha256"
      }
    }
  }, null, 2);

  const examples = {
    update: [
      { name: "Change the name", set: { "update-identity-changes": '{\n  "name": "player7"\n}', "update-enable-content-multimap": false } },
      { name: "Add MMR data", set: { "update-identity-changes": '{\n  "name": "player7"\n}', "update-enable-content-multimap": true, "update-content-multimap": MMR_MULTIMAP } },
      { name: "Add a hex value", set: { "update-identity-changes": '{\n  "name": "player7"\n}', "update-enable-content-multimap": true, "update-content-multimap": '{\n  "iB9w3n2QiKXKhs8xHny5PLjNGBtdJqKTTx": "6868686868686868686868686868686868686868"\n}' } }
    ],
    auth: [
      { name: "Sign in", click: ["auth-request-id-generate"] },
      { name: "Sign in with redirects", set: { "auth-redirects": REDIRECTS_BOTH }, click: ["auth-request-id-generate"] },
      { name: "Only one ID may sign in", set: { "auth-recipient-constraint-type": "1", "auth-recipient-constraint-identity": "iJitWFN8PY37GrBVtF38HyftG8WohWipbL" }, click: ["auth-request-id-generate"] }
    ],
    invoice: [
      { name: "1 VRSCTEST to an R-address", set: { "invoice-currency-id-select": "iJhCezBExJHvtyH3fGhNnt2NhU4Ztkf2yq", "invoice-amount": "1", "invoice-destination-type": "pkh", "invoice-destination-address": "R9J8E2no2HVjQmzX6Ntes2ShSGcn7WiRcx" } },
      { name: "Payer chooses the amount", set: { "invoice-currency-id-select": "iJhCezBExJHvtyH3fGhNnt2NhU4Ztkf2yq", "invoice-accepts-any-amount": true, "invoice-destination-type": "pkh", "invoice-destination-address": "R9J8E2no2HVjQmzX6Ntes2ShSGcn7WiRcx" } },
      { name: "Unsigned, 0.5 VRSCTEST", set: { "invoice-signed": false, "invoice-currency-id-select": "iJhCezBExJHvtyH3fGhNnt2NhU4Ztkf2yq", "invoice-amount": "0.5", "invoice-destination-type": "pkh", "invoice-destination-address": "R9J8E2no2HVjQmzX6Ntes2ShSGcn7WiRcx" } }
    ],
    "app-encryption": [
      { name: "Default key", click: ["app-encryption-request-id-generate"] },
      { name: "Next key (number 1)", set: { "app-encryption-derivation-number": "1" }, click: ["app-encryption-request-id-generate"] },
      { name: "Also return the ESK", set: { "app-encryption-return-esk": true, "app-encryption-zaddress": ZADDR, "app-encryption-redirects": '[{"type":"2","uri":"https://example.com/callback"}]' }, click: ["app-encryption-request-id-generate"] }
    ],
    "data-packet": [
      { name: "For the user's signature", set: { "data-packet-signable-objects": '[{"version": 1, "label": "example", "objectdata": "0011223344aabbcc"}]', "data-packet-flag-for-users-signature": true } },
      { name: "With statements", set: { "data-packet-flag-has-statements": true, "data-packet-statements": '["Statement 1", "Statement 2"]' } },
      { name: "With request ID", set: { "data-packet-flag-has-request-id": true }, click: ["data-packet-request-id-generate"] }
    ],
    "user-data": [
      { name: "Credential for Verus Mobile", set: { "radio:dataType": "1", "radio:requestType": "3", "user-data-search-key": "iEEjVkvM9Niz4u2WCr6QQzx1zpVSvDFub1", "user-data-search-value": "Valu Proof of Humanity", "user-data-recipient-identity": "alice@", "user-data-zaddress": ZADDR, "user-data-redirects": '[{"type": 2, "uri": "https://example.com/callback"}]' } },
      { name: "Full attestation", set: { "radio:dataType": "1", "radio:requestType": "1", "user-data-search-key": "iEEjVkvM9Niz4u2WCr6QQzx1zpVSvDFub1", "user-data-search-value": "Valu Proof of Humanity", "user-data-recipient-identity": "alice@", "user-data-redirects": '[{"type": 2, "uri": "https://example.com/callback"}]' } },
      { name: "Email and over 21 only", set: { "radio:dataType": "2", "radio:requestType": "3", "user-data-search-key": "iEEjVkvM9Niz4u2WCr6QQzx1zpVSvDFub1", "user-data-search-value": "Valu Proof of Humanity", "user-data-recipient-identity": "alice@", "user-data-requested-keys": '["iAXYYrZaipc4DAmAKXUFYZxavsf6uBJqaj", "iJ4pq4DCymfbu8SAuXyNhasLeSHFNKPr23"]', "user-data-redirects": '[{"type": 2, "uri": "https://example.com/callback"}]' } },
      { name: "All employment claims", set: { "radio:dataType": "3", "radio:requestType": "2", "user-data-search-key": "i3bgiLuaxTr6smF8q6xLG4jvvhF1mmrkM2", "user-data-search-value": "", "user-data-recipient-identity": "alice@", "user-data-redirects": '[{"type": 2, "uri": "https://example.com/callback"}]' } }
    ],
    "create-attestation": [
      { name: "Proof of identity", set: { "ca-recipient-identity": "alice@", "ca-attestation-label": "Identity Attestation", "ca-field-name": "Proof of Identity", "ca-field-dob": "1990/01/15", "ca-field-over21": "true" }, click: ["ca-request-id-generate"] },
      { name: "Over 21 only", set: { "ca-recipient-identity": "alice@", "ca-attestation-label": "Over 21 check", "ca-field-name": "Over 21", "ca-field-over21": "true" }, click: ["ca-request-id-generate"] }
    ]
  };

  root.QR_EXAMPLES = examples;
  if (typeof module !== "undefined" && module.exports) module.exports = examples;
})(typeof window !== "undefined" ? window : globalThis);
