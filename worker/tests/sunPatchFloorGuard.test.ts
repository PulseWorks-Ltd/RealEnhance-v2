jest.mock("../src/ai/gemini", () => ({ getGeminiClient: () => ({}), closestGeminiAspectRatio: () => "4:3" }));
import { sunPatchNoGoMask } from "../src/pipeline/stage2Masked/core";

// Dec 2026, job_40e2de27: the white skirting beside dark carpet was taken for
// a sun patch and darkened (161 -> 95). Sun patches are only looked for on
// open floor, below the real floor line.
describe("sun patches only on open floor", () => {
  const w = 10, h = 20;
  const floorY = new Int32Array(w).fill(12);
  floorY[3] = -1; // floor line not found in this column
  it("covers the skirting and wall down to just below the floor line", () => {
    const m = sunPatchNoGoMask(floorY, w, h, 2);
    expect(m[0 * w + 0]).toBe(1); // wall
    expect(m[11 * w + 0]).toBe(1); // skirting, just above the line
    expect(m[13 * w + 0]).toBe(1); // inside the margin
    expect(m[14 * w + 0]).toBe(0); // open floor
    expect(m[19 * w + 5]).toBe(0);
  });
  it("leaves a column alone when its floor line is unknown", () => {
    const m = sunPatchNoGoMask(floorY, w, h, 2);
    for (let y = 0; y < h; y++) expect(m[y * w + 3]).toBe(0);
  });
  it("adds the floor-over-wall area", () => {
    const extra = new Uint8Array(w * h);
    extra[18 * w + 7] = 1;
    expect(sunPatchNoGoMask(floorY, w, h, 2, extra)[18 * w + 7]).toBe(1);
  });
});
