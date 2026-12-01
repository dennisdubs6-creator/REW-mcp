/**
 * Tool: rew_optimize_room
 *
 * Multi-action optimization guidance tool providing recommendations,
 * validation, and progress tracking for room optimization workflow.
 */

import { z } from 'zod';
import { resolveMeasurement, MEASUREMENT_ID_HINT } from './resolve-measurement.js';
import { tuiEventBus } from '../events/index.js';
import { detectPeaks, detectNulls } from '../analysis/peaks-nulls.js';
import { analyzeSubIntegration } from '../analysis/sub-integration.js';
import { prioritizeIssues } from '../interpretation/prioritization.js';
import { buildResponseIssues, type ResponseIssue } from '../interpretation/response-issues.js';
import { calculateTheoreticalModes } from '../analysis/room-modes.js';
import {
  generatePlacementRecommendation,
  generateSubRecommendation,
  generateListeningPositionRecommendation,
  generateRoomModeRecommendation
} from '../optimization/recommendations.js';
import {
  validateAdjustment,
  needsTargetFrequency,
  type ValidationResult,
  type TargetIssue
} from '../optimization/validation.js';
import {
  evaluateSuccessCriteria,
  type SuccessCriteriaResult
} from '../optimization/success-criteria.js';
import type { ToolResponse } from '../types/index.js';
import { roomDimensionsInMetres } from '../analysis/units.js';
import {
  RoomDimensionsInputSchema,
  SpeakerBoundaryDistancesInputSchema,
  DIAGNOSIS_BAND,
  diagnosisContext
} from './room-dimensions.js';
import type { IssueInput } from '../interpretation/types.js';
import type { PlacementRecommendation } from '../optimization/types.js';

// ============================================================================
// Input Schema
// ============================================================================

export const OptimizeRoomInputSchema = z.object({
  action: z.enum(['get_recommendation', 'validate_adjustment', 'check_progress'])
    .describe('Action to perform'),

  // Common parameters
  measurement_id: z.string()
    .describe('Current/post measurement ID'),

  // For validation action
  pre_measurement_id: z.string().optional()
    .describe('Pre-adjustment measurement for validation'),
  target_frequency_hz: z.number().optional()
    .describe('Frequency of issue being validated'),
  target_category: z.string().optional()
    .describe('Category of issue being validated, as reported by get_recommendation (peak, room_modes, null, sbir, sbir_candidate, sub_integration, lr_symmetry)'),

  // For recommendation and progress
  session_id: z.string().optional()
    .describe('Session ID for tracking optimization workflow'),
  left_measurement_id: z.string().optional()
    .describe('Left channel measurement for L/R analysis'),
  right_measurement_id: z.string().optional()
    .describe('Right channel measurement for L/R analysis'),
  sub_measurement_id: z.string().optional()
    .describe('Subwoofer measurement for integration analysis'),
  room_dimensions: RoomDimensionsInputSchema.optional()
    .describe("Room dimensions for listening position recommendations. State the unit explicitly: unit 'm' or 'ft'."),
  speaker_boundary_distances: SpeakerBoundaryDistancesInputSchema.optional()
    .describe("Measured distances from the front of the woofer of the speaker in measurement_id to nearby boundaries (wall behind it, nearest side wall, floor, ceiling), with unit 'm' or 'ft'. Confirms or rules out boundary interference (SBIR) for a null; without them such a null is reported as a candidate only.")
});

export type OptimizeRoomInput = z.infer<typeof OptimizeRoomInputSchema>;

// ============================================================================
// Output Types
// ============================================================================

export interface GetRecommendationResult {
  recommendation: PlacementRecommendation;
  priority_rank: number;
  total_issues: number;
  next_steps: string;
}

export type ValidateAdjustmentResult = ValidationResult;

export type CheckProgressResult = SuccessCriteriaResult;

export type OptimizeRoomResult =
  | GetRecommendationResult
  | ValidateAdjustmentResult
  | CheckProgressResult;

// ============================================================================
// Main Execute Function
// ============================================================================

/**
 * Execute optimization guidance tool
 */
export async function executeOptimizeRoom(
  input: OptimizeRoomInput
): Promise<ToolResponse<OptimizeRoomResult>> {
  try {
    const validated = OptimizeRoomInputSchema.parse(input);

    switch (validated.action) {
      case 'get_recommendation':
        return await getRecommendation(validated);

      case 'validate_adjustment':
        return await validateAdjustmentAction(validated);

      case 'check_progress':
        return await checkProgressAction(validated);

      default:
        return {
          status: 'error',
          error_type: 'validation_error',
          message: `Unknown action: ${(validated as any).action}`
        };
    }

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

// ============================================================================
// Action: get_recommendation
// ============================================================================

/**
 * Get single prioritized recommendation for next optimization step.
 *
 * One recommendation at a time per scientific approach:
 * "suggest, measure, evaluate, then next"
 */
async function getRecommendation(
  input: OptimizeRoomInput
): Promise<ToolResponse<GetRecommendationResult>> {
  // Get primary measurement
  const measurement = await resolveMeasurement(input.measurement_id);
  if (!measurement) {
    return {
      status: 'error',
      error_type: 'measurement_not_found',
      message: `Measurement '${input.measurement_id}' not found. ${MEASUREMENT_ID_HINT}`
    };
  }

  // Measured boundary distances in metres, and the unit to word distances in
  const context = diagnosisContext(input);
  const roomDimensions = input.room_dimensions ? roomDimensionsInMetres(input.room_dimensions) : undefined;

  // 1. Peaks and nulls (20-300 Hz), classified and worded as rew_analyze_room does
  const peaks = detectPeaks(measurement.frequency_response, { ...DIAGNOSIS_BAND, threshold_db: 3 });
  const nulls = detectNulls(measurement.frequency_response, { ...DIAGNOSIS_BAND, threshold_db: -3 });

  const allIssues: Array<IssueInput | ResponseIssue> = buildResponseIssues(peaks, nulls, {
    ...context,
    theoreticalModes: roomDimensions ? calculateTheoreticalModes(roomDimensions, DIAGNOSIS_BAND.max_frequency_hz) : undefined
  });

  // 2. L/R symmetry analysis (if provided)
  if (input.left_measurement_id && input.right_measurement_id) {
    const leftMeasurement = await resolveMeasurement(input.left_measurement_id);
    const rightMeasurement = await resolveMeasurement(input.right_measurement_id);

    if (!leftMeasurement || !rightMeasurement) {
      return {
        status: 'error',
        error_type: 'measurement_not_found',
        message: `L/R measurement not found. Verify IDs.`
      };
    }

    // Calculate L/R deviation
    const lrDeviation = calculateLRDeviation(leftMeasurement, rightMeasurement);
    if (lrDeviation > 2) {
      allIssues.push({
        issue: `L/R imbalance (${lrDeviation.toFixed(1)} dB deviation)`,
        severity: lrDeviation > 4 ? 'significant' : 'moderate',
        fixability: 'placement',
        category: 'lr_symmetry'
      });
    }
  }

  // 3. Sub integration analysis (if provided)
  if (input.sub_measurement_id) {
    const subMeasurement = await resolveMeasurement(input.sub_measurement_id);
    if (!subMeasurement) {
      return {
        status: 'error',
        error_type: 'measurement_not_found',
        message: `Sub measurement '${input.sub_measurement_id}' not found`
      };
    }

    const subAnalysis = analyzeSubIntegration(
      measurement.frequency_response,
      subMeasurement.frequency_response
    );

    // Check phase/polarity issues
    if (subAnalysis.polarity_recommendation.invert_recommended) {
      allIssues.push({
        issue: `Phase inversion detected (${subAnalysis.crossover_analysis.phase_difference_deg.toFixed(0)}° difference)`,
        severity: 'significant',
        fixability: 'settings',
        category: 'sub_integration'
      });
    }

    // Check crossover summation
    if (subAnalysis.summation_prediction.current_dip_at_crossover_db < -3) {
      allIssues.push({
        issue: `Crossover dip (${subAnalysis.summation_prediction.current_dip_at_crossover_db.toFixed(1)} dB)`,
        severity: Math.abs(subAnalysis.summation_prediction.current_dip_at_crossover_db) > 6 ? 'significant' : 'moderate',
        fixability: 'settings',
        category: 'sub_integration'
      });
    }
  }

  // If no issues detected
  if (allIssues.length === 0) {
    return {
      status: 'success',
      data: {
        recommendation: {
          element: 'listening_position',
          action: 'No significant issues detected - room response is well optimized',
          reason: 'All measurements show good frequency response within target thresholds',
          confidence: 'high',
          expected_improvement: 'Response is already optimal',
          issue_frequency_hz: 0,
          issue_severity: 'negligible',
          issue_category: 'none'
        },
        priority_rank: 1,
        total_issues: 0,
        next_steps: 'Run check_progress to confirm you have reached target. Consider fine-tuning if desired.'
      }
    };
  }

  // Prioritize issues (fixability-first scoring)
  const prioritized = prioritizeIssues(allIssues);

  // Select top issue (highest priority)
  const topIssue = prioritized[0];

  // Generate appropriate recommendation based on element
  let recommendation: PlacementRecommendation;

  if ('finding' in topIssue && topIssue.finding) {
    // A null: what it is and what to do come from the shared finding
    const { finding } = topIssue;
    recommendation = {
      element: finding.category === 'null' ? 'listening_position' : 'monitors',
      action: finding.action,
      reason: finding.reason,
      confidence: finding.confidence,
      expected_improvement: finding.expected_improvement,
      issue_frequency_hz: Math.round(topIssue.frequency_hz),
      issue_severity: topIssue.severity,
      issue_category: finding.category
    };
  } else if (topIssue.category === 'sub_integration') {
    // Generate subwoofer recommendation with phase/boundary/crossover context
    const phaseInfo = input.sub_measurement_id ? {
      is_inverted: topIssue.issue.includes('Phase inversion'),
      phase_difference_deg: topIssue.issue.match(/(\d+)°/)?.[1] ? parseFloat(topIssue.issue.match(/(\d+)°/)![1]) : 0
    } : undefined;

    recommendation = generateSubRecommendation(topIssue, phaseInfo);
  } else if ('mode_axes' in topIssue && topIssue.mode_axes) {
    // A peak on a room mode: advice along that mode's axis
    recommendation = generateRoomModeRecommendation(topIssue, topIssue.mode_axes, roomDimensions, context.unit);
  } else if (topIssue.category === 'room_modes' || topIssue.issue.toLowerCase().includes('position')) {
    // Generate listening position recommendation
    recommendation = generateListeningPositionRecommendation(topIssue, roomDimensions, context.unit);
  } else {
    // Generate standard placement recommendation
    recommendation = generatePlacementRecommendation(topIssue);
  }

  tuiEventBus.emit('optimization:recommendation', recommendation);

  return {
    status: 'success',
    data: {
      recommendation,
      priority_rank: 1,
      total_issues: allIssues.length,
      next_steps: nextSteps(topIssue)
    }
  };
}

/**
 * What to do with a recommendation. An SBIR candidate is a question still to
 * be settled, not an adjustment to validate.
 */
function nextSteps(issue: IssueInput | ResponseIssue): string {
  const finding = 'finding' in issue ? issue.finding : undefined;

  if (finding?.category === 'sbir_candidate' && finding.sbir.matched_boundary) {
    return 'This move is a test, not a fix. Note how far and in which direction the speaker was moved, re-measure, and call validate_adjustment. Compare what it reports with what that boundary predicts (closer: the null moves up in frequency; further away: down; by about the same proportion as the distance changed). A shift like that makes boundary interference the likely cause, a null that stays put makes a room mode dip likely, and any other result is inconclusive.';
  }

  if (finding?.category === 'sbir_candidate') {
    return 'Nothing to move yet. Do the check described in the action, then call get_recommendation again with the measured speaker_boundary_distances; it will then either name the boundary to act on or treat this as a room mode dip.';
  }

  return 'Make this adjustment, then re-measure and call validate_adjustment to check if it helped.';
}

// ============================================================================
// Action: validate_adjustment
// ============================================================================

/**
 * Validate that an adjustment improved the response.
 *
 * Compares pre and post measurements to classify improvement:
 * - success: 50%+ reduction
 * - partial: some improvement but <50%
 * - unchanged: minimal change
 * - worsened: made it worse
 */
async function validateAdjustmentAction(
  input: OptimizeRoomInput
): Promise<ToolResponse<ValidateAdjustmentResult>> {
  // Validate required parameters
  if (!input.pre_measurement_id) {
    return {
      status: 'error',
      error_type: 'validation_error',
      message: 'validate_adjustment action requires pre_measurement_id parameter'
    };
  }

  // The frequency matters for a peak or a null only; an L/R or sub
  // recommendation reports issue_frequency_hz 0 and is validated without one
  if (!input.target_category) {
    return {
      status: 'error',
      error_type: 'validation_error',
      message: 'validate_adjustment action requires target_category (the issue_category of the recommendation)'
    };
  }

  if (needsTargetFrequency(input.target_category) && !input.target_frequency_hz) {
    return {
      status: 'error',
      error_type: 'validation_error',
      message: `validate_adjustment action requires target_frequency_hz for a ${input.target_category} issue (the issue_frequency_hz of the recommendation)`
    };
  }

  // Get measurements
  const preMeasurement = await resolveMeasurement(input.pre_measurement_id);
  const postMeasurement = await resolveMeasurement(input.measurement_id);

  if (!preMeasurement) {
    return {
      status: 'error',
      error_type: 'measurement_not_found',
      message: `Pre-adjustment measurement '${input.pre_measurement_id}' not found`
    };
  }

  if (!postMeasurement) {
    return {
      status: 'error',
      error_type: 'measurement_not_found',
      message: `Post-adjustment measurement '${input.measurement_id}' not found`
    };
  }

  // Validate the adjustment
  const targetIssue: TargetIssue = {
    frequency_hz: input.target_frequency_hz ?? 0,
    category: input.target_category
  };

  const validationResult = validateAdjustment(
    preMeasurement,
    postMeasurement,
    targetIssue
  );

  tuiEventBus.emit('optimization:validated', validationResult);

  return {
    status: 'success',
    data: validationResult
  };
}

// ============================================================================
// Action: check_progress
// ============================================================================

/**
 * Check overall progress toward target criteria.
 *
 * Evaluates zone-based success criteria:
 * - smoothness (40-200 Hz variance)
 * - L/R balance (if measurements provided)
 * - sub integration (if sub measurement provided)
 *
 * Returns should_stop flag when smoothness reaches 'good' zone.
 */
async function checkProgressAction(
  input: OptimizeRoomInput
): Promise<ToolResponse<CheckProgressResult>> {
  // Get primary measurement
  const measurement = await resolveMeasurement(input.measurement_id);
  if (!measurement) {
    return {
      status: 'error',
      error_type: 'measurement_not_found',
      message: `Measurement '${input.measurement_id}' not found`
    };
  }

  // Get optional measurements
  const leftMeasurement = input.left_measurement_id
    ? await resolveMeasurement(input.left_measurement_id)
    : undefined;

  const rightMeasurement = input.right_measurement_id
    ? await resolveMeasurement(input.right_measurement_id)
    : undefined;

  const subMeasurement = input.sub_measurement_id
    ? await resolveMeasurement(input.sub_measurement_id)
    : undefined;

  // Evaluate success criteria
  const result = evaluateSuccessCriteria(measurement, {
    leftMeasurement,
    rightMeasurement,
    subMeasurement
  });

  tuiEventBus.emit('optimization:progress', result);

  return {
    status: 'success',
    data: result
  };
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Calculate maximum L/R deviation in bass region (40-200 Hz).
 */
function calculateLRDeviation(
  leftMeasurement: any,
  rightMeasurement: any
): number {
  const { frequencies_hz: leftFreqs, spl_db: leftSpl } = leftMeasurement.frequency_response;
  const { frequencies_hz: rightFreqs, spl_db: rightSpl } = rightMeasurement.frequency_response;

  let maxDeviation = 0;

  for (let i = 0; i < leftFreqs.length; i++) {
    const freq = leftFreqs[i];
    if (freq < 40 || freq > 200) continue;

    const rightIndex = rightFreqs.findIndex((f: number) => Math.abs(f - freq) < 1);
    if (rightIndex === -1) continue;

    const deviation = Math.abs(leftSpl[i] - rightSpl[rightIndex]);
    if (deviation > maxDeviation) {
      maxDeviation = deviation;
    }
  }

  return maxDeviation;
}
