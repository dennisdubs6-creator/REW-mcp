/**
 * Success Criteria Evaluation
 *
 * Evaluates progress toward +-3dB target with zone-based classification.
 * Provides separate evaluations for smoothness, L/R balance, and sub integration.
 */

import type { StoredMeasurement } from '../types/index.js';
import { bandRangeDb, channelDeviation } from '../analysis/band-stats.js';
import { detectIssues } from '../analysis/peaks-nulls.js';
import {
  CROSSOVER_RANGE_DB,
  FREQUENCY_RANGES,
  LR_DEVIATION_DB,
  SEVERITY_BANDS_DB,
  SMOOTHNESS_RANGE_DB,
  TARGET_TOLERANCE_DB
} from '../analysis/rules.js';

// ============================================================================
// Types
// ============================================================================

export type SuccessZone = 'good' | 'acceptable' | 'needs_work';

export interface ZoneEvaluation {
  zone: SuccessZone;
  /** Band range (max − min SPL) in the evaluated band. */
  range_db: number;
  target_db: number;
  message: string;
}

export interface BalanceEvaluation {
  zone: SuccessZone;
  max_deviation_db: number;
  target_db: number;
  message: string;
}

export interface SuccessCriteriaResult {
  smoothness: ZoneEvaluation;
  lr_balance: BalanceEvaluation;
  sub_integration: ZoneEvaluation;
  overall_zone: SuccessZone;
  should_stop: boolean;
  progress_summary: string;
  limitation_note?: string;
}

export interface SuccessCriteriaOptions {
  leftMeasurement?: StoredMeasurement;
  rightMeasurement?: StoredMeasurement;
  subMeasurement?: StoredMeasurement;
}

// ============================================================================
// Main Evaluation Function
// ============================================================================

/**
 * Evaluate success criteria with zone-based classification.
 *
 * Zone thresholds come from the shared rules (src/analysis/rules.ts):
 * - Smoothness (40-200 Hz band range): good <= 3 dB, acceptable <= 5 dB
 * - L/R Balance (max deviation): good <= 1 dB, acceptable <= 2 dB
 * - Sub Integration (40-100 Hz band range): good <= 4 dB, acceptable <= 6 dB
 */
export function evaluateSuccessCriteria(
  measurement: StoredMeasurement,
  options: SuccessCriteriaOptions = {}
): SuccessCriteriaResult {
  const { leftMeasurement, rightMeasurement, subMeasurement } = options;

  // Evaluate smoothness (primary metric)
  const smoothness = evaluateSmoothness(measurement);

  // Evaluate L/R balance (if separate measurements provided)
  const lr_balance = evaluateLRBalance(leftMeasurement, rightMeasurement);

  // Evaluate sub integration (if sub measurement provided)
  const sub_integration = evaluateSubIntegration(measurement, subMeasurement);

  // Determine overall zone (worst of the three)
  const overall_zone = getWorstZone([smoothness.zone, lr_balance.zone, sub_integration.zone]);

  // Determine if optimization should stop
  const should_stop = smoothness.zone === 'good';

  // Generate progress summary
  const progress_summary = generateProgressSummary(smoothness, lr_balance, sub_integration);

  // Generate limitation note if applicable
  const limitation_note = generateLimitationNote(smoothness, measurement);

  return {
    smoothness,
    lr_balance,
    sub_integration,
    overall_zone,
    should_stop,
    progress_summary,
    limitation_note
  };
}

// ============================================================================
// Zone Evaluations
// ============================================================================

/**
 * Evaluate smoothness (range in the 40-200 Hz band).
 */
function evaluateSmoothness(measurement: StoredMeasurement): ZoneEvaluation {
  const range_db = bandRangeDb(measurement.frequency_response, FREQUENCY_RANGES.smoothness);
  const target_db = TARGET_TOLERANCE_DB;

  let zone: SuccessZone;
  let message: string;

  if (range_db <= SMOOTHNESS_RANGE_DB.good) {
    zone = 'good';
    message = "Within target (" + range_db.toFixed(1) + " dB range) - further gains will be marginal";
  } else if (range_db <= SMOOTHNESS_RANGE_DB.acceptable) {
    zone = 'acceptable';
    message = "Close to target (" + range_db.toFixed(1) + " dB range vs " + target_db + " dB goal) - improvement possible";
  } else {
    zone = 'needs_work';
    message = range_db.toFixed(1) + " dB range - target is +-" + target_db + " dB";
  }

  return { zone, range_db, target_db, message };
}

/**
 * Evaluate L/R balance.
 */
function evaluateLRBalance(
  leftMeasurement?: StoredMeasurement,
  rightMeasurement?: StoredMeasurement
): BalanceEvaluation {
  // If measurements not provided, default to 'good' zone
  if (!leftMeasurement || !rightMeasurement) {
    return {
      zone: 'good',
      max_deviation_db: 0,
      target_db: LR_DEVIATION_DB.excellent,
      message: 'L/R measurements not provided - skipping balance evaluation'
    };
  }

  const max_deviation_db = channelDeviation(
    leftMeasurement.frequency_response,
    rightMeasurement.frequency_response,
    FREQUENCY_RANGES.lr_balance
  ).max_deviation_db;
  const target_db = LR_DEVIATION_DB.excellent;

  let zone: SuccessZone;
  let message: string;

  if (max_deviation_db <= LR_DEVIATION_DB.excellent) {
    zone = 'good';
    message = "Excellent balance (" + max_deviation_db.toFixed(1) + " dB deviation) - within +-" + target_db + " dB target";
  } else if (max_deviation_db <= LR_DEVIATION_DB.good) {
    zone = 'acceptable';
    message = "Good balance (" + max_deviation_db.toFixed(1) + " dB vs " + target_db + " dB goal) - slight adjustment may help";
  } else {
    zone = 'needs_work';
    message = max_deviation_db.toFixed(1) + " dB deviation - target is +-" + target_db + " dB for excellent imaging";
  }

  return { zone, max_deviation_db, target_db, message };
}

/**
 * Evaluate sub integration (range in the 40-100 Hz crossover band).
 */
function evaluateSubIntegration(
  measurement: StoredMeasurement,
  _subMeasurement?: StoredMeasurement
): ZoneEvaluation {
  // If sub measurement not provided, use crossover region range from main measurement
  const range_db = bandRangeDb(measurement.frequency_response, FREQUENCY_RANGES.crossover);
  const target_db = CROSSOVER_RANGE_DB.good;

  let zone: SuccessZone;
  let message: string;

  if (range_db <= CROSSOVER_RANGE_DB.good) {
    zone = 'good';
    message = "Smooth crossover (" + range_db.toFixed(1) + " dB range) - within +-" + target_db + " dB target";
  } else if (range_db <= CROSSOVER_RANGE_DB.acceptable) {
    zone = 'acceptable';
    message = "Acceptable integration (" + range_db.toFixed(1) + " dB range vs " + target_db + " dB goal) - fine-tuning possible";
  } else {
    zone = 'needs_work';
    message = range_db.toFixed(1) + " dB range in crossover region - target is +-" + target_db + " dB";
  }

  return { zone, range_db, target_db, message };
}

// ============================================================================
// Summary Helpers
// ============================================================================

/**
 * Get worst zone from multiple evaluations.
 */
function getWorstZone(zones: SuccessZone[]): SuccessZone {
  if (zones.includes('needs_work')) return 'needs_work';
  if (zones.includes('acceptable')) return 'acceptable';
  return 'good';
}

/**
 * Generate plain language progress summary.
 */
function generateProgressSummary(
  smoothness: ZoneEvaluation,
  lr_balance: BalanceEvaluation,
  sub_integration: ZoneEvaluation
): string {
  const parts: string[] = [];

  parts.push("Smoothness: " + capitalizeFirstLetter(smoothness.zone.replace('_', ' ')));

  if (lr_balance.max_deviation_db > 0) {
    parts.push("L/R Balance: " + capitalizeFirstLetter(lr_balance.zone.replace('_', ' ')));
  }

  parts.push("Sub: " + capitalizeFirstLetter(sub_integration.zone.replace('_', ' ')));

  return parts.join('. ') + '.';
}

/**
 * Generate limitation note if target may not be achievable: smoothness still
 * needs work and the shared issue list holds a significant feature in the
 * smoothness band.
 */
function generateLimitationNote(
  smoothness: ZoneEvaluation,
  measurement: StoredMeasurement
): string | undefined {
  if (smoothness.zone !== 'needs_work') return undefined;

  const worst = detectIssues(measurement.frequency_response, FREQUENCY_RANGES.smoothness).list.issues
    .reduce<{ frequency_hz: number; magnitude_db: number } | undefined>(
      (w, i) => (w === undefined || i.magnitude_db > w.magnitude_db ? i : w),
      undefined
    );

  if (worst && worst.magnitude_db >= SEVERITY_BANDS_DB.significant) {
    return "Target +-" + TARGET_TOLERANCE_DB + "dB may not be achievable without treatment at " + worst.frequency_hz.toFixed(0) + " Hz";
  }

  return undefined;
}

/**
 * Capitalize first letter of a string.
 */
function capitalizeFirstLetter(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1);
}
