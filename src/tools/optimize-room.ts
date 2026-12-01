/**
 * Tool: rew_optimize_room
 *
 * Multi-action optimization guidance tool providing recommendations,
 * validation, and progress tracking for room optimization workflow.
 */

import { z } from 'zod';
import { measurementStore, measurementNotFound } from '../store/measurement.js';
import { tuiEventBus } from '../events/index.js';
import { detectIssues } from '../analysis/peaks-nulls.js';
import { signalToNoiseOf } from '../analysis/signal-to-noise.js';
import type { SignalToNoise } from '../types/signal-to-noise.js';
import { compareFeatures, findFeature, readFeatureAt, readingOf } from '../analysis/feature-matching.js';
import { broadbandLevelOffset, channelDeviation, deviationAfterOffset } from '../analysis/band-stats.js';
import { FREQUENCY_RANGES, LR_DEVIATION_DB, LR_LEVEL_TRIM_MIN_DB, EXPERIMENT, METRES_PER_FOOT, TREATMENT_VALIDATION } from '../analysis/rules.js';
import { assessCauses, boundaryExplainsDepth, causePlacement } from '../analysis/causes.js';
import { analyzeSubIntegration, timingComparability, type SubIntegrationAnalysis } from '../analysis/sub-integration.js';
import { adviseOnFeature } from '../interpretation/feature-advice.js';
import { prioritizeIssues } from '../interpretation/prioritization.js';
import {
  generatePlacementRecommendation,
  generateSubRecommendation
} from '../optimization/recommendations.js';
import { measuredRepeatability } from '../analysis/repeatability.js';
import {
  validateAdjustment,
  VALIDATION_CATEGORIES,
  type ValidationCategory,
  type ValidationResult,
  type ValidationNotMeasurable,
  type TargetIssue
} from '../optimization/validation.js';
import {
  evaluateExperiment,
  moveBetween,
  predictMove,
  proposeExperiment,
  type ExperimentOutcome,
  type ExperimentPrediction,
  type ExperimentResult
} from '../analysis/experiments.js';
import { deepestBoundaryNullDb, firstOrderReflections, surfaceName } from '../analysis/room-geometry.js';
import { compareTreatment, type TreatmentComparison, type TreatmentDecayBand, type TreatmentPosition } from '../optimization/treatment.js';
import {
  evaluateSuccessCriteria,
  type SuccessCriteriaResult
} from '../optimization/success-criteria.js';
import type { PlaceableSpeakerId, RoomDimensions, RoomSurface, SpeakerPlacement, ToolResponse, StoredMeasurement } from '../types/index.js';
import type { CannotAssess } from '../types/availability.js';
import type { CauseAssessment } from '../types/causes.js';
import type { IssueList } from '../types/issues.js';
import type { FeatureChange, FeatureNotCompared, FeatureReading } from '../types/feature-matching.js';
import type { IssueInput, PrioritizedIssue } from '../interpretation/types.js';
import type { PlacementRecommendation } from '../optimization/types.js';
import { PositionSchema, RoomDimensionsInputSchema, pointInUnit, positionInMetres, positionsEvidence, resolvePlacement, roomDimensionsInMetres } from './room-dimensions.js';
import type { RoomPositionsUsed } from './room-dimensions.js';
import type { ConfidenceLimitation, GuardrailFields } from '../types/guardrails.js';
import {
  guardrailFields,
  limitation,
  lrNotAnalysedLimitation,
  repeatabilityNotMeasuredLimitation,
  subNotAnalysedLimitation,
  timingReferenceUnknownLimitation,
  withinRepeatabilityLimitation
} from '../interpretation/guardrails.js';
import { CHART_INPUT_DESCRIPTION, featureMarker, measurementCurve, measurementLabel, publishChart } from '../charts/measurement-chart.js';
import type { ChartReference } from '../charts/chart-store.js';
import type { ChartMarker } from '../charts/response-chart.js';

// ============================================================================
// Input Schema
// ============================================================================

export const OptimizeRoomInputSchema = z.object({
  action: z.enum(['get_recommendation', 'validate_adjustment', 'validate_treatment', 'propose_experiment', 'evaluate_experiment', 'check_progress'])
    .describe('Action to perform'),

  // Common parameters
  measurement_id: z.string()
    .describe('Current/post measurement ID'),

  // For validation action
  pre_measurement_id: z.string().optional()
    .describe('Pre-adjustment measurement: required for validate_adjustment, validate_treatment and evaluate_experiment (the measurement before the speaker was moved); for check_progress, adds what happened to each feature since then'),
  target_frequency_hz: z.number().optional()
    .describe('Frequency of issue being validated; for propose_experiment and evaluate_experiment, of the null being tested'),
  target_category: z.enum(VALIDATION_CATEGORIES).optional()
    .describe("Category of issue being validated: the recommendation's issue_category (peak, null, sbir, room_modes, sub_integration, lr_symmetry)"),

  // For validate_treatment
  return_measurement_id: z.string().optional()
    .describe('validate_treatment: a measurement taken after the change was undone (the trial absorber taken out again). A difference then counts as caused by the change only when it went away'),
  additional_positions: z.array(z.object({
    pre_measurement_id: z.string(),
    measurement_id: z.string(),
    return_measurement_id: z.string().optional()
  }).strict()).max(7).optional()
    .describe('validate_treatment: the same comparison at other microphone positions, each measured before and after in the same place. Decay is averaged over them, which narrows its scatter'),

  // For propose_experiment and evaluate_experiment, with room_dimensions including positions
  max_move: z.number().positive().optional()
    .describe(`propose_experiment: how far the speaker may be moved, in room_dimensions' unit (default ${EXPERIMENT.default_max_move_m} m)`),
  other_speaker_measurement_id: z.string().optional()
    .describe('propose_experiment: a measurement of the other speaker from the same microphone position; tells whether it shows the null too'),
  moved_to: PositionSchema.optional()
    .describe('evaluate_experiment: where the measured speaker is after the move (room_dimensions.positions gives where it was). Along one floor axis only'),

  // For recommendation and progress
  left_measurement_id: z.string().optional()
    .describe('Left channel measurement for L/R analysis'),
  right_measurement_id: z.string().optional()
    .describe('Right channel measurement for L/R analysis'),
  sub_measurement_id: z.string().optional()
    .describe('Subwoofer measurement (sub alone) for integration analysis; measurement_id is then the mains alone. Needs phase data in both.'),
  // For get_recommendation: the causes of each peak and null are graded
  // against the room (Schroeder transition frequency, room-mode candidates)
  room_dimensions: RoomDimensionsInputSchema.optional(),
  // For validate_adjustment only
  chart: z.boolean().optional()
    .describe(`validate_adjustment only. ${CHART_INPUT_DESCRIPTION} Draws the pre-adjustment against the post-adjustment measurement, with the validated feature marked on each.`)
}).strict();

export type OptimizeRoomInput = z.infer<typeof OptimizeRoomInputSchema>;

// ============================================================================
// Output Types
// ============================================================================

export interface GetRecommendationResult extends GuardrailFields {
  recommendation: PlacementRecommendation;
  priority_rank: number;
  total_issues: number;
  /** The shared peak/null issue list for the measurement. */
  detected_issues: IssueList;
  /** The measurement's per-band signal-to-noise; null depths are checked against it. */
  signal_to_noise: SignalToNoise;
  /** The speaker and listener positions the causes were graded with, as given. */
  room_positions_used?: RoomPositionsUsed;
  /** Max left/right deviation in the balance band, when L/R measurements were given. */
  lr_deviation_db?: number;
  /** Present when a sub measurement was given but its integration could not be assessed (no phase data). */
  sub_integration?: CannotAssess;
  next_steps: string;
}

export type ValidateAdjustmentResult = (ValidationResult | ValidationNotMeasurable) & GuardrailFields & {
  /** With `chart: true`: the SVG chart of before against after, read with resources/read. */
  chart?: ChartReference;
};

export interface CheckProgressResult extends SuccessCriteriaResult, GuardrailFields {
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

/** How many bands or reflections have each outcome. */
export interface TreatmentSummary {
  decay_shorter: number;
  decay_unchanged: number;
  decay_longer: number;
  decay_not_measurable: number;
  reflections_weaker: number;
  reflections_unchanged: number;
  reflections_stronger: number;
  reflections_not_measurable: number;
}

export interface ValidateTreatmentResult extends TreatmentComparison, GuardrailFields {
  summary: string;
  counts: TreatmentSummary;
  /** Microphone positions given. */
  positions: number;
  next_action: string;
}

/** What an experiment predicts for one cause, in the words the user needs. */
export interface ExperimentPredictionResult extends ExperimentPrediction {
  statement: string;
}

/** Whether the other speaker shows the null too, and what that suggests; evidence, not proof. */
export type OtherSpeakerEvidence =
  | { status: 'present' | 'absent'; frequency_hz?: number; reading: string }
  | CannotAssess;

export interface ProposeExperimentResult extends GuardrailFields {
  status: 'proposed' | 'not_proposed';
  target_null: FeatureReading;
  /** Why none is proposed. */
  reason?: string;
  move?: {
    speaker_id: PlaceableSpeakerId;
    /** Where to move it, in room_dimensions' unit: pass it as `moved_to` afterwards. */
    to: { from_left: number; from_front: number; from_floor: number };
    unit: 'm' | 'ft';
    instruction: string;
  };
  /** Stated before the move: where each cause puts the null. */
  predictions?: ExperimentPredictionResult[];
  distinguishes?: RoomSurface[];
  does_not_distinguish?: RoomSurface[];
  other_speaker?: OtherSpeakerEvidence;
  next_steps: string;
}

export interface EvaluateExperimentResult extends ExperimentResult, GuardrailFields {
  predictions: ExperimentPredictionResult[];
  /** What the outcome does to the candidate causes. A boundary is at most likely; a mode is never confirmed by a null that stays. */
  causes: Array<{ cause: 'sbir' | 'room_mode'; surface?: RoomSurface; grade: 'likely' | 'possible' | 'unlikely'; evidence: string }>;
  next_action: string;
}

export type OptimizeRoomResult =
  | ProposeExperimentResult
  | EvaluateExperimentResult
  | GetRecommendationResult
  | ValidateTreatmentResult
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

    if (validated.chart === true && validated.action !== 'validate_adjustment') {
      return {
        status: 'error',
        error_type: 'validation_error',
        message: `chart is offered for action validate_adjustment only, not ${validated.action}`,
        suggestion: 'Leave chart out, or chart the measurement with rew_analyze_room or rew_compare_measurements (chart: true)'
      };
    }

    switch (validated.action) {
      case 'get_recommendation':
        return await getRecommendation(validated);

      case 'validate_adjustment':
        return await validateAdjustmentAction(validated);

      case 'validate_treatment':
        return validateTreatmentAction(validated);

      case 'propose_experiment':
        return proposeExperimentAction(validated);

      case 'evaluate_experiment':
        return evaluateExperimentAction(validated);

      case 'check_progress':
        return await checkProgressAction(validated);

      default:
        return {
          status: 'error',
          error_type: 'validation_error',
          message: `Unknown action: ${String(validated.action satisfies never)}`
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
  if (!measurement) return measurementNotFound(input.measurement_id);

  const allIssues: IssueInput[] = [];
  // Inputs and results the confidence limitations are derived from
  const analysedMeasurements: StoredMeasurement[] = [measurement];
  const gaps: ConfidenceLimitation[] = [];
  const featureCauses: CauseAssessment[] = [];

  // 1. Detect peaks and nulls (shared issue list; each keeps its own severity)
  const signalToNoise = signalToNoiseOf(measurement);
  const detected = detectIssues(measurement.frequency_response, undefined, undefined, signalToNoise);

  // Each detected peak and null reaches the recommendation generator as data
  // (kind, frequency, depth, Q) with its candidate causes, graded from the
  // evidence given (room dimensions converted to metres once, here).
  // Peaks first, then nulls, so equal priority scores keep that order.
  const dimensionsM = roomDimensionsInMetres(input.room_dimensions);
  const placement = resolvePlacement(input.room_dimensions, measurement.metadata.speaker_id);
  if (placement.status === 'not_used') gaps.push(placement.limitation);
  const features = [
    ...detected.list.issues.filter(f => f.kind === 'peak'),
    ...detected.list.issues.filter(f => f.kind === 'null')
  ];
  // With the measurement's impulse response, the surfaces it shows reflections from
  const placed = causePlacement(placement.status === 'used' ? placement.placement : undefined, dimensionsM, measurement.impulse_response);
  features.forEach(feature => {
    const causes = assessCauses(
      {
        kind: feature.kind,
        frequency_hz: feature.frequency_hz,
        ...(feature.kind === 'null' && { depth_db: feature.magnitude_db, depth_is_lower_bound: feature.depth_is_lower_bound })
      },
      dimensionsM,
      placed
    );
    featureCauses.push(causes);
    const advice = adviseOnFeature(feature, causes);
    allIssues.push({
      issue: advice.finding,
      severity: feature.severity,
      fixability: advice.fixability,
      category: advice.category,
      feature,
      causes,
      frequency_hz: feature.frequency_hz
    });
  });

  // 2. L/R symmetry analysis (if provided)
  let lrDeviationDb: number | undefined;
  let lrNotCompared: string | undefined;
  if (input.left_measurement_id && input.right_measurement_id) {
    const leftMeasurement = measurementStore.get(input.left_measurement_id);
    const rightMeasurement = measurementStore.get(input.right_measurement_id);

    if (!leftMeasurement) return measurementNotFound(input.left_measurement_id, 'Left measurement');
    if (!rightMeasurement) return measurementNotFound(input.right_measurement_id, 'Right measurement');
    analysedMeasurements.push(leftMeasurement, rightMeasurement);

    // Calculate L/R deviation (shared implementation and bands)
    const left = leftMeasurement.frequency_response;
    const right = rightMeasurement.frequency_response;
    const lrDeviation = channelDeviation(left, right, FREQUENCY_RANGES.lr_balance);
    if (lrDeviation.points_compared > 0) {
      lrDeviationDb = lrDeviation.max_deviation_db;
    } else {
      const [minHz, maxHz] = FREQUENCY_RANGES.lr_balance;
      lrNotCompared = `Left against right was not compared: the measurements share no points in ${minHz}-${maxHz} Hz`;
      gaps.push(limitation('not_analysed', `${lrNotCompared}.`));
    }

    // A broadband level offset is a level trim; only what remains after it is a placement question.
    const offsetDb = broadbandLevelOffset(left, right, FREQUENCY_RANGES.lr_level_offset) ?? 0;
    const trim = Math.abs(offsetDb) >= LR_LEVEL_TRIM_MIN_DB;
    if (trim) {
      const louder = offsetDb > 0 ? 'left' : 'right';
      allIssues.push({
        issue: `L/R level offset (${louder} ${Math.abs(offsetDb).toFixed(1)} dB louder across the range)`,
        severity: lrSeverity(Math.abs(offsetDb)),
        fixability: 'settings',
        category: 'lr_symmetry',
        lr_level_offset: { offset_db: offsetDb, louder }
      });
    }
    const remaining = deviationAfterOffset(left, right, FREQUENCY_RANGES.lr_balance, trim ? offsetDb : 0);
    if (remaining > LR_DEVIATION_DB.good) {
      allIssues.push({
        issue: `L/R imbalance varying with frequency (${remaining.toFixed(1)} dB deviation${trim ? ' after the level offset' : ''})`,
        severity: lrSeverity(remaining),
        fixability: 'placement',
        category: 'lr_symmetry'
      });
    }
  } else {
    gaps.push(lrNotAnalysedLimitation(input.left_measurement_id, input.right_measurement_id));
  }

  // 3. Sub integration analysis (if provided)
  let subAnalysisResult: SubIntegrationAnalysis | undefined;
  let subNotAssessed: CannotAssess | undefined;
  if (input.sub_measurement_id) {
    const subMeasurement = measurementStore.get(input.sub_measurement_id);
    if (!subMeasurement) return measurementNotFound(input.sub_measurement_id, 'Sub measurement');
    analysedMeasurements.push(subMeasurement);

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
  } else {
    gaps.push(subNotAnalysedLimitation());
  }

  const guardrails = guardrailFields({
    frequencyResponses: analysedMeasurements,
    listeningPosition: measurement,
    roomDimensionsGiven: dimensionsM !== undefined,
    roomPositions: positionsEvidence(placement),
    causes: featureCauses,
    features: detected.list.issues,
    subIntegration: subAnalysisResult,
    nullNoise: { measurementId: measurement.id, signalToNoise, nulls: detected.nulls },
    gaps
  });

  const positionsUsed = placement.status === 'used' ? { room_positions_used: placement.positions_used } : {};

  // If no issues detected
  if (allIssues.length === 0) {
    return {
      status: 'success',
      data: {
        recommendation: {
          element: 'listening_position',
          action: 'No significant issues detected - room response is well optimized',
          reason: 'All measurements show good frequency response within target thresholds' +
            (lrNotCompared ? `. ${lrNotCompared}` : '') +
            (subNotAssessed ? '. Sub integration was not assessed: ' + subNotAssessed.reason : ''),
          confidence: 'high',
          expected_improvement: 'Response is already optimal',
          issue_severity: 'negligible',
          issue_category: 'none'
        },
        priority_rank: 1,
        total_issues: 0,
        detected_issues: detected.list,
        signal_to_noise: signalToNoise,
        ...positionsUsed,
        lr_deviation_db: lrDeviationDb,
        sub_integration: subNotAssessed,
        next_steps: 'Run check_progress to confirm you have reached target. Consider fine-tuning if desired.',
        ...guardrails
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
      signal_to_noise: signalToNoise,
      ...positionsUsed,
      lr_deviation_db: lrDeviationDb,
      sub_integration: subNotAssessed,
      next_steps: nextStepsFor(topIssue),
      ...guardrails
    }
  };
}

/** How to check the recommended adjustment: left against right needs both channels, which validate_adjustment does not compare. */
function nextStepsFor(issue: PrioritizedIssue): string {
  if (issue.category !== 'lr_symmetry') {
    return 'Make this adjustment, then re-measure and call validate_adjustment to check if it helped.';
  }
  const measureBoth = 'Make this adjustment, then measure both channels again from the same microphone position and ';
  return issue.lr_level_offset
    ? `${measureBoth}call rew_analyze_room with left_measurement_id and right_measurement_id: the trim worked when ` +
        `analysis_sections.lr_symmetry.data.level_offset is under ${LR_LEVEL_TRIM_MIN_DB} dB. validate_adjustment cannot confirm it: ` +
        "it compares one measurement's band range, which a level trim does not change."
    : `${measureBoth}call check_progress with left_measurement_id and right_measurement_id: lr_balance is the largest left/right ` +
        "deviation. validate_adjustment cannot confirm it: it compares one measurement's band range, not the two channels.";
}

/** Severity of a left/right deviation from the shared balance bands. */
function lrSeverity(deviationDb: number): 'significant' | 'moderate' | 'minor' {
  if (deviationDb >= LR_DEVIATION_DB.fair) return 'significant';
  if (deviationDb > LR_DEVIATION_DB.good) return 'moderate';
  return 'minor';
}

// ============================================================================
// Action: validate_adjustment
// ============================================================================

/**
 * Validate that an adjustment improved the response.
 *
 * Compares the same feature in the pre and post measurements (shared feature
 * matching) and reports improved (resolved), slightly improved, unchanged
 * (under the larger of 1 dB and twice the measured repeatability; 1 dB when
 * not measured), worsened or moved (up to an octave away).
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

  if (!preMeasurement) return measurementNotFound(input.pre_measurement_id, 'Pre-adjustment measurement');
  if (!postMeasurement) return measurementNotFound(input.measurement_id, 'Post-adjustment measurement');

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

  const gaps: ConfidenceLimitation[] = [];
  if (validationResult.improvement_type === 'not_measurable') {
    gaps.push(limitation('not_measurable', `${validationResult.metric_name}: ${validationResult.reason}`));
  } else {
    gaps.push(...validationRepeatabilityLimitations(validationResult));
  }
  const proxy = proxyMetricLimitation(input.target_category);
  if (proxy && validationResult.improvement_type !== 'not_measurable') gaps.push(proxy);

  return {
    status: 'success',
    data: {
      ...validationResult,
      ...(input.chart === true && {
        chart: validationChart(preMeasurement, postMeasurement, validationResult, input.target_frequency_hz)
      }),
      ...guardrailFields({
        frequencyResponses: [preMeasurement, postMeasurement],
        listeningPosition: postMeasurement,
        gaps
      })
    }
  };
}

/**
 * Before against after, with the validated feature marked on each curve at
 * its reported frequency and height or depth, and the frequency validated as
 * a dashed line.
 */
function validationChart(
  pre: StoredMeasurement,
  post: StoredMeasurement,
  result: ValidationResult | ValidationNotMeasurable,
  targetFrequencyHz: number
): ChartReference {
  const before = measurementCurve(pre, 'primary', `Before: ${measurementLabel(pre)}`);
  const after = measurementCurve(post, 'secondary', `After: ${measurementLabel(post)}`);
  const markers: ChartMarker[] = [];
  if (result.improvement_type !== 'not_measurable') {
    if (result.before_feature) markers.push(featureMarker(0, before, result.before_feature, 'Before: '));
    if (result.after_feature) markers.push(featureMarker(1, after, result.after_feature, 'After: '));
  }
  return publishChart({
    title: `Before vs after: ${pre.id} vs ${post.id}`,
    subtitle: `${result.metric_name}: ${result.improvement_type.replace(/_/g, ' ')}; dashed line at ${targetFrequencyHz} Hz, the frequency validated`,
    curves: [before, after],
    markers,
    frequency_lines_hz: [targetFrequencyHz]
  });
}

// ============================================================================
// Action: validate_treatment
// ============================================================================

/**
 * Whether decay shortened or early reflections weakened by more than the
 * readings scatter, and, when the change was undone and measured again,
 * whether the change made the difference.
 */
function validateTreatmentAction(input: OptimizeRoomInput): ToolResponse<ValidateTreatmentResult> {
  if (!input.pre_measurement_id) {
    return { status: 'error', error_type: 'validation_error', message: 'validate_treatment action requires pre_measurement_id parameter' };
  }
  const given = [
    { pre_measurement_id: input.pre_measurement_id, measurement_id: input.measurement_id, return_measurement_id: input.return_measurement_id },
    ...(input.additional_positions ?? [])
  ];
  if (new Set(given.map(p => p.return_measurement_id === undefined)).size > 1) {
    return {
      status: 'error',
      error_type: 'validation_error',
      message: 'return_measurement_id is given for some positions and not for others',
      suggestion: 'Give it for every position, or for none'
    };
  }

  const measurements: StoredMeasurement[] = [];
  const positions: TreatmentPosition[] = [];
  for (const { pre_measurement_id, measurement_id, return_measurement_id } of given) {
    const ids: Array<[string, string]> = [
      [pre_measurement_id, 'Pre-treatment measurement'],
      [measurement_id, 'Post-treatment measurement'],
      ...(return_measurement_id !== undefined ? [[return_measurement_id, 'Return measurement'] as [string, string]] : [])
    ];
    const found: StoredMeasurement[] = [];
    for (const [id, role] of ids) {
      const m = measurementStore.get(id);
      if (!m) return measurementNotFound(id, role);
      if (!m.impulse_response) {
        return {
          status: 'error',
          error_type: 'insufficient_data',
          message: `${role} '${id}' has no impulse response`,
          suggestion: 'Decay and reflections need impulse responses: fetch with rew_api_get_measurement, or export with the impulse response'
        };
      }
      found.push(m);
    }
    measurements.push(...found);
    positions.push({
      before: found[0].impulse_response!,
      after: found[1].impulse_response!,
      ...(found[2] && { returned: found[2].impulse_response! })
    });
  }
  if (new Set(measurements.map(m => m.id)).size < measurements.length) {
    return {
      status: 'error',
      error_type: 'validation_error',
      message: 'A measurement was given twice; before, after and return must be different measurements, and so must the positions',
      suggestion: 'Give each measurement once: the same one counted twice adds no evidence'
    };
  }
  const speakers = [...new Set(measurements.map(m => m.metadata.speaker_id))];
  if (speakers.length > 1) {
    return {
      status: 'error',
      error_type: 'validation_error',
      message: `The measurements are of different speakers (${speakers.join(', ')}); each speaker excites the room differently`,
      suggestion: 'Compare measurements of the same speaker, before and after'
    };
  }

  const comparison = compareTreatment(positions);
  const reflections = Array.isArray(comparison.reflections) ? comparison.reflections : [];
  const decayOf = (verdict: string): TreatmentDecayBand[] => comparison.decay.filter(b => b.verdict === verdict);
  const reflectionsOf = (verdict: string): number => reflections.filter(r => r.verdict === verdict).length;
  const counts: TreatmentSummary = {
    decay_shorter: decayOf('shorter').length,
    decay_unchanged: decayOf('unchanged').length,
    decay_longer: decayOf('longer').length,
    decay_not_measurable: decayOf('not_measurable').length,
    reflections_weaker: reflectionsOf('weaker'),
    reflections_unchanged: reflectionsOf('unchanged'),
    reflections_stronger: reflectionsOf('stronger'),
    reflections_not_measurable: reflectionsOf('not_measurable')
  };

  const changed = [...comparison.decay, ...reflections].filter(x => 'attribution' in x && x.attribution !== undefined);
  const untested = changed.some(x => 'attribution' in x && x.attribution === 'not_tested');
  const notAttributed = changed.filter(x => 'attribution' in x && x.attribution === 'not_attributed').length;
  const bands = (verdict: string): string => decayOf(verdict).map(b => `${b.center_hz} Hz`).join(', ');
  const summary =
    (counts.decay_shorter > 0 ? `Decay is shorter in ${bands('shorter')}. ` : 'No octave band shows a shorter decay than the readings scatter. ') +
    (counts.decay_longer > 0 ? `It is longer in ${bands('longer')}. ` : '') +
    (counts.decay_unchanged > 0 ? `Unchanged within scatter: ${bands('unchanged')}. ` : '') +
    (counts.decay_not_measurable > 0 ? `Not measurable: ${bands('not_measurable')}. ` : '') +
    (Array.isArray(comparison.reflections)
      ? reflections.length > 0
        ? `Of ${reflections.length} early reflection(s), ${counts.reflections_weaker} weaker, ${counts.reflections_unchanged} unchanged, ${counts.reflections_stronger} stronger` +
          (counts.reflections_not_measurable > 0 ? `, ${counts.reflections_not_measurable} not measurable. ` : '. ')
        : 'The before-measurement has no early reflection to follow. '
      : `Reflections were not compared: ${comparison.reflections.reason} `) +
    (notAttributed > 0 ? `${notAttributed} of the differences did not go away when the change was undone, so the change is not shown to have made them.` : '');

  const gaps: ConfidenceLimitation[] = [];
  if (counts.decay_not_measurable > 0) {
    const first = comparison.decay.find(b => b.verdict === 'not_measurable');
    gaps.push(limitation('decay_not_measurable', `No decay comparison in ${bands('not_measurable')}; for example: ${first && 'reason' in first ? first.reason : ''}`));
  }
  if (counts.decay_unchanged > 0) {
    gaps.push(limitation(
      'decay_band_scatter',
      'An unchanged band may still have changed by less than its unchanged_bound_seconds: one impulse response reads a narrow band ' +
        'with that much scatter. Measuring the same few microphone positions before and after (additional_positions) narrows it.'
    ));
  }
  if (counts.reflections_weaker + counts.reflections_unchanged + counts.reflections_stronger > 0) {
    gaps.push(limitation(
      'reflection_repeatability_assumed',
      `A reflection counts as changed from ${TREATMENT_VALIDATION.reflection_unchanged_db} dB, an assumed figure: how much its level ` +
        'varies when nothing changes was not measured, and moving the microphone by a few centimetres can change it by more.'
    ));
  }
  if (untested) {
    gaps.push(limitation(
      'change_not_attributed',
      'The change was not undone and measured again, so a difference may come from the microphone, the level or the room rather ' +
        'than the treatment. Before buying, try it: measure, put the absorber in, measure, take it out, measure again ' +
        '(return_measurement_id).'
    ));
  }

  const improvements = [...comparison.decay, ...reflections].filter(x => x.verdict === 'shorter' || x.verdict === 'weaker');
  const attributed = improvements.filter(x => 'attribution' in x && x.attribution === 'attributed').length;
  const worse = counts.decay_longer + counts.reflections_stronger;
  let next_action: string;
  if (comparison.decay.every(b => b.verdict === 'not_measurable') && reflections.every(r => r.verdict === 'not_measurable')) {
    next_action = 'Nothing could be compared. Measure again with a louder or longer sweep in a quieter room, before and after.';
  } else if (improvements.length === 0 && worse > 0) {
    next_action = 'Worse and nowhere better: undo the change, or try a different place.';
  } else if (improvements.length === 0) {
    next_action = 'No measurable improvement. Try more of it, or a different place, or measure at several positions to see smaller changes.';
  } else if (worse > 0) {
    next_action = 'Better in some places and worse in others: look at each before deciding to keep it.';
  } else if (untested) {
    next_action = 'Take the treatment out and measure again to show that it made the difference, then keep it.';
  } else if (attributed > 0) {
    next_action = `Keep it: ${attributed} of ${improvements.length} improvement(s) went away when it was taken out.`;
  } else {
    next_action = 'Check that the microphone and speakers did not move between measurements, then repeat all three.';
  }

  return {
    status: 'success',
    data: {
      summary: summary.trim(),
      counts,
      positions: positions.length,
      ...comparison,
      next_action,
      ...guardrailFields({ impulseResponses: measurements, gaps })
    }
  };
}

// ============================================================================
// Actions: propose_experiment, evaluate_experiment
// ============================================================================

const EXPERIMENT_SPREAD =
  'The prediction anchors the path difference to the measured null and allows for ±0.1 m in the positions and ±0.03 m in the move. ' +
  'It assumes a rectangular room, first-order reflections and a null that is a first cancellation, not a higher one. On synthetic rooms, ' +
  '6 of 230 boundaries supported this way and 13 of 389 spoken against were wrong; with all six reflections at once, 44 of 73 nulls tested were not decided ' +
  '(neither, or between boundaries), so in a small room expect most experiments on a crowded null to decide nothing.';

function validationError(message: string, suggestion?: string): ToolResponse<never> {
  return { status: 'error', error_type: 'validation_error', message, ...(suggestion && { suggestion }) };
}

/** The measured speaker's placement and the room in metres, which both experiment actions need. */
function experimentPlacement(
  input: OptimizeRoomInput,
  measurement: StoredMeasurement
): { placement: SpeakerPlacement; dimensionsM: RoomDimensions; unit: 'm' | 'ft' } | { error: ToolResponse<never> } {
  const room = input.room_dimensions;
  if (!room) return { error: validationError(`${input.action} requires room_dimensions with positions`) };
  const placement = resolvePlacement(room, measurement.metadata.speaker_id);
  if (placement.status !== 'used') {
    return {
      error: validationError(
        placement.status === 'not_given' ? `${input.action} requires room_dimensions.positions` : placement.limitation.detail,
        `Give the listener's position and the position of speaker ${measurement.metadata.speaker_id}, and measure one speaker alone`
      )
    };
  }
  return { placement: placement.placement, dimensionsM: roomDimensionsInMetres(room), unit: room.unit };
}

function inUnit(metres: number, unit: 'm' | 'ft'): string {
  return unit === 'ft' ? `${(metres / METRES_PER_FOOT * 12).toFixed(0)} in` : `${(metres * 100).toFixed(0)} cm`;
}

function describePrediction(p: ExperimentPrediction): ExperimentPredictionResult {
  const { low_hz, high_hz } = p.predicted_range_hz;
  return {
    ...p,
    statement: p.hypothesis === 'stays'
      ? `If it does not follow the speaker (a room mode, or a boundary this move hardly affects), the null stays at ${low_hz.toFixed(0)}-${high_hz.toFixed(0)} Hz.`
      : `If it is the ${surfaceName(p.surface!)}'s reflection, the null moves to about ${p.predicted_hz.toFixed(0)} Hz (${low_hz.toFixed(0)}-${high_hz.toFixed(0)} Hz).`
  };
}

function proposeExperimentAction(input: OptimizeRoomInput): ToolResponse<ProposeExperimentResult> {
  const measurement = measurementStore.get(input.measurement_id);
  if (!measurement) return measurementNotFound(input.measurement_id);
  if (!input.target_frequency_hz) return validationError('propose_experiment requires target_frequency_hz, the frequency of the null to test');
  const resolved = experimentPlacement(input, measurement);
  if ('error' in resolved) return resolved.error;
  const { placement, dimensionsM, unit } = resolved;

  const found = findFeature(detectIssues(measurement.frequency_response).list.issues, 'null', input.target_frequency_hz);
  if (!found) {
    return validationError(`No null was detected within 1/12 octave of ${input.target_frequency_hz} Hz`, 'Use the frequency of a null that rew_checkup or rew_analyze_room reports');
  }
  const target = readingOf(found);

  let otherSpeaker: OtherSpeakerEvidence | undefined;
  let other: StoredMeasurement | undefined;
  if (input.other_speaker_measurement_id) {
    other = measurementStore.get(input.other_speaker_measurement_id);
    if (!other) return measurementNotFound(input.other_speaker_measurement_id, 'Other speaker measurement');
    otherSpeaker = otherSpeakerEvidence(target, measurement, other);
  }

  const maxMoveM = input.max_move === undefined ? EXPERIMENT.default_max_move_m : input.max_move * (unit === 'ft' ? METRES_PER_FOOT : 1);
  const proposal = proposeExperiment(target.frequency_hz, placement, dimensionsM, maxMoveM);
  const guardrails = guardrailFields({
    frequencyResponses: [measurement, other],
    roomDimensionsGiven: true,
    roomPositions: 'used',
    gaps: [limitation('experiment_assumptions', EXPERIMENT_SPREAD)]
  });
  const common = { target_null: target, ...(otherSpeaker && { other_speaker: otherSpeaker }), ...guardrails };

  if (proposal.status === 'not_proposed') {
    return {
      status: 'success',
      data: {
        status: 'not_proposed',
        reason: proposal.reason,
        ...common,
        next_steps: 'No speaker move would settle this null from these positions. Moving the listening position and re-measuring shows whether it matters there.'
      }
    };
  }

  const { plan } = proposal;
  const away = plan.move.distance_m > 0;
  const direction = plan.move.axis === 'y'
    ? (away ? 'away from the front wall' : 'towards the front wall')
    : (away ? 'to the right (away from the left wall)' : 'to the left (towards the left wall)');
  return {
    status: 'success',
    data: {
      status: 'proposed',
      ...common,
      move: {
        speaker_id: placement.speaker_id,
        to: pointInUnit(plan.move.to, unit),
        unit,
        instruction:
          `Move speaker ${placement.speaker_id} ${inUnit(Math.abs(plan.move.distance_m), unit)} ${direction}, at the same height. ` +
          'Leave the microphone, the level and the other speaker exactly as they are, then measure the same speaker again.'
      },
      predictions: plan.predictions.map(describePrediction),
      distinguishes: plan.distinguishes,
      does_not_distinguish: plan.does_not_distinguish,
      next_steps: 'Tell the user the predictions before they move anything. Then call evaluate_experiment with pre_measurement_id (this measurement), ' +
        'measurement_id (the new one), the same target_frequency_hz and room_dimensions, and moved_to (where the speaker really ended up).'
    }
  };
}

/** A null at the same frequency from the other speaker, which meets the boundaries from another place. */
function otherSpeakerEvidence(target: FeatureReading, measurement: StoredMeasurement, other: StoredMeasurement): OtherSpeakerEvidence {
  if (other.metadata.speaker_id === measurement.metadata.speaker_id || other.metadata.speaker_id === 'Combined') {
    return { status: 'cannot_assess', reason: `The other measurement is of ${other.metadata.speaker_id}, not of another single speaker.` };
  }
  const at = findFeature(detectIssues(other.frequency_response).list.issues, 'null', target.frequency_hz);
  if (at) {
    return {
      status: 'present',
      frequency_hz: at.frequency_hz,
      reading: `Speaker ${other.metadata.speaker_id} shows a null at ${at.frequency_hz.toFixed(0)} Hz too. That fits a room mode at the listening position, ` +
        'and also two speakers placed alike, so it does not decide.'
    };
  }
  if (!readFeatureAt(other.frequency_response, 'null', target.frequency_hz, target.q_factor)) {
    return { status: 'cannot_assess', reason: `The measurement of ${other.metadata.speaker_id} has no data around ${target.frequency_hz.toFixed(0)} Hz.` };
  }
  return {
    status: 'absent',
    reading: `Speaker ${other.metadata.speaker_id} shows no null within 1/12 octave of it. That fits something that depends on where this speaker stands ` +
      '(a boundary near it, or a mode it excites from there).'
  };
}

function evaluateExperimentAction(input: OptimizeRoomInput): ToolResponse<EvaluateExperimentResult> {
  if (!input.pre_measurement_id || !input.target_frequency_hz || !input.moved_to) {
    return validationError('evaluate_experiment requires pre_measurement_id, target_frequency_hz and moved_to');
  }
  const before = measurementStore.get(input.pre_measurement_id);
  const after = measurementStore.get(input.measurement_id);
  if (!before) return measurementNotFound(input.pre_measurement_id, 'Measurement before the move');
  if (!after) return measurementNotFound(input.measurement_id, 'Measurement after the move');
  if (before.id === after.id) return validationError('The measurements before and after the move are the same');
  if (before.metadata.speaker_id !== after.metadata.speaker_id) {
    return validationError(`The measurements are of different speakers (${before.metadata.speaker_id}, ${after.metadata.speaker_id})`, 'Measure the same speaker before and after');
  }
  const resolved = experimentPlacement(input, before);
  if ('error' in resolved) return resolved.error;
  const { placement, dimensionsM, unit } = resolved;

  const to = positionInMetres(input.moved_to, unit);
  const outside = to.x <= 0 || to.x >= dimensionsM.width || to.y <= 0 || to.y >= dimensionsM.length;
  const move = outside ? undefined : moveBetween(placement.source, to);
  if (!move) {
    return validationError(
      outside ? 'moved_to is outside the room' : 'moved_to must differ from the speaker position along from_left or from_front only, by more than 3 cm',
      'Give where the speaker is now, in the room_dimensions unit'
    );
  }

  // The predictions start from where the null was measured, not from where the caller rounded it to
  const signalToNoise = signalToNoiseOf(before);
  const detectedBefore = detectIssues(before.frequency_response, undefined, undefined, signalToNoise);
  const nullBefore = findFeature(detectedBefore.list.issues, 'null', input.target_frequency_hz);
  const frequencyHz = nullBefore?.frequency_hz ?? input.target_frequency_hz;
  const plan = predictMove(frequencyHz, placement, move, dimensionsM);
  if (plan.distinguishes.length === 0) {
    return validationError('This move separates no boundary prediction from a null that stays, so it cannot be read as an experiment', 'Call propose_experiment for a move that does');
  }
  const result = evaluateExperiment(plan, frequencyHz, before.frequency_response, after.frequency_response, measuredRepeatability(before, after));

  const causes: EvaluateExperimentResult['causes'] = [
    ...result.supported.map(surface => {
      // As everywhere else, likely only when the surface can also cut a null that deep
      const reflection = firstOrderReflections(placement.source, placement.listener, dimensionsM).find(r => r.surface === surface)!;
      const deepest = deepestBoundaryNullDb(reflection);
      const noiseLimited = nullBefore?.depth_is_lower_bound === true;
      const explains = boundaryExplainsDepth(result.before?.magnitude_db, deepest, noiseLimited);
      return {
        cause: 'sbir' as const,
        surface,
        grade: explains === true ? 'likely' as const : 'possible' as const,
        evidence: `The null moved to where the ${surfaceName(surface)}'s reflection puts it, and left where it was.` +
          (explains === false
            ? ` It is deeper than that reflection alone can cut (${deepest.toFixed(1)} dB), so something else adds to it.`
            : explains === null
              ? ' It reaches the noise, so its true depth, and whether that reflection can cut it, is not known.'
              : '')
      };
    }),
    ...result.contradicted.map(surface => ({
      cause: 'sbir' as const,
      surface,
      grade: 'unlikely' as const,
      evidence: `The ${surfaceName(surface)}'s reflection would have moved the null; it stayed.`
    })),
    ...(result.outcome === 'stayed'
      ? [{
          cause: 'room_mode' as const,
          grade: 'possible' as const,
          evidence: 'A null that does not follow the speaker fits a room mode' +
            (result.not_tested.length > 0 ? `, and also a boundary this move could not test (${result.not_tested.map(surfaceName).join(', ')})` : '') +
            ', so this does not confirm one.'
        }]
      : [])
  ];

  const next: Record<ExperimentOutcome, string> = {
    moved_as_predicted: result.supported.length === 1
      ? `Change this speaker's distance from the ${surfaceName(result.supported[0])}, or absorb there, and measure again.`
      : 'A boundary is involved; which one is not decided. A move along the other axis may tell.',
    stayed: 'Moving this speaker is unlikely to help this null. Try moving the listening position and measure again.',
    neither: 'Put the speaker back and measure, to check that nothing else changed. If it repeats, treat the cause as undetermined.',
    both: 'More than one cause may act here. Judge the position by the measurement, not by a cause.',
    not_measurable: 'Measure again over a range that covers the null, with the microphone where it was.'
  };

  return {
    status: 'success',
    data: {
      ...result,
      predictions: plan.predictions.map(describePrediction),
      causes,
      next_action: next[result.outcome],
      ...guardrailFields({
        frequencyResponses: [before, after],
        nullNoise: { measurementId: before.id, signalToNoise, nulls: detectedBefore.nulls.filter(n => n.frequency_hz === nullBefore?.frequency_hz) },
        roomDimensionsGiven: true,
        roomPositions: 'used',
        gaps: [
          limitation('experiment_assumptions', EXPERIMENT_SPREAD),
          ...(result.not_tested.length > 0
            ? [limitation('not_analysed', `This move and measurement could not test the ${result.not_tested.map(surfaceName).join(', ')}: nothing is said about it.`)]
            : [])
        ]
      })
    }
  };
}

// ============================================================================
// Action: check_progress
// ============================================================================

/**
 * Check overall progress toward target criteria.
 *
 * Evaluates zone-based success criteria:
 * - smoothness (40-200 Hz band range, max − min)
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
  if (!measurement) return measurementNotFound(input.measurement_id);

  // Get optional measurements (error if explicitly requested ID is missing)
  let leftMeasurement: StoredMeasurement | undefined;
  if (input.left_measurement_id) {
    leftMeasurement = measurementStore.get(input.left_measurement_id);
    if (!leftMeasurement) return measurementNotFound(input.left_measurement_id, 'Left measurement');
  }

  let rightMeasurement: StoredMeasurement | undefined;
  if (input.right_measurement_id) {
    rightMeasurement = measurementStore.get(input.right_measurement_id);
    if (!rightMeasurement) return measurementNotFound(input.right_measurement_id, 'Right measurement');
  }

  let subMeasurement: StoredMeasurement | undefined;
  if (input.sub_measurement_id) {
    subMeasurement = measurementStore.get(input.sub_measurement_id);
    if (!subMeasurement) return measurementNotFound(input.sub_measurement_id, 'Sub measurement');
  }

  let preMeasurement: StoredMeasurement | undefined;
  if (input.pre_measurement_id) {
    preMeasurement = measurementStore.get(input.pre_measurement_id);
    if (!preMeasurement) return measurementNotFound(input.pre_measurement_id, 'Pre-adjustment measurement');
  }

  // Evaluate success criteria
  const result = evaluateSuccessCriteria(measurement, {
    leftMeasurement,
    rightMeasurement,
    subMeasurement
  });

  tuiEventBus.emit('optimization:progress', result);

  const featureComparison = preMeasurement
    ? compareFeatures(
      preMeasurement.frequency_response,
      measurement.frequency_response,
      undefined,
      measuredRepeatability(preMeasurement, measurement)
    )
    : undefined;
  const detected = detectIssues(measurement.frequency_response).list;

  const gaps: ConfidenceLimitation[] = criteriaNotMeasured(result);
  if (
    subMeasurement && result.sub_integration.zone !== 'not_measured' &&
    timingComparability(measurement.frequency_response, subMeasurement.frequency_response) === 'unknown'
  ) {
    gaps.push(timingReferenceUnknownLimitation());
  }
  if (featureComparison && featureComparison.not_compared.length > 0) {
    const list = featureComparison.not_compared
      .map(f => `${f.kind} at ${f.before.frequency_hz.toFixed(0)} Hz`)
      .join(', ');
    gaps.push(limitation(
      'features_not_compared',
      `${featureComparison.not_compared.length} pre-measurement feature(s) could not be compared (${list}): ` +
        `${featureComparison.not_compared[0].reason}`
    ));
  }
  if (featureComparison) gaps.push(...progressRepeatabilityLimitations(featureComparison.changes));

  return {
    status: 'success',
    data: {
      ...result,
      detected_issues: detected,
      ...(featureComparison && {
        feature_changes: featureComparison.changes,
        features_not_compared: featureComparison.not_compared
      }),
      ...guardrailFields({
        frequencyResponses: [measurement, leftMeasurement, rightMeasurement, subMeasurement, preMeasurement],
        listeningPosition: measurement,
        features: detected.issues,
        gaps
      })
    }
  };
}

// ============================================================================
// Confidence limitations
// ============================================================================

/** Each progress criterion left out of the verdict, with its reason. */
function criteriaNotMeasured(result: SuccessCriteriaResult): ConfidenceLimitation[] {
  return result.criteria_not_measured.map(name => {
    const criterion = result[name];
    const reason = criterion.zone === 'not_measured' ? criterion.reason : '';
    return limitation('criterion_not_measured', `${name} was not measured and is left out of overall_zone and should_stop: ${reason}`);
  });
}

/** A validation's repeatability limitations: assumed 1 dB, or unchanged within the measured figure. */
function validationRepeatabilityLimitations(result: ValidationResult): ConfidenceLimitation[] {
  if (result.repeatability === 'assumed') return [repeatabilityNotMeasuredLimitation()];
  if (result.improvement_type !== 'unchanged') return [];
  return [withinRepeatabilityLimitation([{
    label: result.metric_name,
    change_db: result.improvement_db,
    bound_db: result.unchanged_bound_db
  }])];
}

/** check_progress feature changes: which assumed 1 dB, and which were unchanged within the measured figure. */
function progressRepeatabilityLimitations(changes: FeatureChange[]): ConfidenceLimitation[] {
  const gaps: ConfidenceLimitation[] = [];
  const assumed = changes.filter(c => c.repeatability_std_dev_db === null);
  if (assumed.length === changes.length && changes.length > 0) {
    gaps.push(repeatabilityNotMeasuredLimitation());
  } else if (assumed.length > 0) {
    gaps.push(repeatabilityNotMeasuredLimitation(assumed.map(c => `${c.before.frequency_hz.toFixed(0)} Hz`).join(', ')));
  }
  const within = changes.filter(c => c.outcome === 'unchanged' && c.repeatability_std_dev_db !== null);
  if (within.length > 0) {
    gaps.push(withinRepeatabilityLimitation(within.map(c => ({
      label: `${c.kind} at ${c.before.frequency_hz.toFixed(0)} Hz`,
      change_db: c.change_db,
      bound_db: c.unchanged_bound_db
    }))));
  }
  return gaps;
}

/** Band-range validation categories stand in for an analysis the validation does not run. */
function proxyMetricLimitation(category: ValidationCategory | undefined): ConfidenceLimitation | undefined {
  switch (category) {
    case 'sub_integration':
      return limitation(
        'proxy_metric',
        `Validated as the band range of each measurement in the part of ${FREQUENCY_RANGES.crossover[0]}-${FREQUENCY_RANGES.crossover[1]} Hz both cover, ` +
          'not a mains-plus-sub phase analysis; check sub integration with check_progress and a sub measurement.'
      );
    case 'lr_symmetry':
      return limitation(
        'proxy_metric',
        `Validated as the band range of each measurement in the part of ${FREQUENCY_RANGES.bass[0]}-${FREQUENCY_RANGES.bass[1]} Hz both cover, ` +
          'not a left/right comparison; check balance with check_progress and both channel measurements.'
      );
    default:
      return undefined;
  }
}
