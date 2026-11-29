/**
 * Before/after feature matching
 *
 * The one place that decides what happened to a peak or null after a change:
 * improved, unchanged, worsened or moved. Adjustment validation, the progress
 * check and the GLM pre/post comparison all pair features through here
 * (docs/analysis-rules.md, "Before/after feature matching").
 *
 * A before-feature is matched to the nearest after-feature of the same kind
 * within the match window. When none is detected nearby, the after-level is
 * read from the after-measurement at the before-frequency against the same
 * baseline detection uses; it is never assumed to be 0 dB. A feature that is
 * gone there but reappears as a new feature of similar depth up to an octave
 * away has moved.
 */

import { detectIssues, readAgainstBaseline } from './peaks-nulls.js';
import {
  DETECTION_THRESHOLDS,
  FEATURE_MATCHING,
  FREQUENCY_RANGES,
  SEVERITY_ORDER,
  classifySeverity,
  type FrequencyRange
} from './rules.js';
import { boundForStdDev, stdDevAt } from './repeatability.js';
import type { FrequencyResponseData, MeasurementRepeatability, QFactor } from '../types/index.js';
import type { DetectedIssue } from '../types/issues.js';
import type {
  FeatureChange,
  FeatureComparison,
  FeatureKind,
  FeatureNotCompared,
  FeatureOutcome,
  FeatureReading
} from '../types/feature-matching.js';

/** Distance between two frequencies in octaves. */
function octavesBetween(aHz: number, bHz: number): number {
  return Math.abs(Math.log2(aHz / bHz));
}

/** A detected issue as a feature reading. */
export function readingOf(issue: DetectedIssue): FeatureReading {
  return {
    kind: issue.kind,
    frequency_hz: issue.frequency_hz,
    magnitude_db: issue.magnitude_db,
    q_factor: issue.q_factor,
    detected: true
  };
}

/**
 * Read `fr` at `frequencyHz` as a feature of `kind` that detection did not
 * report: its height (peak) or depth (null) against the baseline detection
 * would draw for a feature of quality factor `q`. Null when the frequency or
 * the baseline's flanks fall outside the data.
 */
export function readFeatureAt(
  fr: FrequencyResponseData,
  kind: FeatureKind,
  frequencyHz: number,
  q: QFactor = 'undetermined'
): FeatureReading | null {
  const reading = readAgainstBaseline(fr, frequencyHz, q);
  if (!reading) return null;
  return {
    kind,
    frequency_hz: frequencyHz,
    magnitude_db: kind === 'peak' ? reading.deviation_db : -reading.deviation_db,
    q_factor: q,
    detected: false
  };
}

/**
 * The detected issue of `kind` nearest `frequencyHz` within `windowOctaves`
 * (default: the same-frequency tolerance); null when there is none.
 */
export function findFeature(
  issues: DetectedIssue[],
  kind: FeatureKind,
  frequencyHz: number,
  windowOctaves: number = FEATURE_MATCHING.same_frequency_octaves
): DetectedIssue | null {
  let best: DetectedIssue | null = null;
  let bestDistance = windowOctaves;
  for (const issue of issues) {
    if (issue.kind !== kind) continue;
    const distance = octavesBetween(issue.frequency_hz, frequencyHz);
    if (distance <= bestDistance) {
      best = issue;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * The change in height or depth, dB, under which a feature at `frequencyHz`
 * counts as unchanged: the larger of `FEATURE_MATCHING.unchanged_db` (1 dB)
 * and `repeatability_factor` (2) times the measured standard deviation there.
 * Without measured `repeatability` covering the frequency, 1 dB is assumed.
 * Every unchanged decision goes through here.
 */
export function unchangedBoundDb(frequencyHz?: number, repeatability: MeasurementRepeatability[] = []): number {
  return boundForStdDev(frequencyHz === undefined ? null : stdDevAt(repeatability, frequencyHz));
}

/** Largest depth change, dB, at which an after-feature still has about the depth of `before`. */
function similarDepthDb(before: FeatureReading, repeatability: MeasurementRepeatability[]): number {
  return Math.max(
    unchangedBoundDb(before.frequency_hz, repeatability),
    FEATURE_MATCHING.moved_depth_fraction * Math.abs(before.magnitude_db)
  );
}

/** Outcome of a before/after pair. */
function outcomeOf(
  before: FeatureReading,
  after: FeatureReading,
  changeDb: number,
  repeatability: MeasurementRepeatability[]
): FeatureOutcome {
  const shifted = after.detected &&
    octavesBetween(after.frequency_hz, before.frequency_hz) > FEATURE_MATCHING.same_frequency_octaves;
  if (shifted && Math.abs(changeDb) < similarDepthDb(before, repeatability)) return 'moved';
  if (Math.abs(changeDb) < unchangedBoundDb(before.frequency_hz, repeatability)) return 'unchanged';
  return changeDb > 0 ? 'improved' : 'worsened';
}

/** Severity rank of a height or depth (0 = negligible); a level on the other side of the baseline ranks 0. */
function severityRank(magnitudeDb: number): number {
  return SEVERITY_ORDER.indexOf(classifySeverity(Math.max(0, magnitudeDb)));
}

/**
 * Whether an improved feature is resolved: now under the detection threshold
 * (gone) or at least one severity step lower than before. Only a resolved
 * feature is ready for the next issue; any other improvement is small.
 */
export function isResolved(change: FeatureChange): boolean {
  if (change.outcome !== 'improved') return false;
  const threshold = change.kind === 'peak' ? DETECTION_THRESHOLDS.peak_db : -DETECTION_THRESHOLDS.null_db;
  return change.after.magnitude_db < threshold ||
    severityRank(change.after.magnitude_db) < severityRank(change.before.magnitude_db);
}

/**
 * Whether `after` is a new feature: no before-feature of its kind lies within
 * the match window, so it is not a feature that was already there.
 */
function isNewFeature(after: DetectedIssue, beforeIssues: DetectedIssue[]): boolean {
  return findFeature(beforeIssues, after.kind, after.frequency_hz, FEATURE_MATCHING.match_window_octaves) === null;
}

/**
 * Octaves from `before` to `after` when `after` could be `before` moved
 * (same kind, within `moved_window_octaves`, similar depth); null otherwise.
 */
function moveDistance(before: FeatureReading, after: DetectedIssue, repeatability: MeasurementRepeatability[]): number | null {
  if (after.kind !== before.kind) return null;
  const distance = octavesBetween(after.frequency_hz, before.frequency_hz);
  if (distance > FEATURE_MATCHING.moved_window_octaves) return null;
  return Math.abs(before.magnitude_db - after.magnitude_db) < similarDepthDb(before, repeatability) ? distance : null;
}

/** Whether the reading at the before-frequency shows the feature went away (measurably smaller there). */
function wentAway(result: FeatureChange | FeatureNotCompared): result is FeatureChange {
  return isFeatureChange(result) && result.change_db >= result.unchanged_bound_db;
}

/** Pair `before` with `after` (a matched feature or a reading at the before-frequency). */
function changeOf(before: FeatureReading, after: FeatureReading, repeatability: MeasurementRepeatability[]): FeatureChange {
  const changeDb = before.magnitude_db - after.magnitude_db;
  return {
    kind: before.kind,
    outcome: outcomeOf(before, after, changeDb, repeatability),
    before,
    after,
    change_db: changeDb,
    frequency_shift_hz: after.frequency_hz - before.frequency_hz,
    unchanged_bound_db: unchangedBoundDb(before.frequency_hz, repeatability),
    repeatability_std_dev_db: stdDevAt(repeatability, before.frequency_hz)
  };
}

/** `before` paired with the after-measurement read at its frequency (no after-feature nearby). */
function changeAgainstBaseline(
  before: FeatureReading,
  afterFr: FrequencyResponseData,
  repeatability: MeasurementRepeatability[]
): FeatureChange | FeatureNotCompared {
  const after = readFeatureAt(afterFr, before.kind, before.frequency_hz, before.q_factor);
  if (!after) {
    return {
      status: 'not_measurable',
      reason: `The after-measurement has no data around ${before.frequency_hz.toFixed(0)} Hz to read the ${before.kind} against.`,
      kind: before.kind,
      before
    };
  }
  return changeOf(before, after, repeatability);
}

/**
 * What happened to one before-feature: matched to the nearest after-feature
 * of the same kind within the match window, otherwise compared with the
 * after-level read at its frequency. When it is gone there, the nearest new
 * after-feature of similar depth within `moved_window_octaves` is where it
 * moved to. `beforeIssues` (the before-measurement's issue list) tells new
 * after-features from ones that were already there; `afterIssues` defaults to
 * the shared issue list of `afterFr`. `repeatability` is the measured
 * repeatability of the before- and after-measurements, where known; it sets
 * the unchanged bound at each feature's frequency.
 */
export function compareFeature(
  before: FeatureReading,
  beforeIssues: DetectedIssue[],
  afterFr: FrequencyResponseData,
  afterIssues: DetectedIssue[] = detectIssues(afterFr).list.issues,
  repeatability: MeasurementRepeatability[] = []
): FeatureChange | FeatureNotCompared {
  const match = findFeature(afterIssues, before.kind, before.frequency_hz, FEATURE_MATCHING.match_window_octaves);
  if (match) return changeOf(before, readingOf(match), repeatability);

  const atFrequency = changeAgainstBaseline(before, afterFr, repeatability);
  if (!wentAway(atFrequency)) return atFrequency;
  let moved: DetectedIssue | null = null;
  let movedDistance = Infinity;
  for (const after of afterIssues) {
    const distance = moveDistance(before, after, repeatability);
    if (distance !== null && distance < movedDistance && isNewFeature(after, beforeIssues)) {
      moved = after;
      movedDistance = distance;
    }
  }
  return moved ? changeOf(before, readingOf(moved), repeatability) : atFrequency;
}

/** Whether a comparison result is a change (rather than not measurable). */
export function isFeatureChange(result: FeatureChange | FeatureNotCompared): result is FeatureChange {
  return !('status' in result);
}

/**
 * Compare every peak and null detected in `beforeFr` over `range` with
 * `afterFr`. Pairing is one-to-one: the closest same-kind pairs within the
 * match window are taken first, so two before-features never claim the same
 * after-feature. A before-feature left unpaired and gone at its frequency is
 * then paired, closest first, with a new unpaired after-feature it could have
 * moved to. After-features left unpaired are listed as `appeared`.
 * `repeatability` (of either measurement, where known) sets the unchanged
 * bound at each feature's frequency.
 */
export function compareFeatures(
  beforeFr: FrequencyResponseData,
  afterFr: FrequencyResponseData,
  range: FrequencyRange = FREQUENCY_RANGES.full,
  repeatability: MeasurementRepeatability[] = []
): FeatureComparison {
  const beforeIssues = detectIssues(beforeFr, range).list.issues;
  const afterIssues = detectIssues(afterFr, range).list.issues;

  const pairs: Array<{ b: number; a: number; distance: number }> = [];
  beforeIssues.forEach((before, b) => {
    afterIssues.forEach((after, a) => {
      if (after.kind !== before.kind) return;
      const distance = octavesBetween(after.frequency_hz, before.frequency_hz);
      if (distance <= FEATURE_MATCHING.match_window_octaves) pairs.push({ b, a, distance });
    });
  });
  pairs.sort((x, y) => x.distance - y.distance);

  const afterFor = new Map<number, number>();
  const taken = new Set<number>();
  for (const { b, a } of pairs) {
    if (afterFor.has(b) || taken.has(a)) continue;
    afterFor.set(b, a);
    taken.add(a);
  }

  const results = new Map<number, FeatureChange | FeatureNotCompared>();
  const moves: Array<{ b: number; a: number; distance: number }> = [];
  beforeIssues.forEach((issue, b) => {
    const a = afterFor.get(b);
    if (a !== undefined) {
      results.set(b, changeOf(readingOf(issue), readingOf(afterIssues[a]), repeatability));
      return;
    }
    const atFrequency = changeAgainstBaseline(readingOf(issue), afterFr, repeatability);
    results.set(b, atFrequency);
    if (!wentAway(atFrequency)) return;
    afterIssues.forEach((after, a) => {
      if (taken.has(a) || !isNewFeature(after, beforeIssues)) return;
      const distance = moveDistance(readingOf(issue), after, repeatability);
      if (distance !== null) moves.push({ b, a, distance });
    });
  });
  moves.sort((x, y) => x.distance - y.distance);
  const movedBefore = new Set<number>();
  for (const { b, a } of moves) {
    if (movedBefore.has(b) || taken.has(a)) continue;
    results.set(b, changeOf(readingOf(beforeIssues[b]), readingOf(afterIssues[a]), repeatability));
    movedBefore.add(b);
    taken.add(a);
  }

  const changes: FeatureChange[] = [];
  const not_compared: FeatureNotCompared[] = [];
  beforeIssues.forEach((_, b) => {
    const result = results.get(b);
    if (!result) return;
    if (isFeatureChange(result)) changes.push(result);
    else not_compared.push(result);
  });

  return {
    changes,
    not_compared,
    appeared: afterIssues.filter((_, a) => !taken.has(a))
  };
}
