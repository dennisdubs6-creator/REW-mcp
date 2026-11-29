/**
 * Peaks and Nulls Interpretation
 *
 * Wraps peaks-nulls analysis with plain language summaries and one
 * recommendation per notable peak or null. Each feature carries its candidate
 * causes, graded from the evidence given (src/analysis/causes.ts); the advice
 * is worded to that grade and names GLM only when the caller uses GLM.
 */

import type {
  DetectedPeak,
  DetectedNull,
  ConfidenceLevel,
  RoomDimensions,
  Severity
} from '../types/index.js';
import type { DetectedIssue } from '../types/issues.js';
import type { CauseAssessment, CausePlacement } from '../types/causes.js';
import type { InterpretedResult, Recommendation } from './types.js';
import { worstSeverity } from '../analysis/rules.js';
import { assessCauses, sbirSummary, transitionFrequency } from '../analysis/causes.js';
import { adviseOnFeature } from './feature-advice.js';

export interface PeaksNullsData {
  /** Detected peaks, each with its graded candidate causes. */
  peaks: DetectedPeak[];
  /** Detected nulls, each with its graded candidate causes. */
  nulls: DetectedNull[];
  /** Transition frequency the causes were graded against, Hz. */
  transition_frequency_hz: number;
  /** 'schroeder' with room dimensions, 'default' (300 Hz) without. */
  transition_basis: CauseAssessment['transition_basis'];
}

export interface PeaksNullsOptions {
  /** Room dimensions in metres, when known: room modes and the Schroeder frequency enter the cause grades. */
  dimensionsM?: RoomDimensions;
  /**
   * The measured speaker's and the listener's positions (metres), when given,
   * with the surfaces the measurement's impulse response shows reflections
   * from: boundary nulls enter the SBIR grade.
   */
  placement?: CausePlacement;
  /** True when the caller declared Genelec GLM in use; otherwise no advice names GLM. */
  glmInUse?: boolean;
}

/** Most features of each kind that get their own recommendation. */
const MAX_RECOMMENDED_PER_KIND = 3;

/** A detected peak as a structured issue. */
export function peakAsIssue(peak: DetectedPeak): DetectedIssue {
  return {
    kind: 'peak',
    frequency_hz: peak.frequency_hz,
    magnitude_db: peak.deviation_db,
    q_factor: peak.q_factor,
    severity: peak.severity
  };
}

/** A detected null as a structured issue. */
export function nullAsIssue(null_: DetectedNull): DetectedIssue {
  return {
    kind: 'null',
    frequency_hz: null_.frequency_hz,
    magnitude_db: null_.depth_db,
    q_factor: null_.q_factor,
    severity: null_.severity,
    ...(null_.depth_is_lower_bound && { depth_is_lower_bound: true as const })
  };
}

/**
 * Interpret peaks and nulls: grade each feature's candidate causes and
 * recommend a step for the deepest nulls (moderate and up) and the highest
 * significant peaks.
 */
export function interpretPeaksNulls(
  peaks: DetectedPeak[],
  nulls: DetectedNull[],
  options: PeaksNullsOptions = {}
): InterpretedResult<PeaksNullsData> {
  const transition = transitionFrequency(options.dimensionsM);
  const data: PeaksNullsData = {
    peaks: peaks.map(p => ({ ...p, causes: assessCauses({ kind: 'peak', frequency_hz: p.frequency_hz }, options.dimensionsM, options.placement) })),
    nulls: nulls.map(n => ({
      ...n,
      causes: assessCauses(
        { kind: 'null', frequency_hz: n.frequency_hz, depth_db: n.depth_db, depth_is_lower_bound: n.depth_is_lower_bound },
        options.dimensionsM,
        options.placement
      )
    })),
    transition_frequency_hz: transition.hz,
    transition_basis: transition.basis
  };

  return {
    data,
    summary: generateSummary(data),
    recommendations: generateRecommendations(data, options),
    severity: calculateSeverity(data),
    // Detection itself is reliable; cause uncertainty is carried per feature in its grades.
    confidence: 'high' as ConfidenceLevel
  };
}

/**
 * Generate plain language summary
 */
function generateSummary(data: PeaksNullsData): string {
  const { peaks, nulls } = data;
  if (peaks.length === 0 && nulls.length === 0) {
    return 'No significant peaks or nulls detected - frequency response is relatively flat.';
  }

  const significantPeaks = peaks.filter(p => p.severity === 'significant');
  const significantNulls = nulls.filter(n => n.severity === 'significant');

  let summary = `Detected ${peaks.length} peaks and ${nulls.length} nulls in frequency response. `;

  if (significantPeaks.length > 0) {
    const eqAddressable = significantPeaks.filter(p => p.glm_addressable);
    summary += `${significantPeaks.length} significant peaks found`;
    if (eqAddressable.length > 0) {
      summary += ` (${eqAddressable.length} addressable with EQ cuts)`;
    }
    summary += '. ';
  }

  if (significantNulls.length > 0) {
    summary += `${significantNulls.length} significant nulls found - these CANNOT be fixed by EQ boost; ` +
      'a position change may make them shallower. ';
  }

  const noiseLimited = nulls.filter(n => n.depth_is_lower_bound);
  if (noiseLimited.length > 0) {
    summary += `${noiseLimited.length} null(s) reach within 10 dB of the measurement's noise, so each is at least as deep ` +
      `as reported (${noiseLimited.map(n => `${Math.round(n.frequency_hz)} Hz: at least ${n.depth_db.toFixed(1)} dB`).join(', ')}). `;
  }

  const basis = data.transition_basis === 'schroeder' ? "the room's Schroeder frequency" : 'the default without room dimensions';
  summary += `Causes are graded against a transition frequency of ${Math.round(data.transition_frequency_hz)} Hz (${basis}): ` +
    "room modes and boundary causes only below it, the speaker's own response or reflections above it; no cause is asserted. ";

  const features = [...peaks, ...nulls];
  const onModes = features.filter(f => f.causes?.speaker_move_may_not_move_it);
  if (onModes.length > 0) {
    summary += `${onModes.length} feature(s) fall on a computed room mode - repositioning the speaker may not move them. `;
  }
  const sbir = sbirSummary(nulls.map(n => n.causes));
  if (sbir) summary += `${sbir} `;

  return summary.trim();
}

/**
 * One recommendation per notable feature: nulls of moderate severity and up
 * (deepest first), significant peaks (highest first), each worded to its causes.
 */
function generateRecommendations(data: PeaksNullsData, options: PeaksNullsOptions): Recommendation[] {
  const notableNulls = data.nulls
    .filter(n => n.severity === 'significant' || n.severity === 'moderate')
    .sort((a, b) => b.depth_db - a.depth_db)
    .slice(0, MAX_RECOMMENDED_PER_KIND)
    .map(n => ({ issue: nullAsIssue(n), causes: n.causes! }));
  const notablePeaks = data.peaks
    .filter(p => p.severity === 'significant')
    .sort((a, b) => b.deviation_db - a.deviation_db)
    .slice(0, MAX_RECOMMENDED_PER_KIND)
    .map(p => ({ issue: peakAsIssue(p), causes: p.causes! }));

  return [...notableNulls, ...notablePeaks].map(({ issue, causes }, index) => {
    const advice = adviseOnFeature(issue, causes, { glmInUse: options.glmInUse });
    return {
      finding: advice.finding,
      action: advice.action,
      expected_impact: advice.expected_impact,
      severity: issue.severity,
      priority: index + 1,
      fixability: advice.fixability,
      category: advice.category,
      feature: issue,
      causes
    };
  });
}

/**
 * Overall severity: the worst severity of any detected peak or null. Each
 * feature's severity comes from the shared severity bands; nothing is re-derived.
 */
function calculateSeverity(data: PeaksNullsData): Severity {
  return worstSeverity([...data.peaks, ...data.nulls].map(f => f.severity));
}
