/**
 * Advice for one peak or null, worded to the grade of its candidate causes.
 *
 * Every tool that advises on a single peak or null (rew_analyze_room,
 * rew_analyze_room_modes, rew_optimize_room) builds its action here from the
 * shared cause assessment (src/analysis/causes.ts), so the advice never claims
 * more than the evidence supports (docs/guardrails.md, "Never Claim Certainty
 * About Causes").
 */

import type { DetectedIssue } from '../types/issues.js';
import type { CandidateCause, CauseAssessment } from '../types/causes.js';
import type { OptimizationElement, RecommendationConfidence } from '../optimization/types.js';
import { describeMode, speakerOnlyNode } from '../analysis/causes.js';
import { surfaceName } from '../analysis/room-geometry.js';
import type { Fixability } from './types.js';

export interface FeatureAdvice {
  /** What was found, as a label: "Null at 86 Hz (15.0 dB, Q 8.0)". */
  finding: string;
  action: string;
  expected_impact: string;
  fixability: Fixability;
  /** 'sbir' when speaker-boundary interference is among the candidates of a null (a routing label, not a verdict). */
  category: 'peak' | 'null' | 'sbir';
  /** What the action asks the user to move or adjust. */
  element: OptimizationElement;
  /** 'medium' when a candidate is likely, 'low' when every candidate is only possible. */
  confidence: RecommendationConfidence;
}

export interface FeatureAdviceOptions {
  /** True when the caller declared Genelec GLM in use; otherwise the advice names EQ, not GLM. */
  glmInUse?: boolean;
}

/**
 * What an output says in place of a gain figure the measurement does not
 * give: no fixed "3-6 dB" stands in for a number nothing computed.
 */
export const UNPREDICTABLE_IMPROVEMENT = 'The size of the improvement cannot be predicted from this measurement';

function hz(frequency: number): string {
  return `${frequency.toFixed(0)} Hz`;
}

/** "Null at 86 Hz (15.0 dB, Q 8.0)" */
export function featureLabel(feature: DetectedIssue): string {
  const kind = feature.kind === 'peak' ? 'Peak' : 'Null';
  const q = typeof feature.q_factor === 'number' ? `Q ${feature.q_factor.toFixed(1)}` : 'Q undetermined';
  const atLeast = feature.depth_is_lower_bound ? 'at least ' : '';
  return `${kind} at ${hz(feature.frequency_hz)} (${atLeast}${feature.magnitude_db.toFixed(1)} dB, ${q})`;
}

/** Short name of a candidate cause for an action sentence. */
function shortLabel(candidate: CandidateCause): string {
  switch (candidate.cause) {
    case 'room_mode':
      return candidate.mode ? `the ${describeMode(candidate.mode)}` : 'a room mode';
    case 'sbir':
      return 'speaker-boundary interference';
    case 'boundary_gain':
      return 'boundary reinforcement from nearby walls';
    case 'speaker_response':
      return "the speaker's own response";
    case 'reflection':
      return 'a reflection combining with the direct sound';
  }
}

/**
 * What to change for speaker-boundary interference: the predicted surfaces'
 * distance when the given positions predict the null; nearby objects when
 * positions were used and no wall predicts it; else nearby walls.
 */
function boundaryToChange(sbir: CandidateCause): string {
  const predicted = sbir.predicted_boundary_nulls;
  if (predicted === undefined) return "the speaker's distance from nearby walls";
  if (predicted.length === 0) {
    return "the speaker's distance from nearby objects (desk, stand, console), since the given positions put no wall's " +
      'first cancellation here';
  }
  const surfaces = [...new Set(predicted.map(p => surfaceName(p.surface)))];
  return `speaker ${predicted[0].speaker_id}'s distance from the ${surfaces.join(' or the ')} (the given positions predict this null from it)`;
}

/** "possibly a room mode or speaker-boundary interference" */
function possibleCauses(candidates: CandidateCause[]): string {
  return candidates.length === 0
    ? 'its cause is not determined'
    : `possible causes are ${candidates.map(shortLabel).join(' or ')}`;
}

/** How a room-mode candidate is described: "likely the cause" or "one candidate cause". */
function modeStanding(candidate: CandidateCause): string {
  return candidate.grade === 'likely' ? 'likely the cause' : 'one candidate cause';
}

const NULL_IMPACT =
  'Nulls cannot be boosted with EQ, only avoided through repositioning; a position change may make it shallower or move it - re-measure to see';

const PEAK_IMPACT = 'Using parametric EQ cuts can reduce the peak by up to its height; re-measure to confirm';

/**
 * The action, expected impact and fixability for one peak or null, from its
 * cause assessment. The quarter-wave distance stays information (in the
 * assessment), never an instruction to move a speaker to or from it.
 */
export function adviseOnFeature(
  feature: DetectedIssue,
  causes: CauseAssessment,
  options: FeatureAdviceOptions = {}
): FeatureAdvice {
  const at = hz(feature.frequency_hz);
  const find = (cause: CandidateCause['cause']): CandidateCause | undefined => causes.candidates.find(c => c.cause === cause);
  const mode = find('room_mode');
  const sbir = find('sbir');
  // A boundary null the given positions predict outranks a computed mode that is only possible
  const sbirPredicted = sbir?.grade === 'likely' && mode?.grade !== 'likely';
  // Only a reported mode match (not a not-informative one) steers the advice
  const onComputedMode = causes.speaker_move_may_not_move_it ? mode : undefined;
  const speakerOnNode = feature.kind === 'null' && !sbirPredicted && mode?.mode?.correlation === 'matched' &&
    speakerOnlyNode(mode.mode) ? mode : undefined;
  const confidence: RecommendationConfidence = causes.candidates.some(c => c.grade === 'likely') ? 'medium' : 'low';
  const below = causes.region === 'below_transition';
  const finding = featureLabel(feature);

  if (feature.kind === 'null') {
    const category = sbir ? 'sbir' : 'null';
    if (!below) {
      return {
        finding,
        action:
          `Do not boost the ${at} null with EQ. Move the microphone a few centimetres and re-measure: a null that shifts ` +
          "or changes depth with the microphone position points to a reflection, one that stays points to the speaker's own response. " +
          (sbir?.predicted_boundary_nulls?.length
            ? `If it stays, also try changing ${boundaryToChange(sbir)} and re-measure. `
            : '') +
          `Its cause is not determined from this measurement (${possibleCauses(causes.candidates)}).`,
        expected_impact: 'Informational: tells a reflection from the speaker\'s own response; EQ cannot fill a cancellation',
        fixability: 'placement',
        category,
        element: 'listening_position',
        confidence
      };
    }

    let action: string;
    let element: OptimizationElement;
    if (onComputedMode) {
      const listenerOnNode = onComputedMode.mode!.mode_shape?.node_at.includes('listener') === true;
      action =
        `Try moving the listening position and re-measure: the ${at} null falls on the ${describeMode(onComputedMode.mode!)} ` +
        `(${modeStanding(onComputedMode)})` +
        (listenerOnNode ? ', the given listening position sits near its node (mode shapes assume a rigid rectangular room),' : ',') +
        ' and repositioning the speaker may not move it.' +
        (sbir
          ? ` Speaker-boundary interference is also ${sbir.grade}: if moving the listening position does not change the null, try changing ${boundaryToChange(sbir)}.`
          : '');
      element = 'listening_position';
    } else if (speakerOnNode) {
      action =
        `Try moving the speaker and re-measure: the ${at} null falls on the ${describeMode(speakerOnNode.mode!)} ` +
        `(${modeStanding(speakerOnNode)}), and the given speaker position sits near its node (mode shapes assume a ` +
        'rigid rectangular room), so the speaker barely excites it there.' +
        (sbir ? ` Speaker-boundary interference is also ${sbir.grade}.` : '');
      element = 'monitors';
    } else if (sbir && sbirPredicted) {
      action =
        `Try changing ${boundaryToChange(sbir)}, then re-measure to see whether the ${at} null moves or gets shallower; ` +
        `it is likely speaker-boundary interference${mode ? `, and ${shortLabel(mode)} is also possible` : ''}.`;
      element = 'monitors';
    } else if (sbir) {
      action =
        `Try changing ${boundaryToChange(sbir)}${mode ? ', or moving the listening position,' : sbir.predicted_boundary_nulls ? ',' : ' and the floor,'} ` +
        `then re-measure to see whether the ${at} null moves or gets shallower; ${possibleCauses(causes.candidates)}.`;
      element = 'monitors';
    } else {
      action =
        `Try moving the listening position${mode ? '' : ' or the speaker'} and re-measure to see whether the ${at} null moves ` +
        `or gets shallower; ${possibleCauses(causes.candidates)}.`;
      element = 'listening_position';
    }
    return {
      finding,
      action: `${action} Do not boost it with EQ.`,
      expected_impact: NULL_IMPACT,
      fixability: 'placement',
      category,
      element,
      confidence
    };
  }

  // Peaks
  if (!below) {
    return {
      finding,
      action:
        `Measure the speaker close up (near-field) to see whether the ${at} peak is in its own response; if it is, ` +
        "a parametric EQ cut within the EQ's limits can reduce it. " +
        `Its cause is not determined from this measurement (${possibleCauses(causes.candidates)}).`,
      expected_impact: PEAK_IMPACT,
      fixability: 'settings',
      category: 'peak',
      element: 'monitors',
      confidence
    };
  }

  const cut = options.glmInUse ? "GLM's correction or a parametric EQ cut" : 'a parametric EQ cut';
  const causeText = onComputedMode
    ? ` It falls on the ${describeMode(onComputedMode.mode!)} (${modeStanding(onComputedMode)}); repositioning the speaker may not move it, moving the listening position may.`
    : ` ${capitalise(possibleCauses(causes.candidates))}.`;
  return {
    finding,
    action:
      `Cut the ${at} peak with ${cut} no deeper than the peak, or try a different speaker or listening position, then re-measure.` +
      causeText,
    expected_impact: PEAK_IMPACT,
    fixability: 'settings',
    category: 'peak',
    element: onComputedMode ? 'listening_position' : 'monitors',
    confidence
  };
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
