jest.mock("../src/ai/gemini", () => ({ getGeminiClient: () => ({}), closestGeminiAspectRatio: () => "4:3" }));
import { runsMostlyOverColumns } from "../src/pipeline/stage2Masked/pipeline";

// Nov 2026, job_7f30e13f: a fridge kept in its gap hides that gap's floor
// line; skirting runs within the fridge's width are not read as a moved floor.
describe("skirting runs over a kept fridge", () => {
  const w = 100, h = 10;
  const fridge = new Uint8Array(w * h);
  for (let y = 2; y < 9; y++) for (let x = 0; x < 8; x++) fridge[y * w + x] = 1;
  it("leaves out a run across the fridge's width", () => {
    expect(runsMostlyOverColumns([{ x1Pct: 0, x2Pct: 8.1 }], fridge, w, h)).toHaveLength(1);
  });
  it("keeps a run elsewhere", () => {
    expect(runsMostlyOverColumns([{ x1Pct: 40, x2Pct: 60 }, { x1Pct: 5, x2Pct: 30 }], fridge, w, h)).toHaveLength(0);
  });
});
