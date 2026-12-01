/**
 * Optimization Validation
 *
 * Validates that placement adjustments improved response through pre/post comparison.
 * Provides actionable next steps based on improvement classification.
 */

import { detectPeaks, detectNulls } from '../analysis/peaks-nulls.js';
import type { StoredMeasurement, FrequencyResponseData } from '../types/index.js';

// ============================================================================
// Types
// ============================================================================

export type ImprovementType = 'success' | 'partial' | 'unchanged' | 'worsened' | 'not_validated';

export interface ValidationResult {
  improvement_type: ImprovementType;
  metric_name: string;
  pre_value_db: number;
  post_value_db: number;
  improvement_db: number;
  improvement_percent: number;
  summary: string;
  next_action: string;
  explanation: string;
  /** Peaks and nulls: the band the before and after were compared in */
  band_hz?: [number, number];
  /** Peaks and nulls: where the issue sits after the change, if it shifted within the band */
  moved_to_hz?: number;
  /** Peaks and nulls: issues of the same kind near the band that are new, at least 3 dB stronger, or beyond what the before measurement covers */
  new_issues?: Array<{ frequency_hz: number; magnitude_db: number }>;
}

export interface TargetIssue {
  frequency_hz: number;
  category: string;
}

interface LocatedIssue {
  frequency_hz: number;
  magnitude_db: number;
}

// A peak or null is compared within a third of an octave either side of the
// target, so one that only shifts in frequency is still seen after the change.
const COMPARISON_BAND_OCTAVES = 1 / 3;

// Below this a deviation is not an issue worth validating
const MIN_ISSUE_DB = 3;

// Two issues closer than this (relative) are the same issue
const SAME_FREQUENCY_TOLERANCE = 0.05;

const PEAK_CATEGORIES = ['peak', 'room_modes'];
const NULL_CATEGORIES = ['null', 'sbir', 'sbir_candidate'];

/**
 * Whether validating this category compares a peak or null at a frequency.
 * The others (sub integration, L/R symmetry, overall variance) have none.
 */
export function needsTargetFrequency(category: string): boolean {
  return PEAK_CATEGORIES.includes(category) || NULL_CATEGORIES.includes(category);
}

// ============================================================================
// Main Validation Function
// ============================================================================

/**
 * Validate that an adjustment improved the response.
 *
 * Classification rules:
 * - Success: 50%+ reduction in deviation (proportional threshold)
 * - Unchanged: <1/2/3 dB based on issue size (context-dependent)
 * - Partial: Between unchanged and success
 * - Worsened: improvement_percent < -10
 * - Not validated: this comparison cannot measure the issue
 */
export function validateAdjustment(
  preMeasurement: StoredMeasurement,
  postMeasurement: StoredMeasurement,
  targetIssue: TargetIssue
): ValidationResult {
  if (PEAK_CATEGORIES.includes(targetIssue.category)) {
    return validatePeakOrNull(preMeasurement, postMeasurement, 'peak', targetIssue.frequency_hz);
  }

  if (NULL_CATEGORIES.includes(targetIssue.category)) {
    return validatePeakOrNull(preMeasurement, postMeasurement, 'null', targetIssue.frequency_hz);
  }

  switch (targetIssue.category) {
    case 'lr_symmetry':
      // One before/after pair holds one speaker; symmetry needs both
      return notValidated(
        'L/R symmetry',
        'L/R symmetry cannot be validated from one before/after pair: it needs the left and the right measurement after the change.',
        'Run check_progress with left_measurement_id and right_measurement_id to see the L/R balance after the change.'
      );

    case 'sub_integration':
      return validateBandVariance('Sub integration variance', preMeasurement, postMeasurement, [40, 100]);

    default:
      return validateBandVariance('Bass variance', preMeasurement, postMeasurement, [40, 200]);
  }
}

/**
 * Compare the spread of levels in a band before and after.
 */
function validateBandVariance(
  metricName: string,
  preMeasurement: StoredMeasurement,
  postMeasurement: StoredMeasurement,
  band: [number, number]
): ValidationResult {
  const shared = sharedRange(preMeasurement.frequency_response, postMeasurement.frequency_response);

  // A sweep with nothing in the band has no spread, which would read as a fix
  if (!covers(shared, band)) {
    return notValidated(
      metricName,
      `${metricName} cannot be validated: the before and after measurements do not both cover ${band[0]}-${band[1]} Hz.`,
      'Re-measure with a sweep that covers this range, then validate again.'
    );
  }

  return classify(
    metricName,
    calculateBandVariance(preMeasurement.frequency_response, band[0], band[1]),
    calculateBandVariance(postMeasurement.frequency_response, band[0], band[1])
  );
}

// ============================================================================
// Peaks and Nulls
// ============================================================================

/**
 * Compare a peak or a null before and after, in a fixed band around the
 * target frequency.
 *
 * What is compared is the strongest issue of that kind in the band, wherever
 * in the band it sits: before, that is the target; after, it is whatever is
 * worst there now. Matching by exact frequency instead scored an issue that
 * had merely moved a few Hz as gone.
 */
function validatePeakOrNull(
  preMeasurement: StoredMeasurement,
  postMeasurement: StoredMeasurement,
  kind: 'peak' | 'null',
  targetHz: number
): ValidationResult {
  const label = kind === 'peak' ? 'Peak' : 'Null';
  const metricName = `${label} at ${targetHz.toFixed(0)} Hz`;
  const span = Math.pow(2, COMPARISON_BAND_OCTAVES);
  const band: [number, number] = [targetHz / span, targetHz * span];
  const bandText = `${band[0].toFixed(0)}-${band[1].toFixed(0)} Hz`;
  const inBand = (issue: LocatedIssue): boolean => issue.frequency_hz >= band[0] && issue.frequency_hz <= band[1];
  const at = (issue: LocatedIssue): string => `${issue.frequency_hz.toFixed(0)} Hz`;

  // Both sweeps are cut to the range they share. An issue is measured against
  // its surroundings, so a sweep that stops short would read differently for
  // identical data.
  const shared = sharedRange(preMeasurement.frequency_response, postMeasurement.frequency_response);

  if (!shared || !covers(shared, band)) {
    return notValidated(
      metricName,
      `${metricName} cannot be validated: the before and after measurements do not both cover ${bandText}.`,
      'Re-measure with a sweep that covers this range, then validate again.'
    );
  }

  // Everything of this kind within an octave of the target, before and after
  const nearby: [number, number] = [targetHz / 2, targetHz * 2];
  const before = locate(crop(preMeasurement.frequency_response, shared), kind, nearby, 1);
  const after = locate(crop(postMeasurement.frequency_response, shared), kind, nearby, 1);
  const was = (issue: LocatedIssue): number =>
    strongest(before.filter(known => sameFrequency(known, issue)))?.magnitude_db ?? 0;

  const target = strongest(before.filter(inBand));

  if (!target || target.magnitude_db < MIN_ISSUE_DB) {
    return notValidated(
      metricName,
      `${metricName} cannot be validated: the before measurement has no ${kind} of ${MIN_ISSUE_DB} dB or more in ${bandText}` +
        (target ? ` (largest is ${target.magnitude_db.toFixed(1)} dB at ${at(target)}).` : '.'),
      'Check target_frequency_hz and target_category against the recommendation, and that pre_measurement_id is the measurement it was made from.'
    );
  }

  const worstAfter = strongest(after.filter(inBand));
  const result = classify(metricName, target.magnitude_db, worstAfter?.magnitude_db ?? 0);
  result.band_hz = band;

  // Where the worst of the band now sits, when that is not where the target was
  if (worstAfter && worstAfter.magnitude_db >= MIN_ISSUE_DB && !sameFrequency(worstAfter, target)) {
    if (worstAfter.magnitude_db - was(worstAfter) >= MIN_ISSUE_DB) {
      result.moved_to_hz = worstAfter.frequency_hz;
      result.summary += ` The ${kind} moved from ${at(target)} to ${at(worstAfter)}.`;
    } else {
      result.summary += ` The ${kind} at ${at(target)} is gone; what remains in the band is the ${kind} at ${at(worstAfter)}, which was there before (${was(worstAfter).toFixed(1)} dB).`;
    }
  }

  // An improvement in the band is not a clean success if the response got
  // worse next to it. Two ways to know: an issue outside the band that is new
  // or at least 3 dB stronger than it was, and an issue the before sweep does
  // not reach, which therefore cannot be shown to be old.
  const outsideBand = (issue: LocatedIssue): boolean => !inBand(issue);
  const grown = after
    .filter(outsideBand)
    .filter(issue => issue.magnitude_db >= MIN_ISSUE_DB && issue.magnitude_db - was(issue) >= MIN_ISSUE_DB);
  const unverifiable = locate(postMeasurement.frequency_response, kind, nearby, MIN_ISSUE_DB)
    .filter(issue => issue.frequency_hz < shared[0] || issue.frequency_hz > shared[1]);
  const newIssues = [...grown, ...unverifiable];

  if (newIssues.length > 0) {
    result.new_issues = newIssues;
    const worst = strongest(newIssues)!;
    const note = unverifiable.includes(worst)
      ? `A ${kind} of ${worst.magnitude_db.toFixed(1)} dB sits at ${at(worst)} after the change, outside the range the before measurement covers, so it cannot be shown to be old.`
      : `A ${kind} of ${worst.magnitude_db.toFixed(1)} dB now sits at ${at(worst)}, which is new or at least ${MIN_ISSUE_DB} dB stronger than before.`;
    result.summary += ` ${note}`;

    if (result.improvement_type === 'success') {
      result.improvement_type = 'partial';
      result.next_action = `${note} The problem may have moved rather than gone: check whether that ${kind} is acceptable before moving on.`;
      result.explanation = `The ${kind} in ${bandText} is reduced, but the response nearby may have got worse, so this is not counted as a clean success.`;
    }
  }

  return result;
}

/**
 * Peaks or nulls of at least `minDb` within a band.
 */
function locate(
  fr: FrequencyResponseData,
  kind: 'peak' | 'null',
  band: [number, number],
  minDb: number
): LocatedIssue[] {
  const range = { min_frequency_hz: band[0], max_frequency_hz: band[1] };

  return kind === 'peak'
    ? detectPeaks(fr, { ...range, threshold_db: minDb })
        .map(p => ({ frequency_hz: p.frequency_hz, magnitude_db: p.deviation_db }))
    : detectNulls(fr, { ...range, threshold_db: -minDb })
        .map(n => ({ frequency_hz: n.frequency_hz, magnitude_db: n.depth_db }));
}

function strongest(issues: LocatedIssue[]): LocatedIssue | undefined {
  return issues.reduce<LocatedIssue | undefined>(
    (best, issue) => !best || issue.magnitude_db > best.magnitude_db ? issue : best,
    undefined
  );
}

function sameFrequency(a: LocatedIssue, b: LocatedIssue): boolean {
  return Math.abs(a.frequency_hz - b.frequency_hz) / b.frequency_hz <= SAME_FREQUENCY_TOLERANCE;
}

/**
 * The frequency range two responses both cover.
 */
function sharedRange(a: FrequencyResponseData, b: FrequencyResponseData): [number, number] | undefined {
  if (a.frequencies_hz.length === 0 || b.frequencies_hz.length === 0) return undefined;

  const low = Math.max(a.frequencies_hz[0], b.frequencies_hz[0]);
  const high = Math.min(a.frequencies_hz[a.frequencies_hz.length - 1], b.frequencies_hz[b.frequencies_hz.length - 1]);
  return low < high ? [low, high] : undefined;
}

/**
 * The magnitude response within a range. Phase is left out: nothing that
 * locates peaks and nulls reads it.
 */
function covers(range: [number, number] | undefined, band: [number, number]): boolean {
  return range !== undefined && range[0] <= band[0] && range[1] >= band[1];
}

function crop(fr: FrequencyResponseData, range: [number, number]): FrequencyResponseData {
  const keep = fr.frequencies_hz.map(hz => hz >= range[0] && hz <= range[1]);

  return {
    frequencies_hz: fr.frequencies_hz.filter((_, i) => keep[i]),
    spl_db: fr.spl_db.filter((_, i) => keep[i]),
    phase_degrees: []
  };
}

// ============================================================================
// Classification
// ============================================================================

/**
 * Classify the change in a metric where smaller is better.
 */
function classify(metricName: string, preValue: number, postValue: number): ValidationResult {
  // Calculate improvement
  const improvementDb = preValue - postValue;
  const improvementPercent = preValue !== 0 ? (improvementDb / Math.abs(preValue)) * 100 : 0;

  // Classify improvement
  let improvementType: ImprovementType;
  let nextAction: string;
  let explanation: string;

  // Check for worsened first
  if (improvementPercent < -10) {
    improvementType = 'worsened';
    nextAction = 'This worsened the response. Try moving the opposite direction.';
    explanation = 'The adjustment increased the deviation, making the problem worse. Reverse the direction of your last change.';
  }
  // Check for success (50%+ improvement)
  else if (improvementPercent >= 50) {
    improvementType = 'success';
    nextAction = 'Good improvement. Ready to address next issue.';
    explanation = 'The adjustment significantly reduced the deviation. The physics of the change (speaker position relative to boundaries or listening position) created constructive interference at this frequency.';
  }
  // Check for unchanged (context-dependent threshold)
  else if (Math.abs(improvementDb) < getUnchangedThreshold(Math.abs(preValue))) {
    improvementType = 'unchanged';
    nextAction = 'No significant change detected. Try a different adjustment or element.';
    explanation = 'The change was too small to be meaningful. The adjustment may not have affected the dominant acoustic path causing this issue.';
  }
  // Partial improvement (between unchanged and success)
  else if (improvementPercent > 0) {
    improvementType = 'partial';
    nextAction = 'Some improvement. Consider fine-tuning or moving to next issue.';
    explanation = 'The adjustment helped but did not fully resolve the issue. You may need to continue adjusting in the same direction or combine with other changes.';
  }
  // Slight worsening (between 0 and -10%)
  else {
    improvementType = 'partial';
    nextAction = 'Slight regression. Try adjusting in the opposite direction.';
    explanation = 'The adjustment slightly worsened the response. Try moving the opposite direction or a smaller increment.';
  }

  return {
    improvement_type: improvementType,
    metric_name: metricName,
    pre_value_db: preValue,
    post_value_db: postValue,
    improvement_db: improvementDb,
    improvement_percent: improvementPercent,
    summary: generateSummary(metricName, preValue, postValue, improvementDb, improvementPercent, improvementType),
    next_action: nextAction,
    explanation
  };
}

/**
 * The result for a comparison that cannot measure the issue. Saying so beats
 * a number that looks like a verdict.
 */
function notValidated(metricName: string, summary: string, nextAction: string): ValidationResult {
  return {
    improvement_type: 'not_validated',
    metric_name: metricName,
    pre_value_db: 0,
    post_value_db: 0,
    improvement_db: 0,
    improvement_percent: 0,
    summary,
    next_action: nextAction,
    explanation: 'No before/after figures are reported because they would not describe this issue.'
  };
}

/**
 * Calculate variance in frequency band.
 */
function calculateBandVariance(fr: FrequencyResponseData, minHz: number, maxHz: number): number {
  const { frequencies_hz, spl_db } = fr;
  const values: number[] = [];

  for (let i = 0; i < frequencies_hz.length; i++) {
    if (frequencies_hz[i] >= minHz && frequencies_hz[i] <= maxHz) {
      values.push(spl_db[i]);
    }
  }

  if (values.length === 0) return 0;

  const maxVal = Math.max(...values);
  const minVal = Math.min(...values);

  return maxVal - minVal;
}

// ============================================================================
// Threshold Logic
// ============================================================================

/**
 * Get context-dependent unchanged threshold.
 *
 * Small issues (<6 dB): <1 dB change = unchanged
 * Medium issues (6-10 dB): <2 dB change = unchanged
 * Large issues (>10 dB): <3 dB change = unchanged
 */
export function getUnchangedThreshold(deviation_db: number): number {
  const absDeviation = Math.abs(deviation_db);

  if (absDeviation < 6) return 1;
  if (absDeviation < 10) return 2;
  return 3;
}

// ============================================================================
// Display Helpers
// ============================================================================

/**
 * Generate plain language summary with dB and percentage.
 */
function generateSummary(
  metricName: string,
  preValueDb: number,
  postValueDb: number,
  improvementDb: number,
  improvementPercent: number,
  improvementType: ImprovementType
): string {
  const direction = improvementDb > 0 ? 'improved' : 'worsened';
  const absImprovement = Math.abs(improvementDb);
  const absPercent = Math.abs(improvementPercent);

  // A change too small to count is not reported as an improvement or a regression
  if (improvementType === 'unchanged' || improvementDb === 0) {
    return `${metricName}: No significant change (${preValueDb.toFixed(1)} dB before, ${postValueDb.toFixed(1)} dB after)`;
  }

  return `${metricName} ${direction} from ${preValueDb.toFixed(1)} dB to ${postValueDb.toFixed(1)} dB (${absImprovement.toFixed(1)} dB ${direction === 'improved' ? 'reduction' : 'increase'}, ${absPercent.toFixed(0)}%)`;
}
