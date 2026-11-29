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
  confidence: ConfidenceLevel;
  noise_floor_db: number;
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
 * Build Schroeder Curve (per REW docs)
 *
 * "a plot of the energy (squared values) of the impulse response
 * that is backwards integrated"
 */
export function buildSchroederCurve(ir: ImpulseResponseData): SchroederCurve {
  const etc = generateETC(ir);
  return {
    time_ms: etc.time_ms,
    energy_db: etc.energy_db,
    sample_rate_hz: ir.sample_rate_hz
  };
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

  // Use the intersection as start point and -35 dB as end point (staying >= 5 dB above noise floor)
  const noiseFloor = estimateNoiseFloor(schroeder);
  const endDb = Math.max(-35, noiseFloor + 5);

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
 * Estimate noise floor from end of decay curve
 */
export function estimateNoiseFloor(schroeder: SchroederCurve): number {
  const { energy_db } = schroeder;
  
  // Use last 10% of samples to estimate noise floor
  const tailStart = Math.floor(energy_db.length * 0.9);
  const tailSamples = energy_db.slice(tailStart);
  
  if (tailSamples.length === 0) return -60;
  
  return tailSamples.reduce((a, b) => a + b, 0) / tailSamples.length;
}

/**
 * Calculate full RT60 result with all methods
 */
export function calculateRT60Full(
  ir: ImpulseResponseData,
  frequencyHz: number = 0
): RT60Result {
  const schroeder = buildSchroederCurve(ir);
  
  const t20 = calculateT20(schroeder);
  const t30 = calculateT30(schroeder);
  const topt = calculateTopt(schroeder);
  const edt = calculateEDT(schroeder);
  const noiseFloor = estimateNoiseFloor(schroeder);
  
  // Determine confidence based on available measurements
  let confidence: ConfidenceLevel = 'high';
  if (t30 === null && t20 === null) {
    confidence = 'low';
  } else if (t30 === null || noiseFloor > -35) {
    confidence = 'medium';
  }
  
  return {
    frequency_hz: frequencyHz,
    t20_seconds: t20,
    t30_seconds: t30,
    topt_seconds: topt,
    edt_seconds: edt,
    confidence,
    noise_floor_db: noiseFloor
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

/** Which ISO 3382 metric a band's decay time was taken from. */
export type DecayMethod = 't30' | 't20' | 'edt' | 'topt';

/**
 * A band's decay time, or the reason it could not be measured. There is no
 * default: an IR that is silent, a frequency outside the analysable range, or a
 * fit outside 0.01–10 s is reported as not measurable.
 */
export type DecayEstimate =
  | { status: 'measured'; t60_seconds: number; method: DecayMethod }
  | NotMeasurable;

/** Lowest band centre frequency decay analysis accepts, Hz. */
export const DECAY_MIN_FREQUENCY_HZ = 20;
/** Highest band centre frequency as a fraction of Nyquist. */
const DECAY_MAX_NYQUIST_FRACTION = 0.9;
/** Plausible decay times, seconds (exclusive). */
const PLAUSIBLE_DECAY_S: readonly [number, number] = [0.01, 10];

interface BandDecay {
  t20: number | null;
  t30: number | null;
  topt: number | null;
  edt: number | null;
  best: DecayEstimate;
}

function notMeasurable(reason: string): BandDecay {
  return { t20: null, t30: null, topt: null, edt: null, best: { status: 'not_measurable', reason } };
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

  const filteredIR: ImpulseResponseData = {
    samples: filteredSamples,
    sample_rate_hz,
    peak_index: filteredPeakIndex,
    start_time_s: 0,
    duration_s: filteredSamples.length / sample_rate_hz
  };

  const schroeder = buildSchroederCurve(filteredIR);
  const raw: Record<DecayMethod, number | null> = {
    t30: calculateT30(schroeder),
    t20: calculateT20(schroeder),
    edt: calculateEDT(schroeder),
    topt: calculateTopt(schroeder)
  };
  const plausible = (v: number | null): number | null =>
    v !== null && isFinite(v) && v > PLAUSIBLE_DECAY_S[0] && v < PLAUSIBLE_DECAY_S[1] ? v : null;

  const t30 = plausible(raw.t30);
  const t20 = plausible(raw.t20);
  const topt = plausible(raw.topt);
  const edt = plausible(raw.edt);
  const metrics = { t20, t30, topt, edt };

  // Preference order: T30, T20, EDT, Topt
  const order: DecayMethod[] = ['t30', 't20', 'edt', 'topt'];
  const method = order.find(m => metrics[m] !== null);
  if (method !== undefined) {
    return { ...metrics, best: { status: 'measured', t60_seconds: metrics[method]!, method } };
  }

  const implausible = order.map(m => raw[m]).find((v): v is number => v !== null && isFinite(v) && v > 0);
  const reason = implausible !== undefined
    ? `Decay fit at ${freqLabel} gave an implausible ${implausible.toFixed(3)} s ` +
      `(outside ${PLAUSIBLE_DECAY_S[0]}–${PLAUSIBLE_DECAY_S[1]} s); there is no room decay to measure in this band`
    : `Decay at ${freqLabel} does not fall the 10 dB needed for a fit`;
  return { ...metrics, best: { status: 'not_measurable', reason } };
}

/**
 * Estimate the decay time for a specific frequency band using bandpass filtering
 *
 * Per ISO 3382-1 and REW methodology:
 * 1. Apply bandpass filter centered at the target frequency
 * 2. Build Schroeder curve from filtered impulse response
 * 3. Take T30 (falling back to T20/EDT/Topt) from the filtered decay
 *
 * Returns 'not_measurable' with a reason when no plausible decay can be fitted.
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
