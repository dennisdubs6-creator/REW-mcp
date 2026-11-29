/**
 * Tool: rew_analyze_room_modes
 * 
 * Analyzes measurement for room modes, peaks, and nulls.
 */

import { z } from 'zod';
import { measurementStore, measurementNotFound } from '../store/measurement.js';
import {
  detectIssues,
  calculateTheoreticalModes,
  correlatePeaksWithModes,
  correlateNullsWithModes,
  assessModeDistribution,
  markDetectedModes,
  assessCauses,
  causePlacement
} from '../analysis/index.js';
import { adviseOnFeature } from '../interpretation/feature-advice.js';
import { nullAsIssue, peakAsIssue } from '../interpretation/peaks-nulls-interpret.js';
import { DETECTION_THRESHOLDS, FREQUENCY_RANGES } from '../analysis/rules.js';
import type { ToolResponse, DetectedPeak, DetectedNull, TheoreticalMode } from '../types/index.js';
import type { IssueList } from '../types/issues.js';
import type { GuardrailFields } from '../types/guardrails.js';
import type { SignalToNoise } from '../types/signal-to-noise.js';
import { signalToNoiseOf } from '../analysis/signal-to-noise.js';
import { guardrailFields } from '../interpretation/guardrails.js';
import { RoomDimensionsInputSchema, positionsEvidence, resolvePlacement, roomDimensionsInMetres } from './room-dimensions.js';
import type { RoomPositionsUsed } from './room-dimensions.js';

// Input schema
export const RoomModesInputSchema = z.object({
  measurement_id: z.string().min(1),
  room_dimensions: RoomDimensionsInputSchema.optional(),
  analysis_options: z.object({
    peak_threshold_db: z.number().min(1).max(20).default(DETECTION_THRESHOLDS.peak_db),
    null_threshold_db: z.number().min(-30).max(-1).default(DETECTION_THRESHOLDS.null_db),
    frequency_range_hz: z.tuple([
      z.number().min(1).max(1000),
      z.number().min(1).max(1000)
    ]).default([FREQUENCY_RANGES.modal[0], FREQUENCY_RANGES.modal[1]])
  }).optional()
}).strict();

export type RoomModesInput = z.infer<typeof RoomModesInputSchema>;

export interface RoomModesResult extends GuardrailFields {
  measurement_id: string;
  analysis_type: 'room_mode_analysis';
  analysis_confidence: string;
  /** The shared issue list over this tool's frequency range (the modal region by default). */
  detected_issues: IssueList;
  /** The measurement's per-band signal-to-noise; null depths are checked against it. */
  signal_to_noise: SignalToNoise;
  /** The speaker and listener positions the causes were graded with, as given. */
  room_positions_used?: RoomPositionsUsed;
  detected_peaks: DetectedPeak[];
  detected_nulls: DetectedNull[];
  theoretical_room_modes?: TheoreticalMode[];
  mode_distribution_assessment?: ReturnType<typeof assessModeDistribution>;
  summary: {
    total_peaks_detected: number;
    total_nulls_detected: number;
    modes_correlated: number;
    /** Peaks near a mode where mode density makes a chance match likely. */
    correlations_not_informative: number;
    primary_issues: string[];
    glm_addressable_issues: number;
    placement_sensitive_issues: number;
    recommended_priority: Array<{
      priority: number;
      issue: string;
      action: string;
      reasoning: string;
    }>;
  };
}

/**
 * Execute room modes analysis tool
 */
export async function executeRoomModes(input: RoomModesInput): Promise<ToolResponse<RoomModesResult>> {
  try {
    const validated = RoomModesInputSchema.parse(input);
    
    // Get measurement
    const measurement = measurementStore.get(validated.measurement_id);
    if (!measurement) {
      return measurementNotFound(validated.measurement_id);
    }
    
    // Check we have frequency response data
    if (measurement.frequency_response.frequencies_hz.length === 0) {
      return {
        status: 'error',
        error_type: 'insufficient_data',
        message: 'Measurement does not contain frequency response data',
        suggestion: 'This analysis requires frequency response data'
      };
    }
    
    const options = validated.analysis_options;
    const freqRange: [number, number] = options?.frequency_range_hz ?? [FREQUENCY_RANGES.modal[0], FREQUENCY_RANGES.modal[1]];

    // Detect peaks and nulls (shared rules unless the caller overrides them)
    const signalToNoise = signalToNoiseOf(measurement);
    const detected = detectIssues(measurement.frequency_response, freqRange, {
      peak_db: options?.peak_threshold_db ?? DETECTION_THRESHOLDS.peak_db,
      null_db: options?.null_threshold_db ?? DETECTION_THRESHOLDS.null_db
    }, signalToNoise);
    const { peaks } = detected;
    let nulls = detected.nulls;
    
    // Calculate theoretical modes if room dimensions provided
    let theoreticalModes: TheoreticalMode[] | undefined;
    let correlatedPeaks = peaks;
    let modeDistribution;

    // Converted to metres once, here; every analysis below takes metres
    const dimensionsM = roomDimensionsInMetres(validated.room_dimensions);
    const placement = resolvePlacement(validated.room_dimensions, measurement.metadata.speaker_id);
    if (dimensionsM) {
      theoreticalModes = calculateTheoreticalModes(dimensionsM, freqRange[1]);

      // Only matches unlikely to be chance get mode_correlation; every peak gets an assessment.
      // With positions, only the modes they make a plausible cause are compared.
      const positions = placement.status === 'used' ? placement.placement : undefined;
      correlatedPeaks = correlatePeaksWithModes(peaks, dimensionsM, positions);
      nulls = correlateNullsWithModes(nulls, dimensionsM, positions);
      modeDistribution = assessModeDistribution(dimensionsM);
      markDetectedModes(theoreticalModes, correlatedPeaks);
    }

    // Candidate causes of every peak and null, graded from the evidence given
    const placed = causePlacement(placement.status === 'used' ? placement.placement : undefined, dimensionsM, measurement.impulse_response);
    correlatedPeaks = correlatedPeaks.map(p => ({ ...p, causes: assessCauses({ kind: 'peak', frequency_hz: p.frequency_hz }, dimensionsM, placed) }));
    nulls = nulls.map(n => ({
      ...n,
      causes: assessCauses(
        { kind: 'null', frequency_hz: n.frequency_hz, depth_db: n.depth_db, depth_is_lower_bound: n.depth_is_lower_bound },
        dimensionsM,
        placed
      )
    }));

    // Analyze results (use correlatedPeaks so mode correlation & classification are preserved)
    const modesCorrelated = correlatedPeaks.filter(p => p.mode_correlation).length;
    const correlationsNotInformative = correlatedPeaks.filter(
      p => p.mode_correlation_assessment?.status === 'not_informative'
    ).length;
    const glmAddressable = [...correlatedPeaks, ...nulls].filter(p => p.glm_addressable).length;
    const placementSensitive = correlatedPeaks.filter(p => p.classification?.type.includes('Room mode')).length +
                               nulls.filter(n => n.frequency_hz < 200).length;
    
    // Generate recommendations
    const primaryIssues: string[] = [];
    const recommendations: Array<{
      priority: number;
      issue: string;
      action: string;
      reasoning: string;
    }> = [];
    
    let priority = 1;
    
    // Significant peaks (from correlatedPeaks so mode_correlation and classification are available)
    const significantPeaks = correlatedPeaks.filter(p => p.severity === 'significant');
    if (significantPeaks.length > 0) {
      primaryIssues.push(`${significantPeaks.length} significant peak(s) detected`);
      for (const peak of significantPeaks.slice(0, 3)) {
        recommendations.push({
          priority: priority++,
          issue: `Peak at ${peak.frequency_hz.toFixed(1)} Hz (${peak.deviation_db.toFixed(1)} dB)`,
          action: adviseOnFeature(peakAsIssue(peak), peak.causes!).action,
          reasoning: peak.causes!.explanation
        });
      }
    }
    
    // Significant nulls
    const significantNulls = nulls.filter(n => n.severity === 'significant');
    if (significantNulls.length > 0) {
      primaryIssues.push(`${significantNulls.length} significant null(s) detected`);
      for (const nullItem of significantNulls.slice(0, 3)) {
        recommendations.push({
          priority: priority++,
          issue: `Null at ${nullItem.frequency_hz.toFixed(1)} Hz (${nullItem.depth_is_lower_bound ? 'at least ' : ''}` +
            `${nullItem.depth_db.toFixed(1)} dB deep)`,
          action: adviseOnFeature(nullAsIssue(nullItem), nullItem.causes!).action,
          reasoning: nullItem.causes!.explanation
        });
      }
    }
    
    if (primaryIssues.length === 0) {
      primaryIssues.push('No significant peaks or nulls detected');
    }
    
    // Determine confidence
    const confidence = measurement.data_quality.confidence;
    
    const result: RoomModesResult = {
      measurement_id: validated.measurement_id,
      analysis_type: 'room_mode_analysis',
      analysis_confidence: confidence,
      detected_issues: detected.list,
      signal_to_noise: signalToNoise,
      ...(placement.status === 'used' && { room_positions_used: placement.positions_used }),
      detected_peaks: correlatedPeaks,
      detected_nulls: nulls,
      theoretical_room_modes: theoreticalModes,
      mode_distribution_assessment: modeDistribution,
      summary: {
        total_peaks_detected: peaks.length,
        total_nulls_detected: nulls.length,
        modes_correlated: modesCorrelated,
        correlations_not_informative: correlationsNotInformative,
        primary_issues: primaryIssues,
        glm_addressable_issues: glmAddressable,
        placement_sensitive_issues: placementSensitive,
        recommended_priority: recommendations
      },
      ...guardrailFields({
        frequencyResponses: [measurement],
        listeningPosition: measurement,
        roomDimensionsGiven: dimensionsM !== undefined,
        roomPositions: positionsEvidence(placement),
        causes: [...correlatedPeaks, ...nulls].map(f => f.causes),
        features: detected.list.issues,
        nullNoise: { measurementId: measurement.id, signalToNoise, nulls },
        gaps: placement.status === 'not_used' ? [placement.limitation] : []
      })
    };
    
    return {
      status: 'success',
      data: result
    };
    
  } catch (error) {
    if (error instanceof z.ZodError) {
      return {
        status: 'error',
        error_type: 'validation_error',
        message: `Invalid input: ${error.errors.map(e => `${e.path.join('.')}: ${e.message}`).join(', ')}`
      };
    }
    
    return {
      status: 'error',
      error_type: 'internal_error',
      message: error instanceof Error ? error.message : 'Unknown error'
    };
  }
}
