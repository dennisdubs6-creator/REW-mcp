/**
 * Success Criteria Evaluation
 *
 * Evaluates progress toward the band-range and balance targets with zone-based classification.
 * Provides separate evaluations for smoothness, L/R balance, and sub integration.
 */

import type { FrequencyResponseData, StoredMeasurement } from '../types/index.js';
import { bandStats, channelDeviation, sharedBand } from '../analysis/band-stats.js';
import { detectIssues } from '../analysis/peaks-nulls.js';
import { missingPhaseReason, predictCombinedResponse } from '../analysis/sub-integration.js';
import {
  BAND_EDGE_TOLERANCE_OCTAVES,
  CROSSOVER_RANGE_DB,
  FREQUENCY_RANGES,
  LR_DEVIATION_DB,
  SEVERITY_BANDS_DB,
  SMOOTHNESS_RANGE_DB,
  TARGET_TOLERANCE_DB,
  type FrequencyRange
} from '../analysis/rules.js';

// ============================================================================
// Types
// ============================================================================

export type SuccessZone = 'good' | 'acceptable' | 'needs_work';

/** The criteria a progress check evaluates. */
export type CriterionName = 'smoothness' | 'lr_balance' | 'sub_integration';

export interface ZoneEvaluation {
  zone: SuccessZone;
  /** Band range (max − min SPL) in the evaluated band. */
  range_db: number;
  /** The band range (max − min SPL) up to which the zone is 'good'; not ± about a mean. */
  target_db: number;
  message: string;
}

export interface BalanceEvaluation {
  zone: SuccessZone;
  max_deviation_db: number;
  target_db: number;
  message: string;
}

/**
 * A criterion whose input was absent or unusable. It carries no value, and is
 * excluded from `overall_zone` and `should_stop`.
 */
export interface NotMeasuredCriterion {
  zone: 'not_measured';
  reason: string;
  message: string;
}

export interface SuccessCriteriaResult {
  smoothness: ZoneEvaluation | NotMeasuredCriterion;
  lr_balance: BalanceEvaluation | NotMeasuredCriterion;
  sub_integration: ZoneEvaluation | NotMeasuredCriterion;
  /** Worst zone of the measured criteria; 'not_measured' when none was measured. */
  overall_zone: SuccessZone | 'not_measured';
  /** Criteria left out of `overall_zone` and `should_stop` because they were not measured. */
  criteria_not_measured: CriterionName[];
  /** True only when at least one criterion was measured and every measured criterion is 'good'. */
  should_stop: boolean;
  progress_summary: string;
  limitation_note?: string;
}

export interface SuccessCriteriaOptions {
  leftMeasurement?: StoredMeasurement;
  rightMeasurement?: StoredMeasurement;
  /** Sub measured alone. `measurement` is then taken as the mains measured alone. */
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
 * - Sub Integration (40-100 Hz band range of mains + sub summed with phase):
 *   good <= 4 dB, acceptable <= 6 dB
 *
 * A criterion whose measurements are absent (or, for sub integration, lack
 * phase data) is 'not_measured' with a reason, and is excluded from the
 * overall zone and the stop signal.
 */
export function evaluateSuccessCriteria(
  measurement: StoredMeasurement,
  options: SuccessCriteriaOptions = {}
): SuccessCriteriaResult {
  const { leftMeasurement, rightMeasurement, subMeasurement } = options;

  const smoothness = evaluateSmoothness(measurement);
  const lr_balance = evaluateLRBalance(leftMeasurement, rightMeasurement);
  const sub_integration = evaluateSubIntegration(measurement, subMeasurement);

  const criteria: Array<[CriterionName, { zone: SuccessZone | 'not_measured' }]> = [
    ['smoothness', smoothness],
    ['lr_balance', lr_balance],
    ['sub_integration', sub_integration]
  ];
  const measuredZones = criteria
    .map(([, c]) => c.zone)
    .filter((z): z is SuccessZone => z !== 'not_measured');
  const criteria_not_measured = criteria
    .filter(([, c]) => c.zone === 'not_measured')
    .map(([name]) => name);

  // Overall zone and the stop signal rest on every measured criterion
  const overall_zone = measuredZones.length > 0 ? getWorstZone(measuredZones) : 'not_measured';
  const should_stop = measuredZones.length > 0 && measuredZones.every(z => z === 'good');

  const progress_summary = generateProgressSummary(smoothness, lr_balance, sub_integration);
  const limitation_note = generateLimitationNote(smoothness, measurement);

  return {
    smoothness,
    lr_balance,
    sub_integration,
    overall_zone,
    criteria_not_measured,
    should_stop,
    progress_summary,
    limitation_note
  };
}

// ============================================================================
// Zone Evaluations
// ============================================================================

function notMeasured(reason: string): NotMeasuredCriterion {
  return { zone: 'not_measured', reason, message: `Not measured: ${reason}` };
}

function bandLabel([minHz, maxHz]: FrequencyRange): string {
  return `${minHz}-${maxHz} Hz`;
}

/** Whether `fr` has data from the band's lower edge to its upper edge, give or take a grid point. */
function spansBand(fr: FrequencyResponseData, [minHz, maxHz]: FrequencyRange): boolean {
  const f = fr.frequencies_hz;
  const tolerance = 2 ** BAND_EDGE_TOLERANCE_OCTAVES;
  return f.length > 0 && f[0] <= minHz * tolerance && f[f.length - 1] >= maxHz / tolerance;
}

/** The range `fr` has data in, for a message. */
function coverageLabel(fr: FrequencyResponseData): string {
  const f = fr.frequencies_hz;
  if (f.length === 0) return 'no frequencies';
  return `${Math.round(f[0])}-${Math.round(f[f.length - 1])} Hz`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Evaluate smoothness (range in the 40-200 Hz band).
 */
function evaluateSmoothness(measurement: StoredMeasurement): ZoneEvaluation | NotMeasuredCriterion {
  const band = FREQUENCY_RANGES.smoothness;
  const stats = bandStats(measurement.frequency_response, band);
  if (stats.count < 2) {
    return notMeasured(`The measurement has fewer than 2 points in ${bandLabel(band)}`);
  }
  const range_db = stats.range_db;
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
    message = range_db.toFixed(1) + " dB range - target is a range of " + target_db + " dB or less (max - min)";
  }

  return { zone, range_db, target_db, message };
}

/**
 * Evaluate L/R balance. Needs both a left and a right measurement.
 */
function evaluateLRBalance(
  leftMeasurement?: StoredMeasurement,
  rightMeasurement?: StoredMeasurement
): BalanceEvaluation | NotMeasuredCriterion {
  if (!leftMeasurement && !rightMeasurement) {
    return notMeasured('No left/right measurements given (left_measurement_id and right_measurement_id)');
  }
  if (!leftMeasurement || !rightMeasurement) {
    const given = leftMeasurement ? 'left' : 'right';
    const missing = leftMeasurement ? 'right_measurement_id' : 'left_measurement_id';
    return notMeasured(`Only the ${given} measurement was given; L/R balance also needs ${missing}`);
  }

  const band = FREQUENCY_RANGES.lr_balance;
  const left = leftMeasurement.frequency_response;
  const right = rightMeasurement.frequency_response;
  const shared = sharedBand(left, right, band);
  if (!shared) {
    return notMeasured(`The left and right measurements share too little of ${bandLabel(band)}`);
  }
  const deviation = channelDeviation(left, right, shared);
  const max_deviation_db = deviation.max_deviation_db;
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
 * Evaluate sub integration: the range, in the 40-100 Hz crossover band, of the
 * mains and sub responses summed with their measured phase. Needs a sub
 * measurement, phase data in both, and both covering the whole band.
 */
function evaluateSubIntegration(
  mains: StoredMeasurement,
  subMeasurement?: StoredMeasurement
): ZoneEvaluation | NotMeasuredCriterion {
  if (!subMeasurement) {
    return notMeasured('No sub measurement given (sub_measurement_id)');
  }
  const noPhase = missingPhaseReason(mains.frequency_response, subMeasurement.frequency_response);
  if (noPhase !== null) {
    return notMeasured(noPhase);
  }

  const band = FREQUENCY_RANGES.crossover;
  // The sum exists only where both have data: a range over part of the band is not the band's
  const short = ([['mains', mains], ['sub', subMeasurement]] as const)
    .filter(([, m]) => !spansBand(m.frequency_response, band))
    .map(([name, m]) => `the ${name} measurement covers ${coverageLabel(m.frequency_response)}`);
  if (short.length > 0) {
    return notMeasured(`${capitalize(short.join(' and '))}, not the whole of ${bandLabel(band)}`);
  }
  const combined = predictCombinedResponse(mains.frequency_response, subMeasurement.frequency_response);
  const stats = bandStats(combined, band);
  if (stats.count < 2) {
    return notMeasured(`The mains and sub measurements have fewer than 2 points in ${bandLabel(band)}`);
  }
  const range_db = stats.range_db;
  const target_db = CROSSOVER_RANGE_DB.good;

  let zone: SuccessZone;
  let message: string;

  if (range_db <= CROSSOVER_RANGE_DB.good) {
    zone = 'good';
    message = "Smooth crossover (" + range_db.toFixed(1) + " dB range) - within the target range of " + target_db + " dB";
  } else if (range_db <= CROSSOVER_RANGE_DB.acceptable) {
    zone = 'acceptable';
    message = "Acceptable integration (" + range_db.toFixed(1) + " dB range vs " + target_db + " dB goal) - fine-tuning possible";
  } else {
    zone = 'needs_work';
    message = range_db.toFixed(1) + " dB range in crossover region - target is a range of " + target_db + " dB or less (max - min)";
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
 * Generate plain language progress summary, naming each criterion's zone or
 * "Not measured".
 */
function generateProgressSummary(
  smoothness: { zone: SuccessZone | 'not_measured' },
  lr_balance: { zone: SuccessZone | 'not_measured' },
  sub_integration: { zone: SuccessZone | 'not_measured' }
): string {
  const label = (zone: SuccessZone | 'not_measured'): string =>
    capitalizeFirstLetter(zone.replace('_', ' '));

  return [
    "Smoothness: " + label(smoothness.zone),
    "L/R Balance: " + label(lr_balance.zone),
    "Sub: " + label(sub_integration.zone)
  ].join('. ') + '.';
}

/**
 * Generate limitation note if target may not be achievable: smoothness still
 * needs work and the shared issue list holds a significant feature in the
 * smoothness band.
 */
function generateLimitationNote(
  smoothness: ZoneEvaluation | NotMeasuredCriterion,
  measurement: StoredMeasurement
): string | undefined {
  if (smoothness.zone !== 'needs_work') return undefined;

  const worst = detectIssues(measurement.frequency_response, FREQUENCY_RANGES.smoothness).list.issues
    .reduce<{ frequency_hz: number; magnitude_db: number } | undefined>(
      (w, i) => (w === undefined || i.magnitude_db > w.magnitude_db ? i : w),
      undefined
    );

  if (worst && worst.magnitude_db >= SEVERITY_BANDS_DB.significant) {
    return "The target range of " + TARGET_TOLERANCE_DB + " dB may not be achievable without treatment at " + worst.frequency_hz.toFixed(0) + " Hz";
  }

  return undefined;
}

/**
 * Capitalize first letter of a string.
 */
function capitalizeFirstLetter(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1);
}
