/**
 * Interpretation Infrastructure Types
 *
 * Shared interfaces for recommendations, interpreted results, and prioritization.
 */

import type { ConfidenceLevel, Severity } from '../types/index.js';
import type { DetectedIssue } from '../types/issues.js';
import type { CauseAssessment } from '../types/causes.js';

/**
 * A broadband left/right level offset: the median of left − right over the
 * offset band. A level trim corrects it; placement does not.
 */
export interface LRLevelOffset {
  /** Left − right, dB: positive when the left channel is louder. */
  offset_db: number;
  /** The louder channel. */
  louder: 'left' | 'right';
}

/**
 * Fixability categories for issue prioritization.
 *
 * - placement: Free speaker/sub position adjustments (highest priority)
 * - settings: Level, delay, phase adjustments (easy to change)
 * - treatment: Requires acoustic panels or bass traps (costs money)
 * - unfixable: Informational only (structural room modes, deep nulls)
 */
export type Fixability = 'placement' | 'settings' | 'treatment' | 'unfixable';

/**
 * Actionable recommendation with priority and impact assessment.
 */
export interface Recommendation {
  /** What was found, as a label: "Null at 84 Hz (14.4 dB, Q 8.0)". Not an action. */
  finding: string;
  /** Plain language action: "Move subwoofer 6 inches from rear wall" */
  action: string;
  /** Expected outcome, with any dB figure derived from the measurement and its source stated; otherwise says the size cannot be predicted */
  expected_impact: string;
  /** Severity of the finding this recommendation addresses (not of its whole section) */
  severity: Severity;
  /** Priority rank (1 = highest, assigned after scoring) */
  priority: number;
  /** How easy/expensive to fix */
  fixability: Fixability;
  /** Analysis category: 'room_modes', 'sbir', 'sub_integration', 'lr_symmetry' */
  category: string;
  /** The detected peak or null this recommendation is about, when it is a single one. */
  feature?: DetectedIssue;
  /** The feature's candidate causes, graded from the evidence given. */
  causes?: CauseAssessment;
  /** For a left/right level offset: its size and the louder channel. */
  lr_level_offset?: LRLevelOffset;
}

/**
 * Generic wrapper for analysis results with interpretation.
 *
 * Used by all analysis modules to return:
 * - Original technical data
 * - Plain language summary
 * - Actionable recommendations
 * - Overall severity and confidence
 */
export interface InterpretedResult<T> {
  /** Original analysis data (peaks, modes, reflections, etc.) */
  data: T;
  /** Plain language summary for non-technical users */
  summary: string;
  /** Actionable suggestions sorted by priority */
  recommendations: Recommendation[];
  /** Overall severity assessment */
  severity: Severity;
  /** Analysis confidence level */
  confidence: ConfidenceLevel;
}

/**
 * Input for prioritization engine: one finding, as data.
 *
 * Recommendation generators read the structured fields (`feature`,
 * `frequency_hz`); `issue` is a label for people and is never parsed.
 */
export interface IssueInput {
  /** What was found, as a label ("Null at 84 Hz (14.4 dB)"). Never parsed. */
  issue: string;
  /** The finding's own severity */
  severity: Severity;
  fixability: Fixability;
  category: string;
  /** The detected peak or null this finding is, when it is a single one. */
  feature?: DetectedIssue;
  /** The feature's candidate causes, graded from the evidence given (docs/analysis-rules.md, "Cause attribution"). */
  causes?: CauseAssessment;
  /** For a broadband left/right level offset: recommendation generators suggest a level trim. */
  lr_level_offset?: LRLevelOffset;
  /** Frequency of the finding in Hz, when it has one (a peak/null's own frequency, a crossover). */
  frequency_hz?: number;
  /**
   * The originating analysis's own action and expected impact. When present it
   * is kept as is; the category templates are a fallback for findings without one.
   */
  recommendation?: { action: string; expected_impact: string };
}

/**
 * Prioritized issue with scoring metadata.
 *
 * Output of prioritization engine - includes both issue details
 * and calculated priority score for ranking.
 */
export interface PrioritizedIssue extends Omit<IssueInput, 'recommendation'> {
  /** Combined priority score (0-100, higher = more urgent) */
  priority_score: number;
  /** The finding's own recommendation, or the category template when it had none */
  recommendation: Recommendation;
}
