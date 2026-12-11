// Examples for the credential lab's "Start from an example" row, per thing to make.
// set: element id -> value, applied in order (a template or request resets the fields after it);
// "radio:lab-case" -> the case. The recipient is not set: it stays the one on the page.
(function (root) {
  const examples = {
    credential: [
      { name: "UK driving licence", set: { "lab-template": "uk-driving-licence" } },
      { name: "Expired UK passport", set: { "lab-template": "uk-passport", "radio:lab-case": "expired" } },
      { name: "Wrong recipient", set: { "lab-template": "nl-passport", "radio:lab-case": "wrong-recipient" } }
    ],
    pass: [
      { name: "HumanPass", set: { "lab-template": "humanpass" } },
      { name: "Gym pass", set: { "lab-template": "gym-pass" } },
      { name: "Pass without logo image", set: { "lab-template": "student-pass", "radio:lab-case": "no-logo-image" } }
    ],
    ask: [
      { name: "Prove you are 18+", set: { "lab-ask": "prove-18", "lab-response": "post" } },
      { name: "Name, by redirect", set: { "lab-ask": "first-last-name", "lab-response": "redirect" } },
      { name: "Attestation (wallet refuses)", set: { "lab-ask": "whole-driving-licence", "lab-variant": "ATTESTATION FULL_DATA" } }
    ]
  };

  root.QR_LAB_EXAMPLES = examples;
  if (typeof module !== "undefined" && module.exports) module.exports = examples;
})(typeof window !== "undefined" ? window : globalThis);
