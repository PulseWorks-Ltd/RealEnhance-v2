jest.mock("../src/ai/gemini", () => ({ getGeminiClient: () => ({}), closestGeminiAspectRatio: () => "4:3" }));
import sharp from "sharp";
import { checkFloatingFurniture } from "../src/pipeline/stage2Masked/core";

// Nov 2026 (jobs 0d5a338e, 4d44ccb1): pieces flagged as floating that were
// fine — a plant on a real benchtop, chairs on carpet behind a foreground
// bench that hid the floor line. Under them, Gemini's picture showed the same
// room as the real photo. A real float is the opposite: Gemini drew its floor
// higher, so its picture has floor right under the piece where the real photo
// has wall.
// 800x600 empty room: light wall above y=420 (the floor line), darker floor below.
const W = 800, H = 600;
async function room(floorFrom = 420) {
  const px = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px.fill(y < floorFrom ? 215 : 95, (y * W + x) * 3, (y * W + x) * 3 + 3);
  return sharp(px, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
}
// A piece standing on its own, its bottom 40px (6.7%) above the floor line.
function piece() {
  const m = new Uint8Array(W * H);
  for (let y = 300; y <= 380; y++) for (let x = 300; x < 380; x++) m[y * W + x] = 1;
  return m;
}

describe("floating check: compare with Gemini's own picture under the piece", () => {
  it("Gemini's picture shows the same wall under the piece: not floating", async () => {
    const r: any = await checkFloatingFurniture(await room(), piece(), W, H, await room());
    expect(r.floating).toBe(false);
    expect(r.sameAsGemini?.length).toBe(1);
    expect(r.sameAsGemini[0].gapSameAsGemini).toBeGreaterThanOrEqual(0.85);
  });
  it("Gemini drew its floor higher (floor right under the piece): still floating", async () => {
    const r: any = await checkFloatingFurniture(await room(), piece(), W, H, await room(381));
    expect(r.floating).toBe(true);
    expect(r.runs[0].gapSameAsGemini).toBeLessThan(0.2);
  });
  it("without Gemini's picture the check works as before", async () => {
    const r: any = await checkFloatingFurniture(await room(), piece(), W, H);
    expect(r.floating).toBe(true);
    expect(r.runs[0].gapSameAsGemini).toBeUndefined();
  });
});
