/**
 * Peak and Null Detection
 * 
 * Detects peaks (local maxima) and nulls (local minima) in frequency response data.
 */

import type { DetectedPeak, DetectedNull, FrequencyResponseData, Severity } from '../types/index.js';
import { smoothFractionalOctave } from './smoothing.js';

/**
 * Peaks and nulls are found on a 1/12 octave smoothed copy of the response.
 * This is the one place analysis smooths: measurements are fetched and stored
 * with as little smoothing as possible, and unsmoothed data has a local
 * extreme at every ripple.
 */
const DETECTION_SMOOTHING_FRACTION = 12;

/**
 * A null's depth is measured against the octave either side of it. A boundary
 * reflection's first null is a broad trough: an average over a narrow window
 * sits inside the trough and reports almost no depth (2.8 dB for a null that
 * is 10.5 dB below the direct sound).
 */
const NULL_BASELINE_OCTAVES = 1;

/**
 * Calculate local average SPL around a frequency
 */
function calculateLocalAverage(
  frequencies: number[],
  spl: number[],
  centerIndex: number,
  windowOctaves: number = 0.3
): number {
  const centerFreq = frequencies[centerIndex];
  const minFreq = centerFreq / Math.pow(2, windowOctaves);
  const maxFreq = centerFreq * Math.pow(2, windowOctaves);
  
  let sum = 0;
  let count = 0;
  
  for (let i = 0; i < frequencies.length; i++) {
    if (i === centerIndex) continue; // Exclude the center point itself
    if (frequencies[i] >= minFreq && frequencies[i] <= maxFreq) {
      sum += spl[i];
      count++;
    }
  }
  
  return count > 0 ? sum / count : spl[centerIndex];
}

/**
 * Estimate the Q factor of a peak or a null: centre frequency over the width
 * 3 dB in from the extreme.
 *
 * A peak is measured down from its top. A null is measured up from its floor:
 * measured from "3 dB below the floor" the level never crosses and the width
 * comes out as the whole response.
 */
function estimateQFactor(
  frequencies: number[],
  spl: number[],
  index: number,
  kind: 'peak' | 'null'
): number {
  const crossing = kind === 'peak' ? spl[index] - 3 : spl[index] + 3;
  const inside = (level: number): boolean => kind === 'peak' ? level > crossing : level < crossing;

  // Frequency where the response crosses the 3 dB level on one side, interpolated
  // between the last point inside and the first point outside
  const edge = (step: -1 | 1): number => {
    let i = index;
    while (i + step >= 0 && i + step < spl.length && inside(spl[i + step])) {
      i += step;
    }
    const outside = i + step;
    if (outside < 0 || outside >= spl.length) return frequencies[i];

    const fraction = (crossing - spl[i]) / (spl[outside] - spl[i]);
    return frequencies[i] + fraction * (frequencies[outside] - frequencies[i]);
  };

  const bandwidth = edge(1) - edge(-1);
  return bandwidth > 0 ? frequencies[index] / bandwidth : 1;
}

/**
 * Whether a point is the extreme of its neighbourhood: beyond the points
 * either side and not beaten by anything within the detection smoothing
 * window.
 *
 * A flat top counts once, at its middle. Smoothing gives a narrow feature a
 * flat top as wide as the window, and a top that is merely nearly flat would
 * otherwise be reported at several adjacent points.
 */
function isLocalExtreme(
  frequencies: number[],
  spl: number[],
  index: number,
  kind: 'peak' | 'null'
): boolean {
  const level = spl[index];
  const levelWith = (i: number): boolean => Math.abs(spl[i] - level) < 1e-9;
  const beats = (a: number, b: number): boolean => kind === 'peak' ? a > b : a < b;

  // The flat run this point sits on; a single point is a run of one
  let first = index;
  let last = index;
  while (first > 0 && levelWith(first - 1)) first--;
  while (last < spl.length - 1 && levelWith(last + 1)) last++;

  if (index !== Math.floor((first + last) / 2)) return false;

  // The run has to fall away on both sides; the edge of the data is not an extreme
  if (first === 0 || last === spl.length - 1) return false;
  if (!beats(level, spl[first - 1]) || !beats(level, spl[last + 1])) return false;

  const reach = Math.pow(2, 1 / DETECTION_SMOOTHING_FRACTION);
  const minFreq = frequencies[index] / reach;
  const maxFreq = frequencies[index] * reach;

  for (let i = first - 2; i >= 0 && frequencies[i] >= minFreq; i--) {
    if (!beats(level, spl[i])) return false;
  }
  // A tie with a later point goes to the earlier one, so exactly one is reported
  for (let i = last + 2; i < spl.length && frequencies[i] <= maxFreq; i++) {
    if (beats(spl[i], level)) return false;
  }
  return true;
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
  options: {
    threshold_db?: number;
    min_frequency_hz?: number;
    max_frequency_hz?: number;
  } = {}
): DetectedPeak[] {
  const threshold = options.threshold_db ?? 5.0;
  const minFreq = options.min_frequency_hz ?? 20;
  const maxFreq = options.max_frequency_hz ?? 20000;
  
  const peaks: DetectedPeak[] = [];
  const { frequencies_hz } = fr;
  const spl_db = smoothFractionalOctave(frequencies_hz, fr.spl_db, DETECTION_SMOOTHING_FRACTION);
  
  // Find local maxima
  for (let i = 1; i < spl_db.length - 1; i++) {
    const freq = frequencies_hz[i];
    if (freq < minFreq || freq > maxFreq) continue;
    
    // Check if it's a local maximum
    if (isLocalExtreme(frequencies_hz, spl_db, i, 'peak')) {
      const localAvg = calculateLocalAverage(frequencies_hz, spl_db, i);
      const deviation = spl_db[i] - localAvg;
      
      // Only flag if above threshold
      if (deviation >= threshold) {
        const qFactor = estimateQFactor(frequencies_hz, spl_db, i, 'peak');
        
        peaks.push({
          frequency_hz: freq,
          level_db: spl_db[i],
          deviation_db: deviation,
          q_factor: qFactor,
          severity: classifySeverity(deviation),
          glm_addressable: isGLMAddressable(deviation, freq)
        });
      }
    }
  }
  
  return peaks;
}

/**
 * Detect nulls in frequency response
 */
export function detectNulls(
  fr: FrequencyResponseData,
  options: {
    threshold_db?: number;
    min_frequency_hz?: number;
    max_frequency_hz?: number;
  } = {}
): DetectedNull[] {
  const threshold = options.threshold_db ?? -6.0;
  const minFreq = options.min_frequency_hz ?? 20;
  const maxFreq = options.max_frequency_hz ?? 20000;
  
  const nulls: DetectedNull[] = [];
  const { frequencies_hz } = fr;
  const spl_db = smoothFractionalOctave(frequencies_hz, fr.spl_db, DETECTION_SMOOTHING_FRACTION);
  
  // Find local minima
  for (let i = 1; i < spl_db.length - 1; i++) {
    const freq = frequencies_hz[i];
    if (freq < minFreq || freq > maxFreq) continue;
    
    // Check if it's a local minimum
    if (isLocalExtreme(frequencies_hz, spl_db, i, 'null')) {
      const localAvg = calculateLocalAverage(frequencies_hz, spl_db, i, NULL_BASELINE_OCTAVES);
      const depth = spl_db[i] - localAvg; // Negative value
      
      // Only flag if below threshold
      if (depth <= threshold) {
        const qFactor = estimateQFactor(frequencies_hz, spl_db, i, 'null');
        const severity = classifySeverity(depth);
        
        // A room-mode dip and a boundary reflection look alike in a frequency
        // response, so neither cause is asserted here
        let suggested_resolution: string;
        if (freq < 60) {
          suggested_resolution = 'Likely room mode null - try speaker/listener repositioning';
        } else if (freq <= 300) {
          suggested_resolution = 'Room mode dip or boundary interference (SBIR) - try speaker/listener repositioning and re-measure';
        } else {
          suggested_resolution = 'Consider acoustic treatment or repositioning';
        }
        
        nulls.push({
          frequency_hz: freq,
          level_db: spl_db[i],
          depth_db: Math.abs(depth),
          q_factor: qFactor,
          severity,
          glm_addressable: isGLMAddressable(depth, freq),
          suggested_resolution
        });
      }
    }
  }
  
  return nulls;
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
