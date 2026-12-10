/**
 * Pins the interpret_glm thresholds that glm-knowledge.md documents.
 */
import { describe, expect, it } from "vitest";
import { detectPeaksAndNulls } from "../analysis/spectrum.js";
import type { FrequencyResponseData } from "../analysis/types.js";
import { interpretGlmComparison } from "./glm-comparison.js";

/** 48 PPO, 20 Hz–20 kHz, flat 75 dB plus resonant bumps (+dB peak, -dB null). */
function curve(features: Array<[hz: number, db: number]>): FrequencyResponseData {
  const f: number[] = [];
  const s: number[] = [];
  for (let i = 0; i <= Math.log2(1000) * 48; i++) {
    const hz = 20 * Math.pow(2, i / 48);
    let db = 75;
    for (const [fc, g] of features) db += g / (1 + Math.pow((hz / fc - fc / hz) * 6, 2));
    f.push(hz);
    s.push(db);
  }
  return { frequencies_hz: f, spl_db: s, phase_degrees: f.map(() => 0) };
}

const near = (hz: number, target: number) => Math.abs(Math.log2(hz / target)) < 1 / 12;

describe("interpret_glm thresholds", () => {
  const pre = curve([[60, 8], [400, 3.5]]);
  const post = curve([[400, 3.5], [1500, -9]]);
  const result = interpretGlmComparison(pre, post);

  it("reports a tamed peak with post_deviation_db 0 once the post peak is below the 3 dB detector", () => {
    const tamed = result.peaks_tamed.find((p) => near(p.frequency_hz, 60));
    expect(tamed).toBeDefined();
    expect(tamed!.post_deviation_db).toBe(0);
    expect(tamed!.reduction_db).toBe(tamed!.pre_deviation_db);
  });

  it("never lists 3–4 dB peaks in remaining_peaks", () => {
    const seen = detectPeaksAndNulls(post, { minDeviationDb: 3 }).peaks.find((p) => near(p.frequency_hz, 400));
    expect(seen!.deviation_db).toBeGreaterThanOrEqual(3);
    expect(seen!.deviation_db).toBeLessThan(4);
    expect(result.remaining_peaks.some((p) => near(p.frequency_hz, 400))).toBe(false);
  });

  it("never reports a post-only null as persistent; it goes to new_nulls_after_dsp without a pre value", () => {
    expect(result.persistent_nulls_unfixable_by_dsp.some((x) => near(x.frequency_hz, 1500))).toBe(false);
    const n = result.new_nulls_after_dsp.find((x) => near(x.frequency_hz, 1500));
    expect(n).toBeDefined();
    expect(n).not.toHaveProperty("pre_deviation_db");
  });

  it("reports a null present before and after as persistent, with the measured pre value", () => {
    const r = interpretGlmComparison(curve([[150, -10]]), curve([[150, -9]]));
    const n = r.persistent_nulls_unfixable_by_dsp.find((x) => near(x.frequency_hz, 150));
    expect(n).toBeDefined();
    expect(n!.pre_deviation_db).toBeLessThan(n!.post_deviation_db);
    expect(r.new_nulls_after_dsp).toEqual([]);
  });
});
