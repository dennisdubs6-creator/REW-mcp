/**
 * Room Modes Interpretation
 *
 * Wraps room-modes analysis with plain language summaries and recommendations.
 * Correlates theoretical modes with detected peaks when provided.
 */

import type {
  TheoreticalMode,
  RoomDimensions,
  DetectedPeak,
  ConfidenceLevel,
  Severity
} from '../types/index.js';
import type { InterpretedResult, Recommendation, Fixability } from './types.js';
import {
  calculateTheoreticalModes,
  correlatePeaksWithModes,
  calculateSchroederFrequency,
  assessModeDistribution,
  markDetectedModes
} from '../analysis/room-modes.js';

export interface RoomModesData {
  theoretical_modes: TheoreticalMode[];
  schroeder_frequency_hz?: number;
  mode_spacing_quality?: 'good' | 'fair' | 'poor';
  /** How the mode-spacing rating was reached. */
  mode_spacing_basis?: string;
  problematic_clusters?: Array<{ frequencies_hz: number[]; severity: Severity }>;
  mode_gaps?: Array<{ range_hz: [number, number]; severity: Severity }>;
  /** Every peak, each with a `mode_correlation_assessment`; only matches unlikely to be chance carry `mode_correlation`. */
  correlated_peaks?: DetectedPeak[];
  dimensions_provided: boolean;
}

const CONFIDENCE_RANK: Record<ConfidenceLevel, number> = { uncertain: 0, low: 1, medium: 2, high: 3 };

const FEET_TO_METERS = 0.3048;

/**
 * Interpret room modes analysis with dimension correlation when available.
 *
 * @param peaks - Detected frequency response peaks
 * @param dimensions - Room dimensions (in feet by default to match MCP tool schemas; pass units: 'meters' for metric)
 * @param rt60 - Optional RT60 in seconds (defaults to 0.3s)
 * @param units - Units of dimensions ('feet' | 'meters', default 'feet')
 */
export function interpretRoomModes(
  peaks: DetectedPeak[],
  dimensions?: RoomDimensions,
  rt60?: number,
  units: 'feet' | 'meters' = 'feet'
): InterpretedResult<RoomModesData> {
  const hasDimensions = !!dimensions;

  // Calculate theoretical modes if dimensions provided
  let theoreticalModes: TheoreticalMode[] = [];
  let schroederFreq: number | undefined;
  let modeSpacingQuality: 'good' | 'fair' | 'poor' | undefined;
  let modeSpacingBasis: string | undefined;
  let problematicClusters: Array<{ frequencies_hz: number[]; severity: Severity }> | undefined;
  let modeGaps: Array<{ range_hz: [number, number]; severity: Severity }> | undefined;
  let correlatedPeaks: DetectedPeak[] | undefined;

  if (hasDimensions && dimensions) {
    const dimensionsMeters: RoomDimensions = units === 'feet'
      ? {
          length: dimensions.length * FEET_TO_METERS,
          width: dimensions.width * FEET_TO_METERS,
          height: dimensions.height * FEET_TO_METERS
        }
      : dimensions;

    theoreticalModes = calculateTheoreticalModes(dimensionsMeters, 300);
    schroederFreq = calculateSchroederFrequency(dimensionsMeters, rt60 ?? 0.3);
    const distribution = assessModeDistribution(dimensionsMeters);
    modeSpacingQuality = distribution.mode_spacing_quality;
    modeSpacingBasis = distribution.basis;
    problematicClusters = distribution.problematic_clusters;
    modeGaps = distribution.mode_gaps;
    correlatedPeaks = correlatePeaksWithModes(peaks, dimensionsMeters);
    markDetectedModes(theoreticalModes, correlatedPeaks);
  }

  // Build data result
  const data: RoomModesData = {
    theoretical_modes: theoreticalModes,
    schroeder_frequency_hz: schroederFreq,
    mode_spacing_quality: modeSpacingQuality,
    mode_spacing_basis: modeSpacingBasis,
    problematic_clusters: problematicClusters,
    mode_gaps: modeGaps,
    correlated_peaks: correlatedPeaks,
    dimensions_provided: hasDimensions
  };

  // Generate summary
  const summary = generateSummary(data, peaks);

  // Generate recommendations
  const recommendations = generateRecommendations(data);

  // Determine overall severity
  const severity = calculateSeverity(data, peaks);

  const confidence = calculateConfidence(data);

  return {
    data,
    summary,
    recommendations,
    severity,
    confidence
  };
}

/**
 * Generate plain language summary
 */
function generateSummary(data: RoomModesData, peaks: DetectedPeak[]): string {
  if (!data.dimensions_provided) {
    const lowPeaks = peaks.filter(p => p.frequency_hz < 200);
    return `Found ${lowPeaks.length} low frequency peaks (<200Hz) that may be room modes. ` +
           `Provide room dimensions for theoretical mode calculation and correlation analysis.`;
  }

  const {
    theoretical_modes,
    schroeder_frequency_hz,
    mode_spacing_quality,
    problematic_clusters,
    mode_gaps,
    correlated_peaks
  } = data;

  const axialCount = theoretical_modes.filter(m => m.mode_type === 'axial').length;
  const tangentialCount = theoretical_modes.filter(m => m.mode_type === 'tangential').length;
  const obliqueCount = theoretical_modes.filter(m => m.mode_type === 'oblique').length;

  const correlatedCount = correlated_peaks?.filter(p => p.mode_correlation).length ?? 0;
  const notInformative = correlated_peaks?.filter(
    p => p.mode_correlation_assessment?.status === 'not_informative'
  ) ?? [];

  let summary = `Room has ${axialCount} axial modes, ${tangentialCount} tangential modes`;
  if (obliqueCount > 0) {
    summary += `, and ${obliqueCount} oblique modes`;
  }
  summary += ` below 300 Hz. `;

  if (schroeder_frequency_hz) {
    summary += `Schroeder frequency is ${Math.round(schroeder_frequency_hz)} Hz ` +
              `(below this, room modes dominate the response). `;
  }

  const peakCount = correlated_peaks?.length ?? 0;
  if (correlatedCount > 0) {
    summary += `${correlatedCount} of ${peakCount} detected peaks match an axial or low-order tangential mode ` +
              `closely enough that a chance match is unlikely. `;
  }
  if (notInformative.length > 0) {
    const frequencies = notInformative.map(p => `${Math.round(p.frequency_hz)} Hz`).join(', ');
    summary += `Mode correlation is not informative for ${notInformative.length} peak(s) (${frequencies}): ` +
              `modes are so dense there that a random frequency would match one by chance. `;
  }

  if (mode_spacing_quality) {
    const significantClusters = problematic_clusters?.filter(c => c.severity === 'significant').length ?? 0;
    const coincidentClusters = problematic_clusters?.length ?? 0;
    const wideGaps = mode_gaps?.filter(g => g.severity !== 'minor').length ?? 0;
    if (mode_spacing_quality === 'poor') {
      summary += `Mode distribution quality is POOR - `;
      if (coincidentClusters > 0) {
        summary += `${coincidentClusters} groups of coincident axial modes` +
                  (significantClusters > 0 ? ` (${significantClusters} where all three dimensions coincide)` : '') +
                  `. `;
      }
      if (wideGaps > 0) {
        summary += `${wideGaps} wide gaps between axial modes. `;
      }
    } else if (mode_spacing_quality === 'fair') {
      summary += `Mode distribution quality is FAIR - some coincident axial modes or wide gaps. `;
    } else {
      summary += `Mode distribution quality is GOOD - axial modes are spread without major coincidences. `;
    }
  }

  return summary;
}

/**
 * Generate recommendations based on mode analysis
 */
function generateRecommendations(data: RoomModesData): Recommendation[] {
  const recommendations: Recommendation[] = [];

  if (!data.dimensions_provided) {
    return [{
      finding: 'Room dimensions not provided',
      action: 'Measure room dimensions (length, width, height) for theoretical mode calculation',
      expected_impact: 'Enables correlation of detected peaks with theoretical modes',
      severity: 'minor',
      priority: 1,
      fixability: 'placement' as Fixability,
      category: 'room_modes'
    }];
  }

  const { problematic_clusters, mode_gaps, correlated_peaks } = data;

  // Recommend treatment for significant mode clusters
  if (problematic_clusters && problematic_clusters.length > 0) {
    const significantClusters = problematic_clusters.filter(
      c => c.severity === 'significant'
    );

    if (significantClusters.length > 0) {
      const cluster = significantClusters[0];
      const frequencies = cluster.frequencies_hz;
      const avgFreq = Math.round(frequencies.reduce((a, b) => a + b, 0) / frequencies.length);

      recommendations.push({
        finding: `Cluster of ${frequencies.length} coincident axial modes around ${avgFreq} Hz`,
        action: `Consider bass traps for mode cluster around ${avgFreq} Hz (${frequencies.length} modes)`,
        expected_impact: 'Bass traps can reduce modal ringing by 3-6 dB',
        severity: cluster.severity,
        priority: recommendations.length + 1,
        fixability: 'treatment' as Fixability,
        category: 'room_modes'
      });
    }
  }

  // Recommend repositioning for correlated modal peaks
  const significantModalPeaks = correlated_peaks?.filter(
    p => p.mode_correlation && p.severity === 'significant'
  ) ?? [];

  if (significantModalPeaks.length > 0) {
    recommendations.push({
      finding: `Significant peaks matching room modes at ${significantModalPeaks.slice(0, 3).map(p => `${p.frequency_hz.toFixed(0)} Hz`).join(', ')}`,
      action: 'Adjust speaker or listening position to minimize modal peak impact',
      expected_impact: 'Position changes can reduce modal peaks by 3-10 dB at specific frequencies',
      severity: 'significant',
      priority: recommendations.length + 1,
      fixability: 'placement' as Fixability,
      category: 'room_modes'
    });
  }

  // Inform about mode gaps
  if (mode_gaps && mode_gaps.length > 0) {
    const significantGaps = mode_gaps.filter(g => g.severity === 'significant');
    if (significantGaps.length > 0) {
      const gap = significantGaps[0];
      const range = `${Math.round(gap.range_hz[0])}-${Math.round(gap.range_hz[1])} Hz`;
      recommendations.push({
        finding: `Large mode gap between ${range}`,
        action: `Check for uneven bass between ${range} when listening; the gap comes from the room's dimensions and no placement or EQ change removes it`,
        expected_impact: 'This gap may result in uneven bass response - informational only',
        severity: gap.severity,
        priority: recommendations.length + 1,
        fixability: 'unfixable' as Fixability,
        category: 'room_modes'
      });
    }
  }

  return recommendations;
}

/**
 * Confidence of the room-mode interpretation. With dimensions it is that of
 * the strongest mode match, or 'medium' when no peak matched (theoretical
 * modes assume an ideal rigid rectangular room).
 */
function calculateConfidence(data: RoomModesData): ConfidenceLevel {
  if (!data.dimensions_provided) return 'medium';
  const matchConfidences = (data.correlated_peaks ?? [])
    .map(p => p.mode_correlation?.confidence)
    .filter((c): c is ConfidenceLevel => c !== undefined);
  if (matchConfidences.length === 0) return 'medium';
  return matchConfidences.reduce((best, c) => (CONFIDENCE_RANK[c] > CONFIDENCE_RANK[best] ? c : best));
}

/**
 * Calculate overall severity from mode analysis
 */
function calculateSeverity(data: RoomModesData, _peaks: DetectedPeak[]): Severity {
  if (!data.dimensions_provided) {
    // Can't assess without dimensions
    return 'minor';
  }

  const { mode_spacing_quality, correlated_peaks } = data;

  // Check mode distribution quality
  if (mode_spacing_quality === 'poor') {
    return 'significant';
  }

  // Check for significant correlated peaks
  const significantModalPeaks = correlated_peaks?.filter(
    p => p.mode_correlation && p.severity === 'significant'
  ).length ?? 0;

  if (significantModalPeaks >= 3) {
    return 'significant';
  } else if (significantModalPeaks >= 1) {
    return 'moderate';
  }

  if (mode_spacing_quality === 'fair') {
    return 'moderate';
  }

  return 'minor';
}
