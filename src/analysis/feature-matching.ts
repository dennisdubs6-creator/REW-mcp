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
 * baseline detection uses; it is never assumed to be 0 dB.
 */

import { detectIssues, readAgainstBaseline } from './peaks-nulls.js';
import { FEATURE_MATCHING, FREQUENCY_RANGES, type FrequencyRange } from './rules.js';
import type { FrequencyResponseData, QFactor } from '../types/index.js';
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

/** Outcome of a before/after pair. */
function outcomeOf(before: FeatureReading, after: FeatureReading, changeDb: number): FeatureOutcome {
  const shifted = after.detected &&
    octavesBetween(after.frequency_hz, before.frequency_hz) > FEATURE_MATCHING.same_frequency_octaves;
  const similarDepthDb = Math.max(
    FEATURE_MATCHING.unchanged_db,
    FEATURE_MATCHING.moved_depth_fraction * Math.abs(before.magnitude_db)
  );
  if (shifted && Math.abs(changeDb) < similarDepthDb) return 'moved';
  if (Math.abs(changeDb) < FEATURE_MATCHING.unchanged_db) return 'unchanged';
  return changeDb > 0 ? 'improved' : 'worsened';
}

/** Pair `before` with `after` (a matched feature or a reading at the before-frequency). */
function changeOf(before: FeatureReading, after: FeatureReading): FeatureChange {
  const changeDb = before.magnitude_db - after.magnitude_db;
  return {
    kind: before.kind,
    outcome: outcomeOf(before, after, changeDb),
    before,
    after,
    change_db: changeDb,
    frequency_shift_hz: after.frequency_hz - before.frequency_hz
  };
}

/** `before` paired with the after-measurement read at its frequency (no after-feature nearby). */
function changeAgainstBaseline(
  before: FeatureReading,
  afterFr: FrequencyResponseData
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
  return changeOf(before, after);
}

/**
 * What happened to one before-feature: matched to the nearest after-feature
 * of the same kind within the match window, otherwise compared with the
 * after-level read at its frequency. `afterIssues` defaults to the shared
 * issue list of `afterFr`.
 */
export function compareFeature(
  before: FeatureReading,
  afterFr: FrequencyResponseData,
  afterIssues: DetectedIssue[] = detectIssues(afterFr).list.issues
): FeatureChange | FeatureNotCompared {
  const match = findFeature(afterIssues, before.kind, before.frequency_hz, FEATURE_MATCHING.match_window_octaves);
  return match ? changeOf(before, readingOf(match)) : changeAgainstBaseline(before, afterFr);
}

/** Whether a comparison result is a change (rather than not measurable). */
export function isFeatureChange(result: FeatureChange | FeatureNotCompared): result is FeatureChange {
  return !('status' in result);
}

/**
 * Compare every peak and null detected in `beforeFr` over `range` with
 * `afterFr`. Pairing is one-to-one: the closest same-kind pairs within the
 * match window are taken first, so two before-features never claim the same
 * after-feature. After-features left unpaired are listed as `appeared`.
 */
export function compareFeatures(
  beforeFr: FrequencyResponseData,
  afterFr: FrequencyResponseData,
  range: FrequencyRange = FREQUENCY_RANGES.full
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

  const changes: FeatureChange[] = [];
  const not_compared: FeatureNotCompared[] = [];
  beforeIssues.forEach((issue, b) => {
    const before = readingOf(issue);
    const a = afterFor.get(b);
    const result = a === undefined ? changeAgainstBaseline(before, afterFr) : changeOf(before, readingOf(afterIssues[a]));
    if (isFeatureChange(result)) changes.push(result);
    else not_compared.push(result);
  });

  return {
    changes,
    not_compared,
    appeared: afterIssues.filter((_, a) => !taken.has(a))
  };
}
