/**
 * Subwoofer Integration Analysis
 *
 * Analyzes phase alignment and timing between subwoofer and main speakers
 * at the crossover region.
 */

import type { FrequencyResponseData, ImpulseResponseData, ConfidenceLevel } from '../types/index.js';
import type { CannotAssess } from '../types/availability.js';

export interface CrossoverAnalysis {
  detected_crossover_hz: number;
  /**
   * Where the crossover came from: given by the caller, the frequency where the
   * sub and mains responses intersect, or (when they do not intersect) the
   * geometric mean of their -6 dB roll-off points.
   */
  crossover_source: 'specified' | 'intersection' | 'rolloff';
  /** -3 dB points relative to each response's own passband level, nearest the crossover; null when that measurement does not reach the crossover. */
  mains_rolloff_hz: number | null;
  sub_rolloff_hz: number | null;
  /**
   * Band around the crossover where sub and mains are within 12 dB of each other (both contribute to the sum);
   * null when the crossover is not in the range both measurements cover.
   */
  overlap_range_hz: [number, number] | null;
  /** Phase values are null, and the quality 'cannot_assess', when either measurement has no phase data or does not reach the crossover. */
  phase_at_crossover_mains_deg: number | null;
  phase_at_crossover_sub_deg: number | null;
  phase_difference_deg: number | null;
  phase_alignment_quality: 'excellent' | 'good' | 'fair' | 'poor' | 'cannot_assess';
  /** Why phase could not be assessed, when it could not. */
  phase_unavailable_reason?: string;
}

/** One sub delay and polarity setting that aligns sub and mains phase at the crossover. */
export interface DelayAlternative {
  /** Change to the sub delay, in ms (negative: reduce sub delay, or delay the mains instead). */
  adjustment_needed_ms: number;
  /** Resulting sub delay setting, in ms. */
  optimal_delay_ms: number;
  /** Whether this setting also flips the sub polarity from its measured state. */
  invert_polarity: boolean;
}

/**
 * A delay recommendation whose whole-cycle ambiguity was resolved: the phase
 * slope (relative group delay) across the overlap band picks one of the
 * settings that align phase at the crossover.
 */
export interface TimingRecommendation {
  status: 'assessed';
  current_delay_ms: number;
  optimal_delay_ms: number;
  adjustment_needed_ms: number;
  /** Whether the recommended delay assumes flipping the sub polarity. */
  invert_polarity: boolean;
  /** Delay change indicated by the phase slope of sub relative to mains across the overlap band, in ms. */
  group_delay_difference_ms: number;
  alignment_method_used: 'phase_slope';
  confidence: ConfidenceLevel;
}

/**
 * The phase at the crossover is matched by several settings a whole (or half,
 * with a polarity flip) cycle apart, and the phase slope across the overlap
 * band could not tell which is right. No single delay is recommended.
 */
export interface AmbiguousTiming {
  status: 'ambiguous';
  current_delay_ms: number;
  /** Delay change indicated by the phase slope, or null when it could not be fitted. */
  group_delay_difference_ms: number | null;
  /** Settings that align phase at the crossover, nearest the phase-slope estimate first. */
  alternatives: DelayAlternative[];
  reason: string;
  confidence: 'low';
}

export interface PolarityRecommendation {
  status: 'assessed';
  current_polarity: 'normal' | 'inverted';
  recommended_polarity: 'normal' | 'inverted';
  invert_recommended: boolean;
  expected_improvement_db: number;
  confidence: ConfidenceLevel;
}

export interface SummationPrediction {
  status: 'assessed';
  current_dip_at_crossover_db: number;
  /** Null when the delay is ambiguous, so there is no single optimised setting to predict. */
  predicted_dip_after_optimization_db: number | null;
  improvement_db: number | null;
}

/**
 * Sub integration. Timing, polarity and summation are phase statements: each
 * is 'cannot_assess', with the reason, when either measurement lacks phase data
 * or does not cover the crossover.
 * When the delay is ambiguous by whole cycles, timing is 'ambiguous' with the
 * alternatives, and polarity (which depends on the chosen delay) is 'cannot_assess'.
 */
export interface SubIntegrationAnalysis {
  /** Whether the two measurements' phase shares a time reference. `unknown`: polarity and delay hold only if it does. */
  timing_reference: TimingComparability;
  crossover_analysis: CrossoverAnalysis;
  timing_recommendations: TimingRecommendation | AmbiguousTiming | CannotAssess;
  polarity_recommendation: PolarityRecommendation | CannotAssess;
  summation_prediction: SummationPrediction | CannotAssess;
  confidence: ConfidenceLevel;
  warnings: string[];
}

/**
 * Convert dB to linear magnitude
 */
function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

/**
 * Convert linear magnitude to dB
 */
function linearToDb(linear: number): number {
  return 20 * Math.log10(Math.max(linear, 1e-10));
}

/**
 * Magnitude of a complex sum of mains and sub, floored 40 dB below their
 * arithmetic sum. A perfect (synthetic) cancellation would otherwise read as a
 * 200 dB dip; a real measurement never cancels below its own noise.
 */
function summedMagnitude(re: number, im: number, mainsMag: number, subMag: number): number {
  return Math.max(Math.sqrt(re * re + im * im), (mainsMag + subMag) * 0.01);
}

/**
 * Find the -3dB or -6dB rolloff point with linear interpolation at crossing
 */
function findRolloffFrequency(
  fr: FrequencyResponseData,
  targetLevel: number,
  searchDirection: 'ascending' | 'descending'
): number {
  const { frequencies_hz, spl_db } = fr;

  if (frequencies_hz.length === 0 || spl_db.length === 0) return 0;

  // Find max level without spread stack overflow
  let maxLevel = -Infinity;
  let maxIdx = 0;
  for (let i = 0; i < spl_db.length; i++) {
    if (spl_db[i] > maxLevel) {
      maxLevel = spl_db[i];
      maxIdx = i;
    }
  }
  const rolloffTarget = maxLevel + targetLevel; // targetLevel is negative (e.g., -3 or -6)

  if (searchDirection === 'ascending') {
    // For sub high rolloff: scan upward from max level to find where level drops below target
    for (let i = maxIdx; i < frequencies_hz.length; i++) {
      if (spl_db[i] <= rolloffTarget) {
        if (i > 0 && spl_db[i - 1] > rolloffTarget) {
          const denom = spl_db[i - 1] - spl_db[i];
          if (Math.abs(denom) > 1e-12) {
            const ratio = (spl_db[i - 1] - rolloffTarget) / denom;
            return frequencies_hz[i - 1] + ratio * (frequencies_hz[i] - frequencies_hz[i - 1]);
          }
          return frequencies_hz[i - 1];
        }
        return frequencies_hz[i];
      }
    }
    return frequencies_hz[frequencies_hz.length - 1];
  } else {
    // For mains low rolloff: scan downward from max level to find where level drops below target
    for (let i = maxIdx; i >= 0; i--) {
      if (spl_db[i] <= rolloffTarget) {
        if (i < frequencies_hz.length - 1 && spl_db[i + 1] > rolloffTarget) {
          const denom = spl_db[i + 1] - spl_db[i];
          if (Math.abs(denom) > 1e-12) {
            const ratio = (spl_db[i + 1] - rolloffTarget) / denom;
            return frequencies_hz[i + 1] - ratio * (frequencies_hz[i + 1] - frequencies_hz[i]);
          }
          return frequencies_hz[i + 1];
        }
        return frequencies_hz[i];
      }
    }
    return frequencies_hz[0];
  }
}

/**
 * Interpolate phase at a specific frequency, unwrapping across +-180 degree boundaries
 */
function interpolatePhase(
  fr: FrequencyResponseData,
  targetFreq: number
): number {
  const { frequencies_hz, phase_degrees } = fr;

  if (frequencies_hz.length === 0) return 0;

  let lowIdx = -1;
  let highIdx = -1;

  for (let i = 0; i < frequencies_hz.length - 1; i++) {
    if (frequencies_hz[i] <= targetFreq && frequencies_hz[i + 1] >= targetFreq) {
      lowIdx = i;
      highIdx = i + 1;
      break;
    }
  }

  if (lowIdx < 0 || highIdx < 0) {
    let closestIdx = 0;
    let minDiff = Math.abs(frequencies_hz[0] - targetFreq);
    for (let i = 1; i < frequencies_hz.length; i++) {
      const diff = Math.abs(frequencies_hz[i] - targetFreq);
      if (diff < minDiff) {
        minDiff = diff;
        closestIdx = i;
      }
    }
    return phase_degrees[closestIdx] || 0;
  }

  const freqSpan = frequencies_hz[highIdx] - frequencies_hz[lowIdx];
  if (Math.abs(freqSpan) < 1e-12) {
    return phase_degrees[lowIdx] || 0;
  }

  const ratio = (targetFreq - frequencies_hz[lowIdx]) / freqSpan;
  const phaseLow = phase_degrees[lowIdx] || 0;
  const phaseHigh = phase_degrees[highIdx] || 0;
  // Unwrap shortest angular path across +-180 wrap boundary
  const delta = normalizePhase(phaseHigh - phaseLow);
  return normalizePhase(phaseLow + ratio * delta);
}

/**
 * Interpolate SPL at a specific frequency
 */
function interpolateSPL(
  fr: FrequencyResponseData,
  targetFreq: number
): number {
  const { frequencies_hz, spl_db } = fr;

  if (frequencies_hz.length === 0) return 0;

  let lowIdx = -1;
  let highIdx = -1;

  for (let i = 0; i < frequencies_hz.length - 1; i++) {
    if (frequencies_hz[i] <= targetFreq && frequencies_hz[i + 1] >= targetFreq) {
      lowIdx = i;
      highIdx = i + 1;
      break;
    }
  }

  if (lowIdx < 0 || highIdx < 0) {
    let closestIdx = 0;
    let minDiff = Math.abs(frequencies_hz[0] - targetFreq);
    for (let i = 1; i < frequencies_hz.length; i++) {
      const diff = Math.abs(frequencies_hz[i] - targetFreq);
      if (diff < minDiff) {
        minDiff = diff;
        closestIdx = i;
      }
    }
    return spl_db[closestIdx];
  }

  const fLow = frequencies_hz[lowIdx];
  const fHigh = frequencies_hz[highIdx];
  if (Math.abs(fHigh - fLow) < 1e-12) {
    return spl_db[lowIdx];
  }

  // Logarithmic interpolation for positive frequencies
  let ratio: number;
  if (fLow > 0 && fHigh > 0 && targetFreq > 0) {
    const logLow = Math.log10(fLow);
    const logHigh = Math.log10(fHigh);
    ratio = (Math.log10(targetFreq) - logLow) / (logHigh - logLow);
  } else {
    ratio = (targetFreq - fLow) / (fHigh - fLow);
  }

  return spl_db[lowIdx] + ratio * (spl_db[highIdx] - spl_db[lowIdx]);
}

/**
 * Normalize phase to -180 to 180 range
 */
function normalizePhase(phase: number): number {
  while (phase > 180) phase -= 360;
  while (phase < -180) phase += 360;
  return phase;
}

/**
 * Calculate phase difference accounting for wrapping
 */
function calculatePhaseDifference(phase1: number, phase2: number): number {
  const diff = normalizePhase(phase1 - phase2);
  return diff;
}

/**
 * True when a measurement carries phase data. REW writes 0.0 for every point
 * when it has none.
 */
export function hasPhaseData(fr: FrequencyResponseData): boolean {
  // Guard: measurements built outside the parser may omit the array entirely
  return Array.isArray(fr.phase_degrees) && fr.phase_degrees.some(p => p !== 0);
}

/** Whether two measurements' phase shares a time reference, so that their relative phase means something. */
export type TimingComparability = 'referenced' | 'not_referenced' | 'unknown';

/** REW's `timingReference` for a measurement taken without one. */
function lacksTimingReference(fr: FrequencyResponseData): boolean {
  return fr.timing_reference !== undefined && /^(no timing reference|none)$/i.test(fr.timing_reference.trim());
}

/**
 * Without a timing reference REW places t=0 at each impulse response's own peak
 * or start (REW help, "Measuring with a timing reference"), which discards the
 * arrival time that relative phase depends on. `unknown` when a measurement
 * does not say, as a text export does not.
 */
export function timingComparability(mains: FrequencyResponseData, sub: FrequencyResponseData): TimingComparability {
  if (lacksTimingReference(mains) || lacksTimingReference(sub)) return 'not_referenced';
  return mains.timing_reference !== undefined && sub.timing_reference !== undefined ? 'referenced' : 'unknown';
}

/**
 * Why phase, polarity and delay cannot be assessed for this mains/sub pair, or
 * null when both measurements carry phase data that is not known to lack a
 * shared time reference.
 */
export function missingPhaseReason(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData
): string | null {
  const missing = [
    ...(hasPhaseData(mains) ? [] : ['mains']),
    ...(hasPhaseData(sub) ? [] : ['sub'])
  ];
  if (missing.length === 0) {
    if (timingComparability(mains, sub) !== 'not_referenced') return null;
    const without = [...(lacksTimingReference(mains) ? ['mains'] : []), ...(lacksTimingReference(sub) ? ['sub'] : [])];
    return `The ${without.join(' and ')} measurement${without.length > 1 ? 's were' : ' was'} taken without a timing reference. ` +
      'REW then sets t=0 from that measurement alone, so its phase does not show when the sound arrived and cannot be compared ' +
      "with the other measurement's. Measure mains and sub with the same acoustic or loopback timing reference in REW, or " +
      'measure them playing together.';
  }
  return `No phase data in the ${missing.join(' and ')} measurement${missing.length > 1 ? 's' : ''} ` +
    '(every phase value is 0). Phase alignment, polarity, delay and summation need phase for both mains and sub; ' +
    're-export the measurements from REW with phase included.';
}

/** The frequencies a measurement covers, or null when it holds none. */
function coverage(fr: FrequencyResponseData): [number, number] | null {
  const { frequencies_hz } = fr;
  return frequencies_hz.length > 0 ? [frequencies_hz[0], frequencies_hz[frequencies_hz.length - 1]] : null;
}

/** Whether a measurement covers a frequency, allowing for rounding at its ends. */
function covers(fr: FrequencyResponseData, frequencyHz: number): boolean {
  const range = coverage(fr);
  return range !== null && frequencyHz >= range[0] * (1 - 1e-9) && frequencyHz <= range[1] * (1 + 1e-9);
}

/**
 * Why nothing about the sum of mains and sub can be measured at a frequency, or
 * null when both measurements cover it. Beyond its own range a measurement says
 * nothing about level or phase.
 */
function notCoveredReason(mains: FrequencyResponseData, sub: FrequencyResponseData, frequencyHz: number): string | null {
  if (covers(mains, frequencyHz) && covers(sub, frequencyHz)) return null;
  const described = (fr: FrequencyResponseData): string => {
    const range = coverage(fr);
    return range ? `covers ${range[0].toFixed(0)}-${range[1].toFixed(0)} Hz` : 'holds no data';
  };
  return `Not measurable at the ${frequencyHz.toFixed(0)} Hz crossover: the sub measurement ${described(sub)} and the mains ` +
    `measurement ${described(mains)}. Phase alignment, polarity, delay and summation need both measured there; ` +
    'measure both over the whole crossover region.';
}

/** Highest frequency searched for the sub/mains intersection (the bass-management region). */
const CROSSOVER_SEARCH_MAX_HZ = 500;
/** Sub and mains within this many dB of each other both contribute to the sum: the overlap band. */
const OVERLAP_LEVEL_DIFFERENCE_DB = 12;
/** Fewest points in the overlap band for a phase-slope fit. */
const MIN_SLOPE_POINTS = 5;
/** Largest RMS phase residual (degrees) of the slope fit for the slope to choose the cycle. */
const MAX_SLOPE_RESIDUAL_DEG = 30;

/** Sub minus mains level in dB at a frequency. */
function levelDifferenceDb(mains: FrequencyResponseData, sub: FrequencyResponseData, frequencyHz: number): number {
  return interpolateSPL(sub, frequencyHz) - interpolateSPL(mains, frequencyHz);
}

/** Mean of `values[i]` over the points whose frequency lies in [lowHz, highHz]. */
function meanOver(frequencies: number[], values: number[], lowHz: number, highHz: number): number | null {
  // Tolerance so band edges that fall on grid points are included on both sides
  const low = lowHz * (1 - 1e-9);
  const high = highHz * (1 + 1e-9);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < frequencies.length; i++) {
    if (frequencies[i] >= low && frequencies[i] <= high) {
      sum += values[i];
      count++;
    }
  }
  return count > 0 ? sum / count : null;
}

/**
 * Frequency where the sub and mains responses intersect: the level difference
 * (sub minus mains, smoothed to 1/6 octave) crosses from positive to negative.
 * When it crosses more than once (a null or peak near the crossover), the
 * crossing with sub clearly above mains below it and mains clearly above sub
 * above it (over half an octave each side) wins. Null when they never cross.
 */
export function findResponseIntersection(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData
): number | null {
  if (mains.frequencies_hz.length < 2 || sub.frequencies_hz.length < 2) return null;
  const lowHz = Math.max(mains.frequencies_hz[0], sub.frequencies_hz[0], 1e-6);
  const highHz = Math.min(
    mains.frequencies_hz[mains.frequencies_hz.length - 1],
    sub.frequencies_hz[sub.frequencies_hz.length - 1],
    CROSSOVER_SEARCH_MAX_HZ
  );
  const grid = sub.frequencies_hz.filter(f => f >= lowHz && f <= highHz);
  if (grid.length < 2) return null;

  const raw = grid.map(f => levelDifferenceDb(mains, sub, f));
  const sixthOctave = Math.pow(2, 1 / 12);
  const smoothed = grid.map(f => meanOver(grid, raw, f / sixthOctave, f * sixthOctave) ?? 0);

  const halfOctave = Math.SQRT2;
  let best: { frequencyHz: number; score: number } | null = null;
  for (let i = 0; i < grid.length - 1; i++) {
    if (!(smoothed[i] > 0 && smoothed[i + 1] <= 0)) continue;
    const ratio = smoothed[i] / (smoothed[i] - smoothed[i + 1]);
    const frequencyHz = Math.pow(10, Math.log10(grid[i]) + ratio * (Math.log10(grid[i + 1]) - Math.log10(grid[i])));
    const below = meanOver(grid, smoothed, frequencyHz / halfOctave, frequencyHz) ?? 0;
    const above = meanOver(grid, smoothed, frequencyHz, frequencyHz * halfOctave) ?? 0;
    const score = below - above;
    if (best === null || score > best.score) best = { frequencyHz, score };
  }
  return best?.frequencyHz ?? null;
}

/**
 * Estimate crossover frequency from mains and sub measurements: where their
 * responses intersect, or, when they do not, the geometric mean of their
 * -6 dB roll-off points.
 */
export function estimateCrossoverFrequency(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData
): number {
  return estimateCrossover(mains, sub).frequencyHz;
}

function estimateCrossover(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData
): { frequencyHz: number; source: 'intersection' | 'rolloff' } {
  const intersection = findResponseIntersection(mains, sub);
  if (intersection !== null) return { frequencyHz: intersection, source: 'intersection' };
  const subHighRolloff = findRolloffFrequency(sub, -6, 'ascending');
  const mainsLowRolloff = findRolloffFrequency(mains, -6, 'descending');
  return { frequencyHz: Math.sqrt(Math.max(subHighRolloff, 1e-6) * Math.max(mainsLowRolloff, 1e-6)), source: 'rolloff' };
}

/**
 * The -3 dB point of one side of the crossover, relative to that side's own
 * passband level (the median level from one to three octaves into its passband),
 * searched outward from the crossover. A null in the passband does not move it.
 * Null when the measurement does not reach the crossover.
 */
function passbandRolloff(fr: FrequencyResponseData, crossoverHz: number, side: 'sub' | 'mains'): number | null {
  const { frequencies_hz, spl_db } = fr;
  if (!covers(fr, crossoverHz)) return null;
  const [bandLow, bandHigh] = side === 'sub' ? [crossoverHz / 8, crossoverHz / 2] : [crossoverHz * 2, crossoverHz * 8];
  let passband = spl_db.filter((_, i) => frequencies_hz[i] >= bandLow && frequencies_hz[i] <= bandHigh);
  if (passband.length === 0) {
    passband = spl_db.filter((_, i) => (side === 'sub' ? frequencies_hz[i] < crossoverHz : frequencies_hz[i] > crossoverHz));
  }
  if (passband.length === 0) return crossoverHz;
  const sorted = [...passband].sort((a, b) => a - b);
  const target = sorted[Math.floor(sorted.length / 2)] - 3;

  // Walk from the crossover into the passband until the level reaches the target
  const step = side === 'sub' ? Math.pow(2, -1 / 48) : Math.pow(2, 1 / 48);
  const limit = side === 'sub' ? frequencies_hz[0] : frequencies_hz[frequencies_hz.length - 1];
  let previousHz = crossoverHz;
  let previousDb = interpolateSPL(fr, crossoverHz);
  if (previousDb >= target) return crossoverHz;
  for (let f = crossoverHz * step; side === 'sub' ? f >= limit : f <= limit; f *= step) {
    const level = interpolateSPL(fr, f);
    if (level >= target) {
      const ratio = (target - previousDb) / (level - previousDb);
      return previousHz + ratio * (f - previousHz);
    }
    previousHz = f;
    previousDb = level;
  }
  return limit;
}

/**
 * The band around the crossover where sub and mains are within 12 dB of each
 * other, walked outward from the crossover on a 1/48-octave grid. Null when
 * the crossover is not in the range both cover.
 */
function findOverlapBand(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData,
  crossoverHz: number
): [number, number] | null {
  if (!covers(mains, crossoverHz) || !covers(sub, crossoverHz)) return null;
  const lowLimit = Math.max(mains.frequencies_hz[0], sub.frequencies_hz[0]);
  const highLimit = Math.min(
    mains.frequencies_hz[mains.frequencies_hz.length - 1],
    sub.frequencies_hz[sub.frequencies_hz.length - 1]
  );
  const step = Math.pow(2, 1 / 48);
  const within = (f: number): boolean => Math.abs(levelDifferenceDb(mains, sub, f)) <= OVERLAP_LEVEL_DIFFERENCE_DB;
  let low = crossoverHz;
  while (low / step >= lowLimit && within(low / step)) low /= step;
  let high = crossoverHz;
  while (high * step <= highLimit && within(high * step)) high *= step;
  return [low, high];
}

/**
 * Analyze crossover region
 */
export function analyzeCrossover(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData,
  crossoverHz?: number
): CrossoverAnalysis {
  const estimate = crossoverHz ? null : estimateCrossover(mains, sub);
  const detectedCrossover = crossoverHz || estimate!.frequencyHz;
  const crossoverSource = estimate?.source ?? 'specified';

  const subHighRolloff = passbandRolloff(sub, detectedCrossover, 'sub');
  const mainsLowRolloff = passbandRolloff(mains, detectedCrossover, 'mains');
  const overlapRange = findOverlapBand(mains, sub, detectedCrossover);

  const noPhase = notCoveredReason(mains, sub, detectedCrossover) ?? missingPhaseReason(mains, sub);
  if (noPhase !== null) {
    return {
      detected_crossover_hz: detectedCrossover,
      crossover_source: crossoverSource,
      mains_rolloff_hz: mainsLowRolloff,
      sub_rolloff_hz: subHighRolloff,
      overlap_range_hz: overlapRange,
      phase_at_crossover_mains_deg: null,
      phase_at_crossover_sub_deg: null,
      phase_difference_deg: null,
      phase_alignment_quality: 'cannot_assess',
      phase_unavailable_reason: noPhase
    };
  }

  // Get phase at crossover
  const phaseMainsAtCrossover = interpolatePhase(mains, detectedCrossover);
  const phaseSubAtCrossover = interpolatePhase(sub, detectedCrossover);
  const phaseDifference = calculatePhaseDifference(phaseSubAtCrossover, phaseMainsAtCrossover);

  // Assess phase alignment quality
  let phaseQuality: 'excellent' | 'good' | 'fair' | 'poor';
  const absPhaseDiff = Math.abs(phaseDifference);

  if (absPhaseDiff <= 30) {
    phaseQuality = 'excellent';
  } else if (absPhaseDiff <= 60) {
    phaseQuality = 'good';
  } else if (absPhaseDiff <= 90) {
    phaseQuality = 'fair';
  } else {
    phaseQuality = 'poor';
  }

  return {
    detected_crossover_hz: detectedCrossover,
    crossover_source: crossoverSource,
    mains_rolloff_hz: mainsLowRolloff,
    sub_rolloff_hz: subHighRolloff,
    overlap_range_hz: overlapRange,
    phase_at_crossover_mains_deg: phaseMainsAtCrossover,
    phase_at_crossover_sub_deg: phaseSubAtCrossover,
    phase_difference_deg: phaseDifference,
    phase_alignment_quality: phaseQuality
  };
}

/**
 * Fit a straight line to the unwrapped sub-minus-mains phase across a band,
 * weighted towards equal levels. The slope is the relative group delay; it is
 * returned as the sub delay change (ms) that would cancel it. Null when the
 * band holds too few points.
 */
function fitPhaseSlope(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData,
  band: [number, number],
  invertPolarity: boolean
): { adjustmentMs: number; residualDeg: number; points: number } | null {
  const grid = sub.frequencies_hz.filter(f => f >= band[0] && f <= band[1]);
  if (grid.length < MIN_SLOPE_POINTS) return null;

  const unwrapped: number[] = [];
  for (const f of grid) {
    const wrapped = normalizePhase(interpolatePhase(sub, f) + (invertPolarity ? 180 : 0) - interpolatePhase(mains, f));
    if (unwrapped.length === 0) {
      unwrapped.push(wrapped);
    } else {
      const previous = unwrapped[unwrapped.length - 1];
      unwrapped.push(previous + normalizePhase(wrapped - previous));
    }
  }
  const weights = grid.map(f => {
    const differenceDb = Math.abs(levelDifferenceDb(mains, sub, f));
    return dbToLinear(-differenceDb);
  });

  let sw = 0, sx = 0, sy = 0;
  for (let i = 0; i < grid.length; i++) {
    sw += weights[i];
    sx += weights[i] * grid[i];
    sy += weights[i] * unwrapped[i];
  }
  const meanX = sx / sw;
  const meanY = sy / sw;
  let sxx = 0, sxy = 0;
  for (let i = 0; i < grid.length; i++) {
    sxx += weights[i] * (grid[i] - meanX) * (grid[i] - meanX);
    sxy += weights[i] * (grid[i] - meanX) * (unwrapped[i] - meanY);
  }
  if (sxx <= 0) return null;
  const slopeDegPerHz = sxy / sxx;
  let residualSq = 0;
  for (let i = 0; i < grid.length; i++) {
    const fitted = meanY + slopeDegPerHz * (grid[i] - meanX);
    residualSq += weights[i] * (unwrapped[i] - fitted) * (unwrapped[i] - fitted);
  }
  // A sub delay change of d seconds adds -360·f·d degrees, so cancelling slope s needs d = s / 360
  return {
    adjustmentMs: (slopeDegPerHz / 360) * 1000,
    residualDeg: Math.sqrt(residualSq / sw),
    points: grid.length
  };
}

const roundMs = (ms: number): number => Math.round(ms * 10) / 10;

/**
 * Calculate optimal delay for sub/mains alignment.
 *
 * Phase at the crossover is matched by a family of settings: delays one period
 * apart, and, with the sub polarity flipped, the same family shifted by half a
 * period. The phase slope (relative group delay) across the overlap band picks
 * one. When the slope cannot be fitted, does not fit a straight line, or falls
 * between two settings, the result is 'ambiguous' and lists the alternatives
 * instead of presenting one of them as the answer. Outside the range both
 * measurements cover it is 'cannot_assess'.
 */
export function calculateOptimalDelay(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData,
  crossoverHz: number,
  currentDelayMs: number = 0,
  overlapRangeHz?: [number, number]
): TimingRecommendation | AmbiguousTiming | CannotAssess {
  const notCovered = notCoveredReason(mains, sub, crossoverHz);
  if (notCovered !== null) return { status: 'cannot_assess', reason: notCovered };
  const band = overlapRangeHz ?? findOverlapBand(mains, sub, crossoverHz)!;
  const periodMs = 1000 / crossoverHz;
  const phaseDiff = calculatePhaseDifference(interpolatePhase(sub, crossoverHz), interpolatePhase(mains, crossoverHz));
  // A sub delay change of d ms shifts sub phase by -360·f·d/1000 degrees
  const baseMs = (phaseDiff / 360) * periodMs;

  const slope = fitPhaseSlope(mains, sub, band, false);
  const centreMs = slope?.adjustmentMs ?? baseMs;

  // Phase-matching settings within one period either side of the slope estimate
  const alternatives: DelayAlternative[] = [];
  for (const invert of [false, true]) {
    const offsetMs = baseMs + (invert ? periodMs / 2 : 0);
    const kLow = Math.ceil((centreMs - periodMs - offsetMs) / periodMs);
    const kHigh = Math.floor((centreMs + periodMs - offsetMs) / periodMs);
    for (let k = kLow; k <= kHigh; k++) {
      const adjustment = offsetMs + k * periodMs;
      alternatives.push({
        adjustment_needed_ms: roundMs(adjustment),
        optimal_delay_ms: roundMs(currentDelayMs + adjustment),
        invert_polarity: invert
      });
    }
  }
  alternatives.sort((a, b) => Math.abs(a.adjustment_needed_ms - centreMs) - Math.abs(b.adjustment_needed_ms - centreMs));

  const nearest = alternatives[0];
  const distanceMs = Math.abs(nearest.adjustment_needed_ms - centreMs);
  // Neighbouring settings are half a period apart; the slope must sit within a quarter of that
  const resolvable = periodMs / 8;

  let reason: string | null = null;
  if (slope === null) {
    reason = `Too few points in the overlap band (${band[0].toFixed(0)}-${band[1].toFixed(0)} Hz) to fit the phase slope`;
  } else if (slope.residualDeg > MAX_SLOPE_RESIDUAL_DEG) {
    reason = `The sub-minus-mains phase is not a straight line across the overlap band (${slope.residualDeg.toFixed(0)}° RMS from the fit), so the group delay does not identify the cycle`;
  } else if (distanceMs > resolvable) {
    reason = `The phase slope indicates ${slope.adjustmentMs.toFixed(1)} ms, between settings that align phase at ${crossoverHz.toFixed(0)} Hz`;
  }

  if (reason !== null) {
    return {
      status: 'ambiguous',
      current_delay_ms: currentDelayMs,
      group_delay_difference_ms: slope ? roundMs(slope.adjustmentMs) : null,
      alternatives: alternatives.slice(0, 4),
      reason: `${reason}. Settings ${(periodMs / 2).toFixed(1)} ms apart (a half cycle at ${crossoverHz.toFixed(0)} Hz, with a polarity flip) all align phase at the crossover; verify with a combined measurement before choosing one.`,
      confidence: 'low'
    };
  }

  const confidence: ConfidenceLevel =
    distanceMs <= resolvable / 2 && slope!.residualDeg <= MAX_SLOPE_RESIDUAL_DEG / 2 ? 'high' : 'medium';
  return {
    status: 'assessed',
    current_delay_ms: currentDelayMs,
    optimal_delay_ms: nearest.optimal_delay_ms,
    adjustment_needed_ms: nearest.adjustment_needed_ms,
    invert_polarity: nearest.invert_polarity,
    group_delay_difference_ms: roundMs(slope!.adjustmentMs),
    alignment_method_used: 'phase_slope',
    confidence
  };
}

/** Level in dB of mains plus sub at one frequency, with a sub delay change and optional polarity flip. */
function summedLevelDb(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData,
  frequencyHz: number,
  delayMs: number,
  invertPolarity: boolean
): number {
  const mainsMag = dbToLinear(interpolateSPL(mains, frequencyHz));
  const subMag = dbToLinear(interpolateSPL(sub, frequencyHz));
  const mainsPhase = interpolatePhase(mains, frequencyHz) * Math.PI / 180;
  const subPhase = interpolatePhase(sub, frequencyHz) * Math.PI / 180
    - 2 * Math.PI * frequencyHz * (delayMs / 1000)
    + (invertPolarity ? Math.PI : 0);
  const re = mainsMag * Math.cos(mainsPhase) + subMag * Math.cos(subPhase);
  const im = mainsMag * Math.sin(mainsPhase) + subMag * Math.sin(subPhase);
  return linearToDb(summedMagnitude(re, im, mainsMag, subMag));
}

/**
 * Analyze polarity recommendation
 *
 * Determines if flipping sub polarity from its current measured state
 * would improve summation at crossover, after an optional sub delay change.
 * Note: The measured `sub` phase already reflects `currentPolarity`.
 */
export function analyzePolarity(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData,
  crossoverHz: number,
  currentPolarity: 'normal' | 'inverted' = 'normal',
  delayAdjustmentMs: number = 0
): PolarityRecommendation | CannotAssess {
  const notCovered = notCoveredReason(mains, sub, crossoverHz);
  if (notCovered !== null) return { status: 'cannot_assess', reason: notCovered };
  const currentDb = summedLevelDb(mains, sub, crossoverHz, delayAdjustmentMs, false);
  const invertedDb = summedLevelDb(mains, sub, crossoverHz, delayAdjustmentMs, true);
  const improvement = invertedDb - currentDb;
  const shouldInvert = improvement > 1; // Only recommend if improvement > 1 dB
  return polarityRecommendation(currentPolarity, shouldInvert, improvement);
}

function polarityRecommendation(
  currentPolarity: 'normal' | 'inverted',
  invert: boolean,
  improvementDb: number
): PolarityRecommendation {
  return {
    status: 'assessed',
    current_polarity: currentPolarity,
    recommended_polarity: invert
      ? (currentPolarity === 'normal' ? 'inverted' : 'normal')
      : currentPolarity,
    invert_recommended: invert,
    expected_improvement_db: Math.round(Math.max(0, improvementDb) * 10) / 10,
    confidence: Math.abs(improvementDb) > 3 ? 'high' : 'medium'
  };
}

/**
 * Polarity that goes with a resolved delay: the flip is part of the chosen
 * setting, and its benefit is the summation gain at the crossover with that delay.
 */
function polarityForTiming(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData,
  crossoverHz: number,
  currentPolarity: 'normal' | 'inverted',
  timing: TimingRecommendation
): PolarityRecommendation {
  const withFlip = summedLevelDb(mains, sub, crossoverHz, timing.adjustment_needed_ms, true);
  const withoutFlip = summedLevelDb(mains, sub, crossoverHz, timing.adjustment_needed_ms, false);
  const improvement = withFlip - withoutFlip;
  return polarityRecommendation(currentPolarity, timing.invert_polarity, improvement);
}

/**
 * Predict combined response with given delay and polarity, over the bass region
 * of the range both measurements cover (empty when they share none).
 */
export function predictCombinedResponse(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData,
  delayMs: number = 0,
  invertPolarity: boolean = false
): FrequencyResponseData {
  const frequencies_hz: number[] = [];
  const spl_db: number[] = [];
  const phase_degrees: number[] = [];
  
  // Use mains frequencies as reference, but limit to bass/crossover region
  const relevantFreqs = mains.frequencies_hz.filter(f => f >= 20 && f <= 500 && covers(sub, f));
  
  for (const freq of relevantFreqs) {
    const mainsMag = dbToLinear(interpolateSPL(mains, freq));
    const subMag = dbToLinear(interpolateSPL(sub, freq));
    const mainsPhase = interpolatePhase(mains, freq) * Math.PI / 180;
    let subPhase = interpolatePhase(sub, freq) * Math.PI / 180;
    
    // Apply delay as phase shift: positive delay = phase lag = negative phase shift
    // phase_shift = -2 * PI * freq * delay
    const delayPhaseShift = -2 * Math.PI * freq * (delayMs / 1000);
    subPhase += delayPhaseShift;
    
    // Apply polarity inversion if requested
    if (invertPolarity) {
      subPhase += Math.PI;
    }
    
    // Sum in complex domain
    const realPart = mainsMag * Math.cos(mainsPhase) + subMag * Math.cos(subPhase);
    const imagPart = mainsMag * Math.sin(mainsPhase) + subMag * Math.sin(subPhase);
    const combinedMag = summedMagnitude(realPart, imagPart, mainsMag, subMag);
    const combinedPhase = Math.atan2(imagPart, realPart) * 180 / Math.PI;
    
    frequencies_hz.push(freq);
    spl_db.push(linearToDb(combinedMag));
    phase_degrees.push(combinedPhase);
  }
  
  return { frequencies_hz, spl_db, phase_degrees };
}

/**
 * Calculate dip at crossover from combined response. Null when the combined
 * response does not reach the crossover, or has no points either side of it.
 */
function calculateDipAtCrossover(
  combined: FrequencyResponseData,
  crossoverHz: number
): number | null {
  if (!covers(combined, crossoverHz)) return null;
  const splAtCrossover = interpolateSPL(combined, crossoverHz);
  
  // Find average level around crossover (but not at crossover)
  let sum = 0;
  let count = 0;
  const lowRange = crossoverHz * 0.5;
  const highRange = crossoverHz * 2;
  
  for (let i = 0; i < combined.frequencies_hz.length; i++) {
    const freq = combined.frequencies_hz[i];
    // Exclude the crossover region itself
    if ((freq >= lowRange && freq <= crossoverHz * 0.8) ||
        (freq >= crossoverHz * 1.2 && freq <= highRange)) {
      sum += combined.spl_db[i];
      count++;
    }
  }
  if (count === 0) return null;
  
  // Dip is how much lower the crossover is than surrounding levels
  return sum / count - splAtCrossover;
}

/**
 * Main function: Analyze subwoofer integration
 */
export function analyzeSubIntegration(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData,
  options: {
    crossover_hz?: number;
    current_sub_delay_ms?: number;
    current_sub_polarity?: 'normal' | 'inverted';
  } = {}
): SubIntegrationAnalysis {
  const warnings: string[] = [];
  let overallConfidence: ConfidenceLevel = 'high';

  // Validate inputs
  if (mains.frequencies_hz.length === 0) {
    warnings.push('No frequency data in mains measurement');
    overallConfidence = 'low';
  }
  if (sub.frequencies_hz.length === 0) {
    warnings.push('No frequency data in sub measurement');
    overallConfidence = 'low';
  }

  const currentDelayMs = options.current_sub_delay_ms || 0;
  const currentPolarity = options.current_sub_polarity || 'normal';

  // Analyze crossover
  const crossoverAnalysis = analyzeCrossover(mains, sub, options.crossover_hz);
  const crossoverHz = crossoverAnalysis.detected_crossover_hz;
  if (crossoverAnalysis.crossover_source === 'rolloff') {
    warnings.push(
      `The sub and mains responses do not cross below ${CROSSOVER_SEARCH_MAX_HZ} Hz; the crossover (${crossoverHz.toFixed(0)} Hz) ` +
      'is estimated from their roll-off points. Check the sub and mains levels.'
    );
    overallConfidence = 'low';
  }

  // Phase, polarity, delay and summation all need both measured, with phase, at the crossover
  const timingReference = timingComparability(mains, sub);
  const cannotAssess = (reason: string): SubIntegrationAnalysis => {
    const part: CannotAssess = { status: 'cannot_assess', reason };
    return {
      crossover_analysis: crossoverAnalysis,
      timing_reference: timingReference,
      timing_recommendations: part,
      polarity_recommendation: part,
      summation_prediction: part,
      confidence: 'low',
      warnings: [...warnings, reason]
    };
  };
  const noPhase = notCoveredReason(mains, sub, crossoverHz) ?? missingPhaseReason(mains, sub);
  if (noPhase !== null) return cannotAssess(noPhase);

  // Delay and polarity are one decision: the phase slope across the overlap band picks the setting
  const timingRecommendation = calculateOptimalDelay(
    mains,
    sub,
    crossoverHz,
    currentDelayMs,
    crossoverAnalysis.overlap_range_hz ?? undefined
  );

  if (timingRecommendation.status === 'cannot_assess') return cannotAssess(timingRecommendation.reason);

  const currentCombined = predictCombinedResponse(mains, sub, 0, false);
  const currentDip = calculateDipAtCrossover(currentCombined, crossoverHz);
  const noDip: CannotAssess = {
    status: 'cannot_assess',
    reason: `The sub and mains measurements share too few points around the ${crossoverHz.toFixed(0)} Hz crossover to compare its level with ` +
      'the levels either side.'
  };

  if (timingRecommendation.status === 'ambiguous') {
    warnings.push(`Sub delay is ambiguous: ${timingRecommendation.reason}`);
    return {
      crossover_analysis: crossoverAnalysis,
      timing_reference: timingReference,
      timing_recommendations: timingRecommendation,
      polarity_recommendation: {
        status: 'cannot_assess',
        reason: 'Polarity depends on which of the delay alternatives is right (see timing_recommendations.alternatives); ' +
          'each alternative states whether it flips the sub polarity.'
      },
      summation_prediction: currentDip === null ? noDip : {
        status: 'assessed',
        current_dip_at_crossover_db: Math.round(currentDip * 10) / 10,
        predicted_dip_after_optimization_db: null,
        improvement_db: null
      },
      confidence: 'low',
      warnings
    };
  }

  const polarityRecommendation = polarityForTiming(mains, sub, crossoverHz, currentPolarity, timingRecommendation);

  const optimizedCombined = predictCombinedResponse(
    mains,
    sub,
    timingRecommendation.adjustment_needed_ms,
    polarityRecommendation.invert_recommended
  );
  const optimizedDip = calculateDipAtCrossover(optimizedCombined, crossoverHz);

  const summationPrediction: SummationPrediction | CannotAssess = currentDip === null || optimizedDip === null ? noDip : {
    status: 'assessed',
    current_dip_at_crossover_db: Math.round(currentDip * 10) / 10,
    predicted_dip_after_optimization_db: Math.round(optimizedDip * 10) / 10,
    improvement_db: Math.round((currentDip - optimizedDip) * 10) / 10
  };

  // Add warnings based on analysis
  if (crossoverAnalysis.phase_alignment_quality === 'poor') {
    warnings.push('Phase alignment at crossover is poor - consider adjusting sub position');
  }

  if (Math.abs(timingRecommendation.adjustment_needed_ms) > 10) {
    warnings.push(`Large delay adjustment needed (${timingRecommendation.adjustment_needed_ms} ms) - verify measurements`);
  }

  if (currentDip !== null && currentDip > 6) {
    warnings.push(`Significant dip at crossover (${currentDip.toFixed(1)} dB) - integration needs attention`);
  }

  // Combine confidence from sub-analyses
  if (timingRecommendation.confidence === 'low' || polarityRecommendation.confidence === 'low') {
    overallConfidence = 'low';
  } else if (timingRecommendation.confidence === 'medium' || polarityRecommendation.confidence === 'medium') {
    if (overallConfidence === 'high') {
      overallConfidence = 'medium';
    }
  }

  return {
    crossover_analysis: crossoverAnalysis,
    timing_reference: timingReference,
    timing_recommendations: timingRecommendation,
    polarity_recommendation: polarityRecommendation,
    summation_prediction: summationPrediction,
    confidence: overallConfidence,
    warnings
  };
}

/**
 * Estimate optimal delay from impulse response peaks
 */
export function estimateDelayFromIR(
  mainsIR: ImpulseResponseData,
  subIR: ImpulseResponseData
): { delay_ms: number; confidence: ConfidenceLevel } {
  // Find peak indices
  const mainsPeakIndex = mainsIR.peak_index;
  const subPeakIndex = subIR.peak_index;
  
  // Calculate time difference
  const mainsPeakTimeMs = (mainsPeakIndex / mainsIR.sample_rate_hz) * 1000;
  const subPeakTimeMs = (subPeakIndex / subIR.sample_rate_hz) * 1000;
  
  const delayMs = subPeakTimeMs - mainsPeakTimeMs;
  
  // Confidence based on how clear the peaks are
  const confidence: ConfidenceLevel = 'medium'; // IR peak method is less precise than phase
  
  return { delay_ms: Math.round(delayMs * 10) / 10, confidence };
}
