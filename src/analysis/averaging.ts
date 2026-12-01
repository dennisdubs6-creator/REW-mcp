/**
 * Measurement Averaging
 *
 * Implements REW's averaging methods per official documentation.
 * Reference: https://www.roomeqwizard.com/help/help_en-GB/html/graph_allspl.html
 */

import type { FrequencyResponseData, ImpulseResponseData, DataQuality, ConfidenceLevel, DataQualityWarning } from '../types/index.js';
import { hasPhaseData } from './sub-integration.js';

export type AveragingMethod = 'rms' | 'db' | 'vector' | 'rms_phase' | 'db_phase';

/** The magnitude average that stands in for a phase-dependent one when an input has no phase. */
const MAGNITUDE_FALLBACK: Partial<Record<AveragingMethod, AveragingMethod>> = {
  vector: 'rms',
  rms_phase: 'rms',
  db_phase: 'db'
};

export interface AveragingOptions {
  method: AveragingMethod;
  align_spl?: boolean;           // Align levels before averaging
  alignment_frequency_range?: [number, number];  // Hz range for alignment
  weighting?: number[];          // Per-measurement weights (0-1)
}

export interface MeasurementWithIR {
  frequency_response: FrequencyResponseData;
  impulse_response: ImpulseResponseData;
}

export interface AveragingResult {
  averaged_frequency_response: FrequencyResponseData;
  /** The method applied: a magnitude average when an input has no phase for the one asked for. */
  method_used: AveragingMethod;
  input_measurements: number;
  frequency_range_hz: [number, number];
  spl_alignment_applied: boolean;
  alignment_offsets_db: number[];
  data_quality: DataQuality;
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
 * Convert dB to power (for RMS averaging)
 */
function dbToPower(db: number): number {
  return Math.pow(10, db / 10);
}

/**
 * Convert power to dB
 */
function powerToDb(power: number): number {
  return 10 * Math.log10(Math.max(power, 1e-10));
}

/**
 * Normalize angle in degrees to (-180, 180]
 */
function normalizePhaseDeg(phase: number): number {
  let normalized = ((phase + 180) % 360 + 360) % 360 - 180;
  if (normalized === -180 && phase > 0) normalized = 180;
  return normalized;
}

/**
 * Normalize per-measurement weights safely (never divides by zero)
 */
function normalizeWeights(count: number, weights?: number[]): number[] {
  if (!weights || weights.length !== count) {
    return Array(count).fill(1);
  }
  const sum = weights.reduce((a, b) => a + (isFinite(b) && b > 0 ? b : 0), 0);
  if (sum <= 0) {
    return Array(count).fill(1);
  }
  return weights.map(w => ((isFinite(w) && w > 0 ? w : 0) / sum) * count);
}

/**
 * Calculate average level in a frequency range (falls back to overall mean if range has no points)
 */
function calculateAverageLevel(
  fr: FrequencyResponseData,
  frequencyRange: [number, number]
): number {
  let sum = 0;
  let count = 0;

  for (let i = 0; i < fr.frequencies_hz.length; i++) {
    const freq = fr.frequencies_hz[i];
    if (freq >= frequencyRange[0] && freq <= frequencyRange[1]) {
      sum += fr.spl_db[i];
      count++;
    }
  }

  if (count > 0) {
    return sum / count;
  }

  // Fallback to overall average if measurement does not cover the requested alignment band
  if (fr.spl_db.length > 0) {
    return fr.spl_db.reduce((a, b) => a + b, 0) / fr.spl_db.length;
  }

  return 0;
}

/** How far (relative) a grid frequency may lie past a response's end and still be read from its last sample. */
const GRID_TOLERANCE = 1e-6;

/**
 * Find common frequency grid across measurements
 */
export function findCommonFrequencyGrid(
  measurements: FrequencyResponseData[]
): number[] {
  if (measurements.length === 0) return [];
  if (measurements.length === 1) return [...measurements[0].frequencies_hz];

  // Find the minimum and maximum common frequency range
  const minFreqs = measurements.map(m => m.frequencies_hz[0]).filter(f => f !== undefined);
  const maxFreqs = measurements.map(m => m.frequencies_hz[m.frequencies_hz.length - 1]).filter(f => f !== undefined);

  if (minFreqs.length === 0 || maxFreqs.length === 0) return [];

  const minFreq = Math.max(...minFreqs);
  const maxFreq = Math.min(...maxFreqs);

  // If ranges don't overlap, return empty
  if (minFreq > maxFreq) return [];

  // Use the first measurement's frequencies strictly within the common range (with tiny float epsilon)
  return measurements[0].frequencies_hz.filter(f => f >= minFreq * (1 - GRID_TOLERANCE) && f <= maxFreq * (1 + GRID_TOLERANCE));
}

/**
 * SPL and phase at a frequency: the sample there when there is one, otherwise
 * interpolated between its two neighbours (found by binary search, so the
 * frequencies must be ascending). Null outside the measured range, which
 * reaches as far past its ends as `findCommonFrequencyGrid` does. The phase is
 * null where the response has none: a missing phase is not 0 degrees.
 */
export function interpolateSPL(
  fr: FrequencyResponseData,
  targetFreq: number
): { spl: number; phase: number | null } | null {
  const { frequencies_hz, spl_db, phase_degrees } = fr;
  const n = frequencies_hz.length;

  if (n === 0 || targetFreq <= 0) return null;

  const phaseAt = (i: number): number | null => (Number.isFinite(phase_degrees[i]) ? phase_degrees[i] : null);
  const sampleAt = (i: number): { spl: number; phase: number | null } => ({ spl: spl_db[i], phase: phaseAt(i) });

  const first = frequencies_hz[0];
  const last = frequencies_hz[n - 1];
  if (targetFreq <= first) return targetFreq >= first * (1 - GRID_TOLERANCE) ? sampleAt(0) : null;
  if (targetFreq >= last) return targetFreq <= last * (1 + GRID_TOLERANCE) ? sampleAt(n - 1) : null;

  // Invariant: frequencies[lowIdx] <= target < frequencies[highIdx]
  let lowIdx = 0;
  let highIdx = n - 1;
  while (highIdx - lowIdx > 1) {
    const mid = (lowIdx + highIdx) >> 1;
    if (frequencies_hz[mid] <= targetFreq) lowIdx = mid;
    else highIdx = mid;
  }

  const fLow = frequencies_hz[lowIdx];
  const fHigh = frequencies_hz[highIdx];
  if (fLow === targetFreq) return sampleAt(lowIdx);

  // Logarithmic interpolation for positive frequencies
  let ratio: number;
  if (fLow > 0 && fHigh > 0) {
    const logLow = Math.log10(fLow);
    const logHigh = Math.log10(fHigh);
    const logTarget = Math.log10(targetFreq);
    ratio = (logTarget - logLow) / (logHigh - logLow);
  } else {
    ratio = (targetFreq - fLow) / (fHigh - fLow);
  }

  // Linear interpolation for SPL, unwrapped shortest-arc interpolation for phase
  const spl = spl_db[lowIdx] + ratio * (spl_db[highIdx] - spl_db[lowIdx]);
  const phaseLow = phaseAt(lowIdx);
  const phaseHigh = phaseAt(highIdx);
  const phase = phaseLow === null || phaseHigh === null
    ? null
    : normalizePhaseDeg(phaseLow + ratio * normalizePhaseDeg(phaseHigh - phaseLow));

  return { spl, phase };
}

/**
 * Align SPL before averaging (per REW docs)
 *
 * "remove overall level differences due to different source distances"
 */
export function alignSPL(
  measurements: FrequencyResponseData[],
  frequencyRange: [number, number] = [200, 2000]
): { aligned: FrequencyResponseData[]; offsets_db: number[] } {
  if (measurements.length === 0) {
    return { aligned: [], offsets_db: [] };
  }

  // Calculate average level for each measurement
  const levels = measurements.map(m => calculateAverageLevel(m, frequencyRange));

  // Calculate target level (average of all)
  const targetLevel = levels.reduce((a, b) => a + b, 0) / levels.length;

  // Calculate offsets and apply
  const offsets_db = levels.map(l => targetLevel - l);
  const aligned = measurements.map((m, idx) => ({
    frequencies_hz: [...m.frequencies_hz],
    spl_db: m.spl_db.map(spl => spl + offsets_db[idx]),
    phase_degrees: [...m.phase_degrees]
  }));

  return { aligned, offsets_db };
}

/**
 * RMS Average (per REW docs)
 *
 * "converts dB values to linear magnitudes, squares them, sums and
 * divides by the number of measurements, then takes the square root
 * and converts back to dB"
 * 
 * Phase is not taken into account - measurements are treated as incoherent.
 * The result's phase is the inputs' circular mean, or empty when one has none.
 */
export function rmsAverage(
  measurements: FrequencyResponseData[],
  weights?: number[]
): FrequencyResponseData {
  if (measurements.length === 0) {
    return { frequencies_hz: [], spl_db: [], phase_degrees: [] };
  }

  if (measurements.length === 1) {
    return {
      frequencies_hz: [...measurements[0].frequencies_hz],
      spl_db: [...measurements[0].spl_db],
      phase_degrees: [...measurements[0].phase_degrees]
    };
  }

  const commonFreqs = findCommonFrequencyGrid(measurements);
  const outFreqs: number[] = [];
  const avgSpl: number[] = [];
  const avgPhase: number[] = [];
  let phaseKnown = true;

  const normalizedWeights = normalizeWeights(measurements.length, weights);

  for (const freq of commonFreqs) {
    let powerSum = 0;
    let sinSum = 0;
    let cosSum = 0;
    let validCount = 0;

    for (let i = 0; i < measurements.length; i++) {
      const interpolated = interpolateSPL(measurements[i], freq);
      if (interpolated) {
        const weight = normalizedWeights[i];
        powerSum += weight * dbToPower(interpolated.spl);
        if (interpolated.phase === null) {
          phaseKnown = false;
        } else {
          const phaseRad = (interpolated.phase * Math.PI) / 180;
          sinSum += weight * Math.sin(phaseRad);
          cosSum += weight * Math.cos(phaseRad);
        }
        validCount += weight;
      }
    }

    if (validCount > 0) {
      outFreqs.push(freq);
      avgSpl.push(powerToDb(powerSum / validCount));
      avgPhase.push((Math.atan2(sinSum, cosSum) * 180) / Math.PI);
    }
  }

  return {
    frequencies_hz: outFreqs,
    spl_db: avgSpl,
    phase_degrees: phaseKnown ? avgPhase : []
  };
}

/**
 * dB Average
 *
 * Simple arithmetic average of dB values with circular phase mean (empty when
 * an input has no phase).
 * Useful for target curve derivation with smoothed data.
 */
export function dbAverage(
  measurements: FrequencyResponseData[],
  weights?: number[]
): FrequencyResponseData {
  if (measurements.length === 0) {
    return { frequencies_hz: [], spl_db: [], phase_degrees: [] };
  }

  if (measurements.length === 1) {
    return {
      frequencies_hz: [...measurements[0].frequencies_hz],
      spl_db: [...measurements[0].spl_db],
      phase_degrees: [...measurements[0].phase_degrees]
    };
  }

  const commonFreqs = findCommonFrequencyGrid(measurements);
  const outFreqs: number[] = [];
  const avgSpl: number[] = [];
  const avgPhase: number[] = [];
  let phaseKnown = true;

  const normalizedWeights = normalizeWeights(measurements.length, weights);

  for (const freq of commonFreqs) {
    let splSum = 0;
    let sinSum = 0;
    let cosSum = 0;
    let validCount = 0;

    for (let i = 0; i < measurements.length; i++) {
      const interpolated = interpolateSPL(measurements[i], freq);
      if (interpolated) {
        const weight = normalizedWeights[i];
        splSum += weight * interpolated.spl;
        if (interpolated.phase === null) {
          phaseKnown = false;
        } else {
          const phaseRad = (interpolated.phase * Math.PI) / 180;
          sinSum += weight * Math.sin(phaseRad);
          cosSum += weight * Math.cos(phaseRad);
        }
        validCount += weight;
      }
    }

    if (validCount > 0) {
      outFreqs.push(freq);
      avgSpl.push(splSum / validCount);
      avgPhase.push((Math.atan2(sinSum, cosSum) * 180) / Math.PI);
    }
  }

  return {
    frequencies_hz: outFreqs,
    spl_db: avgSpl,
    phase_degrees: phaseKnown ? avgPhase : []
  };
}

/**
 * Vector Average (per REW docs)
 *
 * "averages the currently selected traces taking into account both
 * magnitude and phase"
 *
 * Note: "can exhibit magnitude dips due to phase cancellations"
 * Requires IR data per docs. Throws when a measurement has no phase values.
 */
export function vectorAverage(
  measurements: FrequencyResponseData[],
  weights?: number[]
): FrequencyResponseData {
  if (measurements.length === 0) {
    return { frequencies_hz: [], spl_db: [], phase_degrees: [] };
  }

  if (measurements.length === 1) {
    return {
      frequencies_hz: [...measurements[0].frequencies_hz],
      spl_db: [...measurements[0].spl_db],
      phase_degrees: [...measurements[0].phase_degrees]
    };
  }

  const commonFreqs = findCommonFrequencyGrid(measurements);
  const outFreqs: number[] = [];
  const avgSpl: number[] = [];
  const avgPhase: number[] = [];

  const normalizedWeights = normalizeWeights(measurements.length, weights);

  for (const freq of commonFreqs) {
    let realSum = 0;
    let imagSum = 0;
    let validCount = 0;

    for (let i = 0; i < measurements.length; i++) {
      const interpolated = interpolateSPL(measurements[i], freq);
      if (interpolated) {
        if (interpolated.phase === null) {
          throw new Error('Vector averaging needs phase data for every measurement');
        }
        const weight = normalizedWeights[i];
        const magnitude = dbToLinear(interpolated.spl);
        const phaseRad = (interpolated.phase * Math.PI) / 180;

        realSum += weight * magnitude * Math.cos(phaseRad);
        imagSum += weight * magnitude * Math.sin(phaseRad);
        validCount += weight;
      }
    }

    if (validCount > 0) {
      const avgReal = realSum / validCount;
      const avgImag = imagSum / validCount;
      const avgMag = Math.sqrt(avgReal * avgReal + avgImag * avgImag);
      const avgPhaseRad = Math.atan2(avgImag, avgReal);

      outFreqs.push(freq);
      avgSpl.push(linearToDb(avgMag));
      avgPhase.push((avgPhaseRad * 180) / Math.PI);
    }
  }

  return {
    frequencies_hz: outFreqs,
    spl_db: avgSpl,
    phase_degrees: avgPhase
  };
}

/**
 * RMS Average with Phase (hybrid method)
 *
 * Uses RMS for magnitude and circular vector phase mean.
 */
export function rmsPhaseAverage(
  measurements: FrequencyResponseData[],
  weights?: number[]
): FrequencyResponseData {
  const rmsResult = rmsAverage(measurements, weights);
  const vecResult = vectorAverage(measurements, weights);

  return {
    frequencies_hz: rmsResult.frequencies_hz,
    spl_db: rmsResult.spl_db,
    phase_degrees: vecResult.phase_degrees
  };
}

/** True when a response has a usable phase at every point. */
function hasFullPhase(fr: FrequencyResponseData): boolean {
  return hasPhaseData(fr) &&
    fr.phase_degrees.length === fr.frequencies_hz.length &&
    fr.phase_degrees.every(p => Number.isFinite(p));
}

/**
 * Main averaging function - applies specified method.
 *
 * When an input has no phase, the result has none either, and a
 * phase-dependent method is replaced by its magnitude average (`method_used`
 * and `warnings` say so).
 */
export function averageMeasurements(
  measurements: FrequencyResponseData[],
  options: AveragingOptions
): AveragingResult {
  const warnings: string[] = [];
  const dataQualityWarnings: DataQualityWarning[] = [];
  let confidence: ConfidenceLevel = 'high';

  if (measurements.length < 2) {
    warnings.push('At least 2 measurements required for averaging');
    confidence = 'low';
    return {
      averaged_frequency_response: measurements[0] || { frequencies_hz: [], spl_db: [], phase_degrees: [] },
      method_used: options.method,
      input_measurements: measurements.length,
      frequency_range_hz: measurements[0]
        ? [measurements[0].frequencies_hz[0], measurements[0].frequencies_hz[measurements[0].frequencies_hz.length - 1]]
        : [0, 0],
      spl_alignment_applied: false,
      alignment_offsets_db: [],
      data_quality: { confidence, warnings: dataQualityWarnings },
      warnings
    };
  }

  // Check for consistent frequency ranges
  const freqRanges = measurements.map(m => [m.frequencies_hz[0], m.frequencies_hz[m.frequencies_hz.length - 1]]);
  const validMinFreqs = freqRanges.map(r => r[0]).filter(f => f !== undefined && f > 0);
  const validMaxFreqs = freqRanges.map(r => r[1]).filter(f => f !== undefined && f > 0);

  if (validMinFreqs.length > 1 && validMaxFreqs.length > 1) {
    if (Math.max(...validMinFreqs) / Math.min(...validMinFreqs) > 1.5 || 
        Math.max(...validMaxFreqs) / Math.min(...validMaxFreqs) > 1.5) {
      warnings.push('Measurements have significantly different frequency ranges - common range may be limited');
      confidence = 'medium';
    }
  }

  // Apply SPL alignment if requested
  let measurementsToAverage = measurements;
  let alignmentOffsets: number[] = [];

  if (options.align_spl) {
    const alignmentRange = options.alignment_frequency_range || [200, 2000];
    const aligned = alignSPL(measurements, alignmentRange);
    measurementsToAverage = aligned.aligned;
    alignmentOffsets = aligned.offsets_db;

    // Check if alignment offsets are large
    if (alignmentOffsets.length > 0) {
      const maxOffset = Math.max(...alignmentOffsets.map(Math.abs));
      if (maxOffset > 6) {
        warnings.push(`Large SPL differences detected (up to ${maxOffset.toFixed(1)} dB) - check measurement consistency`);
      }
    }
  }

  // Validate weights without mutating caller's options object
  let effectiveWeights = options.weighting;
  if (effectiveWeights && effectiveWeights.length !== measurements.length) {
    warnings.push('Weight count does not match measurement count - using equal weights');
    effectiveWeights = undefined;
  }

  // No phase-dependent result from an input without phase
  const withoutPhase = measurements.filter(m => !hasFullPhase(m)).length;
  let method = options.method;
  if (withoutPhase > 0) {
    measurementsToAverage = measurementsToAverage.map(m => ({ ...m, phase_degrees: [] }));
    const count = `${withoutPhase} of ${measurements.length} measurements`;
    const fallback = MAGNITUDE_FALLBACK[options.method];
    if (fallback) {
      method = fallback;
      const message = `The ${options.method} method needs phase, which ${count} lack: ${fallback} magnitude averaging was used instead, and the average has no phase`;
      warnings.push(message);
      dataQualityWarnings.push({ type: 'missing_phase', message, severity: 'warning' });
      confidence = 'medium';
    } else if (withoutPhase < measurements.length) {
      dataQualityWarnings.push({
        type: 'missing_phase',
        message: `${count} have no phase data, so the average has no phase`,
        severity: 'info'
      });
    }
  }

  // Apply averaging method
  let averaged: FrequencyResponseData;

  switch (method) {
    case 'rms':
      averaged = rmsAverage(measurementsToAverage, effectiveWeights);
      break;
    case 'db':
      averaged = dbAverage(measurementsToAverage, effectiveWeights);
      break;
    case 'vector':
      averaged = vectorAverage(measurementsToAverage, effectiveWeights);
      break;
    case 'rms_phase':
      averaged = rmsPhaseAverage(measurementsToAverage, effectiveWeights);
      break;
    case 'db_phase': {
      const dbRes = dbAverage(measurementsToAverage, effectiveWeights);
      const vecRes = vectorAverage(measurementsToAverage, effectiveWeights);
      averaged = {
        frequencies_hz: dbRes.frequencies_hz,
        spl_db: dbRes.spl_db,
        phase_degrees: vecRes.phase_degrees
      };
      break;
    }
    default:
      averaged = rmsAverage(measurementsToAverage, effectiveWeights);
  }

  // Validate result
  if (averaged.frequencies_hz.length === 0) {
    warnings.push('No overlapping frequency data found between measurements');
    confidence = 'low';
    dataQualityWarnings.push({
      type: 'no_overlap',
      message: 'Measurements do not share a common frequency range',
      severity: 'error'
    });
  }

  return {
    averaged_frequency_response: averaged,
    method_used: method,
    input_measurements: measurements.length,
    frequency_range_hz: averaged.frequencies_hz.length > 0
      ? [averaged.frequencies_hz[0], averaged.frequencies_hz[averaged.frequencies_hz.length - 1]]
      : [0, 0],
    spl_alignment_applied: options.align_spl ?? false,
    alignment_offsets_db: alignmentOffsets,
    data_quality: { confidence, warnings: dataQualityWarnings },
    warnings
  };
}
