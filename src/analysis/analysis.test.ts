import { describe, expect, it } from "vitest";
import {
  smoothFractionalOctave,
  detectPeaksAndNulls,
  compareSpectra,
  calculateRoomModes,
  calculateSchroederFrequency,
  correlateModes,
  analyzeDecay,
  analyzeImpulse,
  compareToTargetCurve,
  BUILTIN_TARGETS,
  analyzeSubIntegration,
  averageFrequencyResponses,
  type FrequencyResponseData,
  type ImpulseResponseData,
} from "./index.js";
import { assessLRSymmetry } from "../interpretation/lr-symmetry.js";
import { interpretGlmComparison } from "../interpretation/glm-comparison.js";
import { diagnoseRoom } from "../interpretation/room-diagnosis.js";
import { checkOptimizationProgress, validateAdjustment } from "../optimization/engine.js";
import { parseRewTextExport } from "../parser/rew-text.js";

function makeLogFr(
  fn: (hz: number) => number,
  opts: { startHz?: number; endHz?: number; ppo?: number; phaseFn?: (hz: number) => number } = {},
): FrequencyResponseData {
  const startHz = opts.startHz ?? 20;
  const endHz = opts.endHz ?? 20000;
  const ppo = opts.ppo ?? 48;
  const octaves = Math.log2(endHz / startHz);
  const count = Math.floor(octaves * ppo) + 1;
  const freqs: number[] = [];
  const spl: number[] = [];
  const phase: number[] = [];
  for (let i = 0; i < count; i++) {
    const hz = startHz * Math.pow(2, i / ppo);
    freqs.push(hz);
    spl.push(fn(hz));
    phase.push(opts.phaseFn ? opts.phaseFn(hz) : 0);
  }
  return { frequencies_hz: freqs, spl_db: spl, phase_degrees: phase };
}

function biquadBump(hz: number, fc: number, gainDb: number, q: number): number {
  const x = (hz / fc - fc / hz) * q;
  return gainDb / (1 + x * x);
}

/** Deterministic PRNG (Mulberry32) for reproducible synthetic IR tests. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianNoise(rand: () => number): number {
  const u1 = Math.max(1e-12, rand());
  const u2 = rand();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function makeExponentialIr(opts: {
  rt60s: number;
  durationS?: number;
  sampleRate?: number;
  noiseFloorDb?: number;
  seed?: number;
  directPeak?: number;
  reflections?: Array<{ delayMs: number; levelDb: number }>;
}): ImpulseResponseData {
  const sr = opts.sampleRate ?? 48000;
  const durationS = opts.durationS ?? 2.0;
  const preSamples = Math.round(0.01 * sr);
  const total = Math.round(durationS * sr) + preSamples;
  const samples = new Array<number>(total).fill(0);
  const rand = mulberry32(opts.seed ?? 42);
  // Energy decays 60 dB in rt60s -> amplitude decays by 10^(-3) = e^(-6.907755)
  const tau = opts.rt60s / Math.log(1000);
  const noiseAmp =
    opts.noiseFloorDb !== undefined ? Math.pow(10, opts.noiseFloorDb / 20) : 0;

  if (opts.directPeak !== undefined) {
    samples[preSamples] = opts.directPeak;
  }

  for (let i = 0; i < total - preSamples; i++) {
    const t = i / sr;
    const env = Math.exp(-t / tau);
    const diffuseScale = opts.directPeak !== undefined ? 0.015 : 1.0;
    samples[preSamples + i] += gaussianNoise(rand) * env * diffuseScale;
    if (noiseAmp > 0) {
      samples[preSamples + i] += gaussianNoise(rand) * noiseAmp;
    }
  }

  if (opts.reflections) {
    for (const r of opts.reflections) {
      const idx = preSamples + Math.round((r.delayMs / 1000) * sr);
      if (idx < total) {
        samples[idx] += (opts.directPeak ?? 1.0) * Math.pow(10, r.levelDb / 20);
      }
    }
  }

  let peakIdx = preSamples;
  let maxAbs = 0;
  for (let i = 0; i < total; i++) {
    if (Math.abs(samples[i]) > maxAbs) {
      maxAbs = Math.abs(samples[i]);
      peakIdx = i;
    }
  }

  return {
    samples,
    sample_rate_hz: sr,
    peak_index: peakIdx,
    start_time_s: -preSamples / sr,
    duration_s: total / sr,
  };
}

describe("Peak/null detection & NaN-safe smoothing", () => {
  it("ignores NaN samples during smoothing instead of poisoning the whole curve", () => {
    const fr = makeLogFr(() => 75);
    fr.spl_db[50] = Number.NaN;
    const smoothed = smoothFractionalOctave(fr, 12);
    expect(smoothed.spl_db.filter((v) => Number.isFinite(v)).length).toBe(fr.spl_db.length);
    expect(smoothed.spl_db[100]).toBeCloseTo(75, 1);
  });

  it("detects planted peaks and nulls with real null Q, keeps close axial modes, and avoids 20–24 Hz low-edge fake null", () => {
    // Low-end speaker rolloff below 28 Hz + close modes at 53 Hz & 66 Hz + SBIR null at 120 Hz
    const fr = makeLogFr((hz) => {
      const rolloff = hz < 28 ? -24 * Math.log2(28 / hz) : 0;
      return (
        75 +
        rolloff +
        biquadBump(hz, 53, 9, 8) +
        biquadBump(hz, 66, 8, 8) +
        biquadBump(hz, 120, -12, 6)
      );
    });

    const res = detectPeaksAndNulls(fr, { minDeviationDb: 3 });

    // No fake low-edge null at 20–25 Hz
    expect(res.nulls.filter((n) => n.frequency_hz < 28)).toHaveLength(0);

    // Keeps BOTH close axial modes (53 Hz and 66 Hz are < 1/3 octave apart!)
    expect(res.peaks.some((p) => Math.abs(p.frequency_hz - 53) < 2)).toBe(true);
    expect(res.peaks.some((p) => Math.abs(p.frequency_hz - 66) < 2)).toBe(true);

    // Finds the 120 Hz null with real Q (~6, NOT 0.005!)
    const null120 = res.nulls.find((n) => Math.abs(n.frequency_hz - 120) < 3);
    expect(null120).toBeDefined();
    expect(null120!.deviation_db).toBeLessThan(-9);
    expect(null120!.q_factor).not.toBeNull();
    expect(null120!.q_factor!).toBeGreaterThan(2);
    expect(null120!.q_factor!).toBeLessThan(15);
  });

  it("explicitly flags truncation when maxFeatures is exceeded", () => {
    const fr = makeLogFr(
      (hz) =>
        75 +
        biquadBump(hz, 50, 8, 10) +
        biquadBump(hz, 80, -8, 10) +
        biquadBump(hz, 130, 7, 10) +
        biquadBump(hz, 210, -7, 10),
    );
    const res = detectPeaksAndNulls(fr, { minDeviationDb: 3, maxFeatures: 2 });
    expect(res.truncated).toBe(true);
    expect(res.peaks.length + res.nulls.length).toBe(2);
    expect(res.totalPeaksFound + res.totalNullsFound).toBeGreaterThanOrEqual(4);
  });
});

describe("Room modes & Schroeder gating", () => {
  it("computes complete axial, tangential, and oblique modes up to 300 Hz (no 200 Hz oblique cutoff)", () => {
    const modes = calculateRoomModes({ length_m: 3.22, width_m: 2.58, height_m: 2.2 }, 300);
    const axial = modes.filter((m) => m.type === "axial");
    const tangential = modes.filter((m) => m.type === "tangential");
    const oblique = modes.filter((m) => m.type === "oblique");
    expect(axial[0].hz).toBeCloseTo(53.3, 1);
    expect(tangential.length).toBeGreaterThan(20);
    expect(oblique.length).toBeGreaterThan(20);
    expect(oblique.some((m) => m.hz > 200)).toBe(true);
  });

  it("gates mode correlation strictly at Schroeder frequency", () => {
    const dims = { length_m: 3.22, width_m: 2.58, height_m: 2.2 };
    const modes = calculateRoomModes(dims, 300);
    const vol = dims.length_m * dims.width_m * dims.height_m;
    const schroeder = calculateSchroederFrequency(0.1, vol);
    expect(schroeder).toBeGreaterThan(130);
    expect(schroeder).toBeLessThan(165);

    const corr = correlateModes(
      modes,
      [
        {
          kind: "peak",
          frequency_hz: 53.5,
          level_db: 84,
          deviation_db: 9,
          q_factor: 8,
          bandwidth_hz: 6.7,
          severity: "moderate",
          eq_correctable: true,
        },
        {
          kind: "peak",
          frequency_hz: 240,
          level_db: 81,
          deviation_db: 6,
          q_factor: 5,
          bandwidth_hz: 48,
          severity: "moderate",
          eq_correctable: true,
        },
      ],
      { schroederHz: schroeder },
    );

    expect(corr.matches).toHaveLength(1);
    expect(corr.matches[0].mode.axis_label).toBe("1L");
    expect(corr.features_above_schroeder_ignored).toBe(1);
  });
});

describe("Spectrum comparison", () => {
  it("separates constant +6 dB offset from shape change and never marks repeat sweeps as regressed", () => {
    const a = makeLogFr((hz) => 81 + biquadBump(hz, 60, 8, 6));
    const b = makeLogFr((hz) => 75 + biquadBump(hz, 60, 8, 6));
    const comp = compareSpectra(a, b);
    expect(comp.level_offset_db).toBeCloseTo(6, 1);
    expect(comp.shape_max_abs_diff_db).toBeLessThan(0.1);
    expect(comp.verdict).toBe("unchanged");
  });

  it("locates planted changes and handles sub-vs-fullrange without empty-band 0 dB artifacts", () => {
    const before = makeLogFr((hz) => 75 + biquadBump(hz, 63, 10, 6));
    const after = makeLogFr((hz) => 75 + biquadBump(hz, 63, 2, 6));
    const comp = compareSpectra(before, after);
    expect(comp.verdict).toBe("b_improved");
    expect(comp.largest_changes[0].frequency_hz).toBeGreaterThan(58);
    expect(comp.largest_changes[0].frequency_hz).toBeLessThan(68);
    expect(comp.largest_changes[0].shape_diff_db).toBeGreaterThan(6);

    const subOnly = makeLogFr(() => 75, { startHz: 20, endHz: 120 });
    const full = makeLogFr(() => 75, { startHz: 20, endHz: 20000 });
    const subComp = compareSpectra(subOnly, full);
    expect(subComp.bands_not_compared).toContain("mid");
    expect(subComp.bands_not_compared).toContain("treble");
    expect(subComp.max_abs_diff_db).toBeLessThan(0.1);
  });
});

describe("ISO 3382 Decay analysis (reverse Butterworth + Lundeby noise floor)", () => {
  it("accurately measures true 0.4 s broadband and octave-band decay even with a -35 dB noise floor", () => {
    const ir = makeExponentialIr({ rt60s: 0.4, durationS: 2.0, noiseFloorDb: -35, seed: 101 });
    const result = analyzeDecay(ir, { octaveFraction: 1 });

    // Broadband T20/T30 within ±15% of 0.4 s (NOT inflated to 1.48 s!)
    const bb = result.broadband.t20_seconds ?? result.broadband.edt_seconds;
    expect(bb).not.toBeNull();
    expect(bb!).toBeGreaterThan(0.32);
    expect(bb!).toBeLessThan(0.48);

    // 250 Hz and 1000 Hz bands accurately centred and close to 0.4 s
    const b1k = result.bands.find((b) => b.frequency_hz === 1000);
    expect(b1k).toBeDefined();
    expect(b1k!.t20_seconds).not.toBeNull();
    expect(b1k!.t20_seconds!).toBeGreaterThan(0.3);
    expect(b1k!.t20_seconds!).toBeLessThan(0.5);
  });

  it("reports bands above Nyquist or too short under not_measured_frequencies_hz instead of defaulting to 0.3 s", () => {
    const shortIr = makeExponentialIr({ rt60s: 0.15, durationS: 0.12, sampleRate: 16000, seed: 7 });
    const result = analyzeDecay(shortIr, { octaveFraction: 1 });
    expect(result.not_measured_frequencies_hz).toContain(31.5);
    expect(result.not_measured_frequencies_hz).toContain(8000);
  });
});

describe("Early reflections & noise-floor-gated clarity", () => {
  it("finds planted specular reflections with exact delay and true level, while rejecting pure diffuse exponential decay", () => {
    // 1. Pure diffuse exponential decay — should yield ~0 phantom reflections!
    const pureDiffuse = makeExponentialIr({
      rt60s: 0.35,
      durationS: 1.5,
      directPeak: 1.0,
      seed: 1234,
    });
    const diffuseRes = analyzeImpulse(pureDiffuse, { thresholdDb: -15 });
    expect(diffuseRes.early_reflections.length).toBeLessThanOrEqual(1);
    expect(diffuseRes.direct_sound.arrival_time.status).toBe("not_measurable");

    // 2. Same room + 2 planted specular reflections at 6.0 ms (-8 dB) and 14.5 ms (-11 dB)
    const withReflections = makeExponentialIr({
      rt60s: 0.35,
      durationS: 1.5,
      directPeak: 1.0,
      seed: 1234,
      reflections: [
        { delayMs: 6.0, levelDb: -8 },
        { delayMs: 14.5, levelDb: -11 },
      ],
    });
    const refRes = analyzeImpulse(withReflections, { thresholdDb: -15 });
    const r6 = refRes.early_reflections.find((r) => Math.abs(r.delay_ms - 6.0) < 0.2);
    const r14 = refRes.early_reflections.find((r) => Math.abs(r.delay_ms - 14.5) < 0.2);
    expect(r6).toBeDefined();
    expect(r14).toBeDefined();
    // True level (within 1 dB, NOT 2.5 dB low!)
    expect(Math.abs(r6!.level_relative_db - -8)).toBeLessThan(1.0);
    expect(Math.abs(r14!.level_relative_db - -11)).toBeLessThan(1.0);
    expect(r6!.likely_source).toBe("Not identified");
    expect(r6!.source_confidence).toBe("uncertain");
  });

  it("gates clarity metrics when noise floor prevents reliable measurement", () => {
    const noisy = makeExponentialIr({
      rt60s: 0.2,
      durationS: 1.0,
      noiseFloorDb: -10,
      seed: 9,
    });
    const res = analyzeImpulse(noisy);
    expect(res.clarity.status).toBe("not_measurable");
  });
});

describe("Target curve, L/R symmetry, Sub integration, GLM, Optimization, and Text parser", () => {
  it("grades target deviations by max deviation so opposing ±8 dB swings are not 'excellent'", () => {
    const fr = makeLogFr((hz) => 75 + biquadBump(hz, 120, 8, 5) + biquadBump(hz, 300, -8, 5));
    const res = compareToTargetCurve(fr, BUILTIN_TARGETS.flat);
    expect(res.status).toBe("evaluated");
    expect(res.overall_max_deviation_db!).toBeGreaterThan(7);
    expect(res.overall_grade).toBe("needs_work");
  });

  it("separates L/R broadband offset from frequency-dependent mismatch and flags unshared bands", () => {
    const left = makeLogFr((hz) => 78 + biquadBump(hz, 120, 5, 4), { startHz: 40, endHz: 16000 });
    const right = makeLogFr(() => 75, { startHz: 40, endHz: 2000 });
    const sym = assessLRSymmetry(left, right);
    expect(sym.status).toBe("assessed");
    expect(sym.level_offset!.offset_db).toBeCloseTo(3, 1);
    expect(sym.level_offset!.trim_recommended).toBe(true);
    expect(sym.bands_not_compared).toContain("high-mid");
    expect(sym.bands_not_compared).toContain("treble");
  });

  it("parses comma-separated FR exports and does not misread FR exports whose comments mention impulse response", () => {
    const csv = [
      "* REW V5.40",
      "* Windowed from impulse response",
      "* Freq(Hz), SPL(dB), Phase(degrees)",
      "20.0,70.5,-10.0",
      "100.0,76.2,-5.0",
      "1000.0,75.0,0.0",
    ].join("\n");
    const parsed = parseRewTextExport(csv);
    expect(parsed.format).toBe("frequency_response");
    expect(parsed.frequency_response?.frequencies_hz).toEqual([20, 100, 1000]);
    expect(parsed.frequency_response?.spl_db).toEqual([70.5, 76.2, 75]);
    expect(parsed.metadata.has_phase).toBe(true);
  });

  it("diagnoses SBIR null, modal peak, GLM transparency, sub crossover, and honest lr_symmetry validation", () => {
    const pre = makeLogFr((hz) => 75 + biquadBump(hz, 53.3, 11, 8) + biquadBump(hz, 143, -11, 6));
    const post = makeLogFr((hz) => 75 + biquadBump(hz, 53.3, 2, 8) + biquadBump(hz, 143, -11, 6));

    const diag = diagnoseRoom({
      primary: pre,
      roomDimensionsM: { length_m: 3.22, width_m: 2.58, height_m: 2.2 },
      rt60Seconds: 0.12,
    });
    expect(diag.prioritized_issues.some((i) => i.category === "modal_peak")).toBe(true);
    expect(diag.prioritized_issues.some((i) => i.category === "sbir_null")).toBe(true);

    const glm = interpretGlmComparison(pre, post, "Genelec GLM");
    expect(glm.peaks_tamed.some((p) => Math.abs(p.frequency_hz - 53.3) < 3)).toBe(true);
    expect(
      glm.persistent_nulls_unfixable_by_dsp.some((n) => Math.abs(n.frequency_hz - 143) < 5),
    ).toBe(true);

    // Validating lr_symmetry with only one channel MUST return not_measurable
    const singleChannelLr = validateAdjustment({
      category: "lr_symmetry",
      before: pre,
      after: post,
    });
    expect(singleChannelLr.status).toBe("not_measurable");
    expect(singleChannelLr.ready_for_next_issue).toBe(false);

    // Sub integration warns when mains has no bass rolloff
    const sub = makeLogFr((hz) => (hz <= 85 ? 75 : 75 - 24 * Math.log2(hz / 85)), {
      startHz: 20,
      endHz: 250,
      phaseFn: (hz) => -hz * 1.2,
    });
    const fullMains = makeLogFr(() => 75, { phaseFn: () => 0 });
    const subRes = analyzeSubIntegration(fullMains, sub);
    expect(subRes.warnings.some((w) => /does not roll off/i.test(w))).toBe(true);

    // checkOptimizationProgress refuses well_optimized when L/R fails
    const badRight = makeLogFr((hz) => 75 + biquadBump(hz, 500, -7, 2));
    const flatLeft = makeLogFr(() => 75);
    const prog = checkOptimizationProgress({ primary: flatLeft, left: flatLeft, right: badRight });
    expect(prog.well_optimized).toBe(false);
    expect(prog.dimensions.lr_symmetry.status).toBe("fail");

    // Offline vector averaging warns and falls back to RMS when phase is absent
    const avg = averageFrequencyResponses([pre, post], "vector");
    expect(avg.method_used).toBe("rms");
    expect(avg.has_phase).toBe(false);
    expect(avg.warnings.length).toBeGreaterThan(0);
  });
});
