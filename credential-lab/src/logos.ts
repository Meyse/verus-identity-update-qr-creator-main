/**
 * PROVISIONAL issuer logo images, drawn by this tool. Each is a clearly fictional flat white mark on a transparent
 * 96x96 PNG, made from simple shapes (no real emblem, no lettering). They are drawn here, not downloaded, so the
 * output is the same on every run. `pnpm logos` writes them to `logos/` for a look; a unit test keeps the files equal.
 * White reads on every card colour of this tool except the light pink driving licence.
 */
import { PNG } from "pngjs";

export const LOGO_SIZE = 96;
/** Hard limit the check enforces on the logo leaf (the marks here are about 1 kB). */
export const LOGO_MAX_BYTES = 4096;

type Shape = (x: number, y: number) => boolean;
const circle = (cx: number, cy: number, r: number): Shape => (x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
const ring = (cx: number, cy: number, r0: number, r1: number): Shape => (x, y) => { const d = (x - cx) ** 2 + (y - cy) ** 2; return d <= r1 * r1 && d >= r0 * r0; };
const rect = (x0: number, y0: number, x1: number, y1: number): Shape => (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
const roundRect = (x0: number, y0: number, x1: number, y1: number, r: number): Shape => (x, y) => {
  const dx = Math.max(x0 + r - x, 0, x - (x1 - r)); const dy = Math.max(y0 + r - y, 0, y - (y1 - r));
  return x >= x0 && x <= x1 && y >= y0 && y <= y1 && dx * dx + dy * dy <= r * r;
};
const poly = (pts: [number, number][]): Shape => (x, y) => {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i]; const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};
/** A thick line segment with round ends. */
const line = (x0: number, y0: number, x1: number, y1: number, w: number): Shape => (x, y) => {
  const dx = x1 - x0, dy = y1 - y0;
  const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy)));
  return (x - (x0 + t * dx)) ** 2 + (y - (y0 + t * dy)) ** 2 <= (w / 2) ** 2;
};
const union = (...s: Shape[]): Shape => (x, y) => s.some((f) => f(x, y));
const minus = (a: Shape, ...b: Shape[]): Shape => (x, y) => a(x, y) && !b.some((f) => f(x, y));

/** Government-style test mark: a shield with a tick cut out. */
const shield: Shape = minus(
  poly([[48, 8], [80, 18], [80, 48], [74, 66], [48, 88], [22, 66], [16, 48], [16, 18]]),
  union(line(33, 46, 44, 58, 8), line(44, 58, 64, 34, 8)),
);
/** EuroID@ test mark: a ring of eight dots round a diamond. */
const dots: Shape = union(
  ...Array.from({ length: 8 }, (_, i) => circle(48 + 36 * Math.cos((i * Math.PI) / 4), 48 + 36 * Math.sin((i * Math.PI) / 4), 7)),
  poly([[48, 28], [68, 48], [48, 68], [28, 48]]),
);
/** test1@ gym: a dumbbell. */
const dumbbell: Shape = union(
  rect(26, 43, 70, 53), roundRect(14, 26, 28, 70, 5), roundRect(68, 26, 82, 70, 5), roundRect(6, 36, 16, 60, 4), roundRect(80, 36, 90, 60, 4),
);
/** test2@ university: a mortarboard cap. */
const cap: Shape = union(
  poly([[48, 20], [90, 40], [48, 60], [6, 40]]),
  minus(poly([[24, 54], [48, 66], [72, 54], [72, 74], [48, 84], [24, 74]]), poly([[24, 54], [48, 66], [72, 54], [72, 58], [48, 70], [24, 58]])),
  line(86, 43, 86, 70, 5), circle(86, 74, 6),
);
/** test3@ rail: the front of a train with two windows, two lamps and two rails. */
const train: Shape = union(
  minus(roundRect(22, 10, 74, 68, 10), rect(30, 20, 66, 40), circle(34, 55, 5), circle(62, 55, 5)),
  line(26, 88, 36, 70, 6), line(70, 88, 60, 70, 6), rect(18, 78, 78, 83),
);

/** Test marks by default issuer address (`verification@`, `EuroID@`, `test1@`, `test2@`, `test3@`). */
const MARKS: Record<string, { file: string; shape: Shape }> = {
  iLDXrgGXHxQRaQ9x7AAWKortf7T98YZ1Tn: { file: "verification", shape: shield },
  iKRE7st4oxm11pn5eUdz6UC8ApKmrU2yLr: { file: "euroid", shape: dots },
  i3ZLu4jgD78KBQnPdncBzRJh326GVMjmFC: { file: "test1-gym", shape: dumbbell },
  iQa13cLx5a4bB9nnd8EZPigrqLTsn75VrF: { file: "test2-university", shape: cap },
  iCX6T7r8VMMfr94aEKHSWKmKRnjtin9XH9: { file: "test3-rail", shape: train },
};

function render(shape: Shape): Buffer {
  const n = LOGO_SIZE, ss = 4;
  const png = new PNG({ width: n, height: n });
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let hit = 0;
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) if (shape(x + (sx + 0.5) / ss, y + (sy + 0.5) / ss)) hit++;
    const o = (y * n + x) * 4;
    png.data[o] = 255; png.data[o + 1] = 255; png.data[o + 2] = 255; png.data[o + 3] = Math.round((hit * 255) / (ss * ss));
  }
  return PNG.sync.write(png, { colorType: 6 });
}

/** What is wrong with a logo leaf, or an empty list: image/png, a real PNG of exactly 96x96 pixels with an alpha channel, at most LOGO_MAX_BYTES. */
export function logoImageProblems(mimetype: string | undefined, bytes: Buffer | undefined): string[] {
  if (!bytes) return ["logo image has no bytes"];
  const out: string[] = [];
  if (mimetype !== "image/png") out.push(`logo image mimetype is ${mimetype}, not image/png`);
  if (bytes.length > LOGO_MAX_BYTES) out.push(`logo image is ${bytes.length} bytes, over ${LOGO_MAX_BYTES}`);
  try {
    const png = PNG.sync.read(bytes);
    if (png.width !== LOGO_SIZE || png.height !== LOGO_SIZE) out.push(`logo image is ${png.width}x${png.height}, not ${LOGO_SIZE}x${LOGO_SIZE}`);
    if (!png.alpha) out.push("logo image has no alpha channel");
  } catch { out.push("logo image is not a readable PNG"); }
  return out;
}

/** Issuer addresses that have a test mark. */
export const LOGO_ISSUERS = Object.keys(MARKS);
export const logoFile = (issuerAddress: string): string | undefined => MARKS[issuerAddress]?.file;

/** The PNG for an issuer, or the one for the template's default issuer when the issuer is another identity. */
export function issuerLogoPng(issuerAddress: string, fallbackIssuerAddress: string): Buffer {
  const mark = MARKS[issuerAddress] ?? MARKS[fallbackIssuerAddress];
  if (!mark) throw new Error(`No test logo for issuer ${issuerAddress}`);
  return render(mark.shape);
}
