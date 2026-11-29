/**
 * Room Mode Calculation and Analysis
 * 
 * Calculates theoretical room modes and correlates with detected peaks.
 */

import type { TheoreticalMode, RoomDimensions, DetectedPeak, ModeCorrelation } from '../types/index.js';

// Constants
const SPEED_OF_SOUND = 343; // m/s at 20°C
const MODE_CLUSTER_THRESHOLD_HZ = 5; // Modes within 5 Hz are considered clustered
const MODE_GAP_THRESHOLD_HZ = 15; // Gaps larger than 15 Hz are flagged
const MODE_GAP_SIGNIFICANT_HZ = 30; // Gaps larger than 30 Hz are significant
const MODE_GAP_MODERATE_HZ = 20; // Gaps larger than 20 Hz are moderate

/**
 * Calculate axial modes for a single dimension (in meters)
 */
function calculateAxialModes(dimension: number, maxFreq: number, dimensionName: string): TheoreticalMode[] {
  const modes: TheoreticalMode[] = [];
  if (!isFinite(dimension) || dimension <= 0 || !isFinite(maxFreq) || maxFreq <= 0) {
    return modes;
  }

  const maxOrder = Math.min(200, Math.floor((2 * dimension * maxFreq) / SPEED_OF_SOUND));
  for (let order = 1; order <= maxOrder; order++) {
    const frequency = (order * SPEED_OF_SOUND) / (2 * dimension);
    if (frequency > maxFreq) break;

    modes.push({
      frequency_hz: frequency,
      mode_type: 'axial',
      dimension: dimensionName,
      order,
      detected_in_measurement: false
    });
  }

  return modes;
}

/**
 * Calculate tangential modes (dimensions in meters)
 */
function calculateTangentialModes(
  dim1: number,
  dim2: number,
  maxFreq: number,
  dimNames: [string, string]
): TheoreticalMode[] {
  const modes: TheoreticalMode[] = [];
  if (!isFinite(dim1) || dim1 <= 0 || !isFinite(dim2) || dim2 <= 0 || !isFinite(maxFreq) || maxFreq <= 0) {
    return modes;
  }

  const maxN1 = Math.min(50, Math.floor((2 * dim1 * maxFreq) / SPEED_OF_SOUND));
  const maxN2 = Math.min(50, Math.floor((2 * dim2 * maxFreq) / SPEED_OF_SOUND));

  for (let n1 = 1; n1 <= maxN1; n1++) {
    for (let n2 = 1; n2 <= maxN2; n2++) {
      const frequency = (SPEED_OF_SOUND / 2) * Math.sqrt(
        Math.pow(n1 / dim1, 2) + Math.pow(n2 / dim2, 2)
      );

      if (frequency > maxFreq) break;

      modes.push({
        frequency_hz: frequency,
        mode_type: 'tangential',
        dimension: `${dimNames[0]}-${dimNames[1]}`,
        order: n1 * 10 + n2, // Simple encoding
        detected_in_measurement: false
      });
    }
  }

  return modes;
}

/**
 * Calculate oblique modes (dimensions in meters)
 */
function calculateObliqueModes(
  dimensions: RoomDimensions,
  maxFreq: number
): TheoreticalMode[] {
  const modes: TheoreticalMode[] = [];
  const { length, width, height } = dimensions;
  if (
    !isFinite(length) || length <= 0 ||
    !isFinite(width) || width <= 0 ||
    !isFinite(height) || height <= 0 ||
    !isFinite(maxFreq) || maxFreq <= 0
  ) {
    return modes;
  }

  const maxNx = Math.min(20, Math.floor((2 * length * maxFreq) / SPEED_OF_SOUND));
  const maxNy = Math.min(20, Math.floor((2 * width * maxFreq) / SPEED_OF_SOUND));
  const maxNz = Math.min(20, Math.floor((2 * height * maxFreq) / SPEED_OF_SOUND));

  for (let nx = 1; nx <= maxNx; nx++) {
    for (let ny = 1; ny <= maxNy; ny++) {
      for (let nz = 1; nz <= maxNz; nz++) {
        const frequency = (SPEED_OF_SOUND / 2) * Math.sqrt(
          Math.pow(nx / length, 2) +
          Math.pow(ny / width, 2) +
          Math.pow(nz / height, 2)
        );

        if (frequency > maxFreq) break;

        modes.push({
          frequency_hz: frequency,
          mode_type: 'oblique',
          dimension: 'L-W-H',
          order: nx * 100 + ny * 10 + nz,
          detected_in_measurement: false
        });
      }
    }
  }

  return modes;
}

/**
 * Calculate all theoretical room modes (dimensions in meters)
 */
export function calculateTheoreticalModes(
  dimensions: RoomDimensions,
  maxFrequency: number = 300
): TheoreticalMode[] {
  const modes: TheoreticalMode[] = [];

  // Axial modes (strongest)
  modes.push(...calculateAxialModes(dimensions.length, maxFrequency, 'Length'));
  modes.push(...calculateAxialModes(dimensions.width, maxFrequency, 'Width'));
  modes.push(...calculateAxialModes(dimensions.height, maxFrequency, 'Height'));

  // Tangential modes (medium strength)
  modes.push(...calculateTangentialModes(dimensions.length, dimensions.width, maxFrequency, ['Length', 'Width']));
  modes.push(...calculateTangentialModes(dimensions.length, dimensions.height, maxFrequency, ['Length', 'Height']));
  modes.push(...calculateTangentialModes(dimensions.width, dimensions.height, maxFrequency, ['Width', 'Height']));

  // Oblique modes (weakest; cap at 200 Hz to keep mode count practical)
  modes.push(...calculateObliqueModes(dimensions, Math.min(maxFrequency, 200)));

  // Sort by frequency
  modes.sort((a, b) => a.frequency_hz - b.frequency_hz);

  return modes;
}

const MODE_TYPE_PRIORITY: Record<TheoreticalMode['mode_type'], number> = {
  axial: 0,
  tangential: 1,
  oblique: 2
};

/**
 * Correlate a peak with theoretical modes
 */
export function correlatePeakWithModes(
  peakFreq: number,
  theoreticalModes: TheoreticalMode[],
  tolerancePercent: number = 5
): ModeCorrelation | undefined {
  let bestMatch: { mode: TheoreticalMode; errorPercent: number } | null = null;

  for (const mode of theoreticalModes) {
    if (mode.frequency_hz <= 0) continue;
    const error = Math.abs(peakFreq - mode.frequency_hz);
    const errorPercent = (error / mode.frequency_hz) * 100;

    if (errorPercent <= tolerancePercent) {
      if (!bestMatch) {
        bestMatch = { mode, errorPercent };
      } else {
        const diff = errorPercent - bestMatch.errorPercent;
        // Prefer closer frequency match; break near-ties (<0.25%) by acoustic strength (axial > tangential > oblique)
        if (
          diff < -0.25 ||
          (Math.abs(diff) <= 0.25 &&
            (MODE_TYPE_PRIORITY[mode.mode_type] < MODE_TYPE_PRIORITY[bestMatch.mode.mode_type] ||
              (MODE_TYPE_PRIORITY[mode.mode_type] === MODE_TYPE_PRIORITY[bestMatch.mode.mode_type] &&
                errorPercent < bestMatch.errorPercent)))
        ) {
          bestMatch = { mode, errorPercent };
        }
      }
    }
  }

  if (bestMatch) {
    return {
      theoretical_mode_hz: bestMatch.mode.frequency_hz,
      mode_type: bestMatch.mode.mode_type,
      dimension: bestMatch.mode.dimension,
      order: bestMatch.mode.order,
      match_error_percent: bestMatch.errorPercent
    };
  }

  return undefined;
}

/**
 * Correlate all peaks with modes
 */
export function correlatePeaksWithModes(
  peaks: DetectedPeak[],
  theoreticalModes: TheoreticalMode[]
): DetectedPeak[] {
  return peaks.map(peak => {
    const correlation = correlatePeakWithModes(peak.frequency_hz, theoreticalModes);
    
    if (correlation) {
      return {
        ...peak,
        mode_correlation: correlation,
        classification: {
          type: `Room mode (${correlation.mode_type})`,
          confidence: correlation.match_error_percent < 2 ? 'high' : 'medium',
          reasoning: `Matches theoretical ${correlation.dimension} mode #${correlation.order} at ${correlation.theoretical_mode_hz.toFixed(1)} Hz (${correlation.match_error_percent.toFixed(1)}% error)`
        }
      };
    }
    
    return peak;
  });
}

/**
 * Calculate Schroeder frequency
 * Below this frequency, room modes dominate; above it, the room is more diffuse
 */
export function calculateSchroederFrequency(
  dimensions: RoomDimensions,
  rt60: number = 0.3 // Default RT60 in seconds
): number {
  const volume = dimensions.length * dimensions.width * dimensions.height;
  if (!isFinite(volume) || volume <= 0 || !isFinite(rt60) || rt60 <= 0) {
    return 0;
  }
  return 2000 * Math.sqrt(rt60 / volume);
}

/**
 * Assess mode distribution quality
 */
export function assessModeDistribution(
  theoreticalModes: TheoreticalMode[]
): {
  mode_spacing_quality: 'good' | 'fair' | 'poor';
  problematic_clusters: Array<{ frequencies_hz: number[]; severity: 'significant' | 'moderate' | 'minor' }>;
  mode_gaps: Array<{ range_hz: [number, number]; severity: 'significant' | 'moderate' | 'minor' }>;
} {
  // Focus on modes below 200 Hz where they're most problematic
  const lowModes = theoreticalModes.filter(m => m.frequency_hz < 200);
  
  const clusters: Array<{ frequencies_hz: number[]; severity: 'significant' | 'moderate' | 'minor' }> = [];
  const gaps: Array<{ range_hz: [number, number]; severity: 'significant' | 'moderate' | 'minor' }> = [];
  
  // Detect clusters (modes within MODE_CLUSTER_THRESHOLD_HZ)
  for (let i = 0; i < lowModes.length - 1; i++) {
    const cluster: number[] = [lowModes[i].frequency_hz];
    let j = i + 1;
    
    while (j < lowModes.length && lowModes[j].frequency_hz - lowModes[j - 1].frequency_hz < MODE_CLUSTER_THRESHOLD_HZ) {
      cluster.push(lowModes[j].frequency_hz);
      j++;
    }
    
    if (cluster.length >= 3) {
      clusters.push({
        frequencies_hz: cluster,
        severity: cluster.length >= 5 ? 'significant' : 'moderate'
      });
      i = j - 1; // Skip processed modes
    }
  }
  
  // Detect gaps (> MODE_GAP_THRESHOLD_HZ between modes)
  for (let i = 0; i < lowModes.length - 1; i++) {
    const gap = lowModes[i + 1].frequency_hz - lowModes[i].frequency_hz;
    
    if (gap > MODE_GAP_THRESHOLD_HZ) {
      gaps.push({
        range_hz: [lowModes[i].frequency_hz, lowModes[i + 1].frequency_hz],
        severity: gap > MODE_GAP_SIGNIFICANT_HZ ? 'significant' 
          : gap > MODE_GAP_MODERATE_HZ ? 'moderate' 
          : 'minor'
      });
    }
  }
  
  // Overall assessment
  let quality: 'good' | 'fair' | 'poor' = 'good';
  
  if (clusters.filter(c => c.severity === 'significant').length > 0 || gaps.filter(g => g.severity === 'significant').length > 0) {
    quality = 'poor';
  } else if (clusters.length > 2 || gaps.length > 3) {
    quality = 'fair';
  }
  
  return {
    mode_spacing_quality: quality,
    problematic_clusters: clusters,
    mode_gaps: gaps
  };
}
