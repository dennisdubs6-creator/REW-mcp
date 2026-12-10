/**
 * Spectrum analysis: peak/null detection, per-band statistics, log decimation,
 * and before/after measurement comparison.
 *
 * Combines rew-mcp's fixed median-baseline turning-point detector (log-resampled,
 * 1/3-octave edge flank protection, real null Q, no 1/3-octave axial merging)
 * with room-eq-wizard-mcp's compact LLM-sized summaries and diff localization.
 */

import type {
  BandStat,
  DetectedFeature,
  FrequencyResponseData,
  Severity,
  SpectrumPoint,
  SpectrumSummary,
} from "./types.js";
import { smoothFractionalOctave } from "./smoothing.js";

const BANDS: ReadonlyArray<readonly [string, number, number]> = [
  ["sub-bass", 20, 60],
  ["bass", 60, 250],
  ["low-mid", 250, 500],
  ["mid", 500, 2000],
  ["high-mid", 2000, 6000],
  ["treble", 6000, 20000],
];

const REFERENCE_HALF_WINDOW_OCTAVES = 1;
const REFERENCE_POINTS_PER_OCTAVE = 48;
const MIN_FLANK_OCTAVES = 1 / 3;
const TURNING_POINT_DB = 1;

const round = (v: number, places = 2): number => {
  const f = 10 ** places;
  return Math.round(v * f) / f;
};

function classifySeverity(absDeviationDb: number): Severity {
  if (absDeviationDb >= 10) return "significant";
  if (absDeviationDb >= 6) return "moderate";
  if (absDeviationDb >= 3) return "minor";
  return "negligible";
}

interface TurningPoint {
  index: number;
  kind: "peak" | "null";
}

function findTurningPoints(spl: number[]): TurningPoint[] {
  const points: TurningPoint[] = [];
  let direction: "up" | "down" | undefined;
  let max = -Infinity;
  let maxFirst = 0;
  let maxLast = 0;
  let min = Infinity;
  let minFirst = 0;
  let minLast = 0;

  for (let i = 0; i < spl.length; i++) {
    const level = spl[i];
    if (!Number.isFinite(level)) continue;

    if (level > max) {
      max = level;
      maxFirst = i;
      maxLast = i;
    } else if (level === max) {
      maxLast = i;
    }
    if (level < min) {
      min = level;
      minFirst = i;
      minLast = i;
    } else if (level === min) {
      minLast = i;
    }

    if (direction !== "down" && level <= max - TURNING_POINT_DB) {
      if (direction === "up") {
        points.push({ index: Math.floor((maxFirst + maxLast) / 2), kind: "peak" });
      }
      direction = "down";
      min = level;
      minFirst = i;
      minLast = i;
    } else if (direction !== "up" && level >= min + TURNING_POINT_DB) {
      if (direction === "down") {
        points.push({ index: Math.floor((minFirst + minLast) / 2), kind: "null" });
      }
      direction = "up";
      max = level;
      maxFirst = i;
      maxLast = i;
    }
  }

  return points;
}

interface LogCurve {
  startHz: number;
  splDb: number[];
}

function resampleLog(frequencies: number[], spl: number[]): LogCurve {
  const startHz = frequencies[0];
  const endHz = frequencies[frequencies.length - 1];
  const octaves = Math.log2(endHz / startHz);
  const count = Math.max(2, Math.floor(octaves * REFERENCE_POINTS_PER_OCTAVE) + 1);
  const resampled = new Array<number>(count);

  let j = 0;
  for (let k = 0; k < count; k++) {
    const freq = startHz * Math.pow(2, k / REFERENCE_POINTS_PER_OCTAVE);
    while (j < frequencies.length - 2 && frequencies[j + 1] < freq) j++;
    const f0 = frequencies[j];
    const f1 = frequencies[j + 1];
    const span = f1 > f0 && f0 > 0 ? Math.log2(f1 / f0) : 0;
    const t = span > 0 ? Math.min(1, Math.max(0, Math.log2(freq / f0) / span)) : 0;
    resampled[k] = spl[j] + t * (spl[j + 1] - spl[j]);
  }
  return { startHz, splDb: resampled };
}

function referenceLevel(curve: LogCurve, centreHz: number): number {
  const position = Math.log2(centreHz / curve.startHz) * REFERENCE_POINTS_PER_OCTAVE;
  const halfWindow = REFERENCE_HALF_WINDOW_OCTAVES * REFERENCE_POINTS_PER_OCTAVE;
  const from = Math.max(0, Math.ceil(position - halfWindow));
  const to = Math.min(curve.splDb.length - 1, Math.floor(position + halfWindow));
  const slice = curve.splDb.slice(from, to + 1).filter(Number.isFinite);
  if (slice.length === 0) return NaN;
  slice.sort((a, b) => a - b);
  const mid = slice.length >> 1;
  return slice.length % 2 === 1 ? slice[mid] : (slice[mid - 1] + slice[mid]) / 2;
}

function estimateFeatureBandwidth(
  frequencies: number[],
  spl: number[],
  index: number,
  kind: "peak" | "null",
): { q: number | null; bandwidthHz: number | null } {
  const centreFreq = frequencies[index];
  const centreLevel = spl[index];
  const threshold = kind === "peak" ? centreLevel - 3 : centreLevel + 3;

  let lowHz: number | null = null;
  for (let i = index - 1; i >= 0; i--) {
    const crossed = kind === "peak" ? spl[i] <= threshold : spl[i] >= threshold;
    if (crossed) {
      const d0 = spl[i + 1] - threshold;
      const d1 = spl[i] - threshold;
      const denom = d0 - d1;
      const t = Math.abs(denom) > 1e-9 ? d0 / denom : 0.5;
      lowHz = frequencies[i + 1] + t * (frequencies[i] - frequencies[i + 1]);
      break;
    }
  }

  let highHz: number | null = null;
  for (let i = index + 1; i < frequencies.length; i++) {
    const crossed = kind === "peak" ? spl[i] <= threshold : spl[i] >= threshold;
    if (crossed) {
      const d0 = spl[i - 1] - threshold;
      const d1 = spl[i] - threshold;
      const denom = d0 - d1;
      const t = Math.abs(denom) > 1e-9 ? d0 / denom : 0.5;
      highHz = frequencies[i - 1] + t * (frequencies[i] - frequencies[i - 1]);
      break;
    }
  }

  if (lowHz === null || highHz === null || highHz <= lowHz) {
    return { q: null, bandwidthHz: null };
  }
  const bw = highHz - lowHz;
  const q = centreFreq / bw;
  return { q: round(q, 2), bandwidthHz: round(bw, 1) };
}

export interface FeatureDetectionOptions {
  /** Minimum |deviation| in dB from the ±1-octave median baseline. Default 3. */
  minDeviationDb?: number;
  minFreqHz?: number;
  maxFreqHz?: number;
  /**
   * Local smoothing fraction (1/n octave) applied before detection.
   * Default 0 when REW already supplied smoothed data; pass 12 for unsmoothed curves.
   */
  smoothingOctaveFraction?: number;
  /** Max peaks + nulls returned combined (0 = unlimited). Default 24. */
  maxFeatures?: number;
}

export function detectPeaksAndNulls(
  fr: FrequencyResponseData,
  options: FeatureDetectionOptions = {},
): {
  peaks: DetectedFeature[];
  nulls: DetectedFeature[];
  totalPeaksFound: number;
  totalNullsFound: number;
  truncated: boolean;
} {
  const {
    minDeviationDb = 3,
    minFreqHz = 20,
    maxFreqHz = 20000,
    smoothingOctaveFraction = 0,
    maxFeatures = 24,
  } = options;

  // Filter finite positive points
  const freqs: number[] = [];
  const spl: number[] = [];
  const phase: number[] = [];
  const nRaw = Math.min(fr.frequencies_hz.length, fr.spl_db.length);
  for (let i = 0; i < nRaw; i++) {
    const f = fr.frequencies_hz[i];
    const db = fr.spl_db[i];
    if (Number.isFinite(f) && f > 0 && Number.isFinite(db)) {
      freqs.push(f);
      spl.push(db);
      phase.push(fr.phase_degrees[i] ?? 0);
    }
  }

  if (freqs.length < 3) {
    return { peaks: [], nulls: [], totalPeaksFound: 0, totalNullsFound: 0, truncated: false };
  }

  const prepared: FrequencyResponseData =
    smoothingOctaveFraction > 0
      ? smoothFractionalOctave(
          { frequencies_hz: freqs, spl_db: spl, phase_degrees: phase },
          smoothingOctaveFraction,
        )
      : { frequencies_hz: freqs, spl_db: spl, phase_degrees: phase };

  const firstFreq = prepared.frequencies_hz[0];
  const lastFreq = prepared.frequencies_hz[prepared.frequencies_hz.length - 1];
  const flankRatio = Math.pow(2, MIN_FLANK_OCTAVES);
  const effectiveMinHz = Math.max(minFreqHz, firstFreq * flankRatio);
  const effectiveMaxHz = Math.min(maxFreqHz, lastFreq / flankRatio);

  const logCurve = resampleLog(prepared.frequencies_hz, prepared.spl_db);
  const turning = findTurningPoints(prepared.spl_db);

  const allFeatures: DetectedFeature[] = [];

  for (const tp of turning) {
    const freq = prepared.frequencies_hz[tp.index];
    if (freq < effectiveMinHz || freq > effectiveMaxHz) continue;

    const level = prepared.spl_db[tp.index];
    const baseline = referenceLevel(logCurve, freq);
    if (!Number.isFinite(baseline)) continue;

    const deviation = level - baseline;
    if (tp.kind === "peak" && deviation < minDeviationDb) continue;
    if (tp.kind === "null" && -deviation < minDeviationDb) continue;

    const { q, bandwidthHz } = estimateFeatureBandwidth(
      prepared.frequencies_hz,
      prepared.spl_db,
      tp.index,
      tp.kind,
    );

    allFeatures.push({
      kind: tp.kind,
      frequency_hz: round(freq, 1),
      level_db: round(level, 1),
      deviation_db: round(deviation, 1),
      q_factor: q,
      bandwidth_hz: bandwidthHz,
      severity: classifySeverity(Math.abs(deviation)),
      eq_correctable: tp.kind === "peak",
    });
  }

  // Sort strongest deviations first before optional truncation
  allFeatures.sort((a, b) => Math.abs(b.deviation_db) - Math.abs(a.deviation_db));

  const allPeaks = allFeatures.filter((f) => f.kind === "peak");
  const allNulls = allFeatures.filter((f) => f.kind === "null");
  const truncated = maxFeatures > 0 && allFeatures.length > maxFeatures;
  const kept = truncated ? allFeatures.slice(0, maxFeatures) : allFeatures;

  return {
    peaks: kept.filter((f) => f.kind === "peak"),
    nulls: kept.filter((f) => f.kind === "null"),
    totalPeaksFound: allPeaks.length,
    totalNullsFound: allNulls.length,
    truncated,
  };
}

export function computeBandStats(
  freqsHz: ArrayLike<number>,
  magDb: ArrayLike<number>,
): BandStat[] {
  const n = Math.min(freqsHz.length, magDb.length);
  return BANDS.map(([band, lowHz, highHz]) => {
    let sum = 0;
    let count = 0;
    let minDb = Infinity;
    let maxDb = -Infinity;
    for (let i = 0; i < n; i++) {
      const f = freqsHz[i];
      const db = magDb[i];
      if (!Number.isFinite(f) || !Number.isFinite(db)) continue;
      if (f >= lowHz && f < highHz) {
        sum += db;
        count++;
        if (db < minDb) minDb = db;
        if (db > maxDb) maxDb = db;
      }
    }
    if (count === 0) {
      return {
        band,
        low_hz: lowHz,
        high_hz: highHz,
        mean_db: null,
        min_db: null,
        max_db: null,
        range_db: null,
        point_count: 0,
      };
    }
    return {
      band,
      low_hz: lowHz,
      high_hz: highHz,
      mean_db: round(sum / count, 2),
      min_db: round(minDb, 2),
      max_db: round(maxDb, 2),
      range_db: round(maxDb - minDb, 2),
      point_count: count,
    };
  });
}

export function decimateLog(
  freqsHz: ArrayLike<number>,
  magDb: ArrayLike<number>,
  maxPoints: number,
): SpectrumPoint[] {
  const n = Math.min(freqsHz.length, magDb.length);
  const validIdx: number[] = [];
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(freqsHz[i]) && freqsHz[i] > 0 && Number.isFinite(magDb[i])) {
      validIdx.push(i);
    }
  }
  if (validIdx.length === 0) return [];
  if (validIdx.length <= maxPoints) {
    return validIdx.map((i) => ({ hz: round(freqsHz[i], 1), db: round(magDb[i], 2) }));
  }

  const logMin = Math.log(freqsHz[validIdx[0]]);
  const logMax = Math.log(freqsHz[validIdx[validIdx.length - 1]]);
  if (logMax <= logMin) {
    return [{ hz: round(freqsHz[validIdx[0]], 1), db: round(magDb[validIdx[0]], 2) }];
  }
  const step = (logMax - logMin) / maxPoints;

  const out: SpectrumPoint[] = [];
  let cursor = 0;
  for (let b = 0; b < maxPoints; b++) {
    const upper = b === maxPoints - 1 ? Infinity : Math.exp(logMin + (b + 1) * step);
    let freqLogSum = 0;
    let dbSum = 0;
    let count = 0;
    while (cursor < validIdx.length && freqsHz[validIdx[cursor]] <= upper) {
      const idx = validIdx[cursor++];
      freqLogSum += Math.log(freqsHz[idx]);
      dbSum += magDb[idx];
      count++;
    }
    if (count > 0) {
      out.push({
        hz: round(Math.exp(freqLogSum / count), 1),
        db: round(dbSum / count, 2),
      });
    }
  }
  return out;
}

export function summarizeSpectrum(
  fr: FrequencyResponseData,
  options: FeatureDetectionOptions = {},
): SpectrumSummary {
  const freqs = fr.frequencies_hz;
  const mag = fr.spl_db;
  const n = Math.min(freqs.length, mag.length);
  let sum = 0;
  let count = 0;
  let minIdx = -1;
  let maxIdx = -1;
  let firstHz = Infinity;
  let lastHz = -Infinity;

  for (let i = 0; i < n; i++) {
    const f = freqs[i];
    const db = mag[i];
    if (!Number.isFinite(f) || f <= 0 || !Number.isFinite(db)) continue;
    sum += db;
    count++;
    if (f < firstHz) firstHz = f;
    if (f > lastHz) lastHz = f;
    if (minIdx === -1 || db < mag[minIdx]) minIdx = i;
    if (maxIdx === -1 || db > mag[maxIdx]) maxIdx = i;
  }

  if (count === 0) {
    return {
      range_hz: [0, 0],
      point_count: 0,
      mean_db: 0,
      std_dev_db: 0,
      min: { hz: 0, db: 0 },
      max: { hz: 0, db: 0 },
      bands: computeBandStats([], []),
      peaks: [],
      nulls: [],
      total_peaks_found: 0,
      total_nulls_found: 0,
      truncated: false,
    };
  }

  const mean = sum / count;
  let varSum = 0;
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(freqs[i]) && freqs[i] > 0 && Number.isFinite(mag[i])) {
      varSum += (mag[i] - mean) ** 2;
    }
  }
  const stdDev = Math.sqrt(varSum / count);
  const detected = detectPeaksAndNulls(fr, options);

  return {
    range_hz: [round(firstHz, 1), round(lastHz, 1)],
    point_count: count,
    mean_db: round(mean, 2),
    std_dev_db: round(stdDev, 2),
    min: { hz: round(freqs[minIdx], 1), db: round(mag[minIdx], 2) },
    max: { hz: round(freqs[maxIdx], 1), db: round(mag[maxIdx], 2) },
    bands: computeBandStats(freqs, mag),
    peaks: detected.peaks,
    nulls: detected.nulls,
    total_peaks_found: detected.totalPeaksFound,
    total_nulls_found: detected.totalNullsFound,
    truncated: detected.truncated,
  };
}

function interpolateLogFreq(freqs: number[], spl: number[], targetHz: number): number {
  const n = freqs.length;
  if (n === 0) return NaN;
  if (targetHz <= freqs[0]) return spl[0];
  if (targetHz >= freqs[n - 1]) return spl[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (freqs[mid] <= targetHz) lo = mid;
    else hi = mid;
  }
  const f0 = freqs[lo];
  const f1 = freqs[hi];
  const span = f1 > f0 && f0 > 0 ? Math.log2(f1 / f0) : 0;
  const t = span > 0 ? Math.log2(targetHz / f0) / span : 0;
  return spl[lo] + t * (spl[hi] - spl[lo]);
}

export interface BandComparison {
  band: string;
  low_hz: number;
  high_hz: number;
  mean_diff_db: number;
  max_abs_diff_db: number;
  mean_shape_diff_db: number;
  max_abs_shape_diff_db: number;
  a_std_dev_db: number;
  b_std_dev_db: number;
  flatness_change: "a_flatter" | "b_flatter" | "similar";
}

export interface LocatedChange {
  frequency_hz: number;
  /** A - B in dB (positive means A is louder). */
  diff_db: number;
  /** A - B after removing broadband level offset, in dB. */
  shape_diff_db: number;
  direction: "a_louder" | "b_louder";
}

export interface SpectrumComparisonResult {
  common_range_hz: [number, number] | null;
  /** Positive means A is louder than B overall. */
  level_offset_db: number | null;
  mean_diff_db: number | null;
  max_abs_diff_db: number | null;
  shape_rms_diff_db: number | null;
  shape_max_abs_diff_db: number | null;
  /** Repeatability-aware verdict for before(A) vs after(B) or A vs B. */
  verdict: "b_improved" | "a_better" | "mixed" | "unchanged" | "cannot_assess";
  verdict_reason: string;
  band_comparisons: BandComparison[];
  bands_not_compared: string[];
  largest_changes: LocatedChange[];
  /** Log-decimated difference curve (A - B). */
  diff_curve: SpectrumPoint[];
}

/**
 * Compare two frequency responses on their shared frequency range.
 * Positive diff values mean A is louder than B (matches rew-wizard convention).
 * Separates broadband level offset from frequency-dependent shape changes,
 * locates distinct changed features, and avoids empty-band 0 dB artifacts and
 * false "regressed" verdicts on repeat measurements.
 */
export function compareSpectra(
  a: FrequencyResponseData,
  b: FrequencyResponseData,
  options: { maxPoints?: number; changeThresholdDb?: number; maxChanges?: number } = {},
): SpectrumComparisonResult {
  const { maxPoints = 120, changeThresholdDb = 1.0, maxChanges = 10 } = options;

  const clean = (fr: FrequencyResponseData) => {
    const f: number[] = [];
    const s: number[] = [];
    for (let i = 0; i < Math.min(fr.frequencies_hz.length, fr.spl_db.length); i++) {
      if (Number.isFinite(fr.frequencies_hz[i]) && fr.frequencies_hz[i] > 0 && Number.isFinite(fr.spl_db[i])) {
        f.push(fr.frequencies_hz[i]);
        s.push(fr.spl_db[i]);
      }
    }
    return { f, s };
  };

  const ca = clean(a);
  const cb = clean(b);
  if (ca.f.length < 2 || cb.f.length < 2) {
    return {
      common_range_hz: null,
      level_offset_db: null,
      mean_diff_db: null,
      max_abs_diff_db: null,
      shape_rms_diff_db: null,
      shape_max_abs_diff_db: null,
      verdict: "cannot_assess",
      verdict_reason: "One or both measurements have insufficient frequency response data.",
      band_comparisons: [],
      bands_not_compared: BANDS.map(([name]) => name),
      largest_changes: [],
      diff_curve: [],
    };
  }

  const lowHz = Math.max(ca.f[0], cb.f[0]);
  const highHz = Math.min(ca.f[ca.f.length - 1], cb.f[cb.f.length - 1]);
  if (highHz <= lowHz) {
    return {
      common_range_hz: null,
      level_offset_db: null,
      mean_diff_db: null,
      max_abs_diff_db: null,
      shape_rms_diff_db: null,
      shape_max_abs_diff_db: null,
      verdict: "cannot_assess",
      verdict_reason: `No overlapping frequency range between A (${round(ca.f[0], 1)}–${round(ca.f[ca.f.length - 1], 1)} Hz) and B (${round(cb.f[0], 1)}–${round(cb.f[cb.f.length - 1], 1)} Hz).`,
      band_comparisons: [],
      bands_not_compared: BANDS.map(([name]) => name),
      largest_changes: [],
      diff_curve: [],
    };
  }

  // Evaluate both curves on a common 48-PPO log grid across their shared range
  const octaves = Math.log2(highHz / lowHz);
  const gridCount = Math.max(8, Math.min(2000, Math.round(octaves * 48) + 1));
  const gridFreqs = new Array<number>(gridCount);
  const valsA = new Array<number>(gridCount);
  const valsB = new Array<number>(gridCount);
  const diffs = new Array<number>(gridCount);

  for (let k = 0; k < gridCount; k++) {
    const hz = lowHz * Math.pow(highHz / lowHz, k / (gridCount - 1));
    gridFreqs[k] = hz;
    valsA[k] = interpolateLogFreq(ca.f, ca.s, hz);
    valsB[k] = interpolateLogFreq(cb.f, cb.s, hz);
    diffs[k] = valsA[k] - valsB[k];
  }

  // Median diff is robust to isolated peaks/nulls -> estimates constant broadband offset
  const sortedDiffs = [...diffs].sort((x, y) => x - y);
  const mid = sortedDiffs.length >> 1;
  const levelOffset =
    sortedDiffs.length % 2 === 1
      ? sortedDiffs[mid]
      : (sortedDiffs[mid - 1] + sortedDiffs[mid]) / 2;

  let diffSum = 0;
  let maxAbsDiff = 0;
  let shapeSqSum = 0;
  let shapeMaxAbs = 0;
  const shapeDiffs = new Array<number>(gridCount);

  for (let k = 0; k < gridCount; k++) {
    const d = diffs[k];
    const sd = d - levelOffset;
    shapeDiffs[k] = sd;
    diffSum += d;
    if (Math.abs(d) > maxAbsDiff) maxAbsDiff = Math.abs(d);
    shapeSqSum += sd * sd;
    if (Math.abs(sd) > shapeMaxAbs) shapeMaxAbs = Math.abs(sd);
  }

  const meanDiff = diffSum / gridCount;
  const shapeRms = Math.sqrt(shapeSqSum / gridCount);

  // Per-band comparison (only bands with actual shared data)
  const bandComparisons: BandComparison[] = [];
  const bandsNotCompared: string[] = [];

  for (const [band, bLow, bHigh] of BANDS) {
    const idxs: number[] = [];
    for (let k = 0; k < gridCount; k++) {
      if (gridFreqs[k] >= bLow && gridFreqs[k] < bHigh) idxs.push(k);
    }
    if (idxs.length < 2) {
      bandsNotCompared.push(band);
      continue;
    }
    let mDiff = 0;
    let maxD = 0;
    let mShape = 0;
    let maxS = 0;
    let meanA = 0;
    let meanB = 0;
    for (const k of idxs) {
      mDiff += diffs[k];
      maxD = Math.max(maxD, Math.abs(diffs[k]));
      mShape += shapeDiffs[k];
      maxS = Math.max(maxS, Math.abs(shapeDiffs[k]));
      meanA += valsA[k];
      meanB += valsB[k];
    }
    meanA /= idxs.length;
    meanB /= idxs.length;
    let varA = 0;
    let varB = 0;
    for (const k of idxs) {
      varA += (valsA[k] - meanA) ** 2;
      varB += (valsB[k] - meanB) ** 2;
    }
    const stdA = Math.sqrt(varA / idxs.length);
    const stdB = Math.sqrt(varB / idxs.length);
    const stdDelta = stdA - stdB;
    const flatnessChange: BandComparison["flatness_change"] =
      stdDelta > 0.4 ? "b_flatter" : stdDelta < -0.4 ? "a_flatter" : "similar";

    bandComparisons.push({
      band,
      low_hz: bLow,
      high_hz: bHigh,
      mean_diff_db: round(mDiff / idxs.length, 2),
      max_abs_diff_db: round(maxD, 2),
      mean_shape_diff_db: round(mShape / idxs.length, 2),
      max_abs_shape_diff_db: round(maxS, 2),
      a_std_dev_db: round(stdA, 2),
      b_std_dev_db: round(stdB, 2),
      flatness_change: flatnessChange,
    });
  }

  // Locate distinct changed features on a gently smoothed (1/12 oct) shape-diff curve
  // so 1 dB point-to-point measurement ripple doesn't spawn false change reports.
  const smoothHalfBins = 2; // 2/48 oct each side ≈ 1/12 octave on our 48-PPO grid
  const smoothShapeDiffs = new Array<number>(gridCount);
  for (let k = 0; k < gridCount; k++) {
    let s = 0;
    let c = 0;
    for (let j = Math.max(0, k - smoothHalfBins); j <= Math.min(gridCount - 1, k + smoothHalfBins); j++) {
      s += shapeDiffs[j];
      c++;
    }
    smoothShapeDiffs[k] = s / c;
  }

  const effectiveChangeThreshold = Math.max(changeThresholdDb, 1.5);
  const changes: LocatedChange[] = [];
  let runBestIdx = -1;
  let runSign = 0;
  const flushRun = () => {
    if (runBestIdx >= 0) {
      const d = diffs[runBestIdx];
      const sd = shapeDiffs[runBestIdx];
      changes.push({
        frequency_hz: round(gridFreqs[runBestIdx], 1),
        diff_db: round(d, 2),
        shape_diff_db: round(sd, 2),
        direction: d >= 0 ? "a_louder" : "b_louder",
      });
    }
    runBestIdx = -1;
    runSign = 0;
  };

  for (let k = 0; k < gridCount; k++) {
    const sd = smoothShapeDiffs[k];
    if (Math.abs(sd) < effectiveChangeThreshold) {
      flushRun();
      continue;
    }
    const sign = sd >= 0 ? 1 : -1;
    if (runBestIdx >= 0 && sign === runSign) {
      if (Math.abs(sd) > Math.abs(smoothShapeDiffs[runBestIdx])) {
        runBestIdx = k;
      }
    } else {
      flushRun();
      runBestIdx = k;
      runSign = sign;
    }
  }
  flushRun();

  changes.sort((x, y) => Math.abs(y.shape_diff_db) - Math.abs(x.shape_diff_db));
  const largestChanges = changes.slice(0, maxChanges);

  // Honest verdict based on smoothed shape difference, repeatability deadband, and flatness
  const smoothShapeMaxAbs = smoothShapeDiffs.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  let verdict: SpectrumComparisonResult["verdict"];
  let verdictReason: string;
  const bFlatterBands = bandComparisons.filter((bc) => bc.flatness_change === "b_flatter").length;
  const aFlatterBands = bandComparisons.filter((bc) => bc.flatness_change === "a_flatter").length;

  // Also compare overall stdDev across the common range for fine single-feature regressions
  let overallMeanA = 0;
  let overallMeanB = 0;
  for (let k = 0; k < gridCount; k++) {
    overallMeanA += valsA[k];
    overallMeanB += valsB[k];
  }
  overallMeanA /= gridCount;
  overallMeanB /= gridCount;
  let overallVarA = 0;
  let overallVarB = 0;
  for (let k = 0; k < gridCount; k++) {
    overallVarA += (valsA[k] - overallMeanA) ** 2;
    overallVarB += (valsB[k] - overallMeanB) ** 2;
  }
  const overallStdDelta = Math.sqrt(overallVarA / gridCount) - Math.sqrt(overallVarB / gridCount);

  if (smoothShapeMaxAbs < 0.75 && Math.abs(levelOffset) < 0.5) {
    verdict = "unchanged";
    verdictReason = `Within measurement repeatability (max shape difference ${round(smoothShapeMaxAbs, 2)} dB, level offset ${round(levelOffset, 2)} dB).`;
  } else if (smoothShapeMaxAbs < 0.75 && Math.abs(levelOffset) >= 0.5) {
    verdict = "unchanged";
    verdictReason = `Constant broadband level offset of ${round(levelOffset, 2)} dB (A vs B) with unchanged response shape (max shape diff ${round(smoothShapeMaxAbs, 2)} dB).`;
  } else if ((bFlatterBands > 0 && aFlatterBands === 0) || (bFlatterBands === 0 && aFlatterBands === 0 && overallStdDelta > 0.1)) {
    verdict = "b_improved";
    verdictReason = `B is flatter than A (max shape change ${round(smoothShapeMaxAbs, 1)} dB).`;
  } else if ((aFlatterBands > 0 && bFlatterBands === 0) || (bFlatterBands === 0 && aFlatterBands === 0 && overallStdDelta < -0.1)) {
    verdict = "a_better";
    verdictReason = `A is flatter than B (max shape change ${round(smoothShapeMaxAbs, 1)} dB).`;
  } else {
    verdict = "mixed";
    verdictReason = `Mixed changes across frequency (${bFlatterBands} band(s) flatter in B, ${aFlatterBands} flatter in A; max shape change ${round(smoothShapeMaxAbs, 1)} dB).`;
  }

  return {
    common_range_hz: [round(lowHz, 1), round(highHz, 1)],
    level_offset_db: round(levelOffset, 2),
    mean_diff_db: round(meanDiff, 2),
    max_abs_diff_db: round(maxAbsDiff, 2),
    shape_rms_diff_db: round(shapeRms, 2),
    shape_max_abs_diff_db: round(shapeMaxAbs, 2),
    verdict,
    verdict_reason: verdictReason,
    band_comparisons: bandComparisons,
    bands_not_compared: bandsNotCompared,
    largest_changes: largestChanges,
    diff_curve: decimateLog(gridFreqs, diffs, maxPoints),
  };
}
