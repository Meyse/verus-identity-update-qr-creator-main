import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const VRSCTEST_SYSTEM_ID = "iJhCezBExJHvtyH3fGhNnt2NhU4Ztkf2yq";
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** Where outputs (manifests, QR codes, hosted data, responses) go. Tests set CREDENTIAL_LAB_OUT_DIR to a temporary folder. */
export const OUT_DIR = process.env.CREDENTIAL_LAB_OUT_DIR?.trim() || path.join(ROOT, "out");

export const HOST = process.env.HOST?.trim() || "127.0.0.1";
export const PORT = Number(process.env.PORT || 8790);
/** Origin written into the hosted-data URL inside each deeplink. The phone or simulator must reach it. */
export const PUBLIC_ORIGIN = (process.env.PUBLIC_ORIGIN?.trim() || `http://127.0.0.1:${PORT}`).replace(/\/$/, "");

export const DAEMON_CONF = process.env.VRSCTEST_CONF?.trim() ||
  path.join(os.homedir(), "Library", "Application Support", "Komodo", "vrsctest", "vrsctest.conf");

/**
 * LAB_PUBLIC=1: the lab answers every caller, also through a proxy (a hosted tool). Off by default: then only this
 * computer may make outputs. The lab still signs only on VRSCTEST, so any visitor can make it sign test outputs.
 */
export const LAB_PUBLIC = process.env.LAB_PUBLIC?.trim() === "1";
/** Public lab only: the most outputs kept in OUT_DIR; the oldest go first. */
export const LAB_MAX_OUTPUTS = Math.floor(Number(process.env.LAB_MAX_OUTPUTS)) > 0 ? Math.floor(Number(process.env.LAB_MAX_OUTPUTS)) : 300;
