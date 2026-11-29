/**
 * Before/after feature matching: what happened to a peak or null after a change.
 */

import type { QFactor } from './index.js';
import type { NotMeasurable } from './availability.js';
import type { DetectedIssue } from './issues.js';

export type FeatureKind = 'peak' | 'null';

/**
 * What happened to a feature:
 * - `improved` / `worsened`: its height or depth changed by at least the
 *   unchanged threshold (smaller / larger);
 * - `unchanged`: it changed by less, at the same frequency;
 * - `moved`: it changed by less, but now sits at a different frequency (the
 *   problem shifted rather than went away).
 */
export type FeatureOutcome = 'improved' | 'unchanged' | 'worsened' | 'moved';

/** A peak or null in one measurement. */
export interface FeatureReading {
  kind: FeatureKind;
  frequency_hz: number;
  /**
   * Height of a peak above, or depth of a null below, its baseline, dB.
   * Negative when the level now lies on the other side of the baseline.
   */
  magnitude_db: number;
  q_factor: QFactor;
  /**
   * True when detection reported a feature here. False when no feature was
   * detected and the level was read from the measurement at this frequency
   * against the same baseline detection uses.
   */
  detected: boolean;
}

/** A before-feature paired with what the after-measurement shows. */
export interface FeatureChange {
  kind: FeatureKind;
  outcome: FeatureOutcome;
  before: FeatureReading;
  /** The matched after-feature, or the after-level read at the before-frequency. */
  after: FeatureReading;
  /** `before.magnitude_db − after.magnitude_db`: positive when the feature got smaller. */
  change_db: number;
  /** `after.frequency_hz − before.frequency_hz`. */
  frequency_shift_hz: number;
  /**
   * The change, dB, under which this feature counts as unchanged: the larger
   * of 1 dB and twice `repeatability_std_dev_db`, or 1 dB assumed.
   */
  unchanged_bound_db: number;
  /** Measured repeatability (standard deviation, dB) at the before-frequency; null when not measured (1 dB assumed). */
  repeatability_std_dev_db: number | null;
}

/** A before-feature the after-measurement could not be read at (e.g. outside its data). */
export interface FeatureNotCompared extends NotMeasurable {
  kind: FeatureKind;
  before: FeatureReading;
}

/** Every before-feature's fate, plus after-features that have no before-feature. */
export interface FeatureComparison {
  changes: FeatureChange[];
  not_compared: FeatureNotCompared[];
  /** After-features with no before-feature of the same kind within the match window. */
  appeared: DetectedIssue[];
}
