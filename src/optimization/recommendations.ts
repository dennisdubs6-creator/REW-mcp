/**
 * Recommendation Generation Functions
 *
 * Generates element-specific placement recommendations with physics-based reasoning
 * from detected acoustic issues. Every number comes from the issue's structured
 * data (`feature`, `frequency_hz`); the issue's text label is never parsed.
 */

import type { PrioritizedIssue } from '../interpretation/types.js';
import type { RoomDimensions } from '../types/index.js';
import { SPEED_OF_SOUND_FT_S } from '../analysis/rules.js';
import type {
  PlacementRecommendation,
  SubRecommendationDetail,
  OptimizationElement,
  RecommendationConfidence
} from './types.js';

interface PhaseInfo {
  is_inverted: boolean;
  phase_difference_deg: number;
  expected_improvement_db?: number;
}

/** Frequency of the finding in Hz: the detected feature's own, else the finding's; undefined when it has none. */
function issueFrequency(issue: PrioritizedIssue): number | undefined {
  return issue.feature?.frequency_hz ?? issue.frequency_hz;
}

/** "84 Hz" */
function hz(frequency: number): string {
  return `${frequency.toFixed(0)} Hz`;
}

/**
 * Determine which element should be adjusted based on issue category and frequency.
 */
export function determineElement(issue: PrioritizedIssue): OptimizationElement {
  switch (issue.category.toLowerCase()) {
    case 'sbir':
    case 'lr_symmetry':
      return 'monitors';
    case 'sub_integration':
      return 'subwoofer';
    case 'room_modes': {
      const frequency = issueFrequency(issue);
      return frequency !== undefined && frequency < 80 ? 'subwoofer' : 'listening_position';
    }
    default:
      return 'listening_position';
  }
}

/**
 * Determine recommendation confidence: an SBIR null's from its measured Q,
 * medium otherwise.
 */
function determineConfidence(issue: PrioritizedIssue): RecommendationConfidence {
  const q = issue.feature?.q_factor;
  if (issue.category.toLowerCase() === 'sbir' && typeof q === 'number') {
    if (q > 10) return 'high';
  }
  return 'medium';
}

/**
 * Generate placement recommendation from a prioritized issue.
 *
 * Uses physics-based reasoning to provide actionable guidance:
 * - SBIR: Quarter-wavelength formula for boundary distance
 * - Room modes: Position adjustment to avoid mode nulls
 * - Peaks: Boundary distance changes
 * - Nulls: Repositioning (not EQ - can't boost nulls)
 */
export function generatePlacementRecommendation(issue: PrioritizedIssue): PlacementRecommendation {
  const element = determineElement(issue);
  const frequency = issueFrequency(issue);
  const feature = issue.feature;
  const confidence = determineConfidence(issue);

  let action: string;
  let reason: string;
  let expectedImprovement: string;

  const category = issue.category.toLowerCase();

  if (category === 'sbir' && feature) {
    // SBIR: Use quarter-wavelength physics
    const distance = SPEED_OF_SOUND_FT_S / (4 * feature.frequency_hz);

    action = `Move monitors away from boundary (estimated ${distance.toFixed(1)} ft distance causing ${hz(feature.frequency_hz)} null)`;
    reason = `SBIR null at ${hz(feature.frequency_hz)} from quarter-wavelength cancellation - reflected wave interferes with direct sound`;
    expectedImprovement = 'May reduce null by 3-10 dB (nulls cannot be boosted, only avoided through repositioning)';
  } else if (category === 'room_modes') {
    // Room modes: Position adjustment
    const at = frequency !== undefined ? ` at ${hz(frequency)}` : '';
    if (element === 'subwoofer') {
      action = 'Reposition subwoofer to minimize room mode excitation';
      reason = `Low frequency room mode${at} - positioning affects modal coupling`;
      expectedImprovement = 'May reduce modal peak by 3-6 dB through position optimization';
    } else {
      action = 'Adjust listening position to avoid room mode null zones';
      reason = `Room mode${at} creates standing wave pattern - nulls occur at modal nodes`;
      expectedImprovement = 'May reduce modal null by 3-6 dB by moving away from null zones';
    }
  } else if (feature?.kind === 'peak') {
    // Peak: Boundary distance changes
    action = 'Adjust speaker distance from boundaries to reduce boundary reinforcement';
    reason = `Peak at ${hz(feature.frequency_hz)} likely from boundary gain - proximity to walls increases bass output`;
    expectedImprovement = 'May reduce peak by 3-6 dB through boundary distance adjustment';
  } else if (feature?.kind === 'null') {
    // Null: Repositioning
    action = 'Reposition speakers or listening position to minimize null depth';
    reason = `Null at ${hz(feature.frequency_hz)} from cancellation - cannot be boosted with EQ`;
    expectedImprovement = 'May reduce null depth by 3-6 dB through position changes';
  } else {
    // Generic recommendation
    action = 'Adjust element placement to address acoustic issue';
    reason = `${category} issue detected requiring position optimization`;
    expectedImprovement = 'Position changes may improve response by 3-6 dB';
  }

  return {
    element,
    action,
    reason,
    confidence,
    expected_improvement: expectedImprovement,
    ...(frequency !== undefined && { issue_frequency_hz: frequency }),
    issue_severity: issue.severity,
    issue_category: category,
    ...(feature && { finding: feature })
  };
}

/**
 * Generate detailed subwoofer recommendation with phase, boundary, and crossover context.
 *
 * More detailed than monitor recommendations:
 * - Includes phase flip guidance if phase inversion detected
 * - Explains boundary loading physics (+3dB per boundary)
 * - Provides crossover-related context for integration
 */
export function generateSubRecommendation(
  issue: PrioritizedIssue,
  phaseInfo?: PhaseInfo
): SubRecommendationDetail {
  const baseRec = generatePlacementRecommendation(issue);
  const frequency = issueFrequency(issue);

  const subRec: SubRecommendationDetail = {
    ...baseRec,
    element: 'subwoofer'
  };

  // Add phase suggestion if phase inversion detected
  if (phaseInfo?.is_inverted) {
    subRec.phase_suggestion = `Try phase flip (0° → 180° or vice versa) - current phase difference of ${phaseInfo.phase_difference_deg.toFixed(1)}° suggests polarity inversion. Expected improvement: ${phaseInfo.expected_improvement_db?.toFixed(1) || '3-6'} dB.`;
  }

  // Add boundary loading context
  subRec.boundary_loading = 'Corner placement adds +3 dB per boundary (corner = +9 dB total from 3 boundaries). Moving away from boundaries reduces low frequency output.';

  // Add crossover context if issue is near typical crossover range
  if (frequency !== undefined && frequency >= 60 && frequency <= 100) {
    subRec.crossover_context = `Issue at ${hz(frequency)} is near typical crossover range (60-100 Hz). Consider adjusting crossover frequency or sub level to improve integration with mains.`;
  }

  return subRec;
}

/**
 * Generate listening position recommendation with room dimension awareness.
 *
 * Uses 38% rule when dimensions available:
 * - Optimal listening position is ~38% of room length from front wall
 * - Avoids common modal nulls at 1/4, 1/2, 3/4 room positions
 *
 * Without dimensions: Generic guidance to move forward/backward.
 */
export function generateListeningPositionRecommendation(
  issue: PrioritizedIssue,
  roomDimensions?: RoomDimensions
): PlacementRecommendation {
  const baseRec = generatePlacementRecommendation(issue);
  const frequency = issueFrequency(issue);

  if (roomDimensions) {
    // Use 38% rule for optimal position
    const optimalDistance = roomDimensions.length * 0.38;

    baseRec.action = `Move listening position to ~38% of room length (approximately ${optimalDistance.toFixed(1)} ft from front wall)`;
    baseRec.reason = `38% rule minimizes modal excitation - avoids common null zones at 1/4, 1/2, and 3/4 room length. ${frequency !== undefined ? `Current issue at ${hz(frequency)}` : 'Room mode issue'} suggests suboptimal positioning.`;
    baseRec.expected_improvement = 'May reduce modal issues by 3-6 dB through optimal positioning';
    baseRec.confidence = 'medium';
  } else {
    // Generic guidance without dimensions
    if (issue.feature?.kind === 'null') {
      baseRec.action = 'Try moving listening position forward or backward to avoid modal null zone';
      baseRec.reason = `Modal nulls occur at specific positions in the room - repositioning can significantly reduce null depth`;
    } else {
      baseRec.action = 'Adjust listening position to optimize modal response';
      baseRec.reason = 'Room dimensions unknown - try 38% rule (38% of room length from front wall) as starting point';
    }
    baseRec.confidence = 'low';
  }

  return {
    ...baseRec,
    element: 'listening_position'
  };
}
