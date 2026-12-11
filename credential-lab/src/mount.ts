import type http from "node:http";
import { handler } from "./server.js";

/** The chain guard: the host server checks it before it starts a public lab. */
export { assertTestnet } from "./rpc.js";

/**
 * The lab inside another server (the QR creator's page). That server sends a request here when
 * labPath() gives a path for it; the request then goes through the lab's own handler and guards.
 *
 * - /lab/api/..., /lab/out/... and /lab/result.js are the page's lab routes. They lose the /lab prefix,
 *   so the management guard (loopback socket, loopback Host, same Origin) applies to them unchanged.
 * - /data/<id> and /response/<id> are the phone routes, and /result.js and /result.css serve the
 *   response landing page. They keep their paths, so the links in the deeplinks stay the same.
 * - The lab's own page (/) is not served here: the host page has the lab view. Paths with dot
 *   segments or other non-canonical forms are not accepted.
 */
export function labPath(url: string): string | null {
  const [pathname] = url.split("?");
  // Only canonical paths: a dot segment ("/lab/api/../") would otherwise reach the lab's own page.
  let canonical: string;
  try { canonical = new URL(pathname, "http://x").pathname; } catch { return null; }
  if (canonical !== pathname) return null;
  if (/^\/(data|response)\/[^/]+$/.test(pathname) || pathname === "/result.js" || pathname === "/result.css") return url;
  if (/^\/lab\/(api\/|out\/|result\.js$)/.test(pathname)) return url.slice("/lab".length);
  return null;
}

/** Runs the lab's handler for a request that labPath() accepted. */
export function handleLab(req: http.IncomingMessage, res: http.ServerResponse, path: string): Promise<void> {
  req.url = path;
  return handler(req, res);
}
