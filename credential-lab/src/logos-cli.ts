import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./config.js";
import { issuerLogoPng, logoFile, LOGO_ISSUERS } from "./logos.js";

/** Writes every issuer logo to `logos/<name>.png` so a person can look at them. */
const dir = path.join(ROOT, "logos");
fs.mkdirSync(dir, { recursive: true });
for (const a of LOGO_ISSUERS) {
  const png = issuerLogoPng(a, a);
  fs.writeFileSync(path.join(dir, `${logoFile(a)}.png`), png);
  console.log(`logos/${logoFile(a)}.png  ${png.length} bytes`);
}
