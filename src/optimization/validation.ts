/**
 * Optimization Validation
 *
 * Validates that placement adjustments improved response through pre/post comparison.
 * Provides actionable next steps based on improvement classification.
 */

import { detectPeaks, detectNulls } from '../analysis/peaks-nulls.js';
import { smoothFractionalOctave } from '../analysis/smoothing.js';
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
  /** Peaks and nulls: where the issue was measured before the change */
  pre_frequency_hz?: number;
  /** Peaks and nulls: where it was measured after the change; absent when nothing is left of it */
  post_frequency_hz?: number;
  /** Peaks and nulls: set when nothing is left where the issue was and a new one sits nearby in the band - possibly the same issue, moved */
  moved_to_hz?: number;
  /** Peaks and nulls: issues of the same kind within an octave of the target that are new (3 dB or more where there was less) or at least 3 dB stronger than before */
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

// Fewer points than this in a band cannot show a peak, a null or a spread
const MIN_POINTS_IN_BAND = 3;

// Neighbouring points further apart than this leave a hole in the data,
// however coarse the sampling
const MAX_GAP_OCTAVES = 1 / 3;

// A step this many times wider than the steps either side of it is a hole
// in data of any density: a point is missing. (Neighbouring steps of a sweep
// differ by a few percent at most.)
const MAX_STEP_RATIO = 1.5;

// A level difference between the two sweeps counts as a plain gain change
// when this share of all the points both cover differ by the same amount,
// give or take the tolerance, and the comparison band differs by it too
const GAIN_ONLY_SHARE = 0.8;
const GAIN_ONLY_TOLERANCE_DB = 1;

// The typical level around the target may differ this much between the two
// sweeps. Beyond it, either the sweep level or the response as a whole
// changed, and a change in one peak or null cannot be separated from that.
const MAX_REFERENCE_SHIFT_DB = 3;

// The two sweeps have to cover the same range this far either side of the
// target. Issues are located within one octave of it, and each is measured
// against up to an octave of its own surroundings; a sweep that stops short
// reads the same response differently.
const LIKE_FOR_LIKE_OCTAVES = 2;

// Sweep edges closer than this (relative) are the same edge
const SAME_EDGE_TOLERANCE = 0.02;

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
  // A sweep with nothing in the band has no spread, which would read as a fix;
  // one that covers part of it has less spread for that reason alone
  const comparable = [preMeasurement, postMeasurement].every(measurement =>
    spansBand(measurement.frequency_response, band));

  if (!comparable) {
    return notValidated(
      metricName,
      `${metricName} cannot be validated: the before and after measurements do not both cover ${band[0]}-${band[1]} Hz without gaps.`,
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
 * Two things are looked at, and the verdict has to survive both:
 * - the requested issue: the one nearest the target frequency before the
 *   change, followed to where it is afterwards (same place, moved within the
 *   band, or gone). Matching by exact frequency alone scored an issue that had
 *   merely moved a few Hz as gone.
 * - the band as a whole: if its strongest issue is now worse than its
 *   strongest was, the result is worsened whatever became of the requested one.
 *
 * Beside the verdict, any issue within an octave that is new, or at least
 * 3 dB stronger than it was, is reported and keeps the result from being a
 * clean success.
 *
 * Every issue, before and after, is measured against one reference: the
 * typical (median) level within an octave of the target in the before sweep.
 * Measured against its own immediate surroundings instead, an untouched peak
 * reads stronger the moment its neighbour is removed; measured against its own
 * sweep's level, it reads smaller when the response around it rises.
 */
function validatePeakOrNull(
  preMeasurement: StoredMeasurement,
  postMeasurement: StoredMeasurement,
  kind: 'peak' | 'null',
  targetHz: number
): ValidationResult {
  const label = kind === 'peak' ? 'Peak' : 'Null';
  const metricName = `${label} at ${targetHz.toFixed(0)} Hz`;
  const octaves = (n: number): [number, number] => [targetHz / Math.pow(2, n), targetHz * Math.pow(2, n)];
  const band = octaves(COMPARISON_BAND_OCTAVES);
  const nearby = octaves(1);
  const bandText = `${band[0].toFixed(0)}-${band[1].toFixed(0)} Hz`;
  const inBand = (issue: LocatedIssue): boolean => issue.frequency_hz >= band[0] && issue.frequency_hz <= band[1];
  const at = (issue: LocatedIssue): string => `${issue.frequency_hz.toFixed(0)} Hz`;
  const db = (issue: LocatedIssue): string => `${issue.magnitude_db.toFixed(1)} dB`;

  const pre = preMeasurement.frequency_response;

  if (!spansBand(pre, band) || !spansBand(postMeasurement.frequency_response, band)) {
    return notValidated(
      metricName,
      `${metricName} cannot be validated: the before and after measurements do not both cover ${bandText} without gaps.`,
      'Re-measure with a sweep that covers this range, then validate again.'
    );
  }

  // Like for like: both sweeps have to reach equally far around the target,
  // and neither may have a hole where issues are located
  const surroundings = octaves(LIKE_FOR_LIKE_OCTAVES);
  const preReach = reach(pre, surroundings);
  const postReach = reach(postMeasurement.frequency_response, surroundings);
  const range = (r: [number, number]): string => `${r[0].toFixed(0)}-${r[1].toFixed(0)} Hz`;

  if (!sameEdge(preReach[0], postReach[0]) || !sameEdge(preReach[1], postReach[1])) {
    return notValidated(
      metricName,
      `${metricName} cannot be validated: around the target the before measurement covers ${range(preReach)} and the after measurement ${range(postReach)}. A ${kind} is measured against its surroundings, so the two would not be compared like for like.`,
      'Re-measure with the same sweep range as the before measurement, then validate again.'
    );
  }

  if (hasGap(pre, nearby) || hasGap(postMeasurement.frequency_response, nearby)) {
    return notValidated(
      metricName,
      `${metricName} cannot be validated: one of the measurements has a gap in its data within an octave of the target (${range(nearby)}).`,
      'Re-measure, or export the measurement again without gaps, then validate again.'
    );
  }

  // A sweep taken a little louder or quieter is the same response at another
  // level. Where the two differ by one amount nearly everywhere, the band
  // included, that amount is a gain change and is taken out before comparing.
  const level = levelChange(pre, postMeasurement.frequency_response, band);

  if (level.kind === 'ambiguous') {
    return notValidated(
      metricName,
      `${metricName} cannot be validated: the after measurement is ${Math.abs(level.gain_db).toFixed(1)} dB ${level.gain_db > 0 ? 'louder' : 'quieter'} nearly everywhere, but not in ${bandText}. A different sweep level with a real change at the target, and a change in the response everywhere else, look the same.`,
      'Re-measure at the same level as the before measurement, then validate again.'
    );
  }

  const gain = level.kind === 'gain' ? level.gain_db : undefined;
  const post = gain === undefined
    ? postMeasurement.frequency_response
    : { ...postMeasurement.frequency_response, spl_db: postMeasurement.frequency_response.spl_db.map(db => db - gain) };

  // One reference level for both sweeps: the typical level within an octave of
  // the target before the change. Each sweep against its own reference would
  // read an untouched peak as smaller whenever the response around it rose.
  const reference = typicalLevel(pre, nearby);
  const referenceShift = typicalLevel(post, nearby) - reference;

  if (Math.abs(referenceShift) > MAX_REFERENCE_SHIFT_DB) {
    return notValidated(
      metricName,
      `${metricName} cannot be validated: the typical level within an octave of the target is ${Math.abs(referenceShift).toFixed(1)} dB ${referenceShift > 0 ? 'higher' : 'lower'} in the after measurement. Either the sweep level differs or the response changed as a whole; a change in this ${kind} cannot be separated from that.`,
      'Re-measure at the same level as the before measurement. If the level was the same, the change moved the whole bass response: compare the two with rew_compare_measurements instead.'
    );
  }

  // Everything of this kind within an octave of the target, before and after
  const before = locate(pre, kind, nearby, reference);
  const after = locate(post, kind, nearby, reference);
  const was = (issue: LocatedIssue): number =>
    strongest(before.filter(known => sameFrequency(known, issue)))?.magnitude_db ?? 0;
  // An issue now, that was none or clearly weaker before
  const newOrGrown = (issue: LocatedIssue): boolean =>
    issue.magnitude_db >= MIN_ISSUE_DB && (was(issue) < MIN_ISSUE_DB || issue.magnitude_db - was(issue) >= MIN_ISSUE_DB);
  const origin = (issue: LocatedIssue): string =>
    was(issue) > 0 ? `which was ${was(issue).toFixed(1)} dB before` : 'which was not there before';

  // The requested issue: the one in the band nearest the target frequency
  const requested = nearest(before.filter(inBand).filter(issue => issue.magnitude_db >= MIN_ISSUE_DB), targetHz);

  if (!requested) {
    const largest = strongest(before.filter(inBand));
    return notValidated(
      metricName,
      `${metricName} cannot be validated: the before measurement has no ${kind} of ${MIN_ISSUE_DB} dB or more in ${bandText}` +
        (largest ? ` (largest is ${db(largest)} at ${at(largest)}).` : '.'),
      'Check target_frequency_hz and target_category against the recommendation, and that pre_measurement_id is the measurement it was made from.'
    );
  }

  // Where it is now: still at its frequency; or, with nothing left there, the
  // nearest issue in the band that is new or grown (it may have moved); or gone
  const stayed = strongest(after.filter(issue => sameFrequency(issue, requested)));
  const movedTo = stayed ? undefined : nearest(after.filter(inBand).filter(newOrGrown), requested.frequency_hz);
  const tracked = stayed ?? movedTo;

  let result = classify(metricName, requested.magnitude_db, tracked?.magnitude_db ?? 0);

  if (stayed && Math.abs(stayed.frequency_hz - requested.frequency_hz) >= 1) {
    result.summary += ` It was measured at ${at(requested)} before and at ${at(stayed)} after.`;
  }

  if (movedTo) {
    result.summary += ` No ${kind} remains at ${at(requested)}; a ${kind} of ${db(movedTo)}, ${origin(movedTo)}, now sits at ${at(movedTo)} - possibly the same ${kind}, moved.`;
  }

  // The band as a whole: its strongest issue before against its strongest now
  const bandBefore = strongest(before.filter(inBand))!;
  const bandAfter = strongest(after.filter(inBand));
  const bandView = classify(`Strongest ${kind.toLowerCase()} in ${bandText}`, bandBefore.magnitude_db, bandAfter?.magnitude_db ?? 0);

  if (bandAfter && bandView.improvement_type === 'worsened' && result.improvement_type !== 'worsened') {
    // The requested issue did not get worse, but the band did: that is the verdict
    result = {
      ...bandView,
      summary: `${result.summary} But the strongest ${kind} in ${bandText} is now ${db(bandAfter)} at ${at(bandAfter)}, up from ${db(bandBefore)} at ${at(bandBefore)}.`,
      next_action: 'The band this issue sits in got worse overall. Try moving the opposite direction.',
      explanation: `What became of the ${kind} at ${at(requested)} is in the summary; the verdict is for the band, whose strongest ${kind} is now stronger than its strongest was.`
    };
  } else if (bandAfter && bandAfter !== tracked && bandAfter.magnitude_db >= MIN_ISSUE_DB) {
    result.summary += ` The strongest ${kind} in the band is at ${at(bandAfter)} (${db(bandAfter)}), ${origin(bandAfter)}.`;
  }

  if (gain !== undefined && Math.abs(gain) >= 0.5) {
    result.summary += ` The after measurement is ${Math.abs(gain).toFixed(1)} dB ${gain > 0 ? 'louder' : 'quieter'} overall; that difference in level was taken out before comparing.`;
  }

  result.band_hz = band;
  result.pre_frequency_hz = requested.frequency_hz;
  result.post_frequency_hz = tracked?.frequency_hz;
  if (movedTo) result.moved_to_hz = movedTo.frequency_hz;

  // Neighbours, in the band or out of it, that are new or clearly stronger
  const newIssues = after.filter(issue => !sameFrequency(issue, requested) && newOrGrown(issue));

  if (newIssues.length > 0) {
    result.new_issues = newIssues;

    const elsewhere = strongest(newIssues.filter(issue => issue !== movedTo && issue !== bandAfter));
    if (elsewhere) {
      result.summary += ` A ${kind} of ${db(elsewhere)} now sits at ${at(elsewhere)}, ${origin(elsewhere)}.`;
    }

    if (result.improvement_type === 'success') {
      const worst = strongest(newIssues)!;
      result.improvement_type = 'partial';
      result.next_action = `The ${kind} at ${at(requested)} is reduced, but a ${kind} of ${db(worst)} now sits at ${at(worst)}, ${origin(worst)}. The problem may have moved rather than gone: check whether that is acceptable before moving on.`;
      result.explanation = `The response near the target changed for the worse somewhere else, so this is not counted as a clean success.`;
    }
  }

  return result;
}

/**
 * The typical level of a response within a range: the median of its 1/12
 * octave smoothed levels, which a narrow peak or null does not drag with it.
 */
function typicalLevel(fr: FrequencyResponseData, range: [number, number]): number {
  return median(
    smoothFractionalOctave(fr.frequencies_hz, fr.spl_db, 12)
      .filter((_, i) => fr.frequencies_hz[i] >= range[0] && fr.frequencies_hz[i] <= range[1])
  );
}

/**
 * How the level of two sweeps differs, point by point over everything both
 * cover:
 * - `gain`: the after sweep is louder or quieter by one amount nearly
 *   everywhere, the comparison band included. A different sweep level.
 * - `ambiguous`: by one amount nearly everywhere, but not in the band. A gain
 *   change plus a real change at the target, or the response changing
 *   everywhere but there: the data cannot say which.
 * - `shape`: no single amount. The response changed; nothing to take out.
 */
function levelChange(
  before: FrequencyResponseData,
  after: FrequencyResponseData,
  band: [number, number]
): { kind: 'gain' | 'ambiguous'; gain_db: number } | { kind: 'shape' } {
  const beforeLevels = smoothFractionalOctave(before.frequencies_hz, before.spl_db, 12);
  const afterLevels = smoothFractionalOctave(after.frequencies_hz, after.spl_db, 12);

  // The after sweep's level at each of the before sweep's frequencies
  const everywhere: number[] = [];
  const inBand: number[] = [];
  let j = 0;
  for (let i = 0; i < before.frequencies_hz.length; i++) {
    const hz = before.frequencies_hz[i];

    while (j < after.frequencies_hz.length - 2 && after.frequencies_hz[j + 1] < hz) j++;
    const [f0, f1] = [after.frequencies_hz[j], after.frequencies_hz[j + 1]];
    if (f1 === undefined || hz < f0 || hz > f1) continue;

    const t = f1 === f0 ? 0 : (hz - f0) / (f1 - f0);
    const difference = afterLevels[j] + t * (afterLevels[j + 1] - afterLevels[j]) - beforeLevels[i];
    everywhere.push(difference);
    if (hz >= band[0] && hz <= band[1]) inBand.push(difference);
  }

  if (everywhere.length === 0 || inBand.length === 0) return { kind: 'shape' };

  const gain = median(everywhere);
  const alike = everywhere.filter(d => Math.abs(d - gain) <= GAIN_ONLY_TOLERANCE_DB).length;
  if (alike / everywhere.length < GAIN_ONLY_SHARE) return { kind: 'shape' };

  if (Math.abs(median(inBand) - gain) <= GAIN_ONLY_TOLERANCE_DB) return { kind: 'gain', gain_db: gain };

  // Under the tolerance there is no level change worth the name to be unsure about
  return Math.abs(gain) > GAIN_ONLY_TOLERANCE_DB ? { kind: 'ambiguous', gain_db: gain } : { kind: 'shape' };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * The peaks or nulls within a range, each with how far it stands from a
 * reference level.
 *
 * Every local extreme is taken, with no threshold of the detector's own: its
 * measure is against each extreme's immediate surroundings, and would drop a
 * peak that sits on a broad rise yet stands well clear of the reference.
 */
function locate(
  fr: FrequencyResponseData,
  kind: 'peak' | 'null',
  range: [number, number],
  reference: number
): LocatedIssue[] {
  const options = { min_frequency_hz: range[0], max_frequency_hz: range[1] };
  const extremes = kind === 'peak'
    ? detectPeaks(fr, { ...options, threshold_db: -Infinity }).map(p => ({ frequency_hz: p.frequency_hz, magnitude_db: p.level_db - reference }))
    : detectNulls(fr, { ...options, threshold_db: Infinity }).map(n => ({ frequency_hz: n.frequency_hz, magnitude_db: reference - n.level_db }));

  return extremes.filter(issue => issue.magnitude_db > 0);
}

function strongest(issues: LocatedIssue[]): LocatedIssue | undefined {
  return issues.reduce<LocatedIssue | undefined>(
    (best, issue) => !best || issue.magnitude_db > best.magnitude_db ? issue : best,
    undefined
  );
}

/** The issue closest to a frequency, on a logarithmic scale. */
function nearest(issues: LocatedIssue[], hz: number): LocatedIssue | undefined {
  const distance = (issue: LocatedIssue): number => Math.abs(Math.log2(issue.frequency_hz / hz));
  return issues.reduce<LocatedIssue | undefined>(
    (best, issue) => !best || distance(issue) < distance(best) ? issue : best,
    undefined
  );
}

function sameFrequency(a: LocatedIssue, b: LocatedIssue): boolean {
  return Math.abs(a.frequency_hz - b.frequency_hz) / b.frequency_hz <= SAME_FREQUENCY_TOLERANCE;
}

function sameEdge(a: number, b: number): boolean {
  return Math.abs(a - b) / b <= SAME_EDGE_TOLERANCE;
}

/**
 * Whether a response has data from one end of a band to the other, with
 * enough points inside it to show anything and no hole in between.
 */
function spansBand(fr: FrequencyResponseData, band: [number, number]): boolean {
  const { frequencies_hz } = fr;
  if (frequencies_hz.length === 0) return false;

  const inside = frequencies_hz.filter(hz => hz >= band[0] && hz <= band[1]).length;
  return inside >= MIN_POINTS_IN_BAND
    && frequencies_hz[0] <= band[0]
    && frequencies_hz[frequencies_hz.length - 1] >= band[1]
    && !hasGap(fr, band);
}

/**
 * Whether the part of a range a response covers has a hole in it.
 *
 * A hole is a step between neighbouring points that is much wider than the
 * steps either side of it (the sweep's own sampling, whatever its density), or
 * wider than a third of an octave outright. A sweep has neither; a file with a
 * stretch cut out has, and levels across the hole are simply absent.
 */
function hasGap(fr: FrequencyResponseData, range: [number, number]): boolean {
  const { frequencies_hz } = fr;
  const widest = Math.pow(2, MAX_GAP_OCTAVES);
  const step = (i: number): number => frequencies_hz[i] - frequencies_hz[i - 1];

  for (let i = 1; i < frequencies_hz.length; i++) {
    const from = frequencies_hz[i - 1];
    const to = frequencies_hz[i];
    // Only steps that lie at least partly inside the range
    if (to <= range[0] || from >= range[1]) continue;
    if (to / from > widest) return true;

    const neighbours = [i > 1 ? step(i - 1) : undefined, i < frequencies_hz.length - 1 ? step(i + 1) : undefined]
      .filter((value): value is number => value !== undefined);
    if (neighbours.length > 0 && step(i) > MAX_STEP_RATIO * Math.max(...neighbours)) return true;
  }
  return false;
}

/**
 * How much of a range a response covers. Only called for a response that
 * spans the comparison band, which lies inside the range.
 */
function reach(fr: FrequencyResponseData, range: [number, number]): [number, number] {
  const { frequencies_hz } = fr;
  return [
    Math.max(frequencies_hz[0], range[0]),
    Math.min(frequencies_hz[frequencies_hz.length - 1], range[1])
  ];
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
