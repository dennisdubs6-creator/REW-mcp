/**
 * Prioritization Engine
 *
 * Implements fixability-first scoring for issue prioritization.
 * Scoring: fixability (60%) + severity (40%)
 *
 * Philosophy: Prioritize free and effective fixes (placement) over
 * expensive treatments. Users should tackle easy wins first.
 */

import type { Recommendation, PrioritizedIssue, IssueInput, Fixability } from './types.js';
import type { Severity } from '../types/index.js';
import { UNPREDICTABLE_IMPROVEMENT } from './feature-advice.js';

/**
 * Fixability weights (per CONTEXT.md decisions).
 *
 * - placement: 100 (free speaker/sub movement - highest priority)
 * - settings: 75 (easy level/delay/phase adjustments)
 * - treatment: 50 (requires acoustic panels/bass traps - costs money)
 * - unfixable: 10 (informational only - structural room issues)
 */
const FIXABILITY_WEIGHTS: Record<Fixability, number> = {
  placement: 100,
  settings: 75,
  treatment: 50,
  unfixable: 10,
};

/**
 * Severity weights.
 *
 * Maps severity levels to numeric scores for prioritization calculation.
 */
const SEVERITY_WEIGHTS: Record<Severity, number> = {
  significant: 100,
  moderate: 60,
  minor: 30,
  negligible: 10,
};

/**
 * Prioritize issues using fixability-first scoring.
 *
 * @param issues - Array of issues to prioritize
 * @returns Sorted array with highest priority first (priority_score descending)
 *
 * @example
 * const issues = [
 *   { issue: 'SBIR null at 63Hz', severity: 'significant', fixability: 'placement', category: 'sbir' },
 *   { issue: 'Modal peak at 47Hz', severity: 'moderate', fixability: 'treatment', category: 'room_modes' }
 * ];
 * const prioritized = prioritizeIssues(issues);
 * // SBIR issue ranks higher (placement=100 vs treatment=50)
 */
export function prioritizeIssues(issues: IssueInput[]): PrioritizedIssue[] {
  const prioritized = issues.map((issue): PrioritizedIssue => {
    // Combined score: fixability (60%) + severity (40%)
    const score =
      FIXABILITY_WEIGHTS[issue.fixability] * 0.6 + SEVERITY_WEIGHTS[issue.severity] * 0.4;

    return {
      ...issue,
      priority_score: Math.round(score),
      recommendation: generateRecommendation(issue),
    };
  });

  // Sort by priority score descending (highest first)
  return prioritized.sort((a, b) => b.priority_score - a.priority_score);
}

/**
 * Category templates: the fallback action and impact for a finding whose
 * originating analysis gave none of its own.
 */
const CATEGORY_TEMPLATES: Record<string, { action: string; impact: string }> = {
  room_modes: {
    action: 'Adjust listening position or speaker placement to minimize modal impact',
    impact: `A position change may reduce the modal peak or null. ${UNPREDICTABLE_IMPROVEMENT}; re-measure to see`,
  },
  sbir: {
    action: "Try changing the speaker's distance from nearby walls, then re-measure",
    impact: 'Speaker-boundary interference is only a possible cause; a position change may make the null shallower or move it',
  },
  sub_integration: {
    action: 'Adjust subwoofer delay, phase, or position',
    impact: `May improve crossover summing. ${UNPREDICTABLE_IMPROVEMENT}; re-measure to see`,
  },
  lr_symmetry: {
    action: 'Check speaker placement symmetry or room asymmetries',
    impact: 'Can improve stereo imaging and channel balance',
  },
  peak: {
    action: 'Cut the peak with EQ, or try a different speaker or listening position',
    impact: 'An EQ cut or a placement change can reduce the peak; re-measure to confirm',
  },
  null: {
    action: 'Reposition speakers or listening position',
    impact: 'Nulls cannot be boosted - position change may help',
  },
  glm_beyond_scope: {
    action: 'Reposition the speaker or listening position, then re-measure',
    impact: 'GLM cannot boost a null; only a position change can reduce it',
  },
};

/** Fallback impact for an 'unfixable' finding: informational, no improvement promised. */
const UNFIXABLE_IMPACT = 'Informational only - no change is expected to remove this';

/**
 * The recommendation for one finding: its originating analysis's own action
 * and impact when it has them, otherwise the category template. Either way it
 * keeps the finding's own severity.
 *
 * @param issue - Issue input with category information
 * @returns Recommendation with action and expected impact
 */
export function generateRecommendation(issue: IssueInput): Recommendation {
  const own = issue.recommendation;
  const template = CATEGORY_TEMPLATES[issue.category] ?? {
    action: `Investigate ${issue.issue} and re-measure`,
    impact: 'Improvement depends on specific fix applied',
  };

  return {
    finding: issue.issue,
    action: own?.action ?? template.action,
    expected_impact: own?.expected_impact ?? (issue.fixability === 'unfixable' ? UNFIXABLE_IMPACT : template.impact),
    severity: issue.severity,
    priority: 0, // Will be set by caller based on sorted position
    fixability: issue.fixability,
    category: issue.category,
  };
}

/**
 * Export weights for testing and documentation.
 *
 * Allows tests to verify scoring logic against known weights.
 */
export const WEIGHTS = {
  fixability: FIXABILITY_WEIGHTS,
  severity: SEVERITY_WEIGHTS,
};
