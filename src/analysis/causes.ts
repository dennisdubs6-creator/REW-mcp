/**
 * Cause attribution
 *
 * The one implementation of "what may have produced this peak or null". Each
 * feature gets a list of candidate causes, each graded from the evidence
 * actually given (room dimensions, the feature's frequency relative to the
 * transition frequency, the speaker and listener positions). No cause is ever
 * asserted: speaker-boundary interference is 'likely' only when the given
 * positions predict a boundary null at the feature's frequency, and at most
 * 'possible' otherwise (docs/analysis-rules.md, "Cause attribution").
 */

import type { RoomDimensions, SpeakerPlacement } from '../types/index.js';
import type { CandidateCause, CauseAssessment, CauseMode, EvidenceGrade, PredictedBoundaryNull } from '../types/causes.js';
import {
  CAUSE_ATTRIBUTION,
  DEFAULT_TRANSITION_FREQUENCY_HZ,
  METRES_PER_FOOT,
  SPEED_OF_SOUND_M_S
} from './rules.js';
import {
  MODE_MATCH_TOLERANCE_PERCENT,
  assessModeMatch,
  calculateCorrelationCandidateModes,
  calculateSchroederFrequency
} from './room-modes.js';
import { firstOrderReflections, predictedBoundaryNull, surfaceName } from './room-geometry.js';

/** The part of a peak or null cause attribution reads. */
export interface FeatureForCauses {
  kind: 'peak' | 'null';
  frequency_hz: number;
}

/**
 * Transition frequency between the modal region and the statistical one: the
 * room's Schroeder frequency when its dimensions (metres) are known, else the
 * default 300 Hz.
 */
export function transitionFrequency(dimensionsM?: RoomDimensions): {
  hz: number;
  basis: CauseAssessment['transition_basis'];
} {
  if (dimensionsM) {
    const schroeder = calculateSchroederFrequency(dimensionsM, CAUSE_ATTRIBUTION.schroeder_rt60_s);
    if (schroeder > 0) return { hz: schroeder, basis: 'schroeder' };
  }
  return { hz: DEFAULT_TRANSITION_FREQUENCY_HZ, basis: 'default' };
}

function hz(frequency: number): string {
  return `${frequency.toFixed(0)} Hz`;
}

/**
 * Grade of a boundary cause without a predicting placement (boundary gain
 * always, SBIR when the positions predict no boundary null): the evidence
 * never supports more than 'possible'.
 */
function boundaryCauseGrade(): EvidenceGrade {
  return 'possible';
}

/**
 * The boundary nulls `placement` predicts at `frequencyHz` (a null already
 * below the transition frequency): every surface whose predicted first
 * cancellation's range covers it. Higher-order cancellations, at odd multiples,
 * are not matched, so as not to widen the chance of a match.
 */
function matchingBoundaryNulls(
  frequencyHz: number,
  placement: SpeakerPlacement,
  dimensionsM: RoomDimensions
): PredictedBoundaryNull[] {
  return firstOrderReflections(placement.source, placement.listener, dimensionsM)
    .map(reflection => ({ reflection, predicted: predictedBoundaryNull(reflection) }))
    .filter(({ predicted }) =>
      frequencyHz >= predicted.range_hz.low_hz &&
      (predicted.range_hz.high_hz === null || frequencyHz <= predicted.range_hz.high_hz)
    )
    .map(({ reflection, predicted }) => ({
      surface: reflection.surface,
      speaker_id: placement.speaker_id,
      predicted_hz: predicted.frequency_hz,
      predicted_range_hz: predicted.range_hz,
      path_difference_m: reflection.path_difference_m
    }));
}

/** "the front wall (predicted 100 Hz, range 90-113 Hz, path difference 1.71 m)" */
function describePrediction(p: PredictedBoundaryNull): string {
  const { low_hz, high_hz } = p.predicted_range_hz;
  const range = high_hz === null ? `${low_hz.toFixed(0)} Hz and up` : `${low_hz.toFixed(0)}-${hz(high_hz)}`;
  return `the ${surfaceName(p.surface)} (predicted ${hz(p.predicted_hz)}, range ${range}, ` +
    `path difference ${p.path_difference_m.toFixed(2)} m)`;
}

/** Room-mode candidate: graded from the mode match when dimensions are given. */
function roomModeCandidate(frequencyHz: number, dimensionsM?: RoomDimensions): CandidateCause | undefined {
  if (!dimensionsM) {
    return {
      cause: 'room_mode',
      grade: 'possible',
      evidence:
        'Below the transition frequency room modes are a common cause; room dimensions were not given, ' +
        'so no computed mode could be checked.'
    };
  }

  const { assessment, correlation } = assessModeMatch(frequencyHz, dimensionsM);
  if (assessment.status === 'no_mode_nearby' || assessment.nearest_mode_hz === undefined) return undefined;

  const nearestHz = assessment.nearest_mode_hz;
  const mode = calculateCorrelationCandidateModes(dimensionsM, nearestHz * (1 + MODE_MATCH_TOLERANCE_PERCENT / 100))
    .find(m => Math.abs(m.frequency_hz - nearestHz) < 1e-6);
  if (!mode) return undefined;

  const causeMode: CauseMode = {
    frequency_hz: mode.frequency_hz,
    mode_type: mode.mode_type,
    dimension: mode.dimension,
    order: mode.order,
    match_error_percent: assessment.match_error_percent ?? 0,
    correlation: assessment.status
  };
  return {
    cause: 'room_mode',
    // 'likely' only for a match unlikely to be chance at high confidence
    grade: correlation?.confidence === 'high' ? 'likely' : 'possible',
    evidence: assessment.explanation,
    mode: causeMode
  };
}

/**
 * SBIR candidate for a null. With a placement (and room dimensions), graded
 * from the boundary nulls the positions predict; without one, 'possible', and
 * not listed when the quarter wavelength is longer than a plausible boundary
 * distance.
 */
function sbirCandidate(
  frequencyHz: number,
  dimensionsM?: RoomDimensions,
  placement?: SpeakerPlacement
): CandidateCause | undefined {
  const metres = SPEED_OF_SOUND_M_S / (4 * frequencyHz);
  const feet = metres / METRES_PER_FOOT;
  const quarterWave = `A boundary about ${feet.toFixed(1)} ft (${metres.toFixed(2)} m) from the speaker would produce a null at ` +
    `${hz(frequencyHz)} (quarter-wave cancellation)`;

  if (placement && dimensionsM) {
    const matches = matchingBoundaryNulls(frequencyHz, placement, dimensionsM);
    if (matches.length > 0) {
      return {
        cause: 'sbir',
        grade: 'likely',
        evidence:
          `The given positions of speaker ${placement.speaker_id} and the listener predict a boundary null here from ` +
          `${matches.map(describePrediction).join(' and from ')}; this null is at ${hz(frequencyHz)}. A prediction from a ` +
          'rigid rectangular room: confirm by changing that distance and re-measuring.',
        quarter_wave_distance: { metres, feet },
        predicted_boundary_nulls: matches
      };
    }
    if (metres > CAUSE_ATTRIBUTION.sbir_max_quarter_wave_m) return undefined;
    return {
      cause: 'sbir',
      grade: boundaryCauseGrade(),
      evidence:
        `${quarterWave}, but the given positions of speaker ${placement.speaker_id} and the listener put no room boundary's ` +
        `first cancellation near ${hz(frequencyHz)}. A nearer surface (desk, stand, console), a higher-order cancellation ` +
        'from a wall (odd multiples of its first, which are not checked) or another cause may produce it.',
      quarter_wave_distance: { metres, feet },
      predicted_boundary_nulls: []
    };
  }

  if (metres > CAUSE_ATTRIBUTION.sbir_max_quarter_wave_m) return undefined;
  return {
    cause: 'sbir',
    grade: boundaryCauseGrade(),
    evidence: `${quarterWave}; speaker and listener positions were not given, so this cannot be confirmed.`,
    quarter_wave_distance: { metres, feet }
  };
}

function boundaryGainCandidate(): CandidateCause {
  return {
    cause: 'boundary_gain',
    grade: boundaryCauseGrade(),
    evidence:
      "Being close to walls or the floor raises a speaker's output below the transition frequency; " +
      'boundary reinforcement is not graded from speaker positions, so this cannot be confirmed.'
  };
}

function speakerResponseCandidate(kind: FeatureForCauses['kind'], transitionHz: number): CandidateCause {
  return {
    cause: 'speaker_response',
    grade: 'possible',
    evidence:
      `Above the transition frequency (${hz(transitionHz)}) a ${kind} is often part of the speaker's own response ` +
      '(driver, crossover or cabinet); a near-field measurement of the speaker would show whether it is.'
  };
}

function reflectionCandidate(): CandidateCause {
  return {
    cause: 'reflection',
    grade: 'possible',
    evidence:
      'A reflection from a nearby surface (desk, console, side wall) combining with the direct sound produces ' +
      'narrow peaks and nulls above the transition frequency; the impulse response would show such a reflection.'
  };
}

/** Short label of a candidate for the explanation sentence. */
function label(candidate: CandidateCause): string {
  switch (candidate.cause) {
    case 'room_mode':
      return candidate.mode ? `the ${describeMode(candidate.mode)}` : 'a room mode';
    case 'sbir': {
      const d = candidate.quarter_wave_distance;
      const predicted = candidate.predicted_boundary_nulls ?? [];
      if (predicted.length > 0) {
        return `speaker-boundary interference from the ${predicted.map(p => surfaceName(p.surface)).join(' or ')} ` +
          `(predicted from the given positions)`;
      }
      return d
        ? `speaker-boundary interference (a boundary about ${d.feet.toFixed(1)} ft / ${d.metres.toFixed(2)} m from the speaker would produce a null here)`
        : 'speaker-boundary interference';
    }
    case 'boundary_gain':
      return 'boundary reinforcement (being near walls or the floor raises bass output)';
    case 'speaker_response':
      return "the speaker's own response";
    case 'reflection':
      return 'a reflection combining with the direct sound (comb filtering)';
  }
}

/** "length axial mode #2 at 86.2 Hz", "length-width tangential mode (1,1) at 70.9 Hz". */
export function describeMode(mode: CauseMode): string {
  const name = mode.dimension.toLowerCase();
  const which = mode.mode_type === 'tangential'
    ? `tangential mode (${Math.floor(mode.order / 10)},${mode.order % 10})`
    : `${mode.mode_type} mode #${mode.order}`;
  return `${name} ${which} at ${mode.frequency_hz.toFixed(1)} Hz`;
}

/**
 * Candidate causes of one peak or null (room dimensions and the measured
 * speaker's placement in metres, both optional; the placement is used only
 * with dimensions).
 *
 * Below the transition frequency: a room mode (graded from the mode match when
 * dimensions are given, not listed when no mode is near), and for a null
 * speaker-boundary interference ('likely' when the placement predicts a
 * boundary null there, else at most 'possible'), for a peak boundary
 * reinforcement (at most 'possible'). Above it: the speaker's own response or
 * a reflection, neither asserted.
 */
export function assessCauses(
  feature: FeatureForCauses,
  dimensionsM?: RoomDimensions,
  placement?: SpeakerPlacement
): CauseAssessment {
  const transition = transitionFrequency(dimensionsM);
  const below = feature.frequency_hz < transition.hz;
  const f = feature.frequency_hz;

  const listed: Array<CandidateCause | undefined> = below
    ? [
        roomModeCandidate(f, dimensionsM),
        feature.kind === 'null' ? sbirCandidate(f, dimensionsM, placement) : boundaryGainCandidate()
      ]
    : feature.kind === 'null'
      ? [reflectionCandidate(), speakerResponseCandidate(feature.kind, transition.hz)]
      : [speakerResponseCandidate(feature.kind, transition.hz), reflectionCandidate()];

  const candidates = listed
    .filter((c): c is CandidateCause => c !== undefined)
    // Best supported first; the listed order otherwise
    .sort((a, b) => (a.grade === b.grade ? 0 : a.grade === 'likely' ? -1 : 1));

  // Not when the given positions predict a boundary null and the mode is only possible
  const sbirPredicted = candidates.some(c => c.cause === 'sbir' && c.grade === 'likely');
  const speakerMoveMayNotMoveIt = candidates.some(c =>
    c.cause === 'room_mode' && c.mode !== undefined && (c.grade === 'likely' || !sbirPredicted)
  );

  return {
    transition_frequency_hz: transition.hz,
    transition_basis: transition.basis,
    region: below ? 'below_transition' : 'above_transition',
    candidates,
    speaker_move_may_not_move_it: speakerMoveMayNotMoveIt,
    explanation: explain(feature, candidates, transition.hz, speakerMoveMayNotMoveIt)
  };
}

function explain(
  feature: FeatureForCauses,
  candidates: CandidateCause[],
  transitionHz: number,
  speakerMoveMayNotMoveIt: boolean
): string {
  const what = `the ${feature.kind} at ${hz(feature.frequency_hz)}`;
  if (candidates.length === 0) {
    return `No candidate cause fits the evidence given for ${what}: no computed room mode is near it and its ` +
      'quarter wavelength is longer than a typical speaker-to-boundary distance. Its cause is not determined.';
  }

  const likely = candidates.filter(c => c.grade === 'likely');
  const possible = candidates.filter(c => c.grade === 'possible');
  let text = `The cause of ${what} is not determined from this measurement alone. `;
  if (likely.length > 0) {
    text += `It is likely ${likely.map(label).join(' or ')}` +
      (possible.length > 0 ? `; also possible: ${possible.map(label).join('; ')}. ` : '. ');
  } else {
    text += `Possible causes: ${possible.map(label).join('; ')}. `;
  }
  if (feature.frequency_hz >= transitionHz) {
    text += `It lies above the transition frequency (${hz(transitionHz)}), where room modes and speaker placement relative to walls are not the usual causes. `;
  }
  if (speakerMoveMayNotMoveIt) {
    text += 'It falls on a computed room mode, so repositioning the speaker may not move it. ';
  }
  return text.trim();
}

/**
 * One or more sentences on speaker-boundary interference across the nulls'
 * cause assessments: how many it is likely for (predicted by the given
 * positions) and possible for. Empty when no null lists it.
 */
export function sbirSummary(causes: Array<CauseAssessment | undefined>): string {
  const sbir = causes
    .map(c => c?.candidates.find(candidate => candidate.cause === 'sbir'))
    .filter((c): c is CandidateCause => c !== undefined);
  const likely = sbir.filter(c => c.grade === 'likely').length;
  const notPredicted = sbir.filter(c => c.grade === 'possible' && c.predicted_boundary_nulls !== undefined).length;
  const unplaced = sbir.filter(c => c.grade === 'possible' && c.predicted_boundary_nulls === undefined).length;

  const sentences: string[] = [];
  if (likely > 0) {
    sentences.push(`Speaker-boundary interference is likely for ${likely} null(s): the given positions predict a boundary null there.`);
  }
  if (notPredicted > 0) {
    sentences.push(`Speaker-boundary interference is a possible cause of ${notPredicted} null(s), though the given positions predict no room-boundary null there.`);
  }
  if (unplaced > 0) {
    sentences.push(`Speaker-boundary interference is a possible cause of ${unplaced} null(s); without speaker and listener positions it cannot be confirmed.`);
  }
  return sentences.join(' ');
}
