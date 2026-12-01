/**
 * Optimization Validation
 *
 * Validates a placement adjustment by comparing the same feature before and
 * after: improved, slightly improved, unchanged, worsened or moved (shared
 * feature matching, src/analysis/feature-matching.ts). Provides the next step
 * for each outcome.
 */

import { detectIssues } from '../analysis/peaks-nulls.js';
import type { DetectedIssue } from '../types/issues.js';
import { bandRangeDb, sharedBand } from '../analysis/band-stats.js';
import {
  compareFeature,
  findFeature,
  isFeatureChange,
  isResolved,
  readFeatureAt,
  readingOf
} from '../analysis/feature-matching.js';
import { boundForStdDev, measuredRepeatability, repeatabilityPhrase, worstStdDevIn } from '../analysis/repeatability.js';
import { FEATURE_MATCHING, FREQUENCY_RANGES, classifySeverity, type FrequencyRange } from '../analysis/rules.js';
import type { StoredMeasurement, FrequencyResponseData, MeasurementRepeatability } from '../types/index.js';
import type { FeatureChange, FeatureKind, FeatureOutcome, FeatureReading } from '../types/feature-matching.js';

// ============================================================================
// Types
// ============================================================================

/**
 * A feature outcome, or `slightly_improved`: smaller by more than
 * repeatability but still in the same severity band, so not resolved.
 */
export type ImprovementType = FeatureOutcome | 'slightly_improved';

export interface ValidationResult {
  improvement_type: ImprovementType;
  metric_name: string;
  /** Feature height/depth (or band range) before, dB. */
  pre_value_db: number;
  /** Feature height/depth (or band range) after, dB; read from the after-measurement, never assumed. */
  post_value_db: number;
  /** `pre_value_db − post_value_db`: positive when the issue got smaller. */
  improvement_db: number;
  /** `improvement_db` as a percentage of `pre_value_db`; null when the before value is under the unchanged threshold. */
  improvement_percent: number | null;
  /** The feature in the before-measurement (feature categories only). */
  before_feature?: FeatureReading;
  /** The matched after-feature, or the after-level at the before-frequency when none was detected nearby. */
  after_feature?: FeatureReading;
  /** How far the feature moved, Hz (feature categories only). */
  frequency_shift_hz?: number;
  /** The change, dB, under which the result is unchanged: the larger of 1 dB and twice the measured standard deviation, or 1 dB assumed. */
  unchanged_bound_db: number;
  /** Whether that bound rests on measured repeatability or on the assumed 1 dB. */
  repeatability: 'measured' | 'assumed';
  /** Measured standard deviation at the issue frequency (or worst over the band), dB; null when assumed. */
  repeatability_std_dev_db: number | null;
  summary: string;
  next_action: string;
  explanation: string;
}

/** Validation that could not be done: the measurements have no data where the issue is. */
export interface ValidationNotMeasurable {
  improvement_type: 'not_measurable';
  metric_name: string;
  reason: string;
  summary: string;
  next_action: string;
}

/**
 * The issue categories an adjustment can be validated for: the
 * `issue_category` values of the optimisation and analysis recommendations.
 * Feature categories compare the same feature before and after; the others
 * compare a band range.
 */
export const VALIDATION_CATEGORIES = ['peak', 'null', 'sbir', 'room_modes', 'sub_integration', 'lr_symmetry'] as const;

export type ValidationCategory = (typeof VALIDATION_CATEGORIES)[number];

export interface TargetIssue {
  frequency_hz: number;
  category: ValidationCategory;
}

// ============================================================================
// Main Validation Function
// ============================================================================

/**
 * Validate that an adjustment improved the response.
 *
 * Peak, null, SBIR and room-mode targets compare the same feature before and
 * after (shared feature matching); other categories compare a band range over
 * the part of the band both measurements cover, and are not measurable when
 * that is too little of it. A change under the unchanged bound is unchanged; a feature at a different
 * frequency (up to an octave away) with about the same depth has moved.
 * 'improved' means resolved: gone, under the detection threshold or a
 * severity step lower; a smaller feature in the same severity band is
 * 'slightly_improved'. Only 'improved' says the user is ready for the next issue,
 * and never for `lr_symmetry`, which one measurement cannot confirm.
 */
export function validateAdjustment(
  preMeasurement: StoredMeasurement,
  postMeasurement: StoredMeasurement,
  targetIssue: TargetIssue
): ValidationResult | ValidationNotMeasurable {
  const metricName = getMetricName(targetIssue.category, targetIssue.frequency_hz);
  const repeatability = measuredRepeatability(preMeasurement, postMeasurement);
  const kinds = featureKindsFor(targetIssue.category);
  if (kinds) {
    return validateFeature(
      preMeasurement.frequency_response,
      postMeasurement.frequency_response,
      kinds,
      targetIssue.frequency_hz,
      metricName,
      repeatability
    );
  }
  const band = bandFor(targetIssue.category);
  const shared = sharedBand(preMeasurement.frequency_response, postMeasurement.frequency_response, band);
  if (!shared || missesTarget(targetIssue.frequency_hz, band, shared)) {
    return bandNotMeasurable(metricName, band, shared, targetIssue.frequency_hz);
  }
  return validateBandRange(
    bandRangeDb(preMeasurement.frequency_response, shared),
    bandRangeDb(postMeasurement.frequency_response, shared),
    metricName,
    worstStdDevIn(repeatability, shared),
    targetIssue.category,
    shared
  );
}

// ============================================================================
// Feature validation
// ============================================================================

/** Feature kinds a category refers to; null for band-range categories. */
function featureKindsFor(category: ValidationCategory): FeatureKind[] | null {
  switch (category) {
    case 'peak':
      return ['peak'];
    case 'null':
    case 'sbir':
      return ['null'];
    case 'room_modes':
      return ['peak', 'null'];
    case 'sub_integration':
    case 'lr_symmetry':
      return null;
  }
}

/**
 * The before-feature at `frequencyHz`: the nearest detected one of `kinds`,
 * otherwise the before-measurement read there against the baseline (for a
 * room mode, as whichever kind the level shows).
 */
function beforeFeature(issues: DetectedIssue[], fr: FrequencyResponseData, kinds: FeatureKind[], frequencyHz: number): FeatureReading | null {
  const detected = kinds
    .map(kind => findFeature(issues, kind, frequencyHz))
    .filter(issue => issue !== null)
    .sort((a, b) => Math.abs(Math.log2(a.frequency_hz / frequencyHz)) - Math.abs(Math.log2(b.frequency_hz / frequencyHz)));
  if (detected.length > 0) return readingOf(detected[0]);

  const readings = kinds
    .map(kind => readFeatureAt(fr, kind, frequencyHz))
    .filter(reading => reading !== null)
    .sort((a, b) => b.magnitude_db - a.magnitude_db);
  return readings[0] ?? null;
}

function validateFeature(
  preFr: FrequencyResponseData,
  postFr: FrequencyResponseData,
  kinds: FeatureKind[],
  frequencyHz: number,
  metricName: string,
  repeatability: MeasurementRepeatability[]
): ValidationResult | ValidationNotMeasurable {
  const preIssues = detectIssues(preFr).list.issues;
  const before = beforeFeature(preIssues, preFr, kinds, frequencyHz);
  const result = before ? compareFeature(before, preIssues, postFr, undefined, repeatability) : null;
  if (!before || !result || !isFeatureChange(result)) {
    const reason = result && !isFeatureChange(result)
      ? result.reason
      : `The before-measurement has no data around ${frequencyHz.toFixed(0)} Hz to read the issue against.`;
    return {
      improvement_type: 'not_measurable',
      metric_name: metricName,
      reason,
      summary: `${metricName}: cannot be compared. ${reason}`,
      next_action: 'Measure both before and after over a range that covers the issue frequency, then validate again.'
    };
  }

  const outcome: ImprovementType = result.outcome === 'improved' && !isResolved(result) ? 'slightly_improved' : result.outcome;
  return {
    improvement_type: outcome,
    metric_name: metricName,
    pre_value_db: result.before.magnitude_db,
    post_value_db: result.after.magnitude_db,
    improvement_db: result.change_db,
    improvement_percent: percentOf(result.change_db, result.before.magnitude_db),
    before_feature: result.before,
    after_feature: result.after,
    frequency_shift_hz: result.frequency_shift_hz,
    unchanged_bound_db: result.unchanged_bound_db,
    repeatability: result.repeatability_std_dev_db === null ? 'assumed' : 'measured',
    repeatability_std_dev_db: result.repeatability_std_dev_db,
    summary: featureSummary(metricName, result, outcome),
    next_action: nextAction(outcome, result.after),
    explanation: featureExplanation(result, outcome)
  };
}

/** One-line summary of what happened to the feature. */
function featureSummary(metricName: string, change: FeatureChange, outcome: ImprovementType): string {
  const { before, after } = change;
  const values = `${before.magnitude_db.toFixed(1)} dB → ${after.magnitude_db.toFixed(1)} dB`;
  const notes: string[] = [];
  if (!before.detected) {
    notes.push(`No ${before.kind} was detected near ${before.frequency_hz.toFixed(0)} Hz before the change; its level there was read against the baseline.`);
  }
  if (!after.detected) {
    notes.push(`No ${after.kind} is detected there now; the after-level was read from the after-measurement at ${after.frequency_hz.toFixed(0)} Hz.`);
  } else if (outcome !== 'moved' && Math.abs(change.frequency_shift_hz) >= 1) {
    notes.push(`It now sits at ${after.frequency_hz.toFixed(0)} Hz.`);
  }
  const note = notes.length > 0 ? ` ${notes.join(' ')}` : '';
  const size = Math.abs(change.change_db).toFixed(1);
  const percent = percentOf(change.change_db, before.magnitude_db);

  switch (outcome) {
    case 'moved':
      return `${metricName} moved to ${after.frequency_hz.toFixed(0)} Hz at about the same ${depthWord(before.kind)} (${values}). The problem has shifted, not gone.`;
    case 'improved':
      return `${metricName} improved: ${values} (${size} dB smaller${percent === null ? '' : `, ${percent.toFixed(0)}%`}).${note}`;
    case 'slightly_improved':
      return `${metricName}: small improvement, ${values} (${size} dB smaller), but still ${classifySeverity(after.magnitude_db)}.${note}`;
    case 'worsened':
      return `${metricName} worsened: ${values} (${size} dB larger).${note}`;
    case 'unchanged':
      return `${metricName} unchanged: ${values} (under ${repeatabilityPhrase(change.unchanged_bound_db, change.repeatability_std_dev_db)}).${note}`;
  }
}

function featureExplanation(change: FeatureChange, outcome: ImprovementType): string {
  const repeatability = repeatabilityPhrase(change.unchanged_bound_db, change.repeatability_std_dev_db);
  switch (outcome) {
    case 'moved':
      return 'The same feature is present at a different frequency with about the same depth. Moving a speaker or the listening position shifts where boundary interference and modes land; it did not remove this one.';
    case 'improved':
      return `The same feature is measurably smaller than before, by more than ${repeatability}, and is now gone, under the detection threshold or at least one severity step lower.`;
    case 'slightly_improved':
      return `The same feature is smaller than before by more than ${repeatability}, but it is still a ${classifySeverity(change.after.magnitude_db)} ${change.kind}, ` +
        'in the same severity band as before. Only a feature that is gone, under the detection threshold or at least one severity step lower counts as resolved.';
    case 'worsened':
      return `The same feature is measurably larger than before, by more than ${repeatability}. Reverse the direction of your last change.`;
    case 'unchanged':
      return `The change is within ${repeatability}. The adjustment may not have affected the acoustic path causing this issue.`;
  }
}

function depthWord(kind: FeatureKind): string {
  return kind === 'peak' ? 'height' : 'depth';
}

// ============================================================================
// Band-range validation
// ============================================================================

function bandFor(category: ValidationCategory): FrequencyRange {
  switch (category) {
    case 'sub_integration':
      return FREQUENCY_RANGES.crossover;
    case 'lr_symmetry':
      // For L/R symmetry we would need separate measurements; the bass band range is a proxy
      return FREQUENCY_RANGES.bass;
    default:
      // Feature categories are compared feature to feature, never as a band
      return FREQUENCY_RANGES.smoothness;
  }
}

/** "40-100 Hz" */
function rangeLabel([minHz, maxHz]: FrequencyRange): string {
  return `${minHz.toFixed(0)}-${maxHz.toFixed(0)} Hz`;
}

/** Whether the validated frequency is in the band but outside the part of it both measurements cover. */
function missesTarget(frequencyHz: number, [minHz, maxHz]: FrequencyRange, [from, to]: FrequencyRange): boolean {
  if (frequencyHz < minHz || frequencyHz > maxHz) return false;
  const tolerance = 2 ** FEATURE_MATCHING.same_frequency_octaves;
  return frequencyHz < from / tolerance || frequencyHz > to * tolerance;
}

function bandNotMeasurable(
  metricName: string,
  band: FrequencyRange,
  shared: FrequencyRange | null,
  frequencyHz: number
): ValidationNotMeasurable {
  const reason = shared
    ? `The measurements both cover only ${rangeLabel(shared)} of ${rangeLabel(band)}, which leaves out ${frequencyHz.toFixed(0)} Hz.`
    : `The before- and after-measurements have too little data in common in ${rangeLabel(band)} to compare the band.`;
  return {
    improvement_type: 'not_measurable',
    metric_name: metricName,
    reason,
    summary: `${metricName}: cannot be compared. ${reason}`,
    next_action: `Measure both before and after over a range that covers ${rangeLabel(band)}, then validate again.`
  };
}

function validateBandRange(
  preValue: number,
  postValue: number,
  metricName: string,
  stdDevDb: number | null,
  category: ValidationCategory,
  comparedRange: FrequencyRange
): ValidationResult {
  const improvementDb = preValue - postValue;
  const bound = boundForStdDev(stdDevDb);
  const repeatability = repeatabilityPhrase(bound, stdDevDb).replace(' at this frequency', ' in this band');
  const outcome: ImprovementType = Math.abs(improvementDb) < bound
    ? 'unchanged'
    : improvementDb > 0 ? 'improved' : 'worsened';
  const values = `${preValue.toFixed(1)} dB → ${postValue.toFixed(1)} dB band range over ${rangeLabel(comparedRange)}`;
  const summaries: Record<ImprovementType, string> = {
    improved: `${metricName} improved: ${values} (${improvementDb.toFixed(1)} dB smaller).`,
    worsened: `${metricName} worsened: ${values} (${(-improvementDb).toFixed(1)} dB larger).`,
    unchanged: `${metricName} unchanged: ${values} (under ${repeatability}).`,
    moved: '',
    slightly_improved: ''
  };
  const explanations: Record<ImprovementType, string> = {
    improved: `The band range is measurably smaller than before, by more than ${repeatability}.`,
    worsened: `The band range is measurably larger than before, by more than ${repeatability}. Reverse the direction of your last change.`,
    unchanged: `The change is within ${repeatability}. The adjustment may not have affected the dominant acoustic path.`,
    moved: '',
    slightly_improved: ''
  };
  return {
    improvement_type: outcome,
    metric_name: metricName,
    pre_value_db: preValue,
    post_value_db: postValue,
    improvement_db: improvementDb,
    improvement_percent: percentOf(improvementDb, preValue),
    unchanged_bound_db: bound,
    repeatability: stdDevDb === null ? 'assumed' : 'measured',
    repeatability_std_dev_db: stdDevDb,
    summary: summaries[outcome],
    next_action: category === 'lr_symmetry' ? lrSymmetryNextAction(outcome) : nextAction(outcome),
    explanation: explanations[outcome]
  };
}

// ============================================================================
// Shared helpers
// ============================================================================

/** `changeDb` as a percentage of `beforeDb`; null when the before value is too small to be a base. */
function percentOf(changeDb: number, beforeDb: number): number | null {
  return Math.abs(beforeDb) >= FEATURE_MATCHING.unchanged_db ? (changeDb / Math.abs(beforeDb)) * 100 : null;
}

/** Next step for an outcome. Only 'improved' (resolved) moves on to the next issue. */
function nextAction(outcome: ImprovementType, after?: FeatureReading): string {
  switch (outcome) {
    case 'improved':
      return 'Improved. Ready to address next issue.';
    case 'slightly_improved':
      return 'Smaller, but not enough to move on: keep working on this issue. ' +
        'Take the same adjustment further, or try a different one, then validate again.';
    case 'moved':
      return `The issue moved${after ? ` to ${after.frequency_hz.toFixed(0)} Hz` : ''} rather than improving. ` +
        'Re-measure to confirm, then reassess: run get_recommendation on the new measurement before making another change.';
    case 'unchanged':
      return 'No significant change detected. Try a different adjustment or element.';
    case 'worsened':
      return 'This worsened the response. Try moving the opposite direction.';
  }
}

/**
 * Next step for `lr_symmetry`: one measurement's band range says nothing about
 * the other channel, and a level trim does not change it.
 */
function lrSymmetryNextAction(outcome: ImprovementType): string {
  const found = outcome === 'unchanged'
    ? "This measurement's band range did not change, and a level trim would not change it."
    : `This measurement's band range ${outcome === 'improved' ? 'is smaller' : 'is larger'}; that does not show whether the channels match.`;
  return `${found} Measure both channels from the same microphone position and compare them: rew_analyze_room with ` +
    'left_measurement_id and right_measurement_id.';
}

// ============================================================================
// Display Helpers
// ============================================================================

/**
 * Get human-readable metric name.
 */
function getMetricName(category: ValidationCategory, frequencyHz: number): string {
  switch (category) {
    case 'peak':
      return `Peak at ${frequencyHz.toFixed(0)} Hz`;
    case 'null':
      return `Null at ${frequencyHz.toFixed(0)} Hz`;
    case 'sbir':
      return `SBIR null at ${frequencyHz.toFixed(0)} Hz`;
    case 'room_modes':
      return `Room mode at ${frequencyHz.toFixed(0)} Hz`;
    case 'sub_integration':
      return 'Sub integration range';
    case 'lr_symmetry':
      return 'L/R symmetry';
  }
}
