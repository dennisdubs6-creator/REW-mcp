/**
 * Peak and Null Detection
 * 
 * Detects peaks (local maxima) and nulls (local minima) in frequency response data.
 */

import type { DetectedPeak, DetectedNull, FrequencyResponseData } from '../types/index.js';
import type { DetectedIssue, DetectedIssues } from '../types/issues.js';
import {
  DETECTION_THRESHOLDS,
  FREQUENCY_RANGES,
  SEVERITY_BANDS_DB,
  classifySeverity,
  type FrequencyRange
} from './rules.js';
import { bandStats } from './band-stats.js';

/**
 * Calculate local average SPL around a frequency
 */
function calculateLocalAverage(
  frequencies: number[],
  spl: number[],
  centerIndex: number,
  windowOctaves: number = 0.6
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
 * Estimate Q factor of a peak or null with linear-interpolated crossing points.
 *
 * - For peaks: uses the standard -3 dB half-power bandwidth below the peak
 *   (clamped above localAvg for shallow peaks).
 * - For nulls: uses the half-depth midpoint between the null bottom and local
 *   average (standard parametric cut filter Q definition), searching upward
 *   from the null minimum.
 */
function estimateQFactor(
  frequencies: number[],
  spl: number[],
  centerIndex: number,
  type: 'peak' | 'null' = 'peak',
  localAvg?: number
): number {
  const centerFreq = frequencies[centerIndex];
  const centerLevel = spl[centerIndex];

  if (type === 'peak') {
    const referenceAvg = localAvg ?? centerLevel - 6;
    const halfPowerLevel = Math.max(centerLevel - 3, (centerLevel + referenceAvg) / 2);

    // Walk downward to find lower crossing where SPL drops to/below halfPowerLevel
    let lowerIndex = centerIndex;
    while (lowerIndex > 0 && spl[lowerIndex] > halfPowerLevel) {
      lowerIndex--;
    }

    let lowerFreq = frequencies[lowerIndex];
    if (lowerIndex < centerIndex && spl[lowerIndex] <= halfPowerLevel && spl[lowerIndex + 1] > halfPowerLevel) {
      const denom = spl[lowerIndex + 1] - spl[lowerIndex];
      if (Math.abs(denom) > 1e-12) {
        const ratio = (halfPowerLevel - spl[lowerIndex]) / denom;
        lowerFreq = frequencies[lowerIndex] + ratio * (frequencies[lowerIndex + 1] - frequencies[lowerIndex]);
      }
    }

    // Walk upward to find upper crossing where SPL drops to/below halfPowerLevel
    let upperIndex = centerIndex;
    while (upperIndex < spl.length - 1 && spl[upperIndex] > halfPowerLevel) {
      upperIndex++;
    }

    let upperFreq = frequencies[upperIndex];
    if (upperIndex > centerIndex && spl[upperIndex] <= halfPowerLevel && spl[upperIndex - 1] > halfPowerLevel) {
      const denom = spl[upperIndex - 1] - spl[upperIndex];
      if (Math.abs(denom) > 1e-12) {
        const ratio = (halfPowerLevel - spl[upperIndex]) / denom;
        upperFreq = frequencies[upperIndex] - ratio * (frequencies[upperIndex] - frequencies[upperIndex - 1]);
      }
    }

    const bandwidth = upperFreq - lowerFreq;
    return bandwidth > 0 ? centerFreq / bandwidth : 1;
  } else {
    // For nulls: search outward while SPL remains BELOW the half-depth threshold
    const referenceAvg = localAvg ?? centerLevel + 6;
    const thresholdLevel = (centerLevel + referenceAvg) / 2;

    // Walk downward to find lower crossing where SPL rises to/above thresholdLevel
    let lowerIndex = centerIndex;
    while (lowerIndex > 0 && spl[lowerIndex] < thresholdLevel) {
      lowerIndex--;
    }

    let lowerFreq = frequencies[lowerIndex];
    if (lowerIndex < centerIndex && spl[lowerIndex] >= thresholdLevel && spl[lowerIndex + 1] < thresholdLevel) {
      const denom = spl[lowerIndex] - spl[lowerIndex + 1];
      if (Math.abs(denom) > 1e-12) {
        const ratio = (spl[lowerIndex] - thresholdLevel) / denom;
        lowerFreq = frequencies[lowerIndex] + ratio * (frequencies[lowerIndex + 1] - frequencies[lowerIndex]);
      }
    }

    // Walk upward to find upper crossing where SPL rises to/above thresholdLevel
    let upperIndex = centerIndex;
    while (upperIndex < spl.length - 1 && spl[upperIndex] < thresholdLevel) {
      upperIndex++;
    }

    let upperFreq = frequencies[upperIndex];
    if (upperIndex > centerIndex && spl[upperIndex] >= thresholdLevel && spl[upperIndex - 1] < thresholdLevel) {
      const denom = spl[upperIndex] - spl[upperIndex - 1];
      if (Math.abs(denom) > 1e-12) {
        const ratio = (spl[upperIndex] - thresholdLevel) / denom;
        upperFreq = frequencies[upperIndex] - ratio * (frequencies[upperIndex] - frequencies[upperIndex - 1]);
      }
    }

    const bandwidth = upperFreq - lowerFreq;
    return bandwidth > 0 ? centerFreq / bandwidth : 1;
  }
}

/**
 * Determine if GLM can address this issue
 * GLM uses cut-only correction, so it can reduce peaks but not fill nulls
 */
function isGLMAddressable(deviation: number, frequency: number): boolean {
  // GLM focuses on low frequencies (typically < 500 Hz)
  if (frequency > FREQUENCY_RANGES.glm[1]) return false;
  
  // GLM can cut peaks but not boost nulls
  if (deviation > 0) {
    // Peak - GLM can address with cut filter
    return deviation >= SEVERITY_BANDS_DB.minor; // Only worth addressing from 'minor' up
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
  const threshold = options.threshold_db ?? DETECTION_THRESHOLDS.peak_db;
  const minFreq = options.min_frequency_hz ?? FREQUENCY_RANGES.full[0];
  const maxFreq = options.max_frequency_hz ?? FREQUENCY_RANGES.full[1];
  
  const peaks: DetectedPeak[] = [];
  const { frequencies_hz, spl_db } = fr;
  
  // Find local maxima
  for (let i = 1; i < spl_db.length - 1; i++) {
    const freq = frequencies_hz[i];
    if (freq < minFreq || freq > maxFreq) continue;
    
    // Check if it's a local maximum
    if (spl_db[i] > spl_db[i - 1] && spl_db[i] > spl_db[i + 1]) {
      const localAvg = calculateLocalAverage(frequencies_hz, spl_db, i);
      const deviation = spl_db[i] - localAvg;
      
      // Only flag if above threshold
      if (deviation >= threshold) {
        const qFactor = estimateQFactor(frequencies_hz, spl_db, i, 'peak', localAvg);
        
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
  const threshold = options.threshold_db ?? DETECTION_THRESHOLDS.null_db;
  const minFreq = options.min_frequency_hz ?? FREQUENCY_RANGES.full[0];
  const maxFreq = options.max_frequency_hz ?? FREQUENCY_RANGES.full[1];
  
  const nulls: DetectedNull[] = [];
  const { frequencies_hz, spl_db } = fr;
  
  // Find local minima
  for (let i = 1; i < spl_db.length - 1; i++) {
    const freq = frequencies_hz[i];
    if (freq < minFreq || freq > maxFreq) continue;
    
    // Check if it's a local minimum
    if (spl_db[i] < spl_db[i - 1] && spl_db[i] < spl_db[i + 1]) {
      const localAvg = calculateLocalAverage(frequencies_hz, spl_db, i);
      const depth = spl_db[i] - localAvg; // Negative value
      
      // Only flag if below threshold
      if (depth <= threshold) {
        const qFactor = estimateQFactor(frequencies_hz, spl_db, i, 'null', localAvg);
        const severity = classifySeverity(depth);
        
        // Determine likely cause and resolution
        let suggested_resolution: string;
        if (freq >= 60 && freq <= 300 && qFactor > 5) {
          suggested_resolution = 'Narrow null suggests SBIR (boundary interference) - try repositioning speaker distance from wall';
        } else if (freq < 200) {
          suggested_resolution = 'Likely room mode null - try speaker/listener repositioning';
        } else if (qFactor > 5) {
          suggested_resolution = 'Narrow null suggests boundary/comb interference - adjust speaker distance from reflective surfaces';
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
 * Detect the issue list for a measurement: peaks and nulls under the shared
 * detection thresholds over `range` (default: the full analysed range).
 * Every tool that reports peaks or nulls calls this, so they all agree.
 */
export function detectIssues(
  fr: FrequencyResponseData,
  range: FrequencyRange = FREQUENCY_RANGES.full,
  thresholds: { peak_db: number; null_db: number } = DETECTION_THRESHOLDS
): DetectedIssues {
  const window = { min_frequency_hz: range[0], max_frequency_hz: range[1] };
  const peaks = detectPeaks(fr, { ...window, threshold_db: thresholds.peak_db });
  const nulls = detectNulls(fr, { ...window, threshold_db: thresholds.null_db });

  const issues: DetectedIssue[] = [
    ...peaks.map(p => ({
      kind: 'peak' as const,
      frequency_hz: p.frequency_hz,
      magnitude_db: p.deviation_db,
      q_factor: p.q_factor,
      severity: p.severity
    })),
    ...nulls.map(n => ({
      kind: 'null' as const,
      frequency_hz: n.frequency_hz,
      magnitude_db: n.depth_db,
      q_factor: n.q_factor,
      severity: n.severity
    }))
  ].sort((a, b) => a.frequency_hz - b.frequency_hz);

  return {
    peaks,
    nulls,
    list: {
      frequency_range_hz: [range[0], range[1]],
      thresholds: { peak_db: thresholds.peak_db, null_db: thresholds.null_db },
      issues
    }
  };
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
  const bass = bandStats(fr, FREQUENCY_RANGES.bass);
  const midrange = bandStats(fr, FREQUENCY_RANGES.midrange);
  const treble = bandStats(fr, FREQUENCY_RANGES.treble);

  // The stored quick-stats keys still say "variance"; the value is the band range.
  return {
    bass_avg_db: bass.average_db,
    midrange_avg_db: midrange.average_db,
    treble_avg_db: treble.average_db,
    variance_20_200hz_db: bass.range_db,
    variance_200_2000hz_db: midrange.range_db,
    variance_2000_20000hz_db: treble.range_db
  };
}
