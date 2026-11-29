/**
 * GLM Comparison and Interpretation
 *
 * Compares pre-GLM and post-GLM measurements to classify corrections.
 * Provides both full comparison mode and post-only heuristic mode.
 *
 * Callers run this only for a GLM user: one who says GLM is in use, or who
 * supplies a pre/post pair. Statements about GLM follow docs/glm-context.md:
 * GLM corrects mainly with cuts (boosts are rare and small) and does not
 * boost deep nulls.
 */

import { detectIssues } from '../analysis/peaks-nulls.js';
import { signalToNoiseOf } from '../analysis/signal-to-noise.js';
import { bandRangeDb } from '../analysis/band-stats.js';
import { compareFeatures } from '../analysis/feature-matching.js';
import { measuredRepeatability, repeatabilityPhrase } from '../analysis/repeatability.js';
import {
  FREQUENCY_RANGES,
  SEVERITY_BANDS_DB,
  SUB_BASS_FLATNESS_DB,
  classifySeverity
} from '../analysis/rules.js';
import { assessCauses } from '../analysis/causes.js';
import { nullAsIssue } from './peaks-nulls-interpret.js';
import { adviseOnFeature, UNPREDICTABLE_IMPROVEMENT } from './feature-advice.js';
import type {
  StoredMeasurement,
  ConfidenceLevel,
  GLMCorrection,
  GLMBeyondScope,
  GLMEffectiveness,
  DetectedNull,
  RoomDimensions,
  SpeakerPlacement
} from '../types/index.js';
import type { NotMeasurable } from '../types/availability.js';
import type { FeatureChange, FeatureComparison, FeatureNotCompared } from '../types/feature-matching.js';

// ============================================================================
// Types
// ============================================================================

/**
 * The room evidence the caller has (metres), so a deep null left after GLM is
 * graded exactly as the caller's own peaks/nulls section grades it.
 */
export interface GLMRoomContext {
  dimensionsM?: RoomDimensions;
  placement?: SpeakerPlacement;
}

export interface GLMObservation {
  observation: string;
  explanation: string;
  is_expected: boolean;
}

export interface GLMComparisonResult {
  glm_successes: GLMCorrection[];
  glm_persistent: GLMBeyondScope[];
  glm_observations: GLMObservation[];
  overcorrection_indicators: {
    bass_flatness: { detected: boolean; range_db: number; threshold_db: number };
    null_revelation: { detected: boolean; contrast_increase_db: number };
  };
  /**
   * Effectiveness computed from the matched pre/post peaks; not measurable in
   * post-only mode or when no pre-GLM peak could be scored.
   */
  effectiveness: GLMEffectiveness | NotMeasurable;
  /** Band range (max − min SPL) of the post measurement, 20-200 Hz. */
  bass_range_20_200hz_db?: number;
  mode: 'full_comparison' | 'post_only_heuristic';
  confidence: ConfidenceLevel;
}

/** Why GLM leaves a deep null: docs/glm-context.md, "What GLM Cannot Fix". */
const DEEP_NULL_EXPLANATION =
  'GLM corrects mainly with cuts and does not boost deep nulls: filling one would need excessive boost. ' +
  'Move the speaker or listening position, or treat the room.';

/** A peak reduced by at least this share of its pre-GLM height is listed as a correction. */
const CORRECTION_MIN_REDUCTION_PERCENT = 50;

// ============================================================================
// Full Comparison Mode
// ============================================================================

/**
 * Compare pre-GLM and post-GLM measurements (20–500 Hz) through the shared
 * feature matching (`src/analysis/feature-matching.ts`).
 *
 * Each pre-GLM peak is improved, unchanged, worsened or moved:
 * - improved by at least 50% of its height → a correction (graded by the reduction);
 * - improved by less → a partial improvement (observation);
 * - unchanged (< 1 dB) or worsened → an observation, never a correction;
 * - moved → an observation advising to re-measure; not a correction and not scored.
 *
 * Effectiveness is the mean measured reduction of the scored (not moved) peaks.
 */
export function compareGLMCalibration(
  preMeasurement: StoredMeasurement,
  postMeasurement: StoredMeasurement,
  room: GLMRoomContext = {}
): GLMComparisonResult {
  const comparison = compareFeatures(
    preMeasurement.frequency_response,
    postMeasurement.frequency_response,
    FREQUENCY_RANGES.glm,
    measuredRepeatability(preMeasurement, postMeasurement)
  );
  const postNulls = detectIssues(
    postMeasurement.frequency_response, FREQUENCY_RANGES.glm, undefined, signalToNoiseOf(postMeasurement)
  ).nulls;

  const glm_successes: GLMCorrection[] = [];
  const glm_observations: GLMObservation[] = [];

  const peakChanges = comparison.changes.filter(c => c.kind === 'peak');
  for (const change of peakChanges) {
    const percent = reductionPercent(change);
    if (change.outcome === 'improved' && percent >= CORRECTION_MIN_REDUCTION_PERCENT) {
      glm_successes.push(createGLMSuccess(change, percent));
    } else {
      glm_observations.push(observePeakChange(change, percent));
    }
  }

  for (const change of comparison.changes) {
    if (change.kind !== 'null' || change.before.magnitude_db < SEVERITY_BANDS_DB.significant) continue;
    glm_observations.push(observeDeepNullChange(change));
  }

  for (const notCompared of comparison.not_compared) {
    glm_observations.push(observeNotCompared(notCompared));
  }

  for (const appeared of comparison.appeared) {
    if (appeared.kind !== 'peak' || appeared.severity !== 'significant') continue;
    glm_observations.push({
      observation: `Peak at ${hz(appeared.frequency_hz)} not present before GLM`,
      explanation: `A ${db(appeared.magnitude_db)} peak appears only in the post-GLM measurement. New issues after GLM are rare; check that both measurements used the same microphone position and setup.`,
      is_expected: false
    });
  }

  // Deep nulls remaining in the post-GLM measurement are beyond GLM scope.
  const glm_persistent = postNulls
    .filter(n => n.depth_db >= SEVERITY_BANDS_DB.significant)
    .map(n => createGLMBeyondScope(n, room));

  const overcorrection_indicators = {
    bass_flatness: checkBassVariance(postMeasurement),
    null_revelation: nullRevelationOf(comparison)
  };

  if (glm_successes.length > 0) {
    glm_observations.push({
      observation: `${glm_successes.length} peak${plural(glm_successes.length)} reduced after GLM`,
      explanation: `Average measured reduction ${averageReduction(glm_successes).toFixed(0)}% of the pre-GLM height - consistent with GLM cut filters`,
      is_expected: true
    });
  }

  // quick_stats.variance_20_200hz_db holds the 20-200 Hz band range (computed at ingest)
  const preRange = preMeasurement.quick_stats.variance_20_200hz_db;
  const postRange = postMeasurement.quick_stats.variance_20_200hz_db;
  if (preRange - postRange > 2) {
    glm_observations.push({
      observation: 'Bass response smoothed significantly',
      explanation: `20-200 Hz range reduced from ${preRange.toFixed(1)} dB to ${postRange.toFixed(1)} dB - smoother frequency response`,
      is_expected: true
    });
  }

  return {
    glm_successes,
    glm_persistent,
    glm_observations,
    overcorrection_indicators,
    effectiveness: scoreEffectiveness(peakChanges),
    bass_range_20_200hz_db: postRange,
    mode: 'full_comparison',
    confidence: 'high'
  };
}

// ============================================================================
// Classification
// ============================================================================

/**
 * Measured reduction of a feature as a percent of its pre-GLM height,
 * clamped to 0–100 (a peak that grew counts as 0, one cut past flat as 100).
 */
function reductionPercent(change: FeatureChange): number {
  const before = change.before.magnitude_db;
  if (before <= 0) return 0;
  return Math.max(0, Math.min(100, (change.change_db / before) * 100));
}

function effectivenessOf(percent: number): GLMCorrection['effectiveness'] {
  if (percent >= 75) return 'highly_effective';
  if (percent >= 50) return 'effective';
  if (percent >= 25) return 'partially_effective';
  return 'minimal_effect';
}

/** How the post-GLM level was obtained, for explanations. */
function afterSource(change: FeatureChange): string {
  return change.after.detected
    ? ''
    : ` (no peak detected there after GLM; level read from the post-GLM measurement at ${hz(change.before.frequency_hz)})`;
}

/** A pre-GLM peak that GLM reduced by at least half. */
function createGLMSuccess(change: FeatureChange, percent: number): GLMCorrection {
  const pre = change.before.magnitude_db;
  const post = change.after.magnitude_db;
  return {
    issue: `Peak at ${hz(change.before.frequency_hz)}`,
    pre_severity: classifySeverity(pre),
    pre_deviation_db: round1(pre),
    post_severity: classifySeverity(post),
    post_deviation_db: round1(post),
    glm_action: 'Reduced, consistent with a GLM cut filter',
    effectiveness: effectivenessOf(percent),
    explanation: `Peak reduced from ${db(pre)} to ${db(post)} (${percent.toFixed(0)}% of its height)${afterSource(change)}`
  };
}

/** A pre-GLM peak that was not corrected: partial, unchanged, worsened or moved. */
function observePeakChange(change: FeatureChange, percent: number): GLMObservation {
  const at = hz(change.before.frequency_hz);
  const pre = db(change.before.magnitude_db);
  const post = db(change.after.magnitude_db);

  switch (change.outcome) {
    case 'improved':
      return {
        observation: `Partial improvement at ${at}`,
        explanation: `Peak reduced by ${db(change.change_db)} (${percent.toFixed(0)}%), from ${pre} to ${post}${afterSource(change)}, but remains elevated`,
        is_expected: false
      };
    case 'unchanged':
      return {
        observation: `Peak at ${at} unchanged`,
        explanation: `Changed by ${db(Math.abs(change.change_db))} (${pre} to ${post}), less than ${repeatabilityPhrase(change.unchanged_bound_db, change.repeatability_std_dev_db)} - not counted as a correction; it may be outside what GLM targets`,
        is_expected: true
      };
    case 'worsened':
      return {
        observation: `Peak at ${at} grew after GLM`,
        explanation: `Grew from ${pre} to ${post}. GLM rarely makes a peak worse; check that both measurements used the same microphone position and setup`,
        is_expected: false
      };
    case 'moved':
      return {
        observation: `Peak at ${at} moved to ${hz(change.after.frequency_hz)}`,
        explanation: `Similar height (${pre} before, ${post} after) at a different frequency, so it is not counted as a GLM correction or scored. The setup or microphone position may have changed - re-measure and reassess`,
        is_expected: false
      };
  }
}

/** What happened to a deep (significant) pre-GLM null. */
function observeDeepNullChange(change: FeatureChange): GLMObservation {
  const at = hz(change.before.frequency_hz);
  switch (change.outcome) {
    case 'unchanged':
      return {
        observation: `Deep null at ${at} unchanged`,
        explanation: DEEP_NULL_EXPLANATION,
        is_expected: true
      };
    case 'worsened':
      return {
        observation: `Null at ${at} deeper after GLM`,
        explanation: `Deepened from ${db(change.before.magnitude_db)} to ${db(change.after.magnitude_db)} - usually revealed by cutting the surrounding peaks rather than caused by GLM`,
        is_expected: true
      };
    case 'improved':
      return {
        observation: `Null at ${at} shallower after GLM`,
        explanation: `Reduced from ${db(change.before.magnitude_db)} to ${db(change.after.magnitude_db)}. GLM does not boost deep nulls, so this more likely reflects a change in position or in the surrounding level`,
        is_expected: false
      };
    case 'moved':
      return {
        observation: `Null at ${at} moved to ${hz(change.after.frequency_hz)}`,
        explanation: 'Similar depth at a different frequency - the setup or microphone position may have changed; re-measure and reassess',
        is_expected: false
      };
  }
}

function observeNotCompared(notCompared: FeatureNotCompared): GLMObservation {
  return {
    observation: `${notCompared.kind === 'peak' ? 'Peak' : 'Null'} at ${hz(notCompared.before.frequency_hz)} not compared`,
    explanation: notCompared.reason,
    is_expected: false
  };
}

/**
 * Effectiveness from the pre-GLM peaks whose fate is known at their own
 * frequency (improved, unchanged or worsened); moved peaks are not scored.
 * Score: mean measured reduction, percent of pre-GLM height.
 */
function scoreEffectiveness(peakChanges: FeatureChange[]): GLMEffectiveness | NotMeasurable {
  const scored = peakChanges.filter(c => c.outcome !== 'moved');
  if (scored.length === 0) {
    return {
      status: 'not_measurable',
      reason: peakChanges.length === 0
        ? 'No peaks were detected in the pre-GLM measurement (20-500 Hz), so there is nothing to score.'
        : 'Every pre-GLM peak moved to a different frequency in the post-GLM measurement, so no peak can be scored; re-measure and reassess.'
    };
  }

  const score = Math.round(scored.reduce((sum, c) => sum + reductionPercent(c), 0) / scored.length);
  const overall: GLMEffectiveness['overall'] =
    score >= 80 ? 'excellent'
      : score >= 65 ? 'good'
        : score >= 45 ? 'adequate'
          : score >= 25 ? 'limited'
            : 'poor';
  const confidence: ConfidenceLevel = scored.length >= 3 ? 'high' : scored.length === 2 ? 'medium' : 'low';

  return { overall, score, peaks_scored: scored.length, confidence };
}

/** Mean reduction of listed corrections, percent of their pre-GLM height. */
function averageReduction(corrections: GLMCorrection[]): number {
  return corrections.reduce((sum, s) => {
    const preDb = s.pre_deviation_db ?? 0;
    const postDb = s.post_deviation_db ?? 0;
    return sum + (preDb > 0 ? Math.max(0, Math.min(100, ((preDb - postDb) / preDb) * 100)) : 0);
  }, 0) / corrections.length;
}

// ============================================================================
// GLM Beyond-Scope Mapping
// ============================================================================

/**
 * Create GLMBeyondScope object from deep null.
 */
function createGLMBeyondScope(null_: DetectedNull, room: GLMRoomContext): GLMBeyondScope {
  // Graded with the caller's room evidence (none from rew_interpret_with_glm_context)
  const causes = assessCauses(
    { kind: 'null', frequency_hz: null_.frequency_hz, depth_db: null_.depth_db, depth_is_lower_bound: null_.depth_is_lower_bound },
    room.dimensionsM,
    room.placement
  );
  const advice = adviseOnFeature(nullAsIssue(null_), causes, { glmInUse: true });

  const recommended_solutions: GLMBeyondScope['recommended_solutions'] = [{
    type: 'placement',
    action: advice.action,
    expected_improvement: advice.expected_impact,
    confidence: advice.confidence,
    reversible: true,
    cost: 'free'
  }];

  if (null_.frequency_hz < 80 && causes.candidates.some(c => c.cause === 'room_mode')) {
    recommended_solutions.push({
      type: 'treatment',
      action: 'If a room mode is the cause, bass traps in corners or pressure zones may reduce it',
      expected_improvement: `May reduce modal energy. ${UNPREDICTABLE_IMPROVEMENT}; re-measure to see`,
      confidence: 'low',
      reversible: true,
      cost: 'moderate'
    });
  }

  return {
    issue: `Deep null at ${hz(null_.frequency_hz)}`,
    severity: null_.severity,
    measured_depth_db: null_.depth_db,
    why_glm_cannot_fix: {
      reason: 'deep_null_not_boosted',
      explanation: DEEP_NULL_EXPLANATION
    },
    recommended_solutions,
    causes
  };
}

// ============================================================================
// Post-Only Heuristic Mode
// ============================================================================

/**
 * Analyze post-GLM measurement without baseline (heuristic mode).
 *
 * Infers what it can from the post-GLM measurement alone:
 * - Deep nulls (significant, >= 10 dB) = beyond scope (GLM does not boost deep nulls)
 * - Low bass range = consistent with effective correction (not attributable without a baseline)
 * - Remaining peaks = may or may not have been addressed
 *
 * Lists no corrections and reports effectiveness as not measurable.
 */
export function analyzePostOnly(postMeasurement: StoredMeasurement, room: GLMRoomContext = {}): GLMComparisonResult {
  const { peaks, nulls } = detectIssues(
    postMeasurement.frequency_response, FREQUENCY_RANGES.glm, undefined, signalToNoiseOf(postMeasurement)
  );

  const glm_persistent = nulls
    .filter(n => n.depth_db >= SEVERITY_BANDS_DB.significant)
    .map(n => createGLMBeyondScope(n, room));
  const glm_observations: GLMObservation[] = [];

  // quick_stats.variance_20_200hz_db holds the 20-200 Hz band range (computed at ingest)
  const bassRange = postMeasurement.quick_stats.variance_20_200hz_db;

  if (bassRange < 6) {
    glm_observations.push({
      observation: 'Low bass range detected',
      explanation: `20-200 Hz range of ${bassRange.toFixed(1)} dB is consistent with effective correction; without a pre-GLM measurement it cannot be attributed to GLM`,
      is_expected: true
    });
  } else if (bassRange > 12) {
    glm_observations.push({
      observation: 'High bass range remains',
      explanation: `20-200 Hz range of ${bassRange.toFixed(1)} dB - significant peaks may remain or are beyond GLM scope`,
      is_expected: false
    });
  }

  if (peaks.length > 0) {
    glm_observations.push({
      observation: `${peaks.length} peaks detected in post-GLM measurement`,
      explanation: 'Cannot determine if these were reduced without pre-GLM baseline',
      is_expected: true
    });
  }

  glm_observations.push({
    observation: 'Post-only analysis mode',
    explanation: 'For full comparison and definitive correction assessment, provide pre-GLM measurement',
    is_expected: true
  });

  return {
    glm_successes: [], // Cannot determine without baseline
    glm_persistent,
    glm_observations,
    overcorrection_indicators: detectOvercorrection(postMeasurement),
    effectiveness: {
      status: 'not_measurable',
      reason: 'No pre-GLM measurement: corrections cannot be scored from the post-GLM measurement alone.'
    },
    bass_range_20_200hz_db: bassRange,
    mode: 'post_only_heuristic',
    confidence: 'medium'
  };
}

// ============================================================================
// Overcorrection Detection
// ============================================================================

/**
 * Largest deepening of a null at its own frequency (outcome "worsened"),
 * from the shared feature matching. Moved nulls are not counted.
 */
function nullRevelationOf(comparison: FeatureComparison): GLMComparisonResult['overcorrection_indicators']['null_revelation'] {
  const contrast_increase_db = comparison.changes
    .filter(c => c.kind === 'null' && c.outcome === 'worsened')
    .reduce((max, c) => Math.max(max, -c.change_db), 0);
  return { detected: contrast_increase_db > 3, contrast_increase_db };
}

/**
 * Detect overcorrection indicators with full comparison.
 *
 * Bass flatness: Unnaturally flat sub-bass (<2 dB range below 40 Hz)
 * Null revelation: Nulls appear deeper post-GLM due to surrounding peak reduction
 * (pre/post nulls paired by the shared feature matching)
 */
export function detectOvercorrectionWithComparison(
  preMeasurement: StoredMeasurement,
  postMeasurement: StoredMeasurement
): GLMComparisonResult['overcorrection_indicators'] {
  const comparison = compareFeatures(
    preMeasurement.frequency_response,
    postMeasurement.frequency_response,
    FREQUENCY_RANGES.glm,
    measuredRepeatability(preMeasurement, postMeasurement)
  );
  return {
    bass_flatness: checkBassVariance(postMeasurement),
    null_revelation: nullRevelationOf(comparison)
  };
}

/**
 * Detect overcorrection indicators (post-only mode).
 *
 * Bass flatness: Can detect from post measurement alone
 * Null revelation: Cannot detect without pre-GLM comparison
 */
export function detectOvercorrection(postMeasurement: StoredMeasurement): GLMComparisonResult['overcorrection_indicators'] {
  return {
    bass_flatness: checkBassVariance(postMeasurement),
    null_revelation: { detected: false, contrast_increase_db: 0 } // Cannot detect in post-only mode
  };
}

/**
 * Check the sub-bass band range for an unnaturally flat response.
 */
function checkBassVariance(measurement: StoredMeasurement): { detected: boolean; range_db: number; threshold_db: number } {
  const threshold_db = SUB_BASS_FLATNESS_DB;
  const fr = measurement.frequency_response;
  const hasSubBass = fr.frequencies_hz.some(f => f >= FREQUENCY_RANGES.sub_bass[0] && f <= FREQUENCY_RANGES.sub_bass[1]);
  if (!hasSubBass) {
    return { detected: false, range_db: 0, threshold_db };
  }

  const range_db = bandRangeDb(fr, FREQUENCY_RANGES.sub_bass);
  return {
    detected: range_db < threshold_db,
    range_db,
    threshold_db
  };
}

// ============================================================================
// Summary Generation
// ============================================================================

/**
 * Generate plain language summary from GLM comparison result.
 */
export function generateGLMSummary(result: GLMComparisonResult): string {
  const { glm_successes, glm_persistent, glm_observations, overcorrection_indicators, mode } = result;

  let summary = '';

  if (mode === 'full_comparison') {
    if (glm_successes.length > 0) {
      summary += `${glm_successes.length} peak${plural(glm_successes.length)} reduced by at least half after GLM (${averageReduction(glm_successes).toFixed(0)}% average measured reduction). `;
    }

    const moved = glm_observations.filter(o => / moved to /.test(o.observation));
    if (moved.length > 0) {
      summary += `${moved.length} feature${plural(moved.length)} moved to a different frequency rather than being reduced - not credited to GLM; re-measure and reassess. `;
    }

    if (glm_persistent.length > 0) {
      summary += `${glm_persistent.length} deep null${plural(glm_persistent.length)} remain${glm_persistent.length === 1 ? 's' : ''} beyond GLM scope - GLM does not boost deep nulls; they can only be avoided through repositioning or reduced with treatment. `;
    }

    const effectiveness = result.effectiveness;
    if ('status' in effectiveness) {
      summary += `GLM effectiveness: not measurable - ${effectiveness.reason} `;
    } else {
      summary += `GLM effectiveness: ${effectiveness.overall} (${effectiveness.score}% mean measured peak reduction over ${effectiveness.peaks_scored} peak${plural(effectiveness.peaks_scored)}). `;
    }

    if (glm_observations.some(o => o.observation.includes('Bass response smoothed'))) {
      summary += 'Bass response shows a good reduction in 20-200 Hz range. ';
    }

    // Overcorrection notes (informational, not warning)
    if (overcorrection_indicators.bass_flatness.detected) {
      summary += `Note: Very flat sub-bass region detected (${overcorrection_indicators.bass_flatness.range_db.toFixed(1)} dB range below 40 Hz) - some users prefer slight natural variation. `;
    }

    if (overcorrection_indicators.null_revelation.detected) {
      summary += `Note: Nulls appear ${overcorrection_indicators.null_revelation.contrast_increase_db.toFixed(1)} dB deeper due to surrounding peak reduction - this is expected behavior. `;
    }

  } else {
    summary += 'Post-GLM analysis (without baseline comparison): ';

    if (glm_persistent.length > 0) {
      summary += `${glm_persistent.length} deep null${plural(glm_persistent.length)} detected that ${glm_persistent.length === 1 ? 'is' : 'are'} beyond GLM correction scope - GLM does not boost deep nulls. `;
    }

    // Note the 20-200 Hz bass range (not the 20-40 Hz sub-bass flatness)
    const rangeObs = glm_observations.find(o => o.observation.includes('bass range'));
    if (rangeObs && result.bass_range_20_200hz_db !== undefined) {
      const range = result.bass_range_20_200hz_db;
      summary += `Bass range (20-200 Hz) is ${range < 6 ? 'low' : range > 12 ? 'high' : 'moderate'} (${range.toFixed(1)} dB)`;
      summary += range < 6
        ? ', consistent with effective correction (cannot be attributed to GLM without a baseline). '
        : '. ';
    }

    summary += 'For full comparison, provide pre-GLM measurement.';
  }

  return summary;
}

// ============================================================================
// Formatting
// ============================================================================

function hz(frequencyHz: number): string {
  return `${frequencyHz.toFixed(0)} Hz`;
}

function db(value: number): string {
  return `${value.toFixed(1)} dB`;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function plural(count: number): string {
  return count === 1 ? '' : 's';
}
