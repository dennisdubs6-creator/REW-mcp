/**
 * Peak and Null Detection
 * 
 * Detects peaks (local maxima) and nulls (local minima) in frequency response data.
 */

import type { DetectedPeak, DetectedNull, FrequencyResponseData, Severity } from '../types/index.js';
import { smoothFractionalOctave } from './smoothing.js';

/**
 * Smoothing applied before looking for peaks and nulls, as a fraction of an
 * octave. Narrow enough to keep room modes, wide enough to remove the fine
 * structure of an unsmoothed sweep.
 */
const DETECTION_SMOOTHING_FRACTION = 12;

export interface PeakNullDetectionOptions {
  threshold_db?: number;
  min_frequency_hz?: number;
  max_frequency_hz?: number;
  /** Smooth over 1/n octave before detection. Default 12; 0 disables. */
  smoothing_octave_fraction?: number;
}

/**
 * A feature is measured against the median level within this distance of it,
 * in octaves each side. The median ignores the feature itself as long as the
 * feature covers less than half of the window, so the reading is the height
 * above the surrounding response, not above an average the feature raised.
 */
const REFERENCE_HALF_WINDOW_OCTAVES = 1;

/** Resolution of the curve the reference level is read from. */
const REFERENCE_POINTS_PER_OCTAVE = 48;

/**
 * A feature needs this much data on both sides, in octaves. Closer to the
 * first or last point there is no surrounding response to measure it against,
 * and a speaker's rolloff reads as a null.
 */
const MIN_FLANK_OCTAVES = 1 / 3;

/**
 * The response has to turn back by this much before a maximum or minimum
 * counts. Ripples smaller than this, and runs of equal values, belong to the
 * feature they sit on.
 */
const TURNING_POINT_DB = 1;

interface TurningPoint {
  index: number;
  kind: 'peak' | 'null';
}

/**
 * Find the maxima and minima of a curve, ignoring reversals smaller than
 * TURNING_POINT_DB. A flat top or bottom is reported once, at its middle.
 * The first and last points are never reported.
 */
function findTurningPoints(spl: number[]): TurningPoint[] {
  const points: TurningPoint[] = [];
  let direction: 'up' | 'down' | undefined;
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

    if (direction !== 'down' && level <= max - TURNING_POINT_DB) {
      if (direction === 'up') {
        points.push({ index: Math.floor((maxFirst + maxLast) / 2), kind: 'peak' });
      }
      direction = 'down';
      min = level;
      minFirst = i;
      minLast = i;
    } else if (direction !== 'up' && level >= min + TURNING_POINT_DB) {
      if (direction === 'down') {
        points.push({ index: Math.floor((minFirst + minLast) / 2), kind: 'null' });
      }
      direction = 'up';
      max = level;
      maxFirst = i;
      maxLast = i;
    }
  }

  return points;
}

/**
 * The curve resampled at equal steps of log frequency, so that a median over
 * part of it weighs every octave the same whatever the spacing of the data.
 */
interface LogCurve {
  start_hz: number;
  spl_db: number[];
}

function resampleLog(frequencies: number[], spl: number[]): LogCurve {
  const start_hz = frequencies[0];
  const octaves = Math.log2(frequencies[frequencies.length - 1] / start_hz);
  const count = Math.floor(octaves * REFERENCE_POINTS_PER_OCTAVE) + 1;
  const resampled = new Array<number>(count);

  let j = 0;
  for (let k = 0; k < count; k++) {
    const freq = start_hz * Math.pow(2, k / REFERENCE_POINTS_PER_OCTAVE);
    while (j < frequencies.length - 2 && frequencies[j + 1] < freq) j++;
    const span = Math.log2(frequencies[j + 1] / frequencies[j]);
    const t = span > 0 ? Math.min(1, Math.max(0, Math.log2(freq / frequencies[j]) / span)) : 0;
    resampled[k] = spl[j] + t * (spl[j + 1] - spl[j]);
  }

  return { start_hz, spl_db: resampled };
}

/**
 * Median level of the response around a frequency
 */
function referenceLevel(curve: LogCurve, centre_hz: number): number {
  const position = Math.log2(centre_hz / curve.start_hz) * REFERENCE_POINTS_PER_OCTAVE;
  const halfWindow = REFERENCE_HALF_WINDOW_OCTAVES * REFERENCE_POINTS_PER_OCTAVE;
  const from = Math.max(0, Math.ceil(position - halfWindow));
  const to = Math.min(curve.spl_db.length - 1, Math.floor(position + halfWindow));

  const window = curve.spl_db.slice(from, to + 1).filter(Number.isFinite).sort((x, y) => x - y);
  if (window.length === 0) return NaN;
  const middle = Math.floor(window.length / 2);
  return window.length % 2 === 1 ? window[middle] : (window[middle - 1] + window[middle]) / 2;
}

/**
 * Estimate the Q factor of a peak or null: its frequency divided by its width
 * 3 dB below the top of a peak, or 3 dB above the bottom of a null.
 */
function estimateQFactor(
  frequencies: number[],
  spl: number[],
  index: number,
  kind: 'peak' | 'null'
): number {
  const centre = frequencies[index];
  const edgeLevel = kind === 'peak' ? spl[index] - 3 : spl[index] + 3;
  const beyondEdge = (level: number): boolean =>
    kind === 'peak' ? level <= edgeLevel : level >= edgeLevel;

  // Frequency where the response crosses edgeLevel, walking away from the feature
  const edge = (step: -1 | 1): number | undefined => {
    for (let i = index + step; i >= 0 && i < spl.length; i += step) {
      if (!beyondEdge(spl[i])) continue;
      const inside = i - step;
      const t = (edgeLevel - spl[inside]) / (spl[i] - spl[inside]);
      return frequencies[inside] + t * (frequencies[i] - frequencies[inside]);
    }
    return undefined;
  };

  const lower = edge(-1);
  const upper = edge(1);
  if (lower === undefined && upper === undefined) return 1;

  // With only one edge inside the data, assume the feature is symmetric
  const bandwidth =
    (lower !== undefined ? centre - lower : upper! - centre) +
    (upper !== undefined ? upper - centre : centre - lower!);
  return bandwidth > 0 ? centre / bandwidth : 1;
}

interface Feature {
  frequency_hz: number;
  level_db: number;
  /** Level relative to the surrounding response: positive for a peak */
  deviation_db: number;
  q_factor: number;
}

/**
 * Find peaks or nulls and measure each against the surrounding response
 */
function findFeatures(
  fr: FrequencyResponseData,
  kind: 'peak' | 'null',
  options: PeakNullDetectionOptions
): Feature[] {
  const minFreq = options.min_frequency_hz ?? 20;
  const maxFreq = options.max_frequency_hz ?? 20000;
  const { frequencies_hz, spl_db } = smoothFractionalOctave(
    fr,
    options.smoothing_octave_fraction ?? DETECTION_SMOOTHING_FRACTION
  );
  if (frequencies_hz.length < 3) return [];

  const first = frequencies_hz[0];
  const last = frequencies_hz[frequencies_hz.length - 1];
  const flank = Math.pow(2, MIN_FLANK_OCTAVES);
  const curve = resampleLog(frequencies_hz, spl_db);

  const features: Feature[] = [];
  for (const point of findTurningPoints(spl_db)) {
    if (point.kind !== kind) continue;
    const freq = frequencies_hz[point.index];
    if (freq < minFreq || freq > maxFreq) continue;
    if (freq < first * flank || freq > last / flank) continue;

    const deviation = spl_db[point.index] - referenceLevel(curve, freq);
    if (!Number.isFinite(deviation)) continue;

    features.push({
      frequency_hz: freq,
      level_db: spl_db[point.index],
      deviation_db: deviation,
      q_factor: estimateQFactor(frequencies_hz, spl_db, point.index, kind)
    });
  }

  return features;
}

/**
 * Classify severity based on deviation
 */
function classifySeverity(deviationDb: number): Severity {
  const absDeviation = Math.abs(deviationDb);
  if (absDeviation >= 10) return 'significant';
  if (absDeviation >= 6) return 'moderate';
  if (absDeviation >= 3) return 'minor';
  return 'negligible';
}

/**
 * Determine if GLM can address this issue
 * GLM uses cut-only correction, so it can reduce peaks but not fill nulls
 */
function isGLMAddressable(deviation: number, frequency: number): boolean {
  // GLM focuses on low frequencies (typically < 500 Hz)
  if (frequency > 500) return false;
  
  // GLM can cut peaks but not boost nulls
  if (deviation > 0) {
    // Peak - GLM can address with cut filter
    return deviation >= 3; // Only worth addressing if > 3dB
  } else {
    // Null - GLM cannot boost
    return false;
  }
}

/**
 * Detect peaks in frequency response
 */
export function detectPeaks(
  fr: FrequencyResponseData,
  options: PeakNullDetectionOptions = {}
): DetectedPeak[] {
  const threshold = options.threshold_db ?? 5.0;

  return findFeatures(fr, 'peak', options)
    .filter(feature => feature.deviation_db >= threshold)
    .map(feature => ({
      frequency_hz: feature.frequency_hz,
      level_db: feature.level_db,
      deviation_db: feature.deviation_db,
      q_factor: feature.q_factor,
      severity: classifySeverity(feature.deviation_db),
      glm_addressable: isGLMAddressable(feature.deviation_db, feature.frequency_hz)
    }));
}

/**
 * Detect nulls in frequency response
 */
export function detectNulls(
  fr: FrequencyResponseData,
  options: PeakNullDetectionOptions = {}
): DetectedNull[] {
  const threshold = options.threshold_db ?? -6.0;

  return findFeatures(fr, 'null', options)
    .filter(feature => feature.deviation_db <= threshold)
    .map(feature => {
      // Determine likely cause and resolution
      let suggested_resolution: string;
      if (feature.frequency_hz < 200) {
        suggested_resolution = 'Likely room mode null - try speaker/listener repositioning';
      } else if (feature.q_factor > 5) {
        suggested_resolution = 'Narrow null suggests SBIR (boundary interference) - adjust speaker distance from wall';
      } else {
        suggested_resolution = 'Consider acoustic treatment or repositioning';
      }

      return {
        frequency_hz: feature.frequency_hz,
        level_db: feature.level_db,
        depth_db: Math.abs(feature.deviation_db),
        q_factor: feature.q_factor,
        severity: classifySeverity(feature.deviation_db),
        glm_addressable: isGLMAddressable(feature.deviation_db, feature.frequency_hz),
        suggested_resolution
      };
    });
}

/**
 * Calculate quick statistics for frequency bands
 */
export function calculateQuickStats(fr: FrequencyResponseData): {
  bass_avg_db: number;
  midrange_avg_db: number;
  treble_avg_db: number;
  variance_20_200hz_db: number;
  variance_200_2000hz_db: number;
  variance_2000_20000hz_db: number;
} {
  const { frequencies_hz, spl_db } = fr;
  
  const calculateBandStats = (minFreq: number, maxFreq: number) => {
    const values: number[] = [];
    for (let i = 0; i < frequencies_hz.length; i++) {
      if (frequencies_hz[i] >= minFreq && frequencies_hz[i] <= maxFreq) {
        values.push(spl_db[i]);
      }
    }
    
    if (values.length === 0) return { avg: 0, range_db: 0 };
    
    const avg = values.reduce((a, b) => a + b, 0) / values.length;
    const maxVal = Math.max(...values);
    const minVal = Math.min(...values);
    const range_db = maxVal - minVal;
    
    return { avg, range_db };
  };
  
  const bass = calculateBandStats(20, 200);
  const midrange = calculateBandStats(200, 2000);
  const treble = calculateBandStats(2000, 20000);
  
  return {
    bass_avg_db: bass.avg,
    midrange_avg_db: midrange.avg,
    treble_avg_db: treble.avg,
    variance_20_200hz_db: bass.range_db,
    variance_200_2000hz_db: midrange.range_db,
    variance_2000_20000hz_db: treble.range_db
  };
}
