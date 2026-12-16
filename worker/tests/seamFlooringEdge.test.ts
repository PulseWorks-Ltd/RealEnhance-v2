import sharp from "sharp";
import { seamUnderFurniture } from "../src/pipeline/stage2Masked/core";

// Dec 2026 (job_4ad86fdf, retry job_979f2147): a free-standing sofa stood on
// carpet just above where the carpet meets a timber floor. The code read that
// timber-to-carpet edge as the real wall-to-floor line, so the sofa "floated"
// 12-16% above it: three good stagings were thrown away, and the retry moved
// and enlarged all the furniture. Under a real float the real photo shows
// smooth painted wall between the furniture and the line; over a change of
// flooring it shows textured floor.
const W = 800, H = 450;
const WALL = 225;
// Repeatable texture (carpet, timber or brick): a value around `base`.
function grain(x: number, y: number, base: number, amp = 28) {
  const n = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return Math.max(0, Math.min(255, Math.round(base + (n - Math.floor(n) - 0.5) * 2 * amp)));
}
type Px = (x: number, y: number) => number;
async function img(f: Px) {
  const px = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px.fill(f(x, y), (y * W + x) * 3, (y * W + x) * 3 + 3);
  return sharp(px, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
}
// A sofa-sized piece, its bottom at row 300.
function sofa() {
  const m = new Uint8Array(W * H);
  for (let y = 200; y <= 300; y++) for (let x = 150; x <= 290; x++) m[y * W + x] = 1;
  return m;
}

describe("Gemini's floor line under furniture: a change of flooring is not the wall", () => {
  it("still catches a real float: Gemini drew its floor higher, the real photo has painted wall under the piece", async () => {
    // Real: smooth wall down to row 360, textured carpet below.
    const real = await img((x, y) => (y < 360 ? WALL : grain(x, y, 90)));
    // Gemini's: its floor starts at row 320, under the piece.
    const gemini = await img((x, y) => (y < 320 ? WALL : grain(x, y, 90)));
    const dropped: any[] = [];
    const runs = await seamUnderFurniture(real, gemini, sofa(), W, H, dropped);
    expect(runs.length).toBeGreaterThanOrEqual(1);
    for (const r of runs) expect(r.gapPct).toBeGreaterThan(5);
    expect(dropped.length).toBe(0);
  });

  it("not floating where the 'floor line' is the edge between carpet and timber (job_4ad86fdf)", async () => {
    // Real: wall to row 200, carpet below it; on the left (x < 300) timber
    // from row 360, so the line found there is the carpet-to-timber edge.
    const real = await img((x, y) => (y < 200 ? WALL : x < 300 && y >= 360 ? grain(x, y, 55) : grain(x, y, 150)));
    // Gemini's: the same room, the timber edge drawn a little higher under the sofa.
    const gemini = await img((x, y) => (y < 200 ? WALL : x < 300 && y >= 320 ? grain(x, y, 55) : grain(x, y, 150)));
    const dropped: any[] = [];
    const runs = await seamUnderFurniture(real, gemini, sofa(), W, H, dropped);
    expect(runs.length).toBe(0);
    expect(dropped.length).toBeGreaterThanOrEqual(1);
    for (const d of dropped) {
      expect(d.gapTex).toBeGreaterThanOrEqual(3);
      expect(d.gapTex).toBeGreaterThanOrEqual(d.wallTex * 3);
    }
  });

  it("a textured wall everywhere (brick): the float is kept, not explained away", async () => {
    const real = await img((x, y) => (y < 360 ? grain(x, y, 170) : grain(x, y, 70)));
    const gemini = await img((x, y) => (y < 320 ? grain(x, y, 170) : grain(x, y, 70)));
    const dropped: any[] = [];
    const runs = await seamUnderFurniture(real, gemini, sofa(), W, H, dropped);
    expect(runs.length).toBeGreaterThanOrEqual(1);
    expect(dropped.length).toBe(0);
  });
});
