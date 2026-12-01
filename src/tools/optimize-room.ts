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
import type { StoredMeasurement } from '../types/index.js';
import {
  DEFAULT_SETUP,
  journalStatus,
  openRecommendation,
  earlierAttempts,
  getEntry,
  recordOutcome,
  sameIssue,
  sameMeasurement,
  type JournalEntry,
  type JournalMeasurementRef
} from '../journal/index.js';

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
    .describe('Pre-adjustment measurement for validation. May be omitted with recommendation_id: the measurement the recommendation was made from is used.'),
  target_frequency_hz: z.number().optional()
    .describe('Frequency of issue being validated. May be omitted with recommendation_id.'),
  target_category: z.string().optional()
    .describe('Category of issue being validated, as reported by get_recommendation (peak, room_modes, null, sbir, sbir_candidate, sub_integration, lr_symmetry). May be omitted with recommendation_id.'),
  recommendation_id: z.string().optional()
    .describe('validate_adjustment: the recommendation_id get_recommendation returned. Records this attempt and its result in the journal.'),
  change_made: z.string().max(500).optional()
    .describe('validate_adjustment: what was physically changed, in a sentence (e.g. "moved left monitor 15 cm away from the back wall"). Kept in the journal with the result.'),

  // Journal scope
  setup_label: z.string().min(1).max(80).optional()
    .describe('Names the room setup the journal files recommendations and attempts under (default "default"). Change it when the room or speaker layout changes, so attempts from the old layout are not shown against the new one.'),
  channel: z.enum(['left', 'right', 'sub', 'combined']).optional()
    .describe('Which speaker measurement_id is of. Keeps left and right attempts apart in the journal.'),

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

/** An earlier try at the same issue in the same setup, and how it went. */
export interface EarlierAttempt {
  recommendation_id: string;
  date: string;
  /** What was recommended then, as it was returned */
  recommendation: Record<string, unknown>;
  change_made?: string;
  improvement_type: string;
  summary: string;
}

export interface JournalNote {
  /** Whether the journal outlives this server process */
  persisted: boolean;
  path?: string;
  hint?: string;
  error?: string;
}

export interface GetRecommendationResult {
  recommendation: PlacementRecommendation;
  priority_rank: number;
  total_issues: number;
  next_steps: string;
  /** Pass this to validate_adjustment so the attempt and its result are recorded */
  recommendation_id?: string;
  /** What was tried before for this issue in this setup. Shown for context; it does not change the advice. */
  earlier_attempts?: EarlierAttempt[];
  journal?: JournalNote;
}

export type ValidateAdjustmentResult = ValidationResult & {
  journal?: JournalNote & { recorded: boolean; recommendation_id?: string; reason?: string };
};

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

  // Journal: what was tried before for this issue, and an ID for this recommendation
  const setup = input.setup_label ?? DEFAULT_SETUP;
  let journal: Pick<GetRecommendationResult, 'recommendation_id' | 'earlier_attempts' | 'journal'>;
  try {
    const issue = {
      category: recommendation.issue_category,
      frequency_hz: recommendation.issue_frequency_hz,
      severity: recommendation.issue_severity,
      description: topIssue.issue
    };
    const attempts = earlierAttempts(setup, input.channel, issue);
    const entry = openRecommendation({
      setup,
      channel: input.channel,
      measurement: measurementRef(measurement),
      issue,
      recommendation: { ...recommendation }
    });

    journal = {
      recommendation_id: entry.id,
      earlier_attempts: attempts.map(describeAttempt),
      journal: journalNote()
    };
  } catch (error) {
    // The journal is a record, not a dependency: the advice stands without it
    journal = { journal: { persisted: false, error: error instanceof Error ? error.message : 'Journal unavailable' } };
  }

  return {
    status: 'success',
    data: {
      recommendation,
      priority_rank: 1,
      total_issues: allIssues.length,
      next_steps: nextSteps(topIssue),
      ...journal
    }
  };
}

// How close an explicit target frequency must be to the recommendation's to
// count as validating that recommendation (the recommendation reports whole Hz)
const SAME_TARGET_TOLERANCE = 0.02;

function measurementRef(measurement: StoredMeasurement): JournalMeasurementRef {
  return {
    id: measurement.id,
    rew_uuid: measurement.rew_uuid,
    // A store ID is handed out again after a restart; this tells such twins apart
    stored_at: measurement.rew_uuid ? undefined : measurement.timestamp,
    name: measurement.parsed_file_metadata?.measurement_name
  };
}

function describeAttempt(entry: JournalEntry): EarlierAttempt {
  return {
    recommendation_id: entry.id,
    date: entry.outcome!.recorded_at,
    recommendation: entry.recommendation,
    change_made: entry.outcome!.change_made,
    improvement_type: entry.outcome!.improvement_type,
    summary: entry.outcome!.summary
  };
}

function journalNote(): JournalNote {
  const status = journalStatus();
  return status.persisted
    ? status
    : { persisted: false, hint: 'Kept for this server run only. Set REW_MCP_DATA_DIR to a directory to keep the journal across restarts.' };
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

  return 'Make this adjustment, then re-measure and call validate_adjustment to check if it helped. Pass the recommendation_id and a change_made note saying what was moved, so the attempt is recorded.';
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
  // With a recommendation_id, what was recommended (and from which measurement)
  // is already known
  let entry: JournalEntry | undefined;
  let journalError: string | undefined;
  if (input.recommendation_id) {
    try {
      entry = getEntry(input.recommendation_id);
    } catch (error) {
      journalError = error instanceof Error ? error.message : 'Journal unavailable';
    }
  }

  const preMeasurementId = input.pre_measurement_id ?? entry?.measurement.id;
  const targetCategory = input.target_category ?? entry?.issue.category;
  const targetFrequencyHz = input.target_frequency_hz ?? entry?.issue.frequency_hz;

  // Validate required parameters
  if (!preMeasurementId) {
    return {
      status: 'error',
      error_type: 'validation_error',
      message: 'validate_adjustment action requires pre_measurement_id parameter (or a recommendation_id the journal knows)'
    };
  }

  // The frequency matters for a peak or a null only; an L/R or sub
  // recommendation reports issue_frequency_hz 0 and is validated without one
  if (!targetCategory) {
    return {
      status: 'error',
      error_type: 'validation_error',
      message: 'validate_adjustment action requires target_category (the issue_category of the recommendation), or a recommendation_id the journal knows'
    };
  }

  if (needsTargetFrequency(targetCategory) && !targetFrequencyHz) {
    return {
      status: 'error',
      error_type: 'validation_error',
      message: `validate_adjustment action requires target_frequency_hz for a ${targetCategory} issue (the issue_frequency_hz of the recommendation)`
    };
  }

  // Get measurements
  const preMeasurement = await resolveMeasurement(preMeasurementId);
  const postMeasurement = await resolveMeasurement(input.measurement_id);

  if (!preMeasurement) {
    return {
      status: 'error',
      error_type: 'measurement_not_found',
      message: `Pre-adjustment measurement '${preMeasurementId}' not found`
    };
  }

  // A before measurement taken from the journal has to be the one the
  // recommendation was made from, not another that now carries its store ID
  if (!input.pre_measurement_id && entry && !sameMeasurement(entry.measurement, measurementRef(preMeasurement))) {
    return {
      status: 'error',
      error_type: 'measurement_not_found',
      message: `The measurement recommendation ${entry.id} was made from ('${entry.measurement.name ?? entry.measurement.id}') is no longer in the store; '${preMeasurementId}' is now a different measurement`,
      suggestion: 'Store IDs do not survive a restart. Load the before measurement again and pass its ID as pre_measurement_id.'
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
    frequency_hz: targetFrequencyHz ?? 0,
    category: targetCategory
  };

  const validationResult = validateAdjustment(
    preMeasurement,
    postMeasurement,
    targetIssue
  );

  tuiEventBus.emit('optimization:validated', validationResult);

  return {
    status: 'success',
    data: {
      ...validationResult,
      journal: recordAttempt(input, entry, journalError, preMeasurement, postMeasurement, validationResult)
    }
  };
}

/**
 * Write the attempt and its result to the journal, and say whether that happened.
 */
function recordAttempt(
  input: OptimizeRoomInput,
  entry: JournalEntry | undefined,
  journalError: string | undefined,
  preMeasurement: StoredMeasurement,
  postMeasurement: StoredMeasurement,
  result: ValidationResult
): ValidateAdjustmentResult['journal'] {
  if (!input.recommendation_id) {
    return { ...journalNote(), recorded: false, reason: 'No recommendation_id was given, so this attempt is not in the journal.' };
  }

  if (journalError) {
    return { persisted: false, recorded: false, recommendation_id: input.recommendation_id, error: journalError };
  }

  if (!entry) {
    return { ...journalNote(), recorded: false, recommendation_id: input.recommendation_id, reason: `The journal has no recommendation ${input.recommendation_id}.` };
  }

  // What was validated has to be what was recommended: the same kind of issue
  // at the same frequency. A target moved even a little compares another band.
  const validated = { category: input.target_category ?? entry.issue.category, frequency_hz: input.target_frequency_hz ?? entry.issue.frequency_hz };
  const sameTarget = sameIssue(validated, entry.issue) && (
    Math.round(validated.frequency_hz) === Math.round(entry.issue.frequency_hz) ||
    Math.abs(validated.frequency_hz - entry.issue.frequency_hz) <= SAME_TARGET_TOLERANCE * entry.issue.frequency_hz);

  if (!sameTarget) {
    return {
      ...journalNote(),
      recorded: false,
      recommendation_id: entry.id,
      reason: `Recommendation ${entry.id} is about "${entry.issue.description}"; this validation was of ${validated.category} at ${validated.frequency_hz} Hz, so it was not filed under it.`
    };
  }

  // A validation that could not measure the issue is not a result. The
  // recommendation stays open for the one that can.
  if (result.improvement_type === 'not_validated') {
    // Read now, not from before the measurements were fetched: another
    // validation may have recorded a result in between
    let onRecord: JournalEntry | undefined;
    try {
      onRecord = getEntry(entry.id);
    } catch (error) {
      return { persisted: false, recorded: false, recommendation_id: entry.id, error: error instanceof Error ? error.message : 'Journal unavailable' };
    }

    return {
      ...journalNote(),
      recorded: false,
      recommendation_id: entry.id,
      reason: onRecord?.outcome
        ? `Nothing was measured, so nothing was recorded. Recommendation ${entry.id} already has a result on record (${onRecord.outcome.recorded_at}), which was kept; for another attempt call get_recommendation again and use the new recommendation_id.`
        : `Nothing was measured, so nothing was recorded. Recommendation ${entry.id} stays open: validate again with the same recommendation_id once the reason above is dealt with.`
    };
  }

  try {
    const outcome = recordOutcome(entry.id, {
      change_made: input.change_made,
      before: measurementRef(preMeasurement),
      after: measurementRef(postMeasurement),
      improvement_type: result.improvement_type,
      pre_value_db: result.pre_value_db,
      post_value_db: result.post_value_db,
      summary: result.summary
    });

    if (outcome?.recorded === 'conflict') {
      return {
        ...journalNote(),
        recorded: false,
        recommendation_id: entry.id,
        reason: `Recommendation ${entry.id} already has a result on record (${outcome.entry.outcome!.recorded_at}) for a different pair of measurements, and it was kept. Call get_recommendation again and use the new recommendation_id for this attempt.`
      };
    }
  } catch (error) {
    return { persisted: false, recorded: false, recommendation_id: entry.id, error: error instanceof Error ? error.message : 'Journal unavailable' };
  }

  return { ...journalNote(), recorded: true, recommendation_id: entry.id };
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
