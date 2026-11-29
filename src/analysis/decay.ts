/**
 * Decay Time Analysis
 * 
 * Estimates T60/T30/T20/Topt/EDT decay times from waterfall data or impulse response.
 * Implements ISO 3382-1:2009 compliant measurement methods.
 * 
 * References:
 * - ISO 3382-1:2009 - Acoustics - Measurement of room acoustic parameters
 * - ISO 3382-2:2008 - Reverberation time in ordinary rooms
 * - https://www.roomeqwizard.com/help/help_en-GB/html/graph_rt60.html
 * - https://www.roomeqwizard.com/help/help_en-GB/html/graph_rt60decay.html
 * 
 * ISO 3382 Compliance Notes:
 * - T20: Slope measured from -5 dB to -25 dB, extrapolated by factor of 3 to 60 dB
 * - T30: Slope measured from -5 dB to -35 dB, extrapolated by factor of 2 to 60 dB
 * - EDT: Slope measured from 0 dB to -10 dB, extrapolated by factor of 6 to 60 dB
 *
 * Noise floor: the Schroeder integral is truncated where the decay meets the
 * noise floor (Lundeby's method) with the noise subtracted and the tail beyond
 * the truncation point extrapolated, so the noise never enters the decay.
 * T30 needs 35 dB of usable decay above the floor, T20 25 dB; confidence
 * follows the usable range (see DECAY_RANGE_REQUIRED_DB, decayConfidence).
 */

import type { ImpulseResponseData, DecayCharacter, Severity, ConfidenceLevel } from '../types/index.js';
import type { NotMeasurable } from '../types/availability.js';

/**
 * Schroeder curve representation
 */
export interface SchroederCurve {
  time_ms: number[];
  energy_db: number[];
  sample_rate_hz: number;
}

/**
 * RT60 result structure with multiple measurement methods
 */
export interface RT60Result {
  frequency_hz: number;
  t20_seconds: number | null;   // -5 to -25 dB slope
  t30_seconds: number | null;   // -5 to -35 dB slope
  topt_seconds: number | null;  // REW's adaptive method
  edt_seconds: number | null;   // Early Decay Time (0 to -10 dB)
  /** From the usable decay range ({@link decayConfidence}). */
  confidence: ConfidenceLevel;
  /** Decay range above the noise floor, dB. */
  usable_decay_db: number;
  /** The measured noise floor, or why none was found. */
  noise_floor: NoiseFloorEstimate;
}

/**
 * RT60 band summary
 */
export interface RT60BandResult {
  center_frequency_hz: number;
  bandwidth: string;
  t20_seconds: number | null;
  t30_seconds: number | null;
  topt_seconds: number | null;
  edt_seconds: number | null;
  /** Decay range above the band's noise floor, dB; null when the band could not be analysed. */
  usable_decay_db: number | null;
  /** From the usable decay range; 'uncertain' when not measurable. */
  confidence: ConfidenceLevel;
  /** 'not_measurable' when no plausible decay could be fitted in the band. */
  assessment: 'excellent' | 'good' | 'acceptable' | 'problematic' | 'severe' | 'not_measurable';
  target_seconds: number;
  /** Measured minus target; null when not measurable. */
  deviation_seconds: number | null;
  /** Why the band is not measurable, when it is not. */
  not_measurable_reason?: string;
}

/**
 * Calculate Schroeder Integral (backward-integrated energy decay curve)
 * 
 * Note: This function calculates the Schroeder curve (integrated energy),
 * not the raw ETC (Energy Time Curve). The ETC is h²(t), while this returns
 * the backward integral ∫[t,∞] h²(τ)dτ used for RT60 calculations per ISO 3382.
 * 
 * The function name is kept as generateETC for backward compatibility,
 * but it actually returns the Schroeder integral.
 *
 * This is the raw integral over the whole IR, noise tail included. Decay times
 * come from {@link analyzeDecayCurve}, which stops at the noise floor.
 * 
 * @alias calculateSchroederIntegral
 */
export function generateETC(ir: ImpulseResponseData): {
  time_ms: number[];
  energy_db: number[];
} {
  const { samples, sample_rate_hz, peak_index } = ir;

  if (!samples || samples.length === 0 || sample_rate_hz <= 0) {
    return { time_ms: [], energy_db: [] };
  }

  const safePeakIndex = Math.max(0, Math.min(peak_index, samples.length - 1));
  const length = samples.length - safePeakIndex;

  // Calculate cumulative backwards energy (Schroeder integration) without spread stack overflow
  const schroeder: number[] = new Array(length);
  const lastSample = samples[samples.length - 1];
  schroeder[length - 1] = lastSample * lastSample;

  for (let i = length - 2; i >= 0; i--) {
    const s = samples[safePeakIndex + i];
    schroeder[i] = s * s + schroeder[i + 1];
  }

  // schroeder[0] is guaranteed to be the maximum because all squared samples are >= 0
  const maxEnergy = schroeder[0];
  const energy_db: number[] = new Array(length);
  const time_ms: number[] = new Array(length);

  if (maxEnergy <= 0) {
    for (let i = 0; i < length; i++) {
      energy_db[i] = -100;
      time_ms[i] = (i / sample_rate_hz) * 1000;
    }
    return { time_ms, energy_db };
  }

  for (let i = 0; i < length; i++) {
    const ratio = schroeder[i] / maxEnergy;
    energy_db[i] = 10 * Math.log10(Math.max(ratio, 1e-10));
    time_ms[i] = (i / sample_rate_hz) * 1000;
  }

  return { time_ms, energy_db };
}

/**
 * Usable decay (dB of decay above the noise floor) each metric needs. A metric
 * whose evaluation range would reach into the noise is not reported.
 */
export const DECAY_RANGE_REQUIRED_DB = {
  t30: 35,
  t20: 25,
  edt: 10
} as const;

/**
 * Usable decay for each confidence level. 45 dB leaves ISO 3382-1's 10 dB
 * margin below T30's -35 dB evaluation limit; 35 dB is the T30 minimum and
 * 25 dB the T20 minimum.
 */
export const DECAY_CONFIDENCE_RANGE_DB = {
  high: 45,
  medium: DECAY_RANGE_REQUIRED_DB.t30,
  low: DECAY_RANGE_REQUIRED_DB.t20
} as const;

/** Confidence in a decay time measured with `usableDecayDb` of decay above the noise floor. */
export function decayConfidence(usableDecayDb: number): ConfidenceLevel {
  if (usableDecayDb >= DECAY_CONFIDENCE_RANGE_DB.high) return 'high';
  if (usableDecayDb >= DECAY_CONFIDENCE_RANGE_DB.medium) return 'medium';
  if (usableDecayDb >= DECAY_CONFIDENCE_RANGE_DB.low) return 'low';
  return 'uncertain';
}

/**
 * The stationary noise floor found at the end of an impulse response, or why
 * none was found. `level_db` is the mean noise energy per sample relative to
 * the energy of the peak sample (for a broadband IR: noise RMS re IR peak).
 */
export type NoiseFloorEstimate =
  | {
      status: 'measured';
      level_db: number;
      /** Where the decay meets the noise floor, ms after the peak; integration stops here. */
      truncation_time_ms: number;
    }
  | NotMeasurable;

/**
 * A Schroeder decay curve integrated only over the part of the response above
 * the noise floor, with how much decay that part holds.
 */
export interface DecayCurve {
  /** Backward-integrated decay, 0 dB at the peak, ending at -`usable_decay_db`. */
  schroeder: SchroederCurve;
  /** Decay range above the noise floor (or to the end of the IR when it has none), dB. */
  usable_decay_db: number;
  noise_floor: NoiseFloorEstimate;
}

/** Lundeby: initial averaging interval, ms (the method suggests 10–50 ms). */
const LUNDEBY_INITIAL_INTERVAL_MS = 20;
/** Lundeby: averaging intervals per 10 dB of decay once the slope is known (3–10). */
const LUNDEBY_INTERVALS_PER_10_DB = 5;
/** Lundeby: the noise is estimated from this far (dB of decay) past the crossing point. */
const LUNDEBY_NOISE_MARGIN_DB = 10;
/** Lundeby: the late-decay fit runs from this far above the noise ... */
const LUNDEBY_FIT_FLOOR_MARGIN_DB = 5;
/**
 * ... over this much decay (capped at the decay's start). Lundeby suggests
 * 10–20 dB; 30 dB steadies the slope, and with it the tail compensation, in
 * narrow low-frequency bands whose envelope fluctuates by several dB.
 */
const LUNDEBY_FIT_SPAN_DB = 30;
const LUNDEBY_MAX_ITERATIONS = 5;
/** The noise floor is estimated from at least this fraction of the response. */
const LUNDEBY_MIN_NOISE_FRACTION = 0.1;

interface Line {
  /** dB per sample */
  slope: number;
  /** dB at sample 0 */
  intercept: number;
}

/** Mean energy over consecutive `interval`-sample blocks, in dB, with block-centre positions. */
function blockLevels(energy: Float64Array, interval: number): { centres: number[]; levels: number[] } {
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

function toDb(energy: number): number {
  return 10 * Math.log10(Math.max(energy, 1e-300));
}

function argMax(values: number[]): number {
  let best = 0;
  for (let i = 1; i < values.length; i++) if (values[i] > values[best]) best = i;
  return best;
}

function meanEnergy(energy: Float64Array, from: number, to: number): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += energy[i];
  return to > from ? sum / (to - from) : 0;
}

/** Least-squares line through blocks `from`..`to` inclusive; null if fewer than 2 or not decaying. */
function fitBlocks(centres: number[], levels: number[], from: number, to: number): Line | null {
  if (to - from < 1) return null;
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = from; i <= to; i++) {
    n++;
    sx += centres[i];
    sy += levels[i];
    sxx += centres[i] * centres[i];
    sxy += centres[i] * levels[i];
  }
  const denom = n * sxx - sx * sx;
  if (Math.abs(denom) < 1e-12) return null;
  const slope = (n * sxy - sx * sy) / denom;
  if (!(slope < 0)) return null;
  return { slope, intercept: (sy - slope * sx) / n };
}

interface NoiseFloorSearch {
  /** Mean noise energy per sample; 0 when the decay never reaches a floor. */
  noiseEnergy: number;
  /** True when a stationary floor was found. */
  found: boolean;
  /** Integration stops at this sample. */
  truncation: number;
  /** Energy of the decay beyond `truncation`, extrapolated from the late-decay fit. */
  compensation: number;
}

/**
 * Find where a decay meets the stationary noise floor, after Lundeby et al.
 * (1995), "Uncertainties of measurements in room acoustics", Acustica 81:
 * average the squared response in intervals, estimate the noise from the tail,
 * fit the late decay just above it, take the crossing point, and iterate with
 * the noise re-estimated from past the crossing point. The decay energy beyond
 * the crossing point is extrapolated from the late-decay fit (tail compensation).
 *
 * A floor is accepted only if the noise region is stationary; an IR that is
 * still decaying at its end (noise-free or cut short) has no floor, and is
 * integrated to its end with the remaining tail extrapolated the same way.
 *
 * Returns null when no decay can be fitted at all.
 */
function searchNoiseFloor(energy: Float64Array, sampleRateHz: number): NoiseFloorSearch | null {
  const length = energy.length;
  const minNoiseStart = Math.floor(length * (1 - LUNDEBY_MIN_NOISE_FRACTION));
  let interval = Math.max(1, Math.round((LUNDEBY_INITIAL_INTERVAL_MS / 1000) * sampleRateHz));
  if (length < 4 * interval) interval = Math.max(1, Math.floor(length / 4));
  if (length < 4) return null;

  let noiseStart = minNoiseStart;
  let noise = meanEnergy(energy, noiseStart, length);
  let { centres, levels } = blockLevels(energy, interval);
  const startBlock = argMax(levels);

  // First estimate: the decay from its maximum down to 10 dB above the tail level
  const firstBelow = (from: number, db: number): number => {
    for (let i = from; i < levels.length; i++) if (levels[i] < db) return i;
    return levels.length;
  };
  let line = fitBlocks(centres, levels, startBlock, firstBelow(startBlock, toDb(noise) + 10) - 1);
  if (line === null) return null;
  let crossing = (toDb(noise) - line.intercept) / line.slope;

  for (let iteration = 0; iteration < LUNDEBY_MAX_ITERATIONS; iteration++) {
    const samplesPer10Db = 10 / -line.slope;
    interval = Math.max(1, Math.min(Math.floor(length / 10), Math.round(samplesPer10Db / LUNDEBY_INTERVALS_PER_10_DB)));
    ({ centres, levels } = blockLevels(energy, interval));

    noiseStart = Math.max(
      0,
      Math.min(minNoiseStart, Math.round(crossing + (LUNDEBY_NOISE_MARGIN_DB / 10) * samplesPer10Db))
    );
    noise = meanEnergy(energy, noiseStart, length);
    const noiseDb = toDb(noise);

    const peak = argMax(levels);
    const upper = noiseDb + LUNDEBY_FIT_FLOOR_MARGIN_DB + LUNDEBY_FIT_SPAN_DB;
    let from = peak;
    while (from < levels.length && levels[from] > upper) from++;
    const to = firstBelow(from, noiseDb + LUNDEBY_FIT_FLOOR_MARGIN_DB) - 1;
    const next = fitBlocks(centres, levels, Math.min(from, to - 1), to);
    if (next === null) break;
    const nextCrossing = (noiseDb - next.intercept) / next.slope;
    const converged = Math.abs(nextCrossing - crossing) < interval;
    line = next;
    crossing = nextCrossing;
    if (converged) break;
  }

  const fit = line;
  // Energy of the fitted exponential decay from `sample` onwards: a geometric series
  const perSampleRatio = Math.pow(10, fit.slope / 10);
  const tailSum = (sample: number): number =>
    Math.pow(10, (fit.intercept + fit.slope * sample) / 10) / (1 - perSampleRatio);

  // Stationarity: a still-decaying tail falls between the halves of the noise region as the fit predicts
  const half = Math.floor((length - noiseStart) / 2);
  const predictedFallDb = -fit.slope * half;
  const actualFallDb = half > 0
    ? toDb(meanEnergy(energy, noiseStart, noiseStart + half)) - toDb(meanEnergy(energy, noiseStart + half, length))
    : 0;
  const stillDecaying = predictedFallDb >= 3 && actualFallDb > predictedFallDb / 2;

  if (stillDecaying || !(crossing > 0)) {
    return { noiseEnergy: 0, found: false, truncation: length, compensation: tailSum(length) };
  }
  const truncation = Math.min(length, Math.max(1, Math.round(crossing)));
  return { noiseEnergy: noise, found: true, truncation, compensation: tailSum(truncation) };
}

/**
 * Build the decay curve of an impulse response from its peak: the Schroeder
 * backward integral of the squared response, truncated where the decay meets
 * the noise floor, with the mean noise energy subtracted before integration
 * and the extrapolated decay beyond the truncation point added back.
 */
export function analyzeDecayCurve(ir: ImpulseResponseData): DecayCurve {
  const { samples, sample_rate_hz, peak_index } = ir;
  const empty: DecayCurve = {
    schroeder: { time_ms: [], energy_db: [], sample_rate_hz },
    usable_decay_db: 0,
    noise_floor: { status: 'not_measurable', reason: 'Impulse response has no samples after its peak' }
  };
  if (!samples || samples.length === 0 || sample_rate_hz <= 0) return empty;

  const start = Math.max(0, Math.min(peak_index, samples.length - 1));
  const energy = new Float64Array(samples.length - start);
  for (let i = 0; i < energy.length; i++) energy[i] = samples[start + i] * samples[start + i];
  let peakEnergy = 0;
  for (const e of energy) if (e > peakEnergy) peakEnergy = e;
  if (peakEnergy <= 0) {
    return { ...empty, noise_floor: { status: 'not_measurable', reason: 'Impulse response is silent' } };
  }

  const search = searchNoiseFloor(energy, sample_rate_hz);
  const truncation = search?.truncation ?? energy.length;
  const noiseEnergy = search?.noiseEnergy ?? 0;
  const compensation = search?.compensation ?? 0;

  // Backward integration, kept non-increasing so noise subtraction cannot make it rise
  const edc = new Float64Array(truncation + 1);
  edc[truncation] = compensation;
  let acc = compensation;
  for (let i = truncation - 1; i >= 0; i--) {
    acc += energy[i] - noiseEnergy;
    edc[i] = Math.max(acc, edc[i + 1]);
  }
  const total = edc[0];
  const time_ms: number[] = new Array(truncation + 1);
  const energy_db: number[] = new Array(truncation + 1);
  for (let i = 0; i <= truncation; i++) {
    time_ms[i] = (i / sample_rate_hz) * 1000;
    energy_db[i] = total > 0 ? 10 * Math.log10(Math.max(edc[i] / total, 1e-30)) : -300;
  }

  const noise_floor: NoiseFloorEstimate = search === null
    ? { status: 'not_measurable', reason: 'No decay could be fitted, so no noise floor could be located' }
    : search.found
      ? {
          status: 'measured',
          level_db: toDb(search.noiseEnergy / peakEnergy),
          truncation_time_ms: (search.truncation / sample_rate_hz) * 1000
        }
      : {
          status: 'not_measurable',
          reason: 'The decay is still falling at the end of the impulse response, so it reaches no noise floor ' +
            '(the IR is noise-free or was cut short); it is integrated to its end'
        };

  return {
    schroeder: { time_ms, energy_db, sample_rate_hz },
    usable_decay_db: Math.max(0, -energy_db[truncation]),
    noise_floor
  };
}

/**
 * Build Schroeder Curve (per REW docs)
 *
 * "a plot of the energy (squared values) of the impulse response
 * that is backwards integrated", here integrated only down to the noise floor
 * (see {@link analyzeDecayCurve}), so the curve never includes the noise tail.
 */
export function buildSchroederCurve(ir: ImpulseResponseData): SchroederCurve {
  return analyzeDecayCurve(ir).schroeder;
}
/**
 * Find time at specific dB level on decay curve using linear interpolation
 */
function findTimeAtLevel(
  time_ms: number[],
  energy_db: number[],
  targetDb: number
): number | null {
  if (energy_db.length === 0 || time_ms.length !== energy_db.length) {
    return null;
  }

  // Handle exact match at curve start (e.g., 0 dB for EDT on a 0 dB-normalized Schroeder curve)
  if (energy_db[0] <= targetDb) {
    if (Math.abs(energy_db[0] - targetDb) < 1e-6) {
      return time_ms[0];
    }
    return null;
  }

  for (let i = 1; i < energy_db.length; i++) {
    if (energy_db[i] <= targetDb && energy_db[i - 1] >= targetDb) {
      const denom = energy_db[i] - energy_db[i - 1];
      if (Math.abs(denom) < 1e-12) {
        return time_ms[i];
      }
      const ratio = (targetDb - energy_db[i - 1]) / denom;
      return time_ms[i - 1] + ratio * (time_ms[i] - time_ms[i - 1]);
    }
  }
  return null;
}

/**
 * Calculate EDT (Early Decay Time) per ISO 3382-1:2009
 *
 * Fits a least-squares linear regression line from 0 dB to -10 dB on the
 * Schroeder curve, then extrapolates slope to 60 dB decay.
 */
export function calculateEDT(schroeder: SchroederCurve): number | null {
  const line = calculateRegressionLine(schroeder.time_ms, schroeder.energy_db, 0, -10);
  if (!line || line.slope >= 0) {
    return null;
  }
  return -60 / (line.slope * 1000);
}

/**
 * Calculate T20 per ISO 3382-1:2009
 *
 * Fits a least-squares linear regression line between -5 dB and -25 dB on the
 * Schroeder curve, then extrapolates slope to 60 dB decay.
 */
export function calculateT20(schroeder: SchroederCurve): number | null {
  const line = calculateRegressionLine(schroeder.time_ms, schroeder.energy_db, -5, -25);
  if (!line || line.slope >= 0) {
    return null;
  }
  return -60 / (line.slope * 1000);
}

/**
 * Calculate T30 per ISO 3382-1:2009
 *
 * Fits a least-squares linear regression line between -5 dB and -35 dB on the
 * Schroeder curve, then extrapolates slope to 60 dB decay.
 */
export function calculateT30(schroeder: SchroederCurve): number | null {
  const line = calculateRegressionLine(schroeder.time_ms, schroeder.energy_db, -5, -35);
  if (!line || line.slope >= 0) {
    return null;
  }
  return -60 / (line.slope * 1000);
}

/**
 * Calculate ISO 3382-1 ordinary least-squares linear regression line
 * over all samples within [startDb, endDb] on the Schroeder decay curve.
 * Returns { slope, intercept, startTime, endTime } where y(dB) = slope * x(ms) + intercept.
 */
function calculateRegressionLine(
  time_ms: number[],
  energy_db: number[],
  startDb: number,
  endDb: number
): { slope: number; intercept: number; startTime: number; endTime: number } | null {
  const startTime = findTimeAtLevel(time_ms, energy_db, startDb);
  const endTime = findTimeAtLevel(time_ms, energy_db, endDb);

  if (startTime === null || endTime === null || endTime <= startTime) {
    return null;
  }

  // Ordinary least-squares regression over all samples in [startTime, endTime]
  // Include interpolated endpoints so even sparsely sampled curves remain accurate
  let n = 0;
  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumXY = 0;

  const addPoint = (x: number, y: number): void => {
    n++;
    sumX += x;
    sumY += y;
    sumXX += x * x;
    sumXY += x * y;
  };

  addPoint(startTime, startDb);
  for (let i = 0; i < time_ms.length; i++) {
    const t = time_ms[i];
    if (t > startTime && t < endTime) {
      addPoint(t, energy_db[i]);
    }
  }
  addPoint(endTime, endDb);

  const denom = n * sumXX - sumX * sumX;
  if (Math.abs(denom) < 1e-12) {
    return null;
  }

  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;

  return { slope, intercept, startTime, endTime };
}

/**
 * Find intersection point of two regression lines
 * Returns the time (in ms) where the lines intersect
 */
function findRegressionIntersection(
  line1: { slope: number; intercept: number },
  line2: { slope: number; intercept: number }
): number | null {
  // line1: y = slope1 * x + intercept1
  // line2: y = slope2 * x + intercept2
  // At intersection: slope1 * x + intercept1 = slope2 * x + intercept2
  // x = (intercept2 - intercept1) / (slope1 - slope2)
  
  const slopeDiff = line1.slope - line2.slope;
  if (Math.abs(slopeDiff) < 1e-10) {
    // Lines are parallel, no intersection
    return null;
  }
  
  return (line2.intercept - line1.intercept) / slopeDiff;
}

/**
 * Calculate Topt (per REW docs)
 *
 * REW's adaptive measure that "uses a start point based on the intersection
 * of the EDT and T30 regression lines"
 * 
 * Implementation:
 * 1. Calculate EDT regression line (0 to -10 dB)
 * 2. Calculate T30 regression line (-5 to -35 dB)
 * 3. Find intersection of these lines to get the optimal start point
 * 4. Use T30 end point (-35 dB or noise floor) as end point
 * 5. Extrapolate to 60 dB decay
 */
export function calculateTopt(schroeder: SchroederCurve): number | null {
  const { time_ms, energy_db } = schroeder;
  
  // Calculate EDT regression line (0 to -10 dB)
  const edtLine = calculateRegressionLine(time_ms, energy_db, 0, -10);
  
  // Calculate T30 regression line (-5 to -35 dB)
  const t30Line = calculateRegressionLine(time_ms, energy_db, -5, -35);
  
  if (!edtLine || !t30Line) {
    // Fall back to T30 or T20 if regression lines can't be calculated
    const t30 = calculateT30(schroeder);
    if (t30 !== null) return t30;
    
    const t20 = calculateT20(schroeder);
    return t20;
  }
  
  // Find intersection of EDT and T30 regression lines
  const intersectionTime = findRegressionIntersection(edtLine, t30Line);
  
  if (intersectionTime === null || intersectionTime < 0) {
    // If no valid intersection, fall back to T30
    return calculateT30(schroeder);
  }
  
  // Calculate dB level at intersection point using T30 line
  const intersectionDb = Math.min(0, t30Line.slope * intersectionTime + t30Line.intercept);

  // Use the intersection as start point and -35 dB as end point. The curve is
  // truncated at the noise floor, so -35 dB lies above it whenever the T30 line exists.
  const endDb = -35;

  if (intersectionDb - endDb < 5) {
    return calculateT30(schroeder);
  }

  const toptLine = calculateRegressionLine(time_ms, energy_db, intersectionDb, endDb);
  if (!toptLine || toptLine.slope >= 0) {
    return calculateT30(schroeder);
  }

  const topt_seconds = -60 / (toptLine.slope * 1000);

  // Sanity check: Topt should be in reasonable range
  if (topt_seconds < 0.01 || topt_seconds > 10) {
    return calculateT30(schroeder);
  }

  return topt_seconds;
}

/**
 * Calculate full RT60 result with all methods. Each metric is reported only
 * when the decay above the noise floor covers its evaluation range
 * ({@link DECAY_RANGE_REQUIRED_DB}); confidence follows the usable range.
 */
export function calculateRT60Full(
  ir: ImpulseResponseData,
  frequencyHz: number = 0
): RT60Result {
  const curve = analyzeDecayCurve(ir);
  const metrics = gatedMetrics(curve);

  return {
    frequency_hz: frequencyHz,
    t20_seconds: metrics.t20,
    t30_seconds: metrics.t30,
    topt_seconds: metrics.topt,
    edt_seconds: metrics.edt,
    confidence: decayConfidence(curve.usable_decay_db),
    usable_decay_db: curve.usable_decay_db,
    noise_floor: curve.noise_floor
  };
}

/** The ISO 3382 metrics a decay curve supports, each null without enough usable decay. */
function gatedMetrics(curve: DecayCurve): Record<DecayMetric, number | null> {
  const { schroeder, usable_decay_db: range } = curve;
  return {
    t30: range >= DECAY_RANGE_REQUIRED_DB.t30 ? calculateT30(schroeder) : null,
    t20: range >= DECAY_RANGE_REQUIRED_DB.t20 ? calculateT20(schroeder) : null,
    edt: range >= DECAY_RANGE_REQUIRED_DB.edt ? calculateEDT(schroeder) : null,
    topt: range >= DECAY_RANGE_REQUIRED_DB.t20 ? calculateTopt(schroeder) : null
  };
}

/**
 * Estimate T60 from energy decay curve (legacy function)
 * T60 is the time for sound to decay by 60 dB
 */
export function estimateT60(time_ms: number[], energy_db: number[]): number | null {
  const schroeder: SchroederCurve = {
    time_ms,
    energy_db,
    sample_rate_hz: 48000 // Default, not critical for this calculation
  };
  
  return calculateT30(schroeder);
}

/**
 * Get target RT60 based on room volume (per REW docs)
 * 
 * Target values from REW documentation:
 * - Small rooms (<50 m³): 0.3 seconds
 * - Larger rooms (up to 200 m³): 0.4–0.6 seconds
 */
export function getTargetRT60(roomVolumeM3?: number): number {
  if (!roomVolumeM3) {
    return 0.3; // Default for typical home studio
  }
  
  if (roomVolumeM3 < 50) {
    return 0.3;
  } else if (roomVolumeM3 < 100) {
    return 0.35;
  } else if (roomVolumeM3 < 150) {
    return 0.4;
  } else if (roomVolumeM3 < 200) {
    return 0.5;
  } else {
    return 0.6;
  }
}

/**
 * Assess RT60 quality relative to target
 */
export function assessRT60Quality(
  measured: number,
  target: number
): 'excellent' | 'good' | 'acceptable' | 'problematic' | 'severe' {
  const ratio = measured / target;
  
  if (ratio <= 1.1 && ratio >= 0.9) return 'excellent';
  if (ratio <= 1.3 && ratio >= 0.7) return 'good';
  if (ratio <= 1.5 && ratio >= 0.5) return 'acceptable';
  if (ratio <= 2.0 && ratio >= 0.3) return 'problematic';
  return 'severe';
}

/**
 * Apply a zero-phase 2nd-order bilinear Butterworth bandpass filter (4th-order effective)
 * to the samples for octave / fractional-octave RT60 analysis per ISO 3382.
 *
 * Uses exact bilinear prewarping w = tan(pi * f / fs), which is unconditionally
 * stable across the full Nyquist range (0 < f < fs/2) with unity passband gain.
 *
 * @param samples - Input samples to filter
 * @param sampleRate - Sample rate in Hz
 * @param centerFreq - Center frequency of the bandpass filter
 * @param bandwidth - Bandwidth in octaves (default: 1 for octave bands)
 */
function applyBandpassFilter(
  samples: number[],
  sampleRate: number,
  centerFreq: number,
  bandwidth: number = 1
): number[] {
  if (samples.length === 0 || sampleRate <= 0) {
    return [];
  }

  // Calculate lower and upper cutoff frequencies for the bandpass
  const ratio = Math.pow(2, bandwidth / 2);
  const nyquist = sampleRate / 2;
  const lowCutoff = Math.max(1, Math.min(nyquist * 0.95, centerFreq / ratio));
  const highCutoff = Math.max(lowCutoff * 1.02, Math.min(nyquist * 0.98, centerFreq * ratio));

  // Exact bilinear prewarping: w = tan(pi * f / fs), strictly positive on (0, fs/2)
  const w1 = Math.tan((Math.PI * lowCutoff) / sampleRate);
  const w2 = Math.tan((Math.PI * highCutoff) / sampleRate);
  const bw = w2 - w1;
  const w02 = w1 * w2;

  // Bilinear transform of H(s) = (s * bw) / (s^2 + s * bw + w0^2)
  // H(z) = [bw * (1 - z^-2)] / [(1 + bw + w0^2) + 2*(w0^2 - 1)*z^-1 + (1 - bw + w0^2)*z^-2]
  const a0 = 1 + bw + w02;
  const b0 = bw / a0;
  const b1 = 0;
  const b2 = -bw / a0;
  const a1 = (2 * (w02 - 1)) / a0;
  const a2 = (1 - bw + w02) / a0;

  // Forward pass (direct form II transposed)
  const output: number[] = new Array(samples.length);
  let z1 = 0;
  let z2 = 0;

  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    output[i] = y;
  }

  // Reverse pass for zero-phase filtering (4th-order effective bandpass)
  z1 = 0;
  z2 = 0;
  for (let i = samples.length - 1; i >= 0; i--) {
    const x = output[i];
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    output[i] = y;
  }

  return output;
}

/** The ISO 3382 decay metrics. */
export type DecayMetric = 't30' | 't20' | 'edt' | 'topt';

/**
 * Which metric a band's decay time was taken from: T30 with at least 35 dB of
 * usable decay, else T20 with at least 25 dB. EDT and Topt are not used as a
 * band's decay time.
 */
export type DecayMethod = 't30' | 't20';

/**
 * A band's decay time, or the reason it could not be measured. There is no
 * default: an IR that is silent, a frequency outside the analysable range, a
 * band with too little decay above its noise floor, or a fit outside 0.01–10 s
 * is reported as not measurable.
 */
export type DecayEstimate =
  | {
      status: 'measured';
      t60_seconds: number;
      method: DecayMethod;
      /** Decay range above the band's noise floor, dB. */
      usable_decay_db: number;
      /** From the usable decay range ({@link decayConfidence}). */
      confidence: ConfidenceLevel;
    }
  | NotMeasurable;

/** Lowest band centre frequency decay analysis accepts, Hz. */
export const DECAY_MIN_FREQUENCY_HZ = 20;
/** Highest band centre frequency as a fraction of Nyquist. */
const DECAY_MAX_NYQUIST_FRACTION = 0.9;
/** Plausible decay times, seconds (exclusive). */
const PLAUSIBLE_DECAY_S: readonly [number, number] = [0.01, 10];

interface BandDecay extends Record<DecayMetric, number | null> {
  /** Null when the band could not be analysed at all. */
  usable_decay_db: number | null;
  best: DecayEstimate;
}

function notMeasurable(reason: string): BandDecay {
  return {
    t20: null, t30: null, topt: null, edt: null, usable_decay_db: null,
    best: { status: 'not_measurable', reason }
  };
}

/**
 * Filter IR at a specific frequency band and compute all ISO 3382 decay metrics
 */
function analyzeBandDecay(
  ir: ImpulseResponseData,
  frequency_hz: number,
  bandwidth: number = 1
): BandDecay {
  const { samples, sample_rate_hz, peak_index } = ir;
  const nyquist = sample_rate_hz / 2;
  const freqLabel = `${Math.round(frequency_hz)} Hz`;

  if (samples.length === 0 || sample_rate_hz <= 0) {
    return notMeasurable('Impulse response has no samples');
  }
  if (frequency_hz < DECAY_MIN_FREQUENCY_HZ) {
    return notMeasurable(`${freqLabel} is below the ${DECAY_MIN_FREQUENCY_HZ} Hz lower limit of decay analysis`);
  }
  const maxFrequency = nyquist * DECAY_MAX_NYQUIST_FRACTION;
  if (frequency_hz > maxFrequency) {
    return notMeasurable(
      `${freqLabel} is above the ${Math.round(maxFrequency)} Hz upper limit of decay analysis at ${sample_rate_hz} Hz sample rate`
    );
  }
  if (samples.every(s => s === 0)) {
    return notMeasurable('Impulse response is silent (every sample is zero)');
  }

  const filteredSamples = applyBandpassFilter(
    samples,
    sample_rate_hz,
    frequency_hz,
    bandwidth
  );
  if (filteredSamples.every(s => s === 0)) {
    return notMeasurable(`Impulse response is silent in the ${freqLabel} band`);
  }

  // Find peak in filtered data around direct sound arrival
  let filteredPeakIndex = Math.max(0, Math.min(peak_index, filteredSamples.length - 1));
  let maxVal = 0;
  const searchWindow = Math.floor(sample_rate_hz * 0.01); // 10ms search window
  const searchStart = Math.max(0, filteredPeakIndex - searchWindow);
  const searchEnd = Math.min(filteredSamples.length - 1, filteredPeakIndex + searchWindow);

  for (let i = searchStart; i <= searchEnd; i++) {
    const absVal = Math.abs(filteredSamples[i]);
    if (absVal > maxVal) {
      maxVal = absVal;
      filteredPeakIndex = i;
    }
  }

  const curve = analyzeDecayCurve({
    samples: filteredSamples,
    sample_rate_hz,
    peak_index: filteredPeakIndex,
    start_time_s: 0,
    duration_s: filteredSamples.length / sample_rate_hz
  });
  const usable = curve.usable_decay_db;
  const raw = gatedMetrics(curve);
  const plausible = (v: number | null): number | null =>
    v !== null && isFinite(v) && v > PLAUSIBLE_DECAY_S[0] && v < PLAUSIBLE_DECAY_S[1] ? v : null;
  const metrics = {
    t30: plausible(raw.t30),
    t20: plausible(raw.t20),
    edt: plausible(raw.edt),
    topt: plausible(raw.topt),
    usable_decay_db: usable
  };

  if (usable < DECAY_RANGE_REQUIRED_DB.t20) {
    return {
      ...metrics,
      best: {
        status: 'not_measurable',
        reason: `Only ${usable.toFixed(1)} dB of decay above the noise floor at ${freqLabel}; ` +
          `T20 needs ${DECAY_RANGE_REQUIRED_DB.t20} dB and T30 ${DECAY_RANGE_REQUIRED_DB.t30} dB`
      }
    };
  }

  const order: DecayMethod[] = ['t30', 't20'];
  const method = order.find(m => metrics[m] !== null);
  if (method !== undefined) {
    return {
      ...metrics,
      best: {
        status: 'measured',
        t60_seconds: metrics[method]!,
        method,
        usable_decay_db: usable,
        confidence: decayConfidence(usable)
      }
    };
  }

  const implausible = order.map(m => raw[m]).find((v): v is number => v !== null && isFinite(v) && v > 0);
  const reason = implausible !== undefined
    ? `Decay fit at ${freqLabel} gave an implausible ${implausible.toFixed(3)} s ` +
      `(outside ${PLAUSIBLE_DECAY_S[0]}–${PLAUSIBLE_DECAY_S[1]} s); there is no room decay to measure in this band`
    : `Decay at ${freqLabel} does not fall the ${DECAY_RANGE_REQUIRED_DB.t20} dB needed for a T20 fit`;
  return { ...metrics, best: { status: 'not_measurable', reason } };
}

/**
 * Estimate the decay time for a specific frequency band using bandpass filtering
 *
 * Per ISO 3382-1 and REW methodology:
 * 1. Apply bandpass filter centered at the target frequency
 * 2. Build the Schroeder curve from the filtered impulse response, truncated
 *    at the band's noise floor ({@link analyzeDecayCurve})
 * 3. Take T30 (with >= 35 dB of usable decay), else T20 (>= 25 dB)
 *
 * Returns 'not_measurable' with a reason when the band has too little decay
 * above its noise floor or no plausible decay can be fitted.
 *
 * @param ir - Impulse response data
 * @param frequency_hz - Center frequency for analysis
 * @param bandwidth - Filter bandwidth in octaves (default: 1)
 */
export function estimateDecayAtFrequency(
  ir: ImpulseResponseData,
  frequency_hz: number,
  bandwidth: number = 1
): DecayEstimate {
  return analyzeBandDecay(ir, frequency_hz, bandwidth).best;
}

/**
 * Calculate RT60 results for standard octave or third-octave bands
 */
export function calculateRT60Bands(
  ir: ImpulseResponseData,
  resolution: 'octave' | 'third_octave' | 'sixth_octave' = 'third_octave',
  frequencyRange: [number, number] = [20, 500],
  targetRT60?: number
): RT60BandResult[] {
  const target = targetRT60 ?? getTargetRT60();

  // Generate center frequencies and matching filter bandwidth based on resolution
  let octaveFraction: number;
  switch (resolution) {
    case 'octave': octaveFraction = 1; break;
    case 'third_octave': octaveFraction = 1 / 3; break;
    case 'sixth_octave': octaveFraction = 1 / 6; break;
  }

  const results: RT60BandResult[] = [];
  if (frequencyRange[0] <= 0 || frequencyRange[1] < frequencyRange[0]) {
    return results;
  }

  let freq = frequencyRange[0];

  while (freq <= frequencyRange[1] * 1.0001) {
    const decay = analyzeBandDecay(ir, freq, octaveFraction);
    const measured = decay.best.status === 'measured' ? decay.best.t60_seconds : null;

    results.push({
      center_frequency_hz: Math.round(freq),
      bandwidth: resolution,
      t20_seconds: decay.t20,
      t30_seconds: decay.t30,
      topt_seconds: decay.topt,
      edt_seconds: decay.edt,
      usable_decay_db: decay.usable_decay_db,
      confidence: decay.best.status === 'measured' ? decay.best.confidence : 'uncertain',
      assessment: measured !== null ? assessRT60Quality(measured, target) : 'not_measurable',
      target_seconds: target,
      deviation_seconds: measured !== null ? measured - target : null,
      ...(decay.best.status === 'not_measurable' ? { not_measurable_reason: decay.best.reason } : {})
    });

    freq = freq * Math.pow(2, octaveFraction);
  }

  return results;
}

/**
 * Classify decay character
 */
export function classifyDecayCharacter(
  t60: number,
  frequency_hz: number,
  hasCorrelatedPeak: boolean
): DecayCharacter {
  // Modal ringing: long decay at specific frequency with peak
  if (t60 > 0.5 && frequency_hz < 200 && hasCorrelatedPeak) {
    return 'modal_ringing';
  }
  
  // Severe resonance: very long decay
  if (t60 > 0.8) {
    return 'severe_resonance';
  }
  
  // Extended decay: longer than ideal but not severe
  if (t60 > 0.4) {
    return 'extended_decay';
  }
  
  return 'normal_decay';
}

/**
 * Classify decay severity
 */
export function classifyDecaySeverity(
  t60: number,
  threshold: number
): Severity {
  const excess = t60 - threshold;
  
  if (excess >= 0.4) return 'significant';
  if (excess >= 0.2) return 'moderate';
  if (excess >= 0.1) return 'minor';
  return 'negligible';
}

/**
 * Alias for generateETC - calculates Schroeder integral
 * Preferred name for semantic accuracy
 */
export const calculateSchroederIntegral = generateETC;

/**
 * Calculate clarity metrics from impulse response
 */
export function calculateClarityMetrics(ir: ImpulseResponseData): {
  c50_db: number;
  c80_db: number;
  d50_percent: number;
  assessment: string;
} {
  const { samples, sample_rate_hz, peak_index } = ir;
  
  // Calculate energy in different time windows
  const samples50ms = Math.floor(0.05 * sample_rate_hz); // 50ms
  const samples80ms = Math.floor(0.08 * sample_rate_hz); // 80ms
  
  // Early energy (0-50ms from peak)
  let earlyEnergy50 = 0;
  for (let i = peak_index; i < Math.min(peak_index + samples50ms, samples.length); i++) {
    earlyEnergy50 += samples[i] * samples[i];
  }
  
  // Late energy (50ms onward)
  let lateEnergy50 = 0;
  for (let i = peak_index + samples50ms; i < samples.length; i++) {
    lateEnergy50 += samples[i] * samples[i];
  }
  
  // Early energy (0-80ms from peak)
  let earlyEnergy80 = 0;
  for (let i = peak_index; i < Math.min(peak_index + samples80ms, samples.length); i++) {
    earlyEnergy80 += samples[i] * samples[i];
  }
  
  // Late energy (80ms onward)
  let lateEnergy80 = 0;
  for (let i = peak_index + samples80ms; i < samples.length; i++) {
    lateEnergy80 += samples[i] * samples[i];
  }
  
  // C50: Clarity for speech
  const c50_db = 10 * Math.log10((earlyEnergy50 / (lateEnergy50 + 1e-10)));
  
  // C80: Clarity for music
  const c80_db = 10 * Math.log10((earlyEnergy80 / (lateEnergy80 + 1e-10)));
  
  // D50: Definition (percentage of early energy)
  const totalEnergy = earlyEnergy50 + lateEnergy50;
  const d50_percent = totalEnergy > 0 ? (earlyEnergy50 / totalEnergy) * 100 : 0;
  
  const finalC50 = isFinite(c50_db) ? c50_db : 0;
  const finalC80 = isFinite(c80_db) ? c80_db : 0;
  const finalD50 = isFinite(d50_percent) ? d50_percent : 0;
  
  // Assess clarity quality
  let assessment: string;
  if (finalC80 >= 3 && finalD50 >= 60) {
    assessment = 'Excellent clarity - well suited for critical listening';
  } else if (finalC80 >= 0 && finalD50 >= 50) {
    assessment = 'Good clarity - acceptable for most applications';
  } else if (finalC80 >= -3 && finalD50 >= 40) {
    assessment = 'Moderate clarity - may benefit from acoustic treatment';
  } else {
    assessment = 'Low clarity - excessive reverberation or reflections';
  }
  
  return {
    c50_db: finalC50,
    c80_db: finalC80,
    d50_percent: finalD50,
    assessment
  };
}
