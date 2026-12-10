/**
 * ISO 3382-1:2009 Decay Time Analysis (EDT, T20, T30, Topt).
 *
 * - Reverse-filtered 4th-order Butterworth high-pass / low-pass cascade so
 *   narrow bass band filters put their ringing *before* the direct sound.
 * - Lundeby (1995) iterative noise-floor truncation & tail-energy compensation
 *   so ambient/measurement noise never inflates T20/T30.
 * - Exposes broadband AND per-band octave/third-octave decay honestly, listing
 *   unmeasurable bands under `not_measured_frequencies_hz` instead of faking 0.3 s.
 */

import type { ConfidenceLevel, FrequencyResponseData, ImpulseResponseData } from "./types.js";
import { nextPowerOfTwo, powerSpectrum } from "./fft.js";

export interface SchroederCurve {
  time_ms: number[];
  energy_db: number[];
  sample_rate_hz: number;
}

export type NoiseFloorEstimate =
  | {
      status: "measured";
      level_db: number;
      truncation_time_ms: number;
    }
  | {
      status: "still_decaying";
      truncation_time_ms: number;
    }
  | {
      status: "not_measurable";
      reason: string;
    };

export interface DecayMetrics {
  frequency_hz: number | "broadband";
  edt_seconds: number | null;
  t20_seconds: number | null;
  t30_seconds: number | null;
  topt_seconds: number | null;
  usable_decay_db: number | null;
  noise_floor: NoiseFloorEstimate;
  confidence: ConfidenceLevel;
}

export interface BandDecayFinding extends DecayMetrics {
  frequency_hz: number;
  decay_character: "normal" | "long_decay_at_response_peak" | "very_long_decay";
  possible_causes: Array<{ cause: string; confidence: "possible" }>;
}

export interface DecayAnalysisResult {
  broadband: DecayMetrics;
  bands: BandDecayFinding[];
  not_measured_frequencies_hz: number[];
  midband_rt60_seconds: number | null;
  midband_edt_seconds: number | null;
  ringing_bands: Array<{
    frequency_hz: number;
    edt_seconds: number | null;
    t20_seconds: number | null;
    ratio_to_midband: number;
    decay_character: "long_decay_at_response_peak" | "very_long_decay";
  }>;
  warnings: string[];
}

export const OCTAVE_BANDS_HZ = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000] as const;
export const THIRD_OCTAVE_BANDS_HZ = [
  25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500,
  630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000,
] as const;

const round = (v: number, p = 3) => Math.round(v * 10 ** p) / 10 ** p;
const toDb = (energy: number) => 10 * Math.log10(Math.max(energy, 1e-300));

function blockLevels(
  energy: Float64Array,
  interval: number,
): { centres: number[]; levels: number[] } {
  const centres: number[] = [];
  const levels: number[] = [];
  for (let start = 0; start + interval <= energy.length; start += interval) {
    let sum = 0;
    for (let i = start; i < start + interval; i++) sum += energy[i];
    centres.push(start + (interval - 1) / 2);
    levels.push(toDb(sum / interval));
  }
  return { centres, levels };
}

function fitLine(
  xs: number[],
  ys: number[],
  from: number,
  to: number,
): { slope: number; intercept: number } | null {
  if (to - from < 1) return null;
  let n = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (let i = from; i <= to; i++) {
    n++;
    sx += xs[i];
    sy += ys[i];
    sxx += xs[i] * xs[i];
    sxy += xs[i] * ys[i];
  }
  const denom = n * sxx - sx * sx;
  if (Math.abs(denom) < 1e-12) return null;
  const slope = (n * sxy - sx * sy) / denom;
  if (!(slope < 0)) return null;
  return { slope, intercept: (sy - slope * sx) / n };
}

function meanEnergyRange(energy: Float64Array, from: number, to: number): number {
  if (to <= from) return 0;
  let sum = 0;
  for (let i = from; i < to; i++) sum += energy[i];
  return sum / (to - from);
}

export interface NoiseFloorSearchResult {
  truncationSample: number;
  noiseEnergy: number;
  tailEnergy: number;
  usableDecayDb: number;
  noiseFloor: NoiseFloorEstimate;
}

/**
 * Iterative Lundeby (1995) noise-floor search on squared impulse energy starting at direct peak.
 */
export function searchNoiseFloor(
  energy: Float64Array,
  sampleRateHz: number,
): NoiseFloorSearchResult {
  const n = energy.length;
  if (n < 16 || sampleRateHz <= 0) {
    return {
      truncationSample: n,
      noiseEnergy: 0,
      tailEnergy: 0,
      usableDecayDb: 0,
      noiseFloor: { status: "not_measurable", reason: "Impulse response is too short." },
    };
  }

  let peakEnergy = 0;
  for (let i = 0; i < Math.min(n, Math.max(10, Math.round(0.02 * sampleRateHz))); i++) {
    if (energy[i] > peakEnergy) peakEnergy = energy[i];
  }
  if (peakEnergy <= 0) {
    return {
      truncationSample: n,
      noiseEnergy: 0,
      tailEnergy: 0,
      usableDecayDb: 0,
      noiseFloor: { status: "not_measurable", reason: "Impulse response has zero energy." },
    };
  }

  const tailStartInit = Math.floor(n * 0.9);
  let noiseEnergy = meanEnergyRange(energy, tailStartInit, n);
  let interval = Math.max(8, Math.min(Math.floor(n / 10), Math.round(0.02 * sampleRateHz)));
  let crossingSample = n;
  let lastLine: { slope: number; intercept: number } | null = null;
  let foundFloor = false;

  for (let iter = 0; iter < 5; iter++) {
    const { centres, levels } = blockLevels(energy, interval);
    if (centres.length < 4) break;

    let maxLevel = -Infinity;
    let peakBlock = 0;
    for (let i = 0; i < levels.length; i++) {
      if (levels[i] > maxLevel) {
        maxLevel = levels[i];
        peakBlock = i;
      }
    }
    const noiseDb = toDb(noiseEnergy);

    // Fit late decay from maxLevel - 5 dB down to noiseDb + 5 dB (capped at 30 dB span)
    const upperBound = maxLevel - 5;
    const lowerBound = Math.max(noiseDb + 5, upperBound - 30);

    let fitFrom = peakBlock;
    while (fitFrom < levels.length && levels[fitFrom] > upperBound) fitFrom++;
    if (fitFrom >= levels.length - 1) fitFrom = peakBlock;

    let fitTo = fitFrom;
    for (let i = fitFrom; i < levels.length; i++) {
      if (levels[i] < lowerBound) break;
      fitTo = i;
    }

    const line = fitLine(centres, levels, fitFrom, fitTo);
    if (!line) break;
    lastLine = line;

    // Crossing of decay line with current noise floor
    const cross = (noiseDb - line.intercept) / line.slope;
    if (!Number.isFinite(cross) || cross <= 0) break;

    if (cross >= n * 0.95) {
      // Response has not reached a flat floor yet — still decaying at end of capture
      crossingSample = n;
      foundFloor = false;
      break;
    }

    crossingSample = Math.min(n, Math.max(Math.round(cross), 1));
    foundFloor = true;

    // Re-estimate noise starting 10 dB of decay past crossing (at least last 10%)
    const samplesPer10Db = -10 / line.slope;
    const newNoiseStart = Math.min(
      Math.floor(n * 0.9),
      Math.max(crossingSample + Math.round(samplesPer10Db), crossingSample + 1),
    );
    if (newNoiseStart < n - 4) {
      noiseEnergy = meanEnergyRange(energy, newNoiseStart, n);
    }

    // Refine interval to ~5 blocks per 10 dB of decay
    const targetInterval = Math.round(samplesPer10Db / 5);
    interval = Math.max(8, Math.min(Math.floor(n / 8), targetInterval));
  }

  // Check if noiseless / still decaying cleanly to the end
  if (!foundFloor) {
    const startBlock = meanEnergyRange(energy, 0, Math.max(1, Math.min(n, Math.round(0.01 * sampleRateHz))));
    const endBlock = meanEnergyRange(energy, Math.floor(n * 0.9), n);
    const dropDb = toDb(startBlock) - toDb(endBlock);
    if (dropDb >= 15) {
      let tailEnergy = 0;
      if (lastLine) {
        const decayRate = (-lastLine.slope * Math.LN10) / 10;
        const endLevelEnergy = Math.pow(10, (lastLine.intercept + lastLine.slope * n) / 10);
        if (decayRate > 0 && Number.isFinite(endLevelEnergy)) {
          tailEnergy = endLevelEnergy / decayRate;
        }
      }
      return {
        truncationSample: n,
        noiseEnergy: 0,
        tailEnergy,
        usableDecayDb: Math.min(90, Math.max(0, dropDb)),
        noiseFloor: {
          status: "still_decaying",
          truncation_time_ms: round((n / sampleRateHz) * 1000, 1),
        },
      };
    }
    return {
      truncationSample: n,
      noiseEnergy,
      tailEnergy: 0,
      usableDecayDb: Math.max(0, dropDb),
      noiseFloor: {
        status: "not_measurable",
        reason: "Could not separate a clear decay slope from background noise.",
      },
    };
  }

  // Tail compensation beyond crossingSample: E_tail = ∫_{t_c}^∞ E(t_c) e^{-k(t-t_c)} dt = E(t_c) / k
  let tailEnergy = 0;
  if (lastLine) {
    const kPerSample = (-lastLine.slope * Math.LN10) / 10;
    const crossEnergy = Math.pow(10, (lastLine.intercept + lastLine.slope * crossingSample) / 10);
    if (kPerSample > 0 && Number.isFinite(crossEnergy)) {
      tailEnergy = crossEnergy / kPerSample;
    }
  }

  const peakDb = toDb(peakEnergy);
  const floorDb = toDb(noiseEnergy);
  const usableDb = Math.max(0, peakDb - floorDb);

  return {
    truncationSample: crossingSample,
    noiseEnergy,
    tailEnergy,
    usableDecayDb: usableDb,
    noiseFloor: {
      status: "measured",
      level_db: round(floorDb - peakDb, 1),
      truncation_time_ms: round((crossingSample / sampleRateHz) * 1000, 1),
    },
  };
}

/**
 * Compute noise-truncated, tail-compensated Schroeder backward integral.
 */
export function buildSchroederCurve(
  samples: ArrayLike<number>,
  sampleRateHz: number,
  peakIndex: number,
): { schroeder: SchroederCurve; search: NoiseFloorSearchResult } {
  const safePeak = Math.max(0, Math.min(peakIndex, samples.length - 1));
  const length = samples.length - safePeak;
  const energy = new Float64Array(length);
  for (let i = 0; i < length; i++) {
    const s = samples[safePeak + i];
    energy[i] = s * s;
  }

  const search = searchNoiseFloor(energy, sampleRateHz);
  const trunc = Math.max(2, Math.min(length, search.truncationSample));
  const cumulative = new Float64Array(trunc);
  let acc = Math.max(0, search.tailEnergy);

  for (let i = trunc - 1; i >= 0; i--) {
    const net = Math.max(0, energy[i] - search.noiseEnergy);
    acc += net;
    cumulative[i] = acc;
  }

  const total = cumulative[0];
  const timeMs = new Array<number>(trunc);
  const energyDb = new Array<number>(trunc);
  if (total <= 0) {
    for (let i = 0; i < trunc; i++) {
      timeMs[i] = (i / sampleRateHz) * 1000;
      energyDb[i] = -100;
    }
  } else {
    for (let i = 0; i < trunc; i++) {
      timeMs[i] = (i / sampleRateHz) * 1000;
      energyDb[i] = 10 * Math.log10(Math.max(cumulative[i] / total, 1e-12));
    }
  }

  return {
    schroeder: { time_ms: timeMs, energy_db: energyDb, sample_rate_hz: sampleRateHz },
    search,
  };
}

function findTimeAtLevel(timeMs: number[], energyDb: number[], targetDb: number): number | null {
  for (let i = 0; i < energyDb.length; i++) {
    if (energyDb[i] <= targetDb) {
      if (i === 0) return timeMs[0];
      const d0 = energyDb[i - 1];
      const d1 = energyDb[i];
      const denom = d1 - d0;
      const t = Math.abs(denom) > 1e-12 ? (targetDb - d0) / denom : 0;
      return timeMs[i - 1] + t * (timeMs[i] - timeMs[i - 1]);
    }
  }
  return null;
}

function regressSchroeder(
  schroeder: SchroederCurve,
  startDb: number,
  endDb: number,
): { slope: number; intercept: number } | null {
  const { time_ms, energy_db } = schroeder;
  const startTime = findTimeAtLevel(time_ms, energy_db, startDb);
  const endTime = findTimeAtLevel(time_ms, energy_db, endDb);
  if (startTime === null || endTime === null || endTime <= startTime) return null;

  let n = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  const add = (x: number, y: number) => {
    n++;
    sx += x;
    sy += y;
    sxx += x * x;
    sxy += x * y;
  };
  add(startTime, startDb);
  for (let i = 0; i < time_ms.length; i++) {
    const t = time_ms[i];
    if (t > startTime && t < endTime) add(t, energy_db[i]);
  }
  add(endTime, endDb);

  const denom = n * sxx - sx * sx;
  if (Math.abs(denom) < 1e-12) return null;
  const slope = (n * sxy - sx * sy) / denom;
  if (!(slope < 0)) return null;
  return { slope, intercept: (sy - slope * sx) / n };
}

function rtFromRange(schroeder: SchroederCurve, startDb: number, endDb: number): number | null {
  const line = regressSchroeder(schroeder, startDb, endDb);
  if (!line) return null;
  const rt = -60 / (line.slope * 1000);
  return Number.isFinite(rt) && rt > 0 && rt < 30 ? round(rt, 3) : null;
}

function calculateTopt(schroeder: SchroederCurve, usableDb: number): number | null {
  if (usableDb < 25) return null;
  const edtLine = regressSchroeder(schroeder, 0, -10);
  const endDb = usableDb >= 35 ? -35 : -25;
  const lateLine = regressSchroeder(schroeder, -5, endDb);
  if (!edtLine || !lateLine) return rtFromRange(schroeder, -5, endDb);

  const slopeDiff = edtLine.slope - lateLine.slope;
  if (Math.abs(slopeDiff) < 1e-10) return rtFromRange(schroeder, -5, endDb);

  const xInter = (lateLine.intercept - edtLine.intercept) / slopeDiff;
  const yInter = edtLine.slope * xInter + edtLine.intercept;
  const startDb = Math.max(endDb + 10, Math.min(-2, yInter));
  return rtFromRange(schroeder, startDb, endDb) ?? rtFromRange(schroeder, -5, endDb);
}

function evaluateSchroeder(
  frequencyHz: number | "broadband",
  schroeder: SchroederCurve,
  search: NoiseFloorSearchResult,
): DecayMetrics {
  const usable = search.usableDecayDb;
  const curveDrop =
    schroeder.energy_db.length > 0
      ? -schroeder.energy_db[schroeder.energy_db.length - 1]
      : 0;
  const effectiveUsable = Math.min(usable, curveDrop);

  // Per ISO 3382-1: EDT needs ≥15 dB, T20 needs ≥25 dB (with ≥5 dB margin), T30 needs ≥35 dB
  const edt = effectiveUsable >= 15 ? rtFromRange(schroeder, 0, -10) : null;
  const t20 = effectiveUsable >= 25 ? rtFromRange(schroeder, -5, -25) : null;
  const t30 = effectiveUsable >= 35 ? rtFromRange(schroeder, -5, -35) : null;
  const topt = effectiveUsable >= 25 ? calculateTopt(schroeder, effectiveUsable) : null;

  const confidence: ConfidenceLevel =
    t30 !== null
      ? "high"
      : t20 !== null
        ? "medium"
        : edt !== null
          ? "low"
          : "uncertain";

  return {
    frequency_hz: frequencyHz,
    edt_seconds: edt,
    t20_seconds: t20,
    t30_seconds: t30,
    topt_seconds: topt,
    usable_decay_db: search.noiseFloor.status === "not_measurable" ? null : round(effectiveUsable, 1),
    noise_floor: search.noiseFloor,
    confidence,
  };
}

/** 4th-order Butterworth second-order section Q values. */
const BUTTERWORTH_4_Q = [
  1 / (2 * Math.cos(Math.PI / 8)),
  1 / (2 * Math.cos((3 * Math.PI) / 8)),
];

function applyBiquadInPlace(
  samples: Float64Array,
  type: "highpass" | "lowpass",
  cutoffHz: number,
  sampleRateHz: number,
  q: number,
): void {
  const k = Math.tan((Math.PI * cutoffHz) / sampleRateHz);
  const norm = 1 / (1 + k / q + k * k);
  const gain = type === "lowpass" ? k * k * norm : norm;
  const b0 = gain;
  const b1 = type === "lowpass" ? 2 * gain : -2 * gain;
  const b2 = gain;
  const a1 = 2 * (k * k - 1) * norm;
  const a2 = (1 - k / q + k * k) * norm;

  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    samples[i] = y;
  }
}

/**
 * Reverse-filtered 4th-order Butterworth band-pass (HP + LP cascade run backwards).
 * Running backwards puts filter ringing *before* the direct sound instead of
 * contaminating the post-impulse decay tail.
 */
export function reverseBandpassFilter(
  samples: ArrayLike<number>,
  sampleRateHz: number,
  centerFreqHz: number,
  bandwidthOctaves = 1,
): Float64Array {
  const ratio = Math.pow(2, bandwidthOctaves / 2);
  const lowHz = centerFreqHz / ratio;
  const highHz = centerFreqHz * ratio;

  const reversed = new Float64Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    reversed[i] = samples[samples.length - 1 - i];
  }
  for (const q of BUTTERWORTH_4_Q) {
    applyBiquadInPlace(reversed, "highpass", lowHz, sampleRateHz, q);
  }
  for (const q of BUTTERWORTH_4_Q) {
    applyBiquadInPlace(reversed, "lowpass", highHz, sampleRateHz, q);
  }
  reversed.reverse();
  return reversed;
}

export function analyzeBroadbandDecay(ir: ImpulseResponseData): DecayMetrics {
  const { schroeder, search } = buildSchroederCurve(
    ir.samples,
    ir.sample_rate_hz,
    ir.peak_index,
  );
  return evaluateSchroeder("broadband", schroeder, search);
}

export function analyzeDecay(
  ir: ImpulseResponseData,
  options: {
    octaveFraction?: 1 | 3;
    frequenciesHz?: number[];
    frequencyResponse?: FrequencyResponseData;
  } = {},
): DecayAnalysisResult {
  const { samples, sample_rate_hz, peak_index } = ir;
  const warnings: string[] = [];

  if (!samples || samples.length < 32 || sample_rate_hz <= 0) {
    throw new Error("Impulse response is too short or has an invalid sample rate for decay analysis.");
  }

  const broadband = analyzeBroadbandDecay(ir);
  const octaveFraction = options.octaveFraction ?? 1;
  const bandwidthOctaves = 1 / octaveFraction;
  const targetFreqs =
    options.frequenciesHz ??
    (octaveFraction === 3 ? [...THIRD_OCTAVE_BANDS_HZ] : [...OCTAVE_BANDS_HZ]);

  const nyquist = sample_rate_hz / 2;
  const halfRatio = Math.pow(2, bandwidthOctaves / 2);
  const afterPeakSamples = samples.length - peak_index;
  const afterPeakSeconds = afterPeakSamples / sample_rate_hz;

  const rawBands: DecayMetrics[] = [];
  const notMeasured: number[] = [];

  for (const freq of targetFreqs) {
    const lowEdge = freq / halfRatio;
    const highEdge = freq * halfRatio;

    // Require upper edge < 0.9 * Nyquist and at least 5 periods after peak
    if (highEdge >= nyquist * 0.9 || afterPeakSeconds < 5 / freq || lowEdge < 10) {
      notMeasured.push(freq);
      continue;
    }

    const filtered = reverseBandpassFilter(samples, sample_rate_hz, freq, bandwidthOctaves);

    // Search for peak in filtered IR near the direct peak (lead-in before peak due to reverse filter)
    const leadIn = Math.min(peak_index, Math.round((4 / lowEdge) * sample_rate_hz));
    const searchFrom = Math.max(0, peak_index - leadIn);
    const searchTo = Math.min(filtered.length - 1, peak_index + Math.round((2 / freq) * sample_rate_hz));
    let bandPeakIdx = peak_index;
    let maxAbs = -1;
    for (let i = searchFrom; i <= searchTo; i++) {
      const a = Math.abs(filtered[i]);
      if (a > maxAbs) {
        maxAbs = a;
        bandPeakIdx = i;
      }
    }

    const { schroeder, search } = buildSchroederCurve(filtered, sample_rate_hz, bandPeakIdx);
    const metrics = evaluateSchroeder(freq, schroeder, search);
    if (
      metrics.edt_seconds === null &&
      metrics.t20_seconds === null &&
      metrics.t30_seconds === null
    ) {
      notMeasured.push(freq);
    } else {
      rawBands.push(metrics);
    }
  }

  // Compute midband (500–2000 Hz) reference RT60 & EDT
  const midRtVals = rawBands
    .filter((b) => typeof b.frequency_hz === "number" && b.frequency_hz >= 500 && b.frequency_hz <= 2000)
    .map((b) => b.t30_seconds ?? b.t20_seconds ?? b.edt_seconds)
    .filter((v): v is number => v !== null);

  const midEdtVals = rawBands
    .filter((b) => typeof b.frequency_hz === "number" && b.frequency_hz >= 500 && b.frequency_hz <= 2000)
    .map((b) => b.edt_seconds ?? b.t20_seconds)
    .filter((v): v is number => v !== null);

  const mean = (arr: number[]) =>
    arr.length > 0 ? round(arr.reduce((a, b) => a + b, 0) / arr.length, 3) : null;

  const midbandRt60 = mean(midRtVals);
  const midbandEdt = mean(midEdtVals);
  const refDecay = midbandEdt ?? midbandRt60 ?? broadband.t20_seconds ?? broadband.edt_seconds;

  // Check if frequency response has a local peak near a ringing band
  const hasFrPeakNear = (freqHz: number): boolean => {
    const fr = options.frequencyResponse;
    if (!fr || fr.frequencies_hz.length === 0) return false;
    const bandPts: number[] = [];
    const surroundPts: number[] = [];
    for (let i = 0; i < fr.frequencies_hz.length; i++) {
      const f = fr.frequencies_hz[i];
      if (f >= freqHz / 1.15 && f <= freqHz * 1.15) bandPts.push(fr.spl_db[i]);
      else if (f >= freqHz / 2 && f <= freqHz * 2) surroundPts.push(fr.spl_db[i]);
    }
    if (bandPts.length === 0 || surroundPts.length === 0) return false;
    const maxIn = Math.max(...bandPts);
    surroundPts.sort((a, b) => a - b);
    const medOut = surroundPts[surroundPts.length >> 1];
    return maxIn - medOut >= 3.5;
  };

  const bands: BandDecayFinding[] = [];
  const ringingBands: DecayAnalysisResult["ringing_bands"] = [];
  const lateDecayOf = (m: DecayMetrics): number | null => {
    const vals = [m.t30_seconds, m.t20_seconds, m.edt_seconds].filter(
      (v): v is number => v !== null,
    );
    return vals.length > 0 ? Math.max(...vals) : null;
  };

  for (const b of rawBands) {
    const freqHz = b.frequency_hz as number;
    const val = lateDecayOf(b);
    let character: BandDecayFinding["decay_character"] = "normal";
    const causes: BandDecayFinding["possible_causes"] = [];

    if (val !== null && refDecay !== null && refDecay > 0 && freqHz <= 350) {
      const ratio = val / refDecay;
      if (ratio >= 2.2) {
        character = hasFrPeakNear(freqHz) ? "long_decay_at_response_peak" : "very_long_decay";
        causes.push({
          cause: "Room modal ringing (requires bass trapping or placement/EQ — EQ alone cannot cure decay without a peak)",
          confidence: "possible",
        });
      }
    }

    bands.push({
      ...b,
      frequency_hz: freqHz,
      decay_character: character,
      possible_causes: causes,
    });
  }

  // Narrowband late-tail spectral ringing detector (20–300 Hz):
  // Band-pass filter skirts bleed a strong late sinusoid across adjacent 1/3-oct bands;
  // comparing two windowed FFTs of the late decay isolates exact ringing frequencies
  // and measures each mode's own T60 without skirt bleed or false alarms on smooth bass tilt.
  const scanReference = midbandRt60 ?? refDecay;
  if (scanReference !== null && scanReference > 0 && afterPeakSeconds >= 0.4) {
    const winS = Math.min(0.45, Math.max(0.25, afterPeakSeconds * 0.28));
    const t1S = Math.min(afterPeakSeconds * 0.3, Math.max(0.12, scanReference * 0.8));
    const stepS = Math.min(afterPeakSeconds - t1S - winS, Math.max(0.15, scanReference * 0.8));

    if (stepS >= 0.1 && t1S + stepS + winS <= afterPeakSeconds) {
      const winN = Math.round(winS * sample_rate_hz);
      const start1 = peak_index + Math.round(t1S * sample_rate_hz);
      const start2 = peak_index + Math.round((t1S + stepS) * sample_rate_hz);
      const fftSize = nextPowerOfTwo(Math.max(winN, Math.round(sample_rate_hz / 1.5)));
      const binHz = sample_rate_hz / fftSize;

      // Hann-windowed segments for clean spectral sidelobes (-31 dB first sidelobe)
      const seg1 = new Float64Array(winN);
      const seg2 = new Float64Array(winN);
      for (let i = 0; i < winN; i++) {
        const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (winN - 1)));
        seg1[i] = (samples[start1 + i] ?? 0) * w;
        seg2[i] = (samples[start2 + i] ?? 0) * w;
      }

      const p1 = powerSpectrum(seg1, fftSize);
      const p2 = powerSpectrum(seg2, fftSize);
      const kMin = Math.max(2, Math.floor(20 / binHz));
      const kMax = Math.min(p1.length - 2, Math.ceil(300 / binHz));

      // Convert late spectrum to dB and estimate local spectral floor via median
      const db1 = new Float64Array(kMax + 2);
      const db2 = new Float64Array(kMax + 2);
      for (let k = kMin - 1; k <= kMax + 1; k++) {
        db1[k] = toDb(p1[k]);
        db2[k] = toDb(p2[k]);
      }

      const halfWinBins = Math.max(8, Math.round(25 / binHz));
      const candidates: Array<{ hz: number; t60: number; promDb: number }> = [];

      for (let k = kMin; k <= kMax; k++) {
        if (db1[k] <= db1[k - 1] || db1[k] < db1[k + 1]) continue;
        const lo = Math.max(kMin, k - halfWinBins);
        const hi = Math.min(kMax, k + halfWinBins);
        const localVals: number[] = [];
        for (let j = lo; j <= hi; j++) localVals.push(db1[j]);
        localVals.sort((a, b) => a - b);
        const localMed = localVals[localVals.length >> 1];
        const prom = db1[k] - localMed;
        if (prom < 14) continue;

        // Parabolic peak interpolation for sub-bin frequency precision
        const alpha = db1[k - 1];
        const beta = db1[k];
        const gamma = db1[k + 1];
        const denom = alpha - 2 * beta + gamma;
        const delta = Math.abs(denom) > 1e-9 ? 0.5 * ((alpha - gamma) / denom) : 0;
        const exactHz = (k + Math.max(-0.5, Math.min(0.5, delta))) * binHz;

        // Measure decay rate of this exact bin (sum 3-bin power around k for phase stability)
        const e1 = p1[k - 1] + p1[k] + p1[k + 1];
        const e2 = p2[k - 1] + p2[k] + p2[k + 1];
        const dropDb = toDb(e1) - toDb(e2);
        // Must genuinely decay (rejects stationary hum / stationary noise spikes)
        if (dropDb < 2.0) continue;
        const t60 = (60 * stepS) / dropDb;
        if (t60 >= scanReference * 2.0 && t60 < 15) {
          candidates.push({ hz: exactHz, t60, promDb: prom });
        }
      }

      // Non-maximum suppression within ±1/8 octave
      candidates.sort((a, b) => b.promDb - a.promDb);
      const kept: typeof candidates = [];
      for (const cand of candidates) {
        if (!kept.some((prev) => Math.abs(Math.log2(cand.hz / prev.hz)) < 1 / 8)) {
          kept.push(cand);
        }
      }
      kept.sort((a, b) => a.hz - b.hz);

      for (const r of kept) {
        ringingBands.push({
          frequency_hz: Math.round(r.hz * 10) / 10,
          edt_seconds: null,
          t20_seconds: round(r.t60, 3),
          ratio_to_midband: round(r.t60 / scanReference, 2),
          decay_character: hasFrPeakNear(r.hz)
            ? "long_decay_at_response_peak"
            : "very_long_decay",
        });
      }
    }
  }

  if (notMeasured.length > 0) {
    warnings.push(
      `${notMeasured.length} band(s) could not be measured due to bandwidth, IR length, or insufficient SNR above noise floor.`,
    );
  }

  return {
    broadband,
    bands,
    not_measured_frequencies_hz: notMeasured,
    midband_rt60_seconds: midbandRt60,
    midband_edt_seconds: midbandEdt,
    ringing_bands: ringingBands,
    warnings,
  };
}
