// Examples for the credential lab's "Start from an example" row, per thing to make.
// set: element id -> value, applied in order (a template or credential resets the fields after it);
// "radio:<name>" -> the radio to check. fields: key names to tick for "Selected fields".
// The recipient is not set: it stays the one on the page.
(function (root) {
  const examples = {
    credential: [
      { name: "UK driving licence", set: { "lab-template": "uk-driving-licence" } },
      { name: "Proof of personhood", set: { "lab-template": "proof-of-personhood" } },
      { name: "Expired UK passport", set: { "lab-template": "uk-passport", "radio:lab-case": "expired" } },
      { name: "Wrong recipient", set: { "lab-template": "nl-passport", "radio:lab-case": "wrong-recipient" } }
    ],
    pass: [
      { name: "HumanPass", set: { "lab-template": "humanpass" } },
      { name: "Gym pass", set: { "lab-template": "gym-pass" } },
      { name: "Pass without logo image", set: { "lab-template": "student-pass", "radio:lab-case": "no-logo-image" } }
    ],
    ask: [
      {
        name: "Name from a proof of personhood signed by verification@",
        set: {
          "lab-ask-credential": "proof-of-personhood", "lab-ask-title": "Proof of personhood",
          "lab-ask-issuer": "iLDXrgGXHxQRaQ9x7AAWKortf7T98YZ1Tn", "radio:lab-ask-share": "fields", "lab-response": "post"
        },
        fields: ["ATTESTATION_NAME", "IDENTITY_FIRSTNAME", "IDENTITY_LASTNAME"]
      },
      { name: "Prove you are 18+", set: { "lab-ask-credential": "humanpass", "lab-request-type": "CREDENTIAL", "lab-response": "post" } },
      { name: "UK passport, by redirect", set: { "lab-ask-credential": "uk-passport", "lab-request-type": "CREDENTIAL", "lab-response": "redirect" } },
      { name: "Whole driving licence as Attestation", set: { "lab-ask-credential": "uk-driving-licence", "lab-request-type": "ATTESTATION" } }
    ]
  };

  root.QR_LAB_EXAMPLES = examples;
  if (typeof module !== "undefined" && module.exports) module.exports = examples;
})(typeof window !== "undefined" ? window : globalThis);
