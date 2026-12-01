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

import type { ImpulseResponseData, DecayCharacter, Severity, ConfidenceLevel, ClarityMetrics } from '../types/index.js';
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
  /** From the usable decay range ({@link decayConfidence}); 'uncertain' when there is none. */
  confidence: ConfidenceLevel;
  /**
   * Measured decay range above the noise floor, dB; null when no floor was
   * located and the decay is not still falling at the end (every metric is then null).
   */
  usable_decay_db: number | null;
  /** The measured noise floor, or why none was found. */
  noise_floor: NoiseFloorEstimate;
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

const CONFIDENCE_ORDER: readonly ConfidenceLevel[] = ['uncertain', 'low', 'medium', 'high'];

function lowerConfidence(a: ConfidenceLevel, b: ConfidenceLevel): ConfidenceLevel {
  return CONFIDENCE_ORDER.indexOf(a) <= CONFIDENCE_ORDER.indexOf(b) ? a : b;
}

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
  /**
   * Measured drop of the decay from its start to the truncation point (the
   * noise floor, or the end of an IR still decaying there), dB, leaving out
   * the energy of a direct sound that stands above the extended late decay.
   * Null when no noise floor was located and the decay is not still falling
   * at the end.
   */
  usable_decay_db: number | null;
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
/** ... and starts at least this far below the peak, so a direct sound is not part of the late decay. */
const LUNDEBY_FIT_PEAK_MARGIN_DB = 5;
const LUNDEBY_MAX_ITERATIONS = 5;
/** The noise floor is estimated from at least this fraction of the response. */
const LUNDEBY_MIN_NOISE_FRACTION = 0.1;
/**
 * Independent samples (bandwidth × duration) of the noise region above which
 * its mean level is taken as measured (about ±1 dB, 1σ). With fewer, as in a
 * narrow low band with a short noise region, the usable decay is lowered by
 * two standard deviations of the noise level.
 */
const NOISE_MIN_INDEPENDENT_SAMPLES = 20;
/** A block counts as a direct sound only this far above the extended decay line, dB (not band fluctuation). */
const DIRECT_SOUND_EXCESS_DB = 3;
/**
 * The curve's drop may exceed the late-decay fit's own range above the noise
 * ({@link NoiseFloorSearch} `fittedRangeDb`) by at most this much, dB. In a
 * narrow band a direct sound cannot be told apart from the start of the decay,
 * and the two estimates of the range then disagree; the lower one is kept.
 */
const DECAY_RANGE_FIT_MARGIN_DB = 3;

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

/**
 * Where a decay meets the noise floor, from {@link searchNoiseFloor}. Sample
 * positions count from the start of the `energy` array passed in; energies are
 * in the same units as that array (squared samples).
 */
export type NoiseFloorSearch =
  | {
      /** A stationary noise floor was found below the decay. */
      status: 'found';
      /** Mean noise energy per sample. Level re the peak: `10·log10(noiseEnergy / peakEnergy)`. */
      noiseEnergy: number;
      /** Where the late-decay fit crosses the noise; integration stops here. */
      truncation: number;
      /** Energy of the decay beyond `truncation`, extrapolated from the late-decay fit. */
      compensation: number;
      /** Energy standing above the extended late-decay line before the fit starts (a direct sound). */
      aboveDecayEnergy: number;
      /**
       * dB the usable decay is lowered by because the noise level rests on
       * fewer than {@link NOISE_MIN_INDEPENDENT_SAMPLES} independent samples
       * (two standard deviations of the level); 0 otherwise.
       */
      noiseMarginDb: number;
      /**
       * Level of the late-decay fit where the response peaks, minus the noise
       * level, dB (energy per sample): the decay's range read from the fit alone.
       */
      fittedRangeDb: number;
    }
  | {
      /**
       * The decay is still falling at the end of the response as the late-decay
       * fit predicts, so it reaches no floor (noise-free or cut short). It is
       * integrated to its end.
       */
      status: 'still_decaying';
      /** The end of the response. */
      truncation: number;
      /** Energy of the decay beyond the end, extrapolated from the late-decay fit. */
      compensation: number;
      /** Energy standing above the extended late-decay line before the fit starts (a direct sound). */
      aboveDecayEnergy: number;
    }
  | {
      /** No floor was located and the decay is not still falling: nothing can be integrated. */
      status: 'not_found';
      reason: string;
    };

/** Why decay is not measurable when the noise-floor search fails. */
const NOISE_FLOOR_NOT_FOUND = 'No noise floor could be located and the decay is not still falling at the end of ' +
  'the impulse response, so how far it decays above the noise is unknown';

/**
 * Find where a decay meets the stationary noise floor, after Lundeby et al.
 * (1995), "Uncertainties of measurements in room acoustics", Acustica 81:
 * average the squared response in intervals, estimate the noise from the tail,
 * fit the late decay just above it, take the crossing point, and iterate with
 * the noise re-estimated from past the crossing point. The decay energy beyond
 * the crossing point is extrapolated from the late-decay fit (tail compensation).
 *
 * The search fails closed. A floor is accepted only when the late decay could
 * be fitted, crosses the noise after the start, and the region past the
 * crossing is stationary. A response is "still decaying" only when the fit
 * meets the level of its last part inside that part, not before it, and that
 * part keeps falling at the fitted rate (between its two halves, at least half
 * the fall the fit predicts and at least 3 dB predicted) or the fit meets it
 * only after the response ends. A floor lies above the extended decay line
 * throughout the noise region, so the fit meets it before. Anything else is
 * `not_found`; it is never integrated to the end.
 *
 * @param energy - Squared samples from the response's peak onwards.
 * @param sampleRateHz - Sample rate of the response.
 */
export function searchNoiseFloor(
  energy: Float64Array,
  sampleRateHz: number,
  bandwidthHz: number = sampleRateHz / 2
): NoiseFloorSearch {
  const length = energy.length;
  const minNoiseStart = Math.floor(length * (1 - LUNDEBY_MIN_NOISE_FRACTION));
  let interval = Math.max(1, Math.round((LUNDEBY_INITIAL_INTERVAL_MS / 1000) * sampleRateHz));
  if (length < 4 * interval) interval = Math.max(1, Math.floor(length / 4));
  const notFound = (detail: string): NoiseFloorSearch => ({ status: 'not_found', reason: `${NOISE_FLOOR_NOT_FOUND} (${detail})` });
  if (length < 4) return notFound('the response is too short');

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
  if (line === null) return notFound('the decay holds less than 10 dB above the level at the end of the response');
  let crossing = (toDb(noise) - line.intercept) / line.slope;
  /** First sample of the blocks the accepted fit ran over. */
  let fitStartSample = Math.round(centres[startBlock] - (interval - 1) / 2);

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
    // The late decay only: below the peak (a direct sound) by LUNDEBY_FIT_PEAK_MARGIN_DB
    const upper = Math.min(noiseDb + LUNDEBY_FIT_FLOOR_MARGIN_DB + LUNDEBY_FIT_SPAN_DB, levels[peak] - LUNDEBY_FIT_PEAK_MARGIN_DB);
    // Place the fit range with the previous regression line, not the raw
    // levels, so one block dipping in a fluctuating band does not end it
    const previous: Line = line;
    const sampleAt = (db: number): number => (db - previous.intercept) / previous.slope;
    const fromSample = Math.max(centres[peak], sampleAt(upper));
    const toSample = sampleAt(noiseDb + LUNDEBY_FIT_FLOOR_MARGIN_DB);
    let from = peak;
    while (from < levels.length && (centres[from] < fromSample || levels[from] > upper)) from++;
    let to = from;
    while (to + 1 < levels.length && centres[to + 1] <= toSample) to++;
    const next = fitBlocks(centres, levels, Math.min(from, to - 1), to);
    if (next === null) break;
    const nextCrossing = (noiseDb - next.intercept) / next.slope;
    const converged = Math.abs(nextCrossing - crossing) < interval;
    line = next;
    crossing = nextCrossing;
    fitStartSample = Math.round(centres[Math.min(from, to - 1)] - (interval - 1) / 2);
    if (converged) break;
  }

  const fit = line;
  // Energy of the fitted exponential decay from `sample` onwards: a geometric series
  const perSampleRatio = Math.pow(10, fit.slope / 10);
  const tailSum = (sample: number): number =>
    Math.pow(10, (fit.intercept + fit.slope * sample) / 10) / (1 - perSampleRatio);
  // Energy above the extended decay line (and the noise) in blocks before the fit
  let aboveDecayEnergy = 0;
  for (let start = 0; start < fitStartSample; start += interval) {
    const end = Math.min(fitStartSample, start + interval);
    let sum = 0;
    for (let i = start; i < end; i++) sum += energy[i];
    const expected = tailSum(start) - tailSum(end) + noise * (end - start);
    if (sum > expected * Math.pow(10, DIRECT_SOUND_EXCESS_DB / 10)) aboveDecayEnergy += sum - expected;
  }

  // Stationarity: a still-decaying tail falls between the halves of the noise region as the fit predicts
  const half = Math.floor((length - noiseStart) / 2);
  const predictedFallDb = -fit.slope * half;
  const actualFallDb = half > 0
    ? toDb(meanEnergy(energy, noiseStart, noiseStart + half)) - toDb(meanEnergy(energy, noiseStart + half, length))
    : 0;
  const fallsAsFitted = predictedFallDb >= 3 && actualFallDb > predictedFallDb / 2;
  // In a decay that is still falling, the fit meets the level of the last part
  // inside that part (or past the end). A floor is met before it: the floor
  // lies above the extended decay line throughout the noise region.
  const meetsInsideNoiseRegion = crossing >= noiseStart;
  if (meetsInsideNoiseRegion && (fallsAsFitted || crossing >= length)) {
    return { status: 'still_decaying', truncation: length, compensation: tailSum(length), aboveDecayEnergy };
  }
  if (!(crossing > 0)) return notFound('the late-decay fit meets the noise before the decay starts');
  const independentSamples = Math.max(1, ((length - noiseStart) / sampleRateHz) * bandwidthHz);
  const noiseMarginDb = independentSamples < NOISE_MIN_INDEPENDENT_SAMPLES
    ? 2 * 10 * Math.log10(1 + 1 / Math.sqrt(independentSamples))
    : 0;
  const truncation = Math.max(1, Math.round(crossing));
  return {
    status: 'found',
    noiseEnergy: noise,
    truncation,
    compensation: tailSum(truncation),
    aboveDecayEnergy,
    noiseMarginDb,
    fittedRangeDb: fit.intercept + fit.slope * centres[argMax(levels)] - toDb(noise)
  };
}

/**
 * Build the decay curve of an impulse response from its peak: the Schroeder
 * backward integral of the squared response, truncated where the decay meets
 * the noise floor, with the mean noise energy subtracted before integration
 * and the extrapolated decay beyond the truncation point added back.
 *
 * When no noise floor is located and the decay is not still falling at the
 * end, there is no curve: `schroeder` is empty and `usable_decay_db` is null.
 */
export function analyzeDecayCurve(ir: ImpulseResponseData, bandwidthHz?: number): DecayCurve {
  const { samples, sample_rate_hz, peak_index } = ir;
  const empty = (reason: string): DecayCurve => ({
    schroeder: { time_ms: [], energy_db: [], sample_rate_hz },
    usable_decay_db: null,
    noise_floor: { status: 'not_measurable', reason }
  });
  if (!samples || samples.length === 0 || sample_rate_hz <= 0) return empty('Impulse response has no samples after its peak');

  const start = Math.max(0, Math.min(peak_index, samples.length - 1));
  const energy = new Float64Array(samples.length - start);
  for (let i = 0; i < energy.length; i++) energy[i] = samples[start + i] * samples[start + i];
  let peakEnergy = 0;
  for (const e of energy) if (e > peakEnergy) peakEnergy = e;
  if (peakEnergy <= 0) return empty('Impulse response is silent');

  const search = searchNoiseFloor(energy, sample_rate_hz, bandwidthHz);
  if (search.status === 'not_found') return empty(search.reason);
  const { truncation, compensation } = search;
  const noiseEnergy = search.status === 'found' ? search.noiseEnergy : 0;

  // Backward integration, kept non-increasing so noise subtraction cannot make it rise
  const edc = new Float64Array(truncation + 1);
  edc[truncation] = compensation;
  let acc = compensation;
  for (let i = truncation - 1; i >= 0; i--) {
    acc += energy[i] - noiseEnergy;
    edc[i] = Math.max(acc, edc[i + 1]);
  }
  const total = edc[0];
  if (!(total > 0) || !(edc[truncation] > 0)) {
    return empty('The decay could not be integrated above the noise floor');
  }
  const time_ms: number[] = new Array(truncation + 1);
  const energy_db: number[] = new Array(truncation + 1);
  for (let i = 0; i <= truncation; i++) {
    time_ms[i] = (i / sample_rate_hz) * 1000;
    energy_db[i] = 10 * Math.log10(edc[i] / total);
  }

  const noise_floor: NoiseFloorEstimate = search.status === 'found'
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

  // The decay's drop to the truncation point. A direct sound standing above the
  // extended decay adds to the curve's drop without adding decay to fit, so its
  // excess energy is left out of the starting level.
  const decayTotal = Math.max(edc[truncation], total - search.aboveDecayEnergy);
  return {
    schroeder: { time_ms, energy_db, sample_rate_hz },
    usable_decay_db: search.status === 'found'
      ? Math.max(0, Math.min(
          10 * Math.log10(decayTotal / edc[truncation]),
          search.fittedRangeDb + DECAY_RANGE_FIT_MARGIN_DB
        ) - search.noiseMarginDb)
      : 10 * Math.log10(decayTotal / edc[truncation]),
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
    confidence: curve.usable_decay_db === null ? 'uncertain' : decayConfidence(curve.usable_decay_db),
    usable_decay_db: curve.usable_decay_db,
    noise_floor: curve.noise_floor
  };
}

/** The ISO 3382 metrics a decay curve supports, each null without enough usable decay. */
function gatedMetrics(curve: DecayCurve): Record<DecayMetric, number | null> {
  const { schroeder } = curve;
  const range = curve.usable_decay_db ?? 0;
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

/** Prototype order of the Butterworth band filter (the band-pass has twice this order). */
const BAND_FILTER_ORDER = 3;
/** Passes of the band filter over the time-reversed response (each pass multiplies the attenuation in dB). */
const BAND_FILTER_PASSES = 3;

interface Biquad { b0: number; b1: number; b2: number; a1: number; a2: number }

/**
 * Second-order sections of a digital Butterworth band-pass of prototype order
 * {@link BAND_FILTER_ORDER} between `lowHz` and `highHz` (bilinear transform
 * with prewarped edges), normalised to unity gain at the geometric centre.
 */
function butterworthBandpassSections(sampleRate: number, lowHz: number, highHz: number): Biquad[] {
  const w1 = Math.tan((Math.PI * lowHz) / sampleRate);
  const w2 = Math.tan((Math.PI * highHz) / sampleRate);
  const n = BAND_FILTER_ORDER;
  // Each pass is designed wider so the cascade of passes is 3 dB down at the band edges
  const edge = Math.pow(Math.pow(2, 1 / BAND_FILTER_PASSES) - 1, 1 / (2 * n));
  const bw = (w2 - w1) / edge;
  const w02 = w1 * w2;
  // Analog band-pass sections s·bw / (s² + c1·s + c0), one per conjugate pole pair
  const analog: Array<{ c1: number; c0: number }> = [];
  for (let k = 1; k <= n; k++) {
    const theta = ((2 * k - 1) * Math.PI) / (2 * n);
    const pr = -Math.sin(theta);
    const pi = Math.cos(theta);
    if (pi < -1e-12) continue; // the conjugate of a pole already handled
    if (Math.abs(pi) <= 1e-12) {
      analog.push({ c1: -pr * bw, c0: w02 });
      continue;
    }
    // Roots of s² − p·bw·s + w0² = 0 for complex p: s = (p·bw ± √((p·bw)² − 4w0²)) / 2
    const qr = pr * bw;
    const qi = pi * bw;
    const dr = qr * qr - qi * qi - 4 * w02;
    const di = 2 * qr * qi;
    const mag = Math.sqrt(Math.hypot(dr, di));
    const ang = Math.atan2(di, dr) / 2;
    const sr = mag * Math.cos(ang);
    const si = mag * Math.sin(ang);
    for (const sign of [1, -1]) {
      const re = (qr + sign * sr) / 2;
      const im = (qi + sign * si) / 2;
      analog.push({ c1: -2 * re, c0: re * re + im * im });
    }
  }
  // Bilinear transform s = (1 − z⁻¹)/(1 + z⁻¹) of each section
  const sections = analog.map(({ c1, c0 }) => {
    const a0 = 1 + c1 + c0;
    return { b0: bw / a0, b1: 0, b2: -bw / a0, a1: (2 * (c0 - 1)) / a0, a2: (1 - c1 + c0) / a0 };
  });
  // Normalise the cascade to unity gain at the centre
  const wc = 2 * Math.atan(Math.sqrt(w02));
  let gain = 1;
  for (const s of sections) {
    const re1 = Math.cos(wc), im1 = -Math.sin(wc), re2 = Math.cos(2 * wc), im2 = -Math.sin(2 * wc);
    const nr = s.b0 + s.b1 * re1 + s.b2 * re2, ni = s.b1 * im1 + s.b2 * im2;
    const dr = 1 + s.a1 * re1 + s.a2 * re2, di = s.a1 * im1 + s.a2 * im2;
    gain *= Math.hypot(nr, ni) / Math.hypot(dr, di);
  }
  const scale = Math.pow(gain, -1 / sections.length);
  return sections.map(s => ({ ...s, b0: s.b0 * scale, b1: s.b1 * scale, b2: s.b2 * scale }));
}

function runSections(samples: Float64Array, sections: Biquad[]): void {
  for (const { b0, b1, b2, a1, a2 } of sections) {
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
}

/** Band edges of a `bandwidth`-octave band at `centerFreq`, kept inside (0, Nyquist). */
function bandEdges(sampleRate: number, centerFreq: number, bandwidth: number): [number, number] {
  const ratio = Math.pow(2, bandwidth / 2);
  const nyquist = sampleRate / 2;
  const low = Math.max(1, Math.min(nyquist * 0.95, centerFreq / ratio));
  const high = Math.max(low * 1.02, Math.min(nyquist * 0.98, centerFreq * ratio));
  return [low, high];
}

/**
 * Band-filter an impulse response for decay analysis: a Butterworth band-pass
 * of order 2·{@link BAND_FILTER_ORDER} ({@link BAND_FILTER_ORDER}×6 dB per
 * octave on each skirt) run {@link BAND_FILTER_PASSES} times over the
 * time-reversed response ("reverse filtering"). Run backwards in time, the
 * filter's own ringing falls before the direct sound instead of adding to the
 * decay after it, and each pass multiplies the out-of-band attenuation, so a
 * mode one octave below the band's lower edge is attenuated by about 64 dB.
 *
 * @param samples - Input samples to filter
 * @param sampleRate - Sample rate in Hz
 * @param centerFreq - Centre frequency of the band
 * @param bandwidth - Bandwidth in octaves (default: 1 for octave bands)
 */
export function bandpassFilter(
  samples: ArrayLike<number>,
  sampleRate: number,
  centerFreq: number,
  bandwidth: number = 1
): Float64Array {
  if (samples.length === 0 || sampleRate <= 0) return new Float64Array(0);
  const [low, high] = bandEdges(sampleRate, centerFreq, bandwidth);
  const sections = butterworthBandpassSections(sampleRate, low, high);
  const reversed = new Float64Array(samples.length);
  for (let i = 0; i < samples.length; i++) reversed[i] = samples[samples.length - 1 - i];
  for (let pass = 0; pass < BAND_FILTER_PASSES; pass++) runSections(reversed, sections);
  return reversed.reverse();
}

/** What the band filter itself does to a single-sample pulse. */
export interface FilterResponse {
  /** Decay times the analysis reads on the filter's own pulse response, seconds (null when it reads none). */
  t30_seconds: number | null;
  t20_seconds: number | null;
  /**
   * Samples at the end of a filtered response that the filter has not settled
   * over (run backwards, it starts from rest at the response's end).
   */
  settle_samples: number;
}

const filterResponses = new Map<string, FilterResponse>();
/** Energy fraction of the filter's pulse response that counts as settled. */
const FILTER_SETTLED_FRACTION = 1e-6;

/**
 * Run the band filter on a single-sample pulse and read its decay with the
 * same Schroeder fit used for the band, and how long it takes to settle.
 * Cached per sample rate, centre and bandwidth.
 */
export function bandFilterResponse(sampleRate: number, centerFreq: number, bandwidth: number = 1): FilterResponse {
  const key = `${sampleRate}:${centerFreq}:${bandwidth}`;
  const cached = filterResponses.get(key);
  if (cached) return cached;
  const [low] = bandEdges(sampleRate, centerFreq, bandwidth);
  // Long enough for 200 cycles at the lower band edge, and at least 0.25 s
  const length = Math.ceil(Math.max(0.25, 200 / low) * sampleRate);
  const pulse = new Float64Array(length);
  pulse[length - 1] = 1;
  const response = bandpassFilter(pulse, sampleRate, centerFreq, bandwidth);

  let total = 0;
  for (const v of response) total += v * v;
  let settle = 0;
  let acc = 0;
  for (let i = length - 1; i >= 0 && acc < total * (1 - FILTER_SETTLED_FRACTION); i--) {
    acc += response[i] * response[i];
    settle++;
  }
  // Integrated from the start of the filter's reach before the pulse, as a band is
  const peak = Math.max(0, length - 1 - settle);
  const schroeder = { ...generateETC({
    samples: Array.from(response),
    sample_rate_hz: sampleRate,
    peak_index: peak,
    start_time_s: 0,
    duration_s: length / sampleRate
  }), sample_rate_hz: sampleRate };
  const result: FilterResponse = {
    t30_seconds: calculateT30(schroeder),
    t20_seconds: calculateT20(schroeder),
    settle_samples: settle
  };
  filterResponses.set(key, result);
  return result;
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
      /**
       * Expected scatter of one impulse response's reading in this band, as a
       * fraction of the decay time (1 standard deviation; {@link decayUncertainty}).
       */
      relative_uncertainty: number;
      /**
       * The lower of the confidence from the usable decay range
       * ({@link decayConfidence}) and from the relative uncertainty
       * ({@link DECAY_UNCERTAINTY_FOR_CONFIDENCE}).
       */
      confidence: ConfidenceLevel;
    }
  | NotMeasurable;

/**
 * Largest relative uncertainty (1σ) for each confidence level. At `medium`
 * a reading 30% from the true decay is a three-sigma event.
 */
export const DECAY_UNCERTAINTY_FOR_CONFIDENCE = {
  high: 0.075,
  medium: 0.1
} as const;

/**
 * Decays averaged that one integrated impulse response is equivalent to, for
 * the statistical uncertainty (ISO 3382-2:2008, Annex A).
 */
const DECAYS_EQUIVALENT_TO_ONE_IR = 10;

/**
 * Expected relative standard deviation of a decay time read from one impulse
 * response in a band `bandwidthHz` wide, after ISO 3382-2:2008 Annex A:
 * σ(T20)/T = 0.88·√((1 + 1.90/n)/(B·T)), σ(T30)/T = 0.55·√((1 + 0.52/n)/(B·T)),
 * with n = {@link DECAYS_EQUIVALENT_TO_ONE_IR}. A narrow low band holds few
 * independent samples of the decay, so one IR's reading scatters widely there.
 */
export function decayUncertainty(method: DecayMethod, t60Seconds: number, bandwidthHz: number): number {
  const n = DECAYS_EQUIVALENT_TO_ONE_IR;
  const bt = bandwidthHz * t60Seconds;
  return method === 't30' ? 0.55 * Math.sqrt((1 + 0.52 / n) / bt) : 0.88 * Math.sqrt((1 + 1.9 / n) / bt);
}

function uncertaintyConfidence(relativeUncertainty: number): ConfidenceLevel {
  if (relativeUncertainty <= DECAY_UNCERTAINTY_FOR_CONFIDENCE.high) return 'high';
  if (relativeUncertainty <= DECAY_UNCERTAINTY_FOR_CONFIDENCE.medium) return 'medium';
  return 'low';
}

/** Lowest band centre frequency decay analysis accepts, Hz. */
export const DECAY_MIN_FREQUENCY_HZ = 20;
/** Highest band centre frequency as a fraction of Nyquist. */
const DECAY_MAX_NYQUIST_FRACTION = 0.9;
/** Plausible decay times, seconds (exclusive). */
const PLAUSIBLE_DECAY_S: readonly [number, number] = [0.01, 10];

/**
 * A band's measured decay must be at least this many times the decay the band
 * filter itself shows on a single-sample pulse, or the band reads the filter.
 */
export const DECAY_MIN_FILTER_DECAY_RATIO = 2;

/**
 * An impulse response filtered to one band for decay analysis, or why it
 * cannot be. The filter is {@link bandpassFilter}; the last
 * `settle_samples` of the filtered response (where the reverse-run filter has
 * not settled) are dropped, and `peak_index` is the band's own peak near the
 * direct sound.
 */
export function bandImpulseResponse(
  ir: ImpulseResponseData,
  frequency_hz: number,
  bandwidth: number = 1
): ({ status: 'filtered'; ir: ImpulseResponseData; filter: FilterResponse }) | NotMeasurable {
  const { samples, sample_rate_hz, peak_index } = ir;
  const nyquist = sample_rate_hz / 2;
  const freqLabel = `${Math.round(frequency_hz)} Hz`;
  const notMeasurable = (reason: string): NotMeasurable => ({ status: 'not_measurable', reason });

  if (samples.length === 0 || sample_rate_hz <= 0) return notMeasurable('Impulse response has no samples');
  if (frequency_hz < DECAY_MIN_FREQUENCY_HZ) {
    return notMeasurable(`${freqLabel} is below the ${DECAY_MIN_FREQUENCY_HZ} Hz lower limit of decay analysis`);
  }
  const maxFrequency = nyquist * DECAY_MAX_NYQUIST_FRACTION;
  if (frequency_hz > maxFrequency) {
    return notMeasurable(
      `${freqLabel} is above the ${Math.round(maxFrequency)} Hz upper limit of decay analysis at ${sample_rate_hz} Hz sample rate`
    );
  }
  if (samples.every(s => s === 0)) return notMeasurable('Impulse response is silent (every sample is zero)');

  // Run backwards in time, the filter spreads the band's energy up to
  // `settle_samples` before where it arrives, and starts from rest at the end.
  // Pad the start by that reach so nothing is cut off, and drop the unsettled end.
  const filter = bandFilterResponse(sample_rate_hz, frequency_hz, bandwidth);
  const reach = filter.settle_samples;
  const safePeak = Math.max(0, Math.min(peak_index, samples.length - 1));
  const settledLength = reach + samples.length - reach;
  if (samples.length - reach <= safePeak + 1) {
    return notMeasurable(`Impulse response is too short for the ${freqLabel} band filter to settle`);
  }
  const padded = new Float64Array(reach + samples.length);
  for (let i = 0; i < samples.length; i++) padded[reach + i] = samples[i];
  const filtered = bandpassFilter(padded, sample_rate_hz, frequency_hz, bandwidth).subarray(0, settledLength);
  if (filtered.every(s => s === 0)) return notMeasurable(`Impulse response is silent in the ${freqLabel} band`);

  return {
    status: 'filtered',
    filter,
    ir: {
      samples: Array.from(filtered),
      sample_rate_hz,
      // The band's decay is integrated from the start of the filter's reach before the direct sound
      peak_index: safePeak,
      start_time_s: 0,
      duration_s: filtered.length / sample_rate_hz
    }
  };
}

/**
 * Estimate the decay time for a specific frequency band
 *
 * 1. Filter the IR to the band ({@link bandImpulseResponse})
 * 2. Build the Schroeder curve from the filtered impulse response, truncated
 *    at the band's noise floor ({@link analyzeDecayCurve})
 * 3. Take T30 (with >= 35 dB of usable decay), else T20 (>= 25 dB)
 *
 * Returns 'not_measurable' with a reason when no noise floor can be located
 * (and the decay is not still falling at the end), the band has too little
 * decay above its noise floor, no plausible decay can be fitted, or the
 * measured decay is under {@link DECAY_MIN_FILTER_DECAY_RATIO} times the band
 * filter's own decay.
 *
 * @param ir - Impulse response data
 * @param frequency_hz - Center frequency for analysis
 * @param bandwidth - Filter bandwidth in octaves (default: 1)
 * @param order - Metrics to take the decay time from, first choice first
 */
export function estimateDecayAtFrequency(
  ir: ImpulseResponseData,
  frequency_hz: number,
  bandwidth: number = 1,
  order: readonly DecayMethod[] = ['t30', 't20']
): DecayEstimate {
  const freqLabel = `${Math.round(frequency_hz)} Hz`;
  const band = bandImpulseResponse(ir, frequency_hz, bandwidth);
  if (band.status === 'not_measurable') return band;

  const [bandLow, bandHigh] = bandEdges(band.ir.sample_rate_hz, frequency_hz, bandwidth);
  const curve = analyzeDecayCurve(band.ir, bandHigh - bandLow);
  const usable = curve.usable_decay_db;
  if (usable === null) {
    const why = curve.noise_floor.status === 'not_measurable' ? curve.noise_floor.reason : 'no decay curve';
    return { status: 'not_measurable', reason: `Decay at ${freqLabel} is not measurable: ${why}` };
  }
  if (usable < DECAY_RANGE_REQUIRED_DB.t20) {
    return {
      status: 'not_measurable',
      reason: `Only ${usable.toFixed(1)} dB of decay above the noise floor at ${freqLabel}; ` +
        `T20 needs ${DECAY_RANGE_REQUIRED_DB.t20} dB and T30 ${DECAY_RANGE_REQUIRED_DB.t30} dB`
    };
  }

  const raw = gatedMetrics(curve);
  const plausible = (v: number | null): number | null =>
    v !== null && isFinite(v) && v > PLAUSIBLE_DECAY_S[0] && v < PLAUSIBLE_DECAY_S[1] ? v : null;
  const method = order.find(m => plausible(raw[m]) !== null);
  if (method === undefined) {
    const implausible = order.map(m => raw[m]).find((v): v is number => v !== null && isFinite(v) && v > 0);
    return {
      status: 'not_measurable',
      reason: implausible !== undefined
        ? `Decay fit at ${freqLabel} gave an implausible ${implausible.toFixed(3)} s ` +
          `(outside ${PLAUSIBLE_DECAY_S[0]}–${PLAUSIBLE_DECAY_S[1]} s); there is no room decay to measure in this band`
        : `Decay at ${freqLabel} does not fall the ${DECAY_RANGE_REQUIRED_DB.t20} dB needed for a T20 fit`
    };
  }
  const t60 = raw[method]!;

  const filterDecay = method === 't30' ? band.filter.t30_seconds : band.filter.t20_seconds;
  if (filterDecay !== null && t60 < DECAY_MIN_FILTER_DECAY_RATIO * filterDecay) {
    return {
      status: 'not_measurable',
      reason: `Decay at ${freqLabel} (${t60.toFixed(3)} s by ${method.toUpperCase()}) is under ` +
        `${DECAY_MIN_FILTER_DECAY_RATIO}× the ${filterDecay.toFixed(3)} s the ${freqLabel} band filter itself ` +
        'shows on a single-sample pulse, so it would read the band filter, not the room'
    };
  }

  const relativeUncertainty = decayUncertainty(method, t60, bandHigh - bandLow);
  return {
    status: 'measured',
    t60_seconds: t60,
    method,
    usable_decay_db: usable,
    relative_uncertainty: relativeUncertainty,
    confidence: lowerConfidence(decayConfidence(usable), uncertaintyConfidence(relativeUncertainty))
  };
}

/**
 * Describe a decay from its length and whether a response peak lies in its band
 */
export function classifyDecayCharacter(
  t60: number,
  frequency_hz: number,
  hasCorrelatedPeak: boolean
): DecayCharacter {
  if (t60 > 0.5 && frequency_hz < 200 && hasCorrelatedPeak) {
    return 'long_decay_at_response_peak';
  }
  
  if (t60 > 0.8) {
    return 'very_long_decay';
  }
  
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
 * The decay must fall this much between a clarity window's end and the point
 * where it meets the noise floor (or the end of the response), dB, so that at
 * most a tenth of the late energy is extrapolated beyond that point.
 */
const CLARITY_LATE_RANGE_DB = 10;

/**
 * Early-to-late energy (C50, C80, D50) from the peak of an impulse response.
 *
 * Read off the decay curve of {@link analyzeDecayCurve}, which subtracts the
 * noise and stops where the decay meets it: the noise tail of a long response
 * would otherwise count as late energy. A window that ends too close to that
 * point ({@link CLARITY_LATE_RANGE_DB}) has no measurable late energy.
 */
export function calculateClarityMetrics(ir: ImpulseResponseData): ClarityMetrics | NotMeasurable {
  const { schroeder, usable_decay_db, noise_floor } = analyzeDecayCurve(ir);
  const { energy_db } = schroeder;
  if (usable_decay_db === null) {
    return {
      status: 'not_measurable',
      reason: noise_floor.status === 'not_measurable' ? noise_floor.reason : 'The impulse response shows no decay above its noise floor'
    };
  }
  const end = energy_db.length - 1;
  const endsAt = `${((end / ir.sample_rate_hz) * 1000).toFixed(0)} ms`;

  const earlyFraction = (windowMs: number): number | NotMeasurable => {
    const boundary = Math.floor((windowMs / 1000) * ir.sample_rate_hz);
    const measuredLateDb = boundary <= end ? energy_db[boundary] - energy_db[end] : 0;
    if (measuredLateDb < CLARITY_LATE_RANGE_DB) {
      return {
        status: 'not_measurable',
        reason: `The energy after ${windowMs} ms is not measurable: the decay ` +
          `${noise_floor.status === 'measured' ? 'meets the noise floor' : 'is cut off by the end of the impulse response'} at ${endsAt}` +
          (measuredLateDb > 0 ? `, ${measuredLateDb.toFixed(1)} dB further down (${CLARITY_LATE_RANGE_DB} dB needed)` : '')
      };
    }
    const fraction = 1 - Math.pow(10, energy_db[boundary] / 10);
    return fraction > 0
      ? fraction
      : { status: 'not_measurable', reason: `No energy stands above the noise floor in the first ${windowMs} ms` };
  };
  const clarityDb = (fraction: number): number => 10 * Math.log10(fraction / (1 - fraction));

  const early50 = earlyFraction(50);
  if (typeof early50 !== 'number') return early50;
  const early80 = earlyFraction(80);
  const c50_db = clarityDb(early50);
  const c80_db = typeof early80 === 'number' ? clarityDb(early80) : early80;
  const d50_percent = early50 * 100;

  // C80 is never below C50, so C50 stands in for a C80 that is not measurable
  const c80AtLeast = typeof c80_db === 'number' ? c80_db : c50_db;
  let assessment: string;
  if (c80AtLeast >= 3 && d50_percent >= 60) {
    assessment = 'Excellent clarity - well suited for critical listening';
  } else if (c80AtLeast >= 0 && d50_percent >= 50) {
    assessment = 'Good clarity - acceptable for most applications';
  } else if (c80AtLeast >= -3 && d50_percent >= 40) {
    assessment = 'Moderate clarity - may benefit from acoustic treatment';
  } else {
    assessment = 'Low clarity - excessive reverberation or reflections';
  }

  return { status: 'measured', c50_db, c80_db, d50_percent, assessment };
}
