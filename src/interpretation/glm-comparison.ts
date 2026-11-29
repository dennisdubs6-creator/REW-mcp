/**
 * GLM Comparison and Interpretation
 *
 * Compares pre-GLM and post-GLM measurements to classify corrections.
 * Provides both full comparison mode and post-only heuristic mode.
 */

import { detectIssues } from '../analysis/peaks-nulls.js';
import { bandRangeDb } from '../analysis/band-stats.js';
import {
  FREQUENCY_RANGES,
  SEVERITY_BANDS_DB,
  SUB_BASS_FLATNESS_DB,
  classifySeverity,
  getUnchangedThreshold
} from '../analysis/rules.js';
import { classifySBIR } from './peaks-nulls-interpret.js';
import type {
  StoredMeasurement,
  ConfidenceLevel,
  GLMCorrection,
  GLMBeyondScope,
  DetectedPeak,
  DetectedNull
} from '../types/index.js';

// ============================================================================
// Types
// ============================================================================

export interface GLMComparisonResult {
  glm_successes: GLMCorrection[];
  glm_persistent: GLMBeyondScope[];
  glm_observations: Array<{
    observation: string;
    explanation: string;
    is_expected: boolean;
  }>;
  overcorrection_indicators: {
    bass_flatness: { detected: boolean; range_db: number; threshold_db: number };
    null_revelation: { detected: boolean; contrast_increase_db: number };
  };
  /** Band range (max − min SPL) of the post measurement, 20-200 Hz. */
  bass_range_20_200hz_db?: number;
  mode: 'full_comparison' | 'post_only_heuristic';
  confidence: ConfidenceLevel;
}

interface IssueComparison {
  frequency_hz: number;
  pre_deviation_db: number;
  post_deviation_db: number;
  improvement_db: number;
  improvement_percent: number;
}

// ============================================================================
// Full Comparison Mode
// ============================================================================

/**
 * Compare pre-GLM and post-GLM measurements to classify corrections.
 *
 * Classification rules:
 * - Success: 50%+ reduction in deviation (proportional threshold)
 * - Unchanged: <1/2/3 dB change based on issue size (context-dependent)
 * - Partial: Between unchanged and success
 */
export function compareGLMCalibration(
  preMeasurement: StoredMeasurement,
  postMeasurement: StoredMeasurement
): GLMComparisonResult {
  // Detect peaks and nulls in both measurements
  const { peaks: prePeaks, nulls: preNulls } = detectIssues(preMeasurement.frequency_response, FREQUENCY_RANGES.glm);
  const { peaks: postPeaks, nulls: postNulls } = detectIssues(postMeasurement.frequency_response, FREQUENCY_RANGES.glm);

  const glm_successes: GLMCorrection[] = [];
  const glm_persistent: GLMBeyondScope[] = [];
  const glm_observations: Array<{ observation: string; explanation: string; is_expected: boolean }> = [];

  // Compare peaks (GLM can address these with cuts)
  const matchedPeaks = matchIssuesByFrequency(prePeaks, postPeaks);

  for (const match of matchedPeaks) {
    if (!match.post) {
      // Peak was completely eliminated
      glm_successes.push(createGLMSuccess(
        match.pre,
        match.pre.deviation_db,
        0,
        'Peak completely eliminated'
      ));
      continue;
    }

    const comparison: IssueComparison = {
      frequency_hz: match.pre.frequency_hz,
      pre_deviation_db: match.pre.deviation_db,
      post_deviation_db: match.post.deviation_db,
      improvement_db: match.pre.deviation_db - match.post.deviation_db,
      improvement_percent: ((match.pre.deviation_db - match.post.deviation_db) / match.pre.deviation_db) * 100
    };

    const classification = classifyCorrection(comparison);

    if (classification === 'success') {
      glm_successes.push(createGLMSuccess(
        match.pre,
        match.pre.deviation_db,
        match.post.deviation_db,
        `Peak reduced from ${match.pre.deviation_db.toFixed(1)} dB to ${match.post.deviation_db.toFixed(1)} dB (${comparison.improvement_percent.toFixed(0)}% improvement)`
      ));
    } else if (classification === 'partial') {
      glm_observations.push({
        observation: `Partial improvement at ${match.pre.frequency_hz.toFixed(0)} Hz`,
        explanation: `Peak reduced by ${comparison.improvement_db.toFixed(1)} dB (${comparison.improvement_percent.toFixed(0)}%), but remains elevated`,
        is_expected: false
      });
    }
    // Unchanged peaks are noted in observations
    else {
      glm_observations.push({
        observation: `Peak at ${match.pre.frequency_hz.toFixed(0)} Hz unchanged`,
        explanation: `Less than ${getUnchangedThreshold(match.pre.deviation_db)} dB change - peak may be outside GLM target range`,
        is_expected: true
      });
    }
  }

  // Compare nulls (GLM cannot address these - cut only)
  const matchedNulls = matchIssuesByFrequency(preNulls, postNulls);

  for (const match of matchedNulls) {
    const depth = match.post?.depth_db ?? match.pre.depth_db;

    // Deep nulls should remain (expected)
    if (depth >= SEVERITY_BANDS_DB.significant) {
      glm_persistent.push(createGLMBeyondScope(match.post ?? match.pre));
      glm_observations.push({
        observation: `Deep null at ${match.pre.frequency_hz.toFixed(0)} Hz unchanged`,
        explanation: 'GLM applies cuts only, never boosts. Deep nulls cannot be filled.',
        is_expected: true
      });
    }
  }

  // Check for new nulls in post measurement (beyond-scope issues)
  const newNulls = postNulls.filter(postNull =>
    !preNulls.some(preNull => Math.abs(preNull.frequency_hz - postNull.frequency_hz) < 5)
  );

  for (const newNull of newNulls) {
    if (newNull.depth_db >= SEVERITY_BANDS_DB.significant) {
      glm_persistent.push(createGLMBeyondScope(newNull));
    }
  }

  // Detect overcorrection
  const overcorrection_indicators = detectOvercorrectionWithComparison(preMeasurement, postMeasurement);

  // Generate observations about overall trends
  if (glm_successes.length > 0) {
    const avgImprovement = glm_successes.reduce((sum, s) => {
      const preDb = s.pre_deviation_db ?? 0;
      const postDb = s.post_deviation_db ?? 0;
      return sum + (preDb > 0 ? ((preDb - postDb) / preDb) * 100 : 0);
    }, 0) / glm_successes.length;

    glm_observations.push({
      observation: `GLM successfully corrected ${glm_successes.length} peaks`,
      explanation: `Average improvement: ${avgImprovement.toFixed(0)}% - GLM cut filters working as designed`,
      is_expected: true
    });
  }

  // Calculate bass range improvement
  // quick_stats.variance_20_200hz_db holds the 20-200 Hz band range (computed at ingest)
  const preRange = preMeasurement.quick_stats.variance_20_200hz_db;
  const postRange = postMeasurement.quick_stats.variance_20_200hz_db;
  const rangeReduction = preRange - postRange;

  if (rangeReduction > 2) {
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
    bass_range_20_200hz_db: postRange,
    mode: 'full_comparison',
    confidence: 'high'
  };
}

// ============================================================================
// Classification Logic
// ============================================================================

/**
 * Classify correction effectiveness.
 *
 * Rules:
 * - Success: 50%+ reduction (proportional threshold)
 * - Unchanged: <1/2/3 dB based on issue size (context-dependent)
 * - Partial: Between unchanged and success
 */
function classifyCorrection(comparison: IssueComparison): 'success' | 'partial' | 'unchanged' {
  const { pre_deviation_db, improvement_db, improvement_percent } = comparison;

  // Check proportional threshold first
  if (improvement_percent >= 50) {
    return 'success';
  }

  // Check context-dependent unchanged threshold
  const unchangedThreshold = getUnchangedThreshold(pre_deviation_db);

  if (improvement_db < unchangedThreshold) {
    return 'unchanged';
  }

  // Between unchanged and success
  return 'partial';
}

// ============================================================================
// GLM Success/Persistent Mapping
// ============================================================================

/**
 * Create GLMCorrection object from peak improvement.
 */
function createGLMSuccess(
  peak: DetectedPeak,
  pre_deviation_db: number,
  post_deviation_db: number,
  explanation: string
): GLMCorrection {
  const improvement_percent = pre_deviation_db > 0
    ? ((pre_deviation_db - post_deviation_db) / pre_deviation_db) * 100
    : 0;

  let effectiveness: GLMCorrection['effectiveness'];
  if (improvement_percent >= 75) {
    effectiveness = 'highly_effective';
  } else if (improvement_percent >= 50) {
    effectiveness = 'effective';
  } else if (improvement_percent >= 25) {
    effectiveness = 'partially_effective';
  } else {
    effectiveness = 'minimal_effect';
  }

  const postSeverity = classifySeverity(post_deviation_db);

  return {
    issue: `Peak at ${peak.frequency_hz.toFixed(0)} Hz`,
    pre_severity: peak.severity,
    pre_deviation_db,
    post_severity: postSeverity,
    post_deviation_db,
    glm_action: 'Applied parametric cut filter',
    effectiveness,
    explanation
  };
}

/**
 * Create GLMBeyondScope object from deep null.
 */
function createGLMBeyondScope(null_: DetectedNull): GLMBeyondScope {
  const sbirClassification = classifySBIR(null_);
  const isSBIR = sbirClassification.is_sbir;

  const recommended_solutions: GLMBeyondScope['recommended_solutions'] = [];

  if (isSBIR) {
    const distance = sbirClassification.estimated_boundary_distance_ft ?? 0;
    recommended_solutions.push({
      type: 'placement',
      action: `Move speaker away from boundary at ~${distance.toFixed(1)} ft distance`,
      expected_improvement: 'Can reduce SBIR null by 3-10 dB',
      confidence: 'high',
      reversible: true,
      cost: 'free'
    });
  } else {
    recommended_solutions.push({
      type: 'placement',
      action: 'Reposition speaker or listening position to avoid room mode null',
      expected_improvement: 'May reduce null by 3-6 dB',
      confidence: 'medium',
      reversible: true,
      cost: 'free'
    });

    if (null_.frequency_hz < 80) {
      recommended_solutions.push({
        type: 'treatment',
        action: 'Add bass traps in corners or pressure zones',
        expected_improvement: 'May reduce modal energy by 3-5 dB',
        confidence: 'medium',
        reversible: true,
        cost: 'moderate'
      });
    }
  }

  return {
    issue: `Deep null at ${null_.frequency_hz.toFixed(0)} Hz`,
    severity: null_.severity,
    measured_depth_db: null_.depth_db,
    why_glm_cannot_fix: {
      reason: 'cut_only_correction',
      explanation: 'GLM applies cuts only, never boosts. Deep nulls cannot be filled.',
      reference: 'Genelec GLM User Guide: "GLM uses minimum-phase cut filters only"'
    },
    recommended_solutions
  };
}

// ============================================================================
// Post-Only Heuristic Mode
// ============================================================================

/**
 * Analyze post-GLM measurement without baseline (heuristic mode).
 *
 * Uses GLM physics to infer likely behavior:
 * - Deep nulls (significant, >= 10 dB) = beyond scope (GLM doesn't boost)
 * - Flat bass regions = likely GLM success
 * - Narrow peaks remaining = GLM may not have addressed
 */
export function analyzePostOnly(postMeasurement: StoredMeasurement): GLMComparisonResult {
  const { peaks, nulls } = detectIssues(postMeasurement.frequency_response, FREQUENCY_RANGES.glm);

  const glm_persistent: GLMBeyondScope[] = [];
  const glm_observations: Array<{ observation: string; explanation: string; is_expected: boolean }> = [];

  // Deep nulls are beyond GLM scope
  const deepNulls = nulls.filter(n => n.depth_db >= SEVERITY_BANDS_DB.significant);

  for (const null_ of deepNulls) {
    glm_persistent.push(createGLMBeyondScope(null_));
  }

  // Check bass range (heuristic for GLM success)
  // quick_stats.variance_20_200hz_db holds the 20-200 Hz band range (computed at ingest)
  const bassRange = postMeasurement.quick_stats.variance_20_200hz_db;

  if (bassRange < 6) {
    glm_observations.push({
      observation: 'Low bass range detected',
      explanation: `20-200 Hz range of ${bassRange.toFixed(1)} dB suggests GLM successfully addressed peaks in this region`,
      is_expected: true
    });
  } else if (bassRange > 12) {
    glm_observations.push({
      observation: 'High bass range remains',
      explanation: `20-200 Hz range of ${bassRange.toFixed(1)} dB - significant peaks may remain or are beyond GLM scope`,
      is_expected: false
    });
  }

  // Note remaining peaks (heuristic - may or may not have been addressed)
  if (peaks.length > 0) {
    glm_observations.push({
      observation: `${peaks.length} peaks detected in post-GLM measurement`,
      explanation: 'Cannot determine if these were reduced without pre-GLM baseline',
      is_expected: true
    });
  }

  // Detect overcorrection (post-only mode)
  const overcorrection_indicators = detectOvercorrection(postMeasurement);

  glm_observations.push({
    observation: 'Post-only analysis mode',
    explanation: 'For full comparison and definitive correction assessment, provide pre-GLM measurement',
    is_expected: true
  });

  return {
    glm_successes: [], // Cannot determine without baseline
    glm_persistent,
    glm_observations,
    overcorrection_indicators,
    bass_range_20_200hz_db: bassRange,
    mode: 'post_only_heuristic',
    confidence: 'medium'
  };
}

// ============================================================================
// Overcorrection Detection
// ============================================================================

/**
 * Detect overcorrection indicators with full comparison.
 *
 * Bass flatness: Unnaturally flat sub-bass (<2 dB range below 40 Hz)
 * Null revelation: Nulls appear deeper post-GLM due to surrounding peak reduction
 */
export function detectOvercorrectionWithComparison(
  preMeasurement: StoredMeasurement,
  postMeasurement: StoredMeasurement
): GLMComparisonResult['overcorrection_indicators'] {
  // Bass flatness check
  const bass_flatness = checkBassVariance(postMeasurement);

  // Null revelation check (contrast increase)
  const preNulls = detectIssues(preMeasurement.frequency_response, FREQUENCY_RANGES.glm).nulls;
  const postNulls = detectIssues(postMeasurement.frequency_response, FREQUENCY_RANGES.glm).nulls;

  let maxContrastIncrease = 0;

  for (const postNull of postNulls) {
    const preNull = preNulls.find(n => Math.abs(n.frequency_hz - postNull.frequency_hz) < 5);

    if (preNull) {
      const contrastIncrease = postNull.depth_db - preNull.depth_db;
      if (contrastIncrease > maxContrastIncrease) {
        maxContrastIncrease = contrastIncrease;
      }
    }
  }

  const null_revelation = {
    detected: maxContrastIncrease > 3,
    contrast_increase_db: maxContrastIncrease
  };

  return { bass_flatness, null_revelation };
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
    // Full comparison mode summary
    if (glm_successes.length > 0) {
      const avgImprovement = glm_successes.reduce((sum, s) => {
        const preDb = s.pre_deviation_db ?? 0;
        const postDb = s.post_deviation_db ?? 0;
        return sum + (preDb > 0 ? ((preDb - postDb) / preDb) * 100 : 0);
      }, 0) / glm_successes.length;

      summary += `GLM calibration successfully corrected ${glm_successes.length} peak${glm_successes.length > 1 ? 's' : ''} (${avgImprovement.toFixed(0)}% average improvement). `;
    }

    if (glm_persistent.length > 0) {
      summary += `${glm_persistent.length} deep null${glm_persistent.length > 1 ? 's' : ''} remain${glm_persistent.length === 1 ? 's' : ''} beyond GLM scope - these cannot be boosted, only avoided through repositioning. `;
    }

    // Note range improvement
    const smoothedObs = glm_observations.find(o => o.observation.includes('Bass response smoothed'));
    if (smoothedObs) {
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
    // Post-only heuristic mode summary
    summary += 'Post-GLM analysis (without baseline comparison): ';

    if (glm_persistent.length > 0) {
      summary += `${glm_persistent.length} deep null${glm_persistent.length > 1 ? 's' : ''} detected that ${glm_persistent.length === 1 ? 'is' : 'are'} beyond GLM correction scope - GLM applies cuts only and cannot boost nulls. `;
    }

    // Note the 20-200 Hz bass range (not the 20-40 Hz sub-bass flatness)
    const rangeObs = glm_observations.find(o => o.observation.includes('bass range'));
    if (rangeObs && result.bass_range_20_200hz_db !== undefined) {
      const range = result.bass_range_20_200hz_db;
      summary += `Bass range (20-200 Hz) is ${range < 6 ? 'low' : range > 12 ? 'high' : 'moderate'} (${range.toFixed(1)} dB)`;

      if (range < 6) {
        summary += ', suggesting GLM successfully addressed peaks in this region. ';
      } else {
        summary += '. ';
      }
    }

    summary += 'For full comparison, provide pre-GLM measurement.';
  }

  return summary;
}

// ============================================================================
// Utility Functions
// ============================================================================

/**
 * Match issues by closest unmatched frequency (within 5 Hz tolerance).
 */
function matchIssuesByFrequency<T extends { frequency_hz: number }>(
  pre: T[],
  post: T[]
): Array<{ pre: T; post: T | null }> {
  const matches: Array<{ pre: T; post: T | null }> = [];
  const usedPostIndices = new Set<number>();

  for (const preIssue of pre) {
    let bestIdx = -1;
    let bestDiff = 5;

    for (let j = 0; j < post.length; j++) {
      if (usedPostIndices.has(j)) continue;
      const diff = Math.abs(post[j].frequency_hz - preIssue.frequency_hz);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = j;
      }
    }

    if (bestIdx !== -1) {
      usedPostIndices.add(bestIdx);
      matches.push({ pre: preIssue, post: post[bestIdx] });
    } else {
      matches.push({ pre: preIssue, post: null });
    }
  }

  return matches;
}
