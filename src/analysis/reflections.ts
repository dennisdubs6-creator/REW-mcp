/**
 * Early reflection, comb-filtering, and ISO 3382 clarity (C50 / C80 / D50) analysis.
 *
 * Key upgrades over upstream rew-mcp:
 * - Full-range (|sample|) vs band-limited (Hilbert envelope) search with zero -2.5 dB level bias.
 * - Specular prominence gate via robust local MAD (median absolute background) so a pure
 *   diffuse exponential decay no longer produces dozens of phantom reflections.
 * - Noise-floor-gated clarity metrics (`status: "not_measurable"` when SNR is too low).
 * - Reports `offset_in_data_ms` honestly (`arrival_time` is not measurable from padded REW IRs).
 * - Never guesses a room surface (`likely_source: "Not identified"`) without speaker/room geometry.
 */

import type { ConfidenceLevel, ImpulseResponseData } from "./types.js";
import { analyticEnvelope, nextPowerOfTwo, powerSpectrum } from "./fft.js";
import { searchNoiseFloor } from "./decay.js";

const SPEED_OF_SOUND_M_S = 343;
const FULL_RANGE_BLANKING_MS = 0.5;
const PRE_DIRECT_S = 0.005;
const SPECTRUM_WINDOW_S = 0.2;
const BAND_EDGE_DB = 20;
const BAND_LIMITED_FRACTION_OF_NYQUIST = 0.25;
const BLANKING_PERIODS = 3;

const round = (v: number, p = 2) => Math.round(v * 10 ** p) / 10 ** p;

export interface DirectSoundInfo {
  /** Time from sample 0 to the peak — NOT acoustic flight time (REW pads before peak). */
  offset_in_data_ms: number;
  arrival_time: { status: "not_measurable"; reason: string };
  level_db: number;
  peak_sample_index: number;
}

export interface EarlyReflection {
  delay_ms: number;
  level_relative_db: number;
  prominence_above_diffuse_db: number | null;
  path_difference_m: number;
  likely_source: string;
  source_confidence: ConfidenceLevel;
  comb_filtering: {
    first_null_hz: number;
    affected_nulls_hz: number[];
  };
}

export interface ClarityResult {
  status: "measured" | "partial" | "not_measurable";
  reason?: string;
  c50_db: number | null;
  c80_db: number | null;
  d50_percent: number | null;
  usable_decay_db: number | null;
  truncation_time_ms: number | null;
}

export interface ImpulseAnalysisResult {
  direct_sound: DirectSoundInfo;
  search_method: "samples" | "envelope";
  band_limited: boolean;
  upper_band_edge_hz: number | null;
  early_reflections: EarlyReflection[];
  itd_gap_ms: number | null;
  itd_assessment: "excellent" | "good" | "acceptable" | "short" | "poor";
  clarity: ClarityResult;
  recommendations: string[];
}

export function findDirectSound(ir: ImpulseResponseData): DirectSoundInfo {
  const { samples, sample_rate_hz, peak_index } = ir;
  if (!samples || samples.length === 0 || sample_rate_hz <= 0) {
    return {
      offset_in_data_ms: 0,
      arrival_time: {
        status: "not_measurable",
        reason: "Impulse response is empty.",
      },
      level_db: -200,
      peak_sample_index: 0,
    };
  }
  const safePeak = Math.max(0, Math.min(peak_index, samples.length - 1));
  const peakVal = Math.abs(samples[safePeak]);
  return {
    offset_in_data_ms: round((safePeak / sample_rate_hz) * 1000, 3),
    arrival_time: {
      status: "not_measurable",
      reason:
        "REW pads impulse responses before the peak; offset_in_data_ms is buffer position, not acoustic time-of-flight.",
    },
    level_db: round(20 * Math.log10(peakVal + 1e-12), 2),
    peak_sample_index: safePeak,
  };
}

function estimateUpperBandEdge(ir: ImpulseResponseData): number | null {
  const { samples, sample_rate_hz, peak_index } = ir;
  if (!samples || samples.length === 0 || sample_rate_hz <= 0) return null;
  const start = Math.max(0, peak_index - Math.round(PRE_DIRECT_S * sample_rate_hz));
  const end = Math.min(samples.length, start + Math.round(SPECTRUM_WINDOW_S * sample_rate_hz));
  const size = nextPowerOfTwo(Math.max(end - start, 2));
  const power = powerSpectrum(samples.slice(start, end), size);
  const binHz = sample_rate_hz / size;
  const nyquist = sample_rate_hz / 2;

  const bands: Array<{ centreHz: number; powerDb: number }> = [];
  const halfBand = Math.pow(2, 1 / 6);
  for (let centre = 20; centre <= nyquist; centre *= Math.pow(2, 1 / 6)) {
    const kLow = Math.max(1, Math.ceil(centre / halfBand / binHz));
    const kHigh = Math.min(power.length - 1, Math.floor((centre * halfBand) / binHz));
    let sum = 0;
    let count = 0;
    for (let k = kLow; k <= kHigh; k++) {
      sum += power[k];
      count++;
    }
    if (count === 0) {
      const k = Math.min(power.length - 1, Math.max(1, Math.round(centre / binHz)));
      sum = power[k];
      count = 1;
    }
    bands.push({ centreHz: centre, powerDb: 10 * Math.log10(sum / count + 1e-300) });
  }
  if (bands.length === 0) return null;
  const maxDb = Math.max(...bands.map((b) => b.powerDb));
  if (!Number.isFinite(maxDb) || maxDb <= -2990) return null;
  let edge = bands[0].centreHz;
  for (const b of bands) {
    if (b.powerDb >= maxDb - BAND_EDGE_DB) edge = b.centreHz;
  }
  return edge;
}

function medianOf(arr: number[]): number {
  if (arr.length === 0) return 0;
  arr.sort((a, b) => a - b);
  const mid = arr.length >> 1;
  return arr.length % 2 === 1 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

/**
 * Compute local diffuse background sigma via robust MAD in flanking windows
 * [i - outer, i - guard] ∪ [i + guard, i + outer] so nearby discrete spikes
 * don't raise the background estimate.
 */
function localDiffuseSigma(
  levelAt: (i: number) => number,
  index: number,
  firstIdx: number,
  lastIdx: number,
  guardSamples: number,
  outerSamples: number,
  medianToSigmaScale: number,
): number {
  const vals: number[] = [];
  const leftStart = Math.max(firstIdx, index - outerSamples);
  const leftEnd = Math.max(firstIdx, index - guardSamples);
  for (let i = leftStart; i < leftEnd; i++) vals.push(levelAt(i));

  const rightStart = Math.min(lastIdx, index + guardSamples + 1);
  const rightEnd = Math.min(lastIdx + 1, index + outerSamples + 1);
  for (let i = rightStart; i < rightEnd; i++) vals.push(levelAt(i));

  if (vals.length < 8) return 0;
  return medianOf(vals) / medianToSigmaScale;
}

export function detectEarlyReflections(
  ir: ImpulseResponseData,
  options: {
    maxTimeMs?: number;
    thresholdDb?: number;
    minSeparationMs?: number;
  } = {},
): {
  reflections: EarlyReflection[];
  searchMethod: "samples" | "envelope";
  bandLimited: boolean;
  upperBandEdgeHz: number | null;
} {
  const maxTimeMs = options.maxTimeMs ?? 50;
  const thresholdDb = options.thresholdDb ?? -20.5;
  const minSeparationMs = options.minSeparationMs ?? 0.5;

  const { samples, sample_rate_hz } = ir;
  if (!samples || samples.length === 0 || sample_rate_hz <= 0) {
    return { reflections: [], searchMethod: "samples", bandLimited: false, upperBandEdgeHz: null };
  }

  const direct = findDirectSound(ir);
  const peakIndex = direct.peak_sample_index;
  const maxSamples = Math.floor((maxTimeMs / 1000) * sample_rate_hz);
  const edgeHz = estimateUpperBandEdge(ir);
  const nyquist = sample_rate_hz / 2;
  const bandLimited = edgeHz !== null && edgeHz < nyquist * BAND_LIMITED_FRACTION_OF_NYQUIST;
  const searchMethod: "samples" | "envelope" = bandLimited ? "envelope" : "samples";

  let levelAt: (i: number) => number;
  let firstIndex: number;
  let lastIndex: number;
  let directIndex: number;
  let directAmp: number;

  if (searchMethod === "envelope" && edgeHz !== null) {
    const segStart = Math.max(0, peakIndex - Math.round(PRE_DIRECT_S * sample_rate_hz));
    const segEnd = Math.min(samples.length, peakIndex + maxSamples + 2);
    const env = analyticEnvelope(samples.slice(segStart, segEnd));
    const halfPeriod = Math.max(1, Math.round((0.5 / edgeHz) * sample_rate_hz));
    directIndex = peakIndex;
    for (
      let i = Math.max(segStart, peakIndex - halfPeriod);
      i <= Math.min(segEnd - 1, peakIndex + halfPeriod);
      i++
    ) {
      if (env[i - segStart] > env[directIndex - segStart]) directIndex = i;
    }
    levelAt = (i) => env[i - segStart];
    firstIndex = segStart;
    lastIndex = segEnd - 1;
    directAmp = env[directIndex - segStart];
  } else {
    levelAt = (i) => Math.abs(samples[i]);
    firstIndex = 0;
    lastIndex = samples.length - 1;
    directIndex = peakIndex;
    directAmp = Math.abs(samples[peakIndex]);
  }

  if (directAmp <= 0) {
    return { reflections: [], searchMethod, bandLimited, upperBandEdgeHz: edgeHz };
  }

  const directDb = 20 * Math.log10(directAmp + 1e-12);
  const blankingMs =
    searchMethod === "envelope" && edgeHz !== null
      ? Math.max(FULL_RANGE_BLANKING_MS, (BLANKING_PERIODS / edgeHz) * 1000)
      : FULL_RANGE_BLANKING_MS;
  const blankingSamples = Math.max(10, Math.floor((blankingMs / 1000) * sample_rate_hz));
  const sepMs =
    searchMethod === "envelope" && edgeHz !== null
      ? Math.max(minSeparationMs, 1000 / edgeHz)
      : minSeparationMs;
  const minSepSamples = Math.max(1, Math.floor((sepMs / 1000) * sample_rate_hz));

  const searchStart = Math.max(firstIndex + 1, directIndex + blankingSamples);
  const searchEnd = Math.min(directIndex + maxSamples, lastIndex);

  // Diffuse-tail rejection parameters:
  // Half-normal median = 0.6745 * sigma; Rayleigh median = 1.1774 * sigma.
  // Require peak >= 4.2 * sigma_diffuse (~12.5 dB above diffuse sigma) to reject
  // diffuse Gaussian reverberation tails while keeping discrete specular reflections.
  const medianToSigma = searchMethod === "envelope" ? 1.1774 : 0.6745;
  const minSpecularRatio = searchMethod === "envelope" ? 4.3 : 4.2;
  const guardSamples = Math.max(4, Math.round(0.00035 * sample_rate_hz));
  const outerSamples = Math.max(guardSamples + 16, Math.round(0.003 * sample_rate_hz));

  interface Candidate {
    index: number;
    amp: number;
    relativeDb: number;
    prominenceDb: number | null;
  }

  const candidates: Candidate[] = [];
  for (let i = searchStart; i < searchEnd; i++) {
    const cur = levelAt(i);
    if (cur > levelAt(i - 1) && cur >= levelAt(i + 1)) {
      const relDb = 20 * Math.log10(cur + 1e-12) - directDb;
      if (relDb < thresholdDb) continue;

      const sigma = localDiffuseSigma(
        levelAt,
        i,
        Math.max(firstIndex, directIndex + blankingSamples),
        lastIndex,
        guardSamples,
        outerSamples,
        medianToSigma,
      );

      if (sigma > 1e-10) {
        if (cur < sigma * minSpecularRatio) continue;
        const promDb = round(20 * Math.log10(cur / sigma), 1);
        candidates.push({ index: i, amp: cur, relativeDb: relDb, prominenceDb: promDb });
      } else {
        candidates.push({ index: i, amp: cur, relativeDb: relDb, prominenceDb: null });
      }
    }
  }

  // Greedy non-maximum suppression keeping strongest reflection per ±minSepSamples window
  candidates.sort((a, b) => b.amp - a.amp);
  const selected: Candidate[] = [];
  for (const c of candidates) {
    if (!selected.some((s) => Math.abs(s.index - c.index) < minSepSamples)) {
      selected.push(c);
    }
  }
  selected.sort((a, b) => a.index - b.index);

  const reflections: EarlyReflection[] = selected.map((peak) => {
    const delayMs = ((peak.index - directIndex) / sample_rate_hz) * 1000;
    const pathDiffM = (delayMs / 1000) * SPEED_OF_SOUND_M_S;
    const firstNullHz = 1 / (2 * (delayMs / 1000));
    const nulls: number[] = [];
    for (let n = 1; n <= 5; n++) {
      const f = (2 * n - 1) * firstNullHz;
      if (f <= 20000) nulls.push(Math.round(f));
    }
    return {
      delay_ms: round(delayMs, 2),
      level_relative_db: round(peak.relativeDb, 1),
      prominence_above_diffuse_db: peak.prominenceDb,
      path_difference_m: round(pathDiffM, 2),
      likely_source: "Not identified",
      source_confidence: "uncertain",
      comb_filtering: {
        first_null_hz: Math.round(firstNullHz),
        affected_nulls_hz: nulls,
      },
    };
  });

  return { reflections, searchMethod, bandLimited, upperBandEdgeHz: edgeHz ? Math.round(edgeHz) : null };
}

/**
 * Noise-floor-gated ISO 3382 clarity (C50, C80, D50).
 * Truncates late-energy integration at the Lundeby noise-floor crossing and
 * subtracts noise energy so a dry room's noise tail never reads as "Low clarity".
 */
export function calculateClarityMetrics(ir: ImpulseResponseData): ClarityResult {
  const { samples, sample_rate_hz, peak_index } = ir;
  if (!samples || samples.length < 32 || sample_rate_hz <= 0) {
    return {
      status: "not_measurable",
      reason: "Impulse response is too short.",
      c50_db: null,
      c80_db: null,
      d50_percent: null,
      usable_decay_db: null,
      truncation_time_ms: null,
    };
  }

  const safePeak = Math.max(0, Math.min(peak_index, samples.length - 1));
  const len = samples.length - safePeak;
  const energy = new Float64Array(len);
  for (let i = 0; i < len; i++) {
    const s = samples[safePeak + i];
    energy[i] = s * s;
  }

  const search = searchNoiseFloor(energy, sample_rate_hz);
  if (search.noiseFloor.status === "not_measurable" || search.usableDecayDb < 20) {
    return {
      status: "not_measurable",
      reason:
        search.noiseFloor.status === "not_measurable"
          ? search.noiseFloor.reason
          : `Usable decay above noise floor (${round(search.usableDecayDb, 1)} dB) is below 20 dB required for reliable clarity.`,
      c50_db: null,
      c80_db: null,
      d50_percent: null,
      usable_decay_db: round(search.usableDecayDb, 1),
      truncation_time_ms:
        search.noiseFloor.status !== "not_measurable" ? search.noiseFloor.truncation_time_ms : null,
    };
  }

  const trunc = Math.min(len, search.truncationSample);
  const s50 = Math.round(0.05 * sample_rate_hz);
  const s80 = Math.round(0.08 * sample_rate_hz);

  let early50 = 0;
  let late50 = 0;
  let early80 = 0;
  let late80 = 0;

  for (let i = 0; i < trunc; i++) {
    const net = Math.max(0, energy[i] - search.noiseEnergy);
    if (i < s50) early50 += net;
    else late50 += net;
    if (i < s80) early80 += net;
    else late80 += net;
  }

  // Add extrapolated tail energy beyond truncation to late buckets
  if (trunc >= s50) late50 += Math.max(0, search.tailEnergy);
  if (trunc >= s80) late80 += Math.max(0, search.tailEnergy);

  const can50 = early50 > 0 && (late50 > 0 || trunc >= s50);
  const can80 = trunc >= s80 && early80 > 0 && late80 > 0;

  const c50 = can50 ? round(10 * Math.log10(early50 / Math.max(late50, 1e-12)), 2) : null;
  const d50 = can50 ? round((early50 / (early50 + late50)) * 100, 1) : null;
  const c80 = can80 ? round(10 * Math.log10(early80 / Math.max(late80, 1e-12)), 2) : null;

  const status: ClarityResult["status"] =
    c50 !== null && c80 !== null ? "measured" : c50 !== null ? "partial" : "not_measurable";

  return {
    status,
    ...(status === "partial" && {
      reason: "Decay reaches the noise floor before 80 ms — C80 is not measurable, C50/D50 are valid.",
    }),
    c50_db: c50,
    c80_db: c80,
    d50_percent: d50,
    usable_decay_db: round(search.usableDecayDb, 1),
    truncation_time_ms: search.noiseFloor.truncation_time_ms,
  };
}

export function analyzeImpulse(
  ir: ImpulseResponseData,
  options: {
    maxTimeMs?: number;
    thresholdDb?: number;
    minSeparationMs?: number;
  } = {},
): ImpulseAnalysisResult {
  const direct = findDirectSound(ir);
  const { reflections, searchMethod, bandLimited, upperBandEdgeHz } = detectEarlyReflections(
    ir,
    options,
  );
  const clarity = calculateClarityMetrics(ir);

  const itdGapMs = reflections.length > 0 ? reflections[0].delay_ms : null;
  const itdAssessment: ImpulseAnalysisResult["itd_assessment"] =
    itdGapMs === null || itdGapMs >= 30
      ? "excellent"
      : itdGapMs >= 20
        ? "good"
        : itdGapMs >= 10
          ? "acceptable"
          : itdGapMs >= 5
            ? "short"
            : "poor";

  const recommendations: string[] = [];
  if (reflections.length > 0) {
    const strongest = reflections.reduce((best, r) =>
      r.level_relative_db > best.level_relative_db ? r : best,
    );
    recommendations.push(
      `Strongest discrete early reflection at ${strongest.delay_ms} ms (${strongest.level_relative_db} dB, +${strongest.path_difference_m} m extra path). Locate the surface with a mirror or string test matching that extra path length (desk, side wall, ceiling, or floor) and treat or reposition — EQ cannot fix reflection comb filtering.`,
    );
  }
  if (itdAssessment === "poor" || itdAssessment === "short") {
    recommendations.push(
      `Very short Initial Time Delay gap (${itdGapMs} ms) — first reflection arrives inside the comb-filtering / imaging-blur zone (<10 ms).`,
    );
  }

  return {
    direct_sound: direct,
    search_method: searchMethod,
    band_limited: bandLimited,
    upper_band_edge_hz: upperBandEdgeHz,
    early_reflections: reflections,
    itd_gap_ms: itdGapMs,
    itd_assessment: itdAssessment,
    clarity,
    recommendations,
  };
}
