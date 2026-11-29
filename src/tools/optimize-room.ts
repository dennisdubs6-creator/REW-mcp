/**
 * Tool: rew_optimize_room
 *
 * Multi-action optimization guidance tool providing recommendations,
 * validation, and progress tracking for room optimization workflow.
 */

import { z } from 'zod';
import { measurementStore } from '../store/measurement.js';
import { tuiEventBus } from '../events/index.js';
import { detectIssues } from '../analysis/peaks-nulls.js';
import { compareFeatures } from '../analysis/feature-matching.js';
import { channelDeviation } from '../analysis/band-stats.js';
import { FREQUENCY_RANGES, LR_DEVIATION_DB } from '../analysis/rules.js';
import { analyzeSubIntegration, type SubIntegrationAnalysis } from '../analysis/sub-integration.js';
import { classifySBIR } from '../interpretation/peaks-nulls-interpret.js';
import { prioritizeIssues } from '../interpretation/prioritization.js';
import {
  generatePlacementRecommendation,
  generateSubRecommendation,
  generateListeningPositionRecommendation
} from '../optimization/recommendations.js';
import {
  validateAdjustment,
  type ValidationResult,
  type ValidationNotMeasurable,
  type TargetIssue
} from '../optimization/validation.js';
import {
  evaluateSuccessCriteria,
  type SuccessCriteriaResult
} from '../optimization/success-criteria.js';
import type { ToolResponse, RoomDimensions, StoredMeasurement } from '../types/index.js';
import type { CannotAssess } from '../types/availability.js';
import type { IssueList } from '../types/issues.js';
import type { FeatureChange, FeatureNotCompared } from '../types/feature-matching.js';
import type { IssueInput, PrioritizedIssue } from '../interpretation/types.js';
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
    .describe('Pre-adjustment measurement: required for validate_adjustment; for check_progress, adds what happened to each feature since then'),
  target_frequency_hz: z.number().optional()
    .describe('Frequency of issue being validated'),
  target_category: z.string().optional()
    .describe('Category of issue being validated (peak, null, sub_integration, lr_symmetry)'),

  // For recommendation and progress
  session_id: z.string().optional()
    .describe('Session ID for tracking optimization workflow'),
  left_measurement_id: z.string().optional()
    .describe('Left channel measurement for L/R analysis'),
  right_measurement_id: z.string().optional()
    .describe('Right channel measurement for L/R analysis'),
  sub_measurement_id: z.string().optional()
    .describe('Subwoofer measurement (sub alone) for integration analysis; measurement_id is then the mains alone. Needs phase data in both.'),
  room_dimensions: z.object({
    length: z.number().positive(),
    width: z.number().positive(),
    height: z.number().positive()
  }).optional()
    .describe('Room dimensions (in feet) for listening position recommendations')
});

export type OptimizeRoomInput = z.infer<typeof OptimizeRoomInputSchema>;

// ============================================================================
// Output Types
// ============================================================================

export interface GetRecommendationResult {
  recommendation: PlacementRecommendation;
  priority_rank: number;
  total_issues: number;
  /** The shared peak/null issue list for the measurement. */
  detected_issues: IssueList;
  /** Max left/right deviation in the balance band, when L/R measurements were given. */
  lr_deviation_db?: number;
  /** Present when a sub measurement was given but its integration could not be assessed (no phase data). */
  sub_integration?: CannotAssess;
  next_steps: string;
}

export type ValidateAdjustmentResult = ValidationResult | ValidationNotMeasurable;

export interface CheckProgressResult extends SuccessCriteriaResult {
  /** The shared peak/null issue list for the measurement. */
  detected_issues: IssueList;
  /**
   * With `pre_measurement_id`: what happened to each peak and null of the
   * pre-measurement (improved, unchanged, worsened or moved).
   */
  feature_changes?: FeatureChange[];
  /** With `pre_measurement_id`: pre-measurement features the current measurement has no data to compare at. */
  features_not_compared?: FeatureNotCompared[];
}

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
  const measurement = measurementStore.get(input.measurement_id);
  if (!measurement) {
    return {
      status: 'error',
      error_type: 'measurement_not_found',
      message: `Measurement '${input.measurement_id}' not found. Use rew_api_measurement_session get_status to list available measurements.`
    };
  }

  const allIssues: IssueInput[] = [];

  // 1. Detect peaks and nulls (shared issue list; each keeps its own severity)
  const detected = detectIssues(measurement.frequency_response);
  const { nulls } = detected;

  // Each detected peak and null reaches the recommendation generator as data
  // (kind, frequency, depth, Q). Peaks are boundary/modal reinforcement; nulls
  // use the physics-based SBIR classification (60-300 Hz, Q >= 5, 1-4 ft).
  // Peaks first, then nulls, so equal priority scores keep that order.
  const features = [
    ...detected.list.issues.filter(f => f.kind === 'peak'),
    ...detected.list.issues.filter(f => f.kind === 'null')
  ];
  features.forEach(feature => {
    const detectedNull = feature.kind === 'null'
      ? nulls.find(n => n.frequency_hz === feature.frequency_hz)
      : undefined;
    const isSbir = detectedNull !== undefined && classifySBIR(detectedNull).is_sbir;
    const q = typeof feature.q_factor === 'number' ? feature.q_factor.toFixed(1) : feature.q_factor;
    const label = feature.kind === 'peak' ? 'Peak' : isSbir ? 'SBIR null' : 'Null';
    allIssues.push({
      issue: `${label} at ${feature.frequency_hz.toFixed(0)} Hz (${feature.magnitude_db.toFixed(1)} dB, Q: ${q})`,
      severity: feature.severity,
      fixability: 'placement',
      category: feature.kind === 'peak' ? 'peak' : isSbir ? 'sbir' : 'null',
      feature,
      frequency_hz: feature.frequency_hz
    });
  });

  // 2. L/R symmetry analysis (if provided)
  let lrDeviationDb: number | undefined;
  if (input.left_measurement_id && input.right_measurement_id) {
    const leftMeasurement = measurementStore.get(input.left_measurement_id);
    const rightMeasurement = measurementStore.get(input.right_measurement_id);

    if (!leftMeasurement || !rightMeasurement) {
      return {
        status: 'error',
        error_type: 'measurement_not_found',
        message: `L/R measurement not found. Verify IDs.`
      };
    }

    // Calculate L/R deviation (shared implementation and bands)
    const lrDeviation = channelDeviation(
      leftMeasurement.frequency_response,
      rightMeasurement.frequency_response,
      FREQUENCY_RANGES.lr_balance
    ).max_deviation_db;
    lrDeviationDb = lrDeviation;
    if (lrDeviation > LR_DEVIATION_DB.good) {
      allIssues.push({
        issue: `L/R imbalance (${lrDeviation.toFixed(1)} dB deviation)`,
        severity: lrDeviation >= LR_DEVIATION_DB.fair ? 'significant' : 'moderate',
        fixability: 'placement',
        category: 'lr_symmetry'
      });
    }
  }

  // 3. Sub integration analysis (if provided)
  let subAnalysisResult: SubIntegrationAnalysis | undefined;
  let subNotAssessed: CannotAssess | undefined;
  if (input.sub_measurement_id) {
    const subMeasurement = measurementStore.get(input.sub_measurement_id);
    if (!subMeasurement) {
      return {
        status: 'error',
        error_type: 'measurement_not_found',
        message: `Sub measurement '${input.sub_measurement_id}' not found`
      };
    }

    subAnalysisResult = analyzeSubIntegration(
      measurement.frequency_response,
      subMeasurement.frequency_response
    );

    const polarity = subAnalysisResult.polarity_recommendation;
    const summation = subAnalysisResult.summation_prediction;
    const phaseDifferenceDeg = subAnalysisResult.crossover_analysis.phase_difference_deg;
    if (polarity.status === 'cannot_assess') subNotAssessed = polarity;

    // Check phase/polarity issues (only with phase data)
    const crossoverHz = subAnalysisResult.crossover_analysis.detected_crossover_hz;
    if (polarity.status === 'assessed' && polarity.invert_recommended && phaseDifferenceDeg !== null) {
      allIssues.push({
        issue: `Phase inversion detected at ${crossoverHz.toFixed(0)} Hz (${phaseDifferenceDeg.toFixed(0)}° difference)`,
        severity: 'significant',
        fixability: 'settings',
        category: 'sub_integration',
        frequency_hz: crossoverHz
      });
    }

    // Check crossover summation (positive current_dip_at_crossover_db indicates a dip)
    if (summation.status === 'assessed' && summation.current_dip_at_crossover_db > 3) {
      allIssues.push({
        issue: `Crossover dip at ${crossoverHz.toFixed(0)} Hz (${summation.current_dip_at_crossover_db.toFixed(1)} dB)`,
        severity: summation.current_dip_at_crossover_db > 6 ? 'significant' : 'moderate',
        fixability: 'settings',
        category: 'sub_integration',
        frequency_hz: crossoverHz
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
          reason: 'All measurements show good frequency response within target thresholds' +
            (subNotAssessed ? '. Sub integration was not assessed: ' + subNotAssessed.reason : ''),
          confidence: 'high',
          expected_improvement: 'Response is already optimal',
          issue_severity: 'negligible',
          issue_category: 'none'
        },
        priority_rank: 1,
        total_issues: 0,
        detected_issues: detected.list,
        lr_deviation_db: lrDeviationDb,
        sub_integration: subNotAssessed,
        next_steps: 'Run check_progress to confirm you have reached target. Consider fine-tuning if desired.'
      }
    };
  }

  // Prioritize issues (fixability-first scoring)
  const prioritized: PrioritizedIssue[] = prioritizeIssues(allIssues);

  // Select top issue (highest priority)
  const topIssue = prioritized[0];

  // Generate appropriate recommendation based on element
  let recommendation: PlacementRecommendation;

  if (topIssue.category === 'sub_integration') {
    // Generate subwoofer recommendation with exact phase/boundary/crossover context
    // Sub issues are raised only from assessed phase data, so both are present here
    const polarity = subAnalysisResult?.polarity_recommendation;
    const phaseDifferenceDeg = subAnalysisResult?.crossover_analysis.phase_difference_deg;
    const phaseInfo = polarity?.status === 'assessed' && typeof phaseDifferenceDeg === 'number'
      ? {
          is_inverted: polarity.invert_recommended,
          phase_difference_deg: phaseDifferenceDeg,
          expected_improvement_db: polarity.expected_improvement_db
        }
      : undefined;

    recommendation = generateSubRecommendation(topIssue, phaseInfo);
  } else if (topIssue.category === 'room_modes') {
    // Generate listening position recommendation
    recommendation = generateListeningPositionRecommendation(
      topIssue,
      input.room_dimensions as RoomDimensions | undefined
    );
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
      detected_issues: detected.list,
      lr_deviation_db: lrDeviationDb,
      sub_integration: subNotAssessed,
      next_steps: 'Make this adjustment, then re-measure and call validate_adjustment to check if it helped.'
    }
  };
}

// ============================================================================
// Action: validate_adjustment
// ============================================================================

/**
 * Validate that an adjustment improved the response.
 *
 * Compares the same feature in the pre and post measurements (shared feature
 * matching) and reports improved, unchanged (under 1 dB), worsened or moved.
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

  if (!input.target_frequency_hz || !input.target_category) {
    return {
      status: 'error',
      error_type: 'validation_error',
      message: 'validate_adjustment action requires target_frequency_hz and target_category parameters'
    };
  }

  // Get measurements
  const preMeasurement = measurementStore.get(input.pre_measurement_id);
  const postMeasurement = measurementStore.get(input.measurement_id);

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
    frequency_hz: input.target_frequency_hz,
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
 * - smoothness (40-200 Hz band range)
 * - L/R balance (needs both left and right measurements)
 * - sub integration (mains + sub summed with phase; needs a sub with phase data)
 *
 * Criteria without their measurements are 'not_measured' and excluded from
 * the verdict. should_stop is true when every measured criterion is 'good'.
 * Given a pre-measurement, also reports what happened to each of its features.
 */
async function checkProgressAction(
  input: OptimizeRoomInput
): Promise<ToolResponse<CheckProgressResult>> {
  // Get primary measurement
  const measurement = measurementStore.get(input.measurement_id);
  if (!measurement) {
    return {
      status: 'error',
      error_type: 'measurement_not_found',
      message: `Measurement '${input.measurement_id}' not found`
    };
  }

  // Get optional measurements (error if explicitly requested ID is missing)
  let leftMeasurement: StoredMeasurement | undefined;
  if (input.left_measurement_id) {
    leftMeasurement = measurementStore.get(input.left_measurement_id);
    if (!leftMeasurement) {
      return {
        status: 'error',
        error_type: 'measurement_not_found',
        message: `Left measurement '${input.left_measurement_id}' not found`
      };
    }
  }

  let rightMeasurement: StoredMeasurement | undefined;
  if (input.right_measurement_id) {
    rightMeasurement = measurementStore.get(input.right_measurement_id);
    if (!rightMeasurement) {
      return {
        status: 'error',
        error_type: 'measurement_not_found',
        message: `Right measurement '${input.right_measurement_id}' not found`
      };
    }
  }

  let subMeasurement: StoredMeasurement | undefined;
  if (input.sub_measurement_id) {
    subMeasurement = measurementStore.get(input.sub_measurement_id);
    if (!subMeasurement) {
      return {
        status: 'error',
        error_type: 'measurement_not_found',
        message: `Sub measurement '${input.sub_measurement_id}' not found`
      };
    }
  }

  let preMeasurement: StoredMeasurement | undefined;
  if (input.pre_measurement_id) {
    preMeasurement = measurementStore.get(input.pre_measurement_id);
    if (!preMeasurement) {
      return {
        status: 'error',
        error_type: 'measurement_not_found',
        message: `Pre-adjustment measurement '${input.pre_measurement_id}' not found`
      };
    }
  }

  // Evaluate success criteria
  const result = evaluateSuccessCriteria(measurement, {
    leftMeasurement,
    rightMeasurement,
    subMeasurement
  });

  tuiEventBus.emit('optimization:progress', result);

  const featureComparison = preMeasurement
    ? compareFeatures(preMeasurement.frequency_response, measurement.frequency_response)
    : undefined;

  return {
    status: 'success',
    data: {
      ...result,
      detected_issues: detectIssues(measurement.frequency_response).list,
      ...(featureComparison && {
        feature_changes: featureComparison.changes,
        features_not_compared: featureComparison.not_compared
      })
    }
  };
}
