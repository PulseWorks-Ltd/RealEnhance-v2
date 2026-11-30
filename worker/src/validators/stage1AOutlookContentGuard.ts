// worker/src/validators/stage1AOutlookContentGuard.ts
// "Enhance Exterior Outlook" — outlook content guard (Nov 2026).
//
// With the outlook option the Stage 1A prompt asks Gemini to turn ONLY the
// grey sky blue. Gemini sometimes goes further: it treated a neighbour's pale
// eave and soffit as sky, turned it blue, removed a clothesline and drew a
// different roof (owner report, Nov 2026). The existing guards only catch
// blown-out glass filled with scenery and plants turned into sky.
//
// A genuine sky change leaves every line in the view where it was (rooflines,
// eaves, fences, poles); only the smooth grey area turns blue. So, inside each
// view the survey found, this compares the lines before and after Gemini:
//  - lines LOST under new blue sky (the view had structure there before);
//  - lines GAINED where the view was plain before (a new roof, a new house).
// If any view changed, every window (all its panes, mullions and frame) is put
// back to the original, colour-matched to the enhanced room around it — the
// real view, with its grey sky; the outlook brightening that runs afterwards
// still applies. Code only, no AI call.
// STAGE1A_OUTLOOK_CONTENT_GUARD=off turns it off.

import sharp from "sharp";
import { alignBeforeToAfter } from "./stage1ABlownWindowGuard";

export function outlookContentGuardEnabled(): boolean {
  return String(process.env.STAGE1A_OUTLOOK_CONTENT_GUARD ?? "on").trim().toLowerCase() !== "off";
}

const WORK_W = 1024;
const EDGE = 28;            // gradient strength that counts as a line (0-255 grey)
const EDGE_NEAR = 2;        // a line may move this many work pixels and still count as kept
export const LOST_MAX_PCT = Number(process.env.STAGE1A_OUTLOOK_LOST_MAX_PCT || 1.5);   // % of the view's pixels
export const GAINED_MAX_PCT = Number(process.env.STAGE1A_OUTLOOK_GAINED_MAX_PCT || 1.5);

const isBlueSky = (r: number, g: number, b: number) => b > r + 15 && b >= g - 4 && b > 110;

function gradient(gray: Buffer, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const gx = gray[i + 1 - w] + 2 * gray[i + 1] + gray[i + 1 + w] - gray[i - 1 - w] - 2 * gray[i - 1] - gray[i - 1 + w];
    const gy = gray[i - 1 + w] + 2 * gray[i + w] + gray[i + 1 + w] - gray[i - 1 - w] - 2 * gray[i - w] - gray[i + 1 - w];
    out[i] = Math.sqrt(gx * gx + gy * gy) / 4;
  }
  return out;
}

function dilate(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0;
    for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r) && !v; k++) v = src[y * w + k];
    tmp[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0;
    for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r) && !v; k++) v = tmp[k * w + x];
    out[y * w + x] = v;
  }
  return out;
}

export type OutlookViewCheck = { box: number[]; newSkyPct: number; lostPct: number; gainedPct: number; changed: boolean };

/** Measures each view; any `changed` view means the windows are put back (restoreWindows). */
export async function checkOutlookContent(beforeRaw: Buffer, after: Buffer, boxes: number[][]) {
  const aligned = await alignBeforeToAfter(beforeRaw, after);
  const am = await sharp(after).metadata();
  const W = WORK_W, H = Math.max(8, Math.round((WORK_W * (am.height || 1)) / (am.width || 1)));
  const [b, a, bg, ag] = await Promise.all([
    sharp(aligned.image).removeAlpha().resize(W, H, { fit: "fill" }).raw().toBuffer(),
    sharp(after).removeAlpha().resize(W, H, { fit: "fill" }).raw().toBuffer(),
    sharp(aligned.image).removeAlpha().resize(W, H, { fit: "fill" }).greyscale().blur(1).raw().toBuffer(),
    sharp(after).removeAlpha().resize(W, H, { fit: "fill" }).greyscale().blur(1).raw().toBuffer(),
  ]);
  const gb = gradient(bg, W, H), ga = gradient(ag, W, H);
  const eb = new Uint8Array(W * H), ea = new Uint8Array(W * H), ebWeak = new Uint8Array(W * H), eaWeak = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    eb[i] = gb[i] > EDGE ? 1 : 0; ea[i] = ga[i] > EDGE ? 1 : 0;
    ebWeak[i] = gb[i] > EDGE / 3 ? 1 : 0; eaWeak[i] = ga[i] > EDGE / 3 ? 1 : 0;
  }
  const ebNear = dilate(ebWeak, W, H, EDGE_NEAR), eaNear = dilate(eaWeak, W, H, EDGE_NEAR);
  const views: OutlookViewCheck[] = [];
  for (const box of boxes) {
    const x1 = Math.max(1, Math.floor(box[0] * W)), x2 = Math.min(W - 2, Math.ceil(box[2] * W));
    const y1 = Math.max(1, Math.floor(box[1] * H)), y2 = Math.min(H - 2, Math.ceil(box[3] * H));
    let n = 0, newSky = 0, lost = 0, gained = 0;
    for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) {
      const i = y * W + x; n++;
      const nowSky = isBlueSky(a[i * 3], a[i * 3 + 1], a[i * 3 + 2]);
      const wasSky = isBlueSky(b[i * 3], b[i * 3 + 1], b[i * 3 + 2]);
      if (nowSky && !wasSky) newSky++;
      // A line that was there and is gone, under smooth new blue sky.
      if (eb[i] && nowSky && !eaNear[i]) lost++;
      // A line that is new, where the view had nothing before.
      if (ea[i] && !ebNear[i]) gained++;
    }
    const pct = (v: number) => +((v / Math.max(1, n)) * 100).toFixed(2);
    const v = { box: box.map((c) => +c.toFixed(3)), newSkyPct: pct(newSky), lostPct: pct(lost), gainedPct: pct(gained), changed: false };
    v.changed = v.newSkyPct > 0 && (v.lostPct > LOST_MAX_PCT || v.gainedPct > GAINED_MAX_PCT);
    views.push(v);
  }
  return { views, aligned };
}

/**
 * Whole windows from the survey's views: panes side by side (overlapping
 * heights, a small gap) or stacked (overlapping widths, a small gap) belong to
 * one window. Each window's box covers all its panes plus the mullions and
 * frame between and around them (owner, Nov 2026: when the outlook changed,
 * the entire window — all panes and mullions — goes back to the original).
 */
export function windowAreas(boxes: number[][], gap = WINDOW_GAP, pad = WINDOW_PAD): number[][] {
  const n = boxes.length, parent = boxes.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const overlap = (a1: number, a2: number, b1: number, b2: number) => Math.max(0, Math.min(a2, b2) - Math.max(a1, b1));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const [ax1, ay1, ax2, ay2] = boxes[i], [bx1, by1, bx2, by2] = boxes[j];
    const hGap = Math.max(bx1 - ax2, ax1 - bx2), vGap = Math.max(by1 - ay2, ay1 - by2);
    const vOver = overlap(ay1, ay2, by1, by2) / Math.max(1e-6, Math.min(ay2 - ay1, by2 - by1));
    const hOver = overlap(ax1, ax2, bx1, bx2) / Math.max(1e-6, Math.min(ax2 - ax1, bx2 - bx1));
    if ((vOver >= 0.3 && hGap <= gap) || (hOver >= 0.3 && vGap <= gap)) parent[find(i)] = find(j);
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i), b = boxes[i], g = groups.get(r);
    if (!g) groups.set(r, [...b]);
    else { g[0] = Math.min(g[0], b[0]); g[1] = Math.min(g[1], b[1]); g[2] = Math.max(g[2], b[2]); g[3] = Math.max(g[3], b[3]); }
  }
  return [...groups.values()].map((g) => [Math.max(0, g[0] - pad), Math.max(0, g[1] - pad), Math.min(1, g[2] + pad), Math.min(1, g[3] + pad)]);
}
/**
 * Areas of new blue sky (blue now, not blue in the original) — whatever the
 * survey found or missed. Small specks are ignored.
 */
async function newSkyAreas(beforeAligned: Buffer, after: Buffer): Promise<number[][]> {
  const am = await sharp(after).metadata();
  const W = 256, H = Math.max(8, Math.round((W * (am.height || 1)) / (am.width || 1)));
  const [b, a] = await Promise.all([
    sharp(beforeAligned).removeAlpha().resize(W, H, { fit: "fill" }).raw().toBuffer(),
    sharp(after).removeAlpha().resize(W, H, { fit: "fill" }).raw().toBuffer(),
  ]);
  const m = new Uint8Array(W * H);
  // Clearly blue (a blue-grey carpet or wall tint doesn't count), not blue before.
  const clearBlue = (r: number, g: number, bl: number) => bl > r + 35 && bl >= g && bl > 140;
  for (let i = 0; i < W * H; i++) m[i] = clearBlue(a[i * 3], a[i * 3 + 1], a[i * 3 + 2]) && !isBlueSky(b[i * 3], b[i * 3 + 1], b[i * 3 + 2]) ? 1 : 0;
  const seen = new Uint8Array(W * H), out: number[][] = [], minPx = Math.max(4, Math.round(W * H * MISSED_SKY_MIN_FRAC));
  for (let s0 = 0; s0 < W * H; s0++) {
    if (!m[s0] || seen[s0]) continue;
    const stack = [s0]; seen[s0] = 1;
    let n = 0, x1 = W, y1 = H, x2 = 0, y2 = 0;
    while (stack.length) {
      const i = stack.pop()!, x = i % W, y = (i / W) | 0; n++;
      if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y;
      for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1])
        if (j >= 0 && m[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
    }
    if (n >= minPx && y1 / H < 0.65) out.push([x1 / W, y1 / H, (x2 + 1) / W, (y2 + 1) / H]);
  }
  return out;
}
const MISSED_SKY_MIN_FRAC = 0.0004; // a patch of new blue sky at least this share of the photo
const WINDOW_GAP = 0.06;  // panes this close (fraction of the photo) are one window
const WINDOW_PAD = 0.012; // plus this much around the window, for its frame

/**
 * When any view changed: every window is put back to the original, whole
 * (panes, mullions, frame), colour-matched to the enhanced room around it.
 * `check` is the measurement of Gemini's own result (checkOutlookContent);
 * `after` is the image to repair (the current Stage 1A result).
 */
export async function restoreWindows(beforeRaw: Buffer, after: Buffer, boxes: number[][]) {
  const aligned = await alignBeforeToAfter(beforeRaw, after);
  // The survey can miss a window (or a pane); any other new blue sky is put back too.
  const missed = await newSkyAreas(aligned.image, after);
  const windows = windowAreas([...boxes, ...missed]);
  const { data: A, info: ai } = await sharp(after).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const B = await sharp(aligned.image).removeAlpha().resize(ai.width, ai.height, { fit: "fill" }).raw().toBuffer();
  const w = ai.width, h = ai.height;
  const inside = new Uint8Array(w * h);
  const gains: number[][] = [];
  const m = Math.round(0.03 * w);
  for (const win of windows) {
    const x1 = Math.floor(win[0] * w), x2 = Math.ceil(win[2] * w), y1 = Math.floor(win[1] * h), y2 = Math.ceil(win[3] * h);
    // Colour match from the room just around this window.
    const s = [0, 0, 0, 0, 0, 0];
    for (let y = Math.max(0, y1 - m); y < Math.min(h, y2 + m); y++) for (let x = Math.max(0, x1 - m); x < Math.min(w, x2 + m); x++) {
      if (x >= x1 && x < x2 && y >= y1 && y < y2) continue;
      const i = y * w + x;
      for (let c = 0; c < 3; c++) { s[c] += B[i * 3 + c]; s[c + 3] += A[i * 3 + c]; }
    }
    const gain = [0, 1, 2].map((c) => (s[c] > 0 ? Math.min(1.6, Math.max(0.6, s[c + 3] / s[c])) : 1));
    gains.push(gain.map((g) => +g.toFixed(3)));
    for (let y = y1; y < y2; y++) for (let x = x1; x < x2; x++) inside[y * w + x] = gains.length; // window index + 1
  }
  const alpha = await sharp(Buffer.from(inside.map((v) => (v ? 255 : 0))), { raw: { width: w, height: h, channels: 1 } })
    .blur(Math.max(1.5, w / 600)).extractChannel(0).raw().toBuffer(); // one channel (sharp's blur returns three)
  const out = Buffer.from(A);
  for (let i = 0; i < w * h; i++) {
    const t = alpha[i] / 255;
    if (t <= 0) continue;
    // Nearest window's gain for the feathered edge outside the box.
    let k = inside[i] - 1;
    if (k < 0) { const x = i % w, y = (i / w) | 0; let best = 1e9; windows.forEach((win, j) => { const dx = Math.max(win[0] * w - x, 0, x - win[2] * w), dy = Math.max(win[1] * h - y, 0, y - win[3] * h); const d = dx + dy; if (d < best) { best = d; k = j; } }); }
    const g = gains[Math.max(0, k)];
    for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(Math.min(255, B[i * 3 + c] * g[c]) * t + A[i * 3 + c] * (1 - t));
  }
  const image = await sharp(out, { raw: { width: w, height: h, channels: 3 } }).webp({ quality: 95 }).toBuffer();
  return { image, windows: windows.map((b) => b.map((c) => +c.toFixed(3))), gains, align: { rect: aligned.rect, match: aligned.match } };
}
