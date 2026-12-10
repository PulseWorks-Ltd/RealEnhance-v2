jest.mock("../src/ai/gemini", () => ({ getGeminiClient: () => ({}), closestGeminiAspectRatio: () => "4:3" }));
import { runNearFurniture } from "../src/pipeline/stage2Masked/pipeline";

// Dec 2026, job_b32ccdf1: a "skirting off" reading by the kitchen cabinets,
// far from any staged piece, re-staged a good attempt. Only readings near
// staged furniture count.
describe("skirting offsets count only near staged furniture", () => {
  const w = 100, h = 50;
  const mask = new Uint8Array(w * h);
  for (let y = 20; y < 45; y++) for (let x = 42; x < 60; x++) mask[y * w + x] = 1; // a sofa at 42-60%
  it("ignores a reading far from any piece (kitchen cabinets at 14-16.5%)", () => {
    expect(runNearFurniture({ x1Pct: 14, x2Pct: 16.5 }, mask, w, h)).toBe(false);
  });
  it("keeps a reading right beside a piece", () => {
    expect(runNearFurniture({ x1Pct: 36, x2Pct: 40 }, mask, w, h)).toBe(true);
    expect(runNearFurniture({ x1Pct: 61, x2Pct: 64 }, mask, w, h)).toBe(true);
  });
});
