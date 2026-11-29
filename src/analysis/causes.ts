/**
 * Cause attribution
 *
 * The one implementation of "what may have produced this peak or null". Each
 * feature gets a list of candidate causes, each graded from the evidence
 * actually given (room dimensions, the feature's frequency relative to the
 * transition frequency, the speaker and listener positions). No cause is ever
 * asserted: speaker-boundary interference is 'likely' only when the given
 * positions predict a boundary null at the feature's frequency from a surface
 * that can cut that deep, and the match is unlikely to be chance or the impulse
 * response shows that surface's reflection; at most 'possible' otherwise
 * (docs/analysis-rules.md, "Cause attribution").
 */

import type { ImpulseResponseData, RoomDimensions, RoomSurface, SpeakerPlacement } from '../types/index.js';
import type {
  CandidateCause,
  CauseAssessment,
  CauseMode,
  CausePlacement,
  EvidenceGrade,
  PredictedBoundaryNull
} from '../types/causes.js';
import {
  BOUNDARY_NULL_GRADING,
  CAUSE_ATTRIBUTION,
  DEFAULT_TRANSITION_FREQUENCY_HZ,
  GEOMETRY_DELAY_TOLERANCE_MS,
  METRES_PER_FOOT,
  SPEED_OF_SOUND_M_S
} from './rules.js';
import { assessModeMatch, calculateSchroederFrequency } from './room-modes.js';
import {
  deepestBoundaryNullDb,
  firstOrderReflections,
  predictedBoundaryNull,
  surfaceName,
  type PredictedNull
} from './room-geometry.js';
import { detectReflections } from './reflections.js';

/** The part of a peak or null cause attribution reads. */
export interface FeatureForCauses {
  kind: 'peak' | 'null';
  frequency_hz: number;
  /** A null's depth below its baseline, dB (positive); checked against what a boundary can cut. */
  depth_db?: number;
  /**
   * True when the null reaches the noise (src/analysis/signal-to-noise.ts): it
   * is at least `depth_db` deep, so its depth can rule a surface out but never
   * supports a grade.
   */
  depth_is_lower_bound?: boolean;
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

/** Half-width of the band a boundary-null match's chance is taken over: ±½ octave, as for a mode match. */
const CHANCE_BAND_HALF_WIDTH = Math.SQRT2;

function inRange(frequencyHz: number, range: PredictedNull['range_hz']): boolean {
  return frequencyHz >= range.low_hz && (range.high_hz === null || frequencyHz <= range.high_hz);
}

/**
 * The chance that a null at a random frequency matches a boundary prediction:
 * the share of the ±½-octave band around `frequencyHz` covered by the union of
 * every surface's predicted range.
 */
export function boundaryMatchChance(frequencyHz: number, predictions: PredictedNull[]): number {
  const low = frequencyHz / CHANCE_BAND_HALF_WIDTH;
  const high = frequencyHz * CHANCE_BAND_HALF_WIDTH;
  const intervals = predictions
    .map(p => [Math.max(p.range_hz.low_hz, low), Math.min(p.range_hz.high_hz ?? Infinity, high)] as [number, number])
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0]);

  let covered = 0;
  let runEnd = low;
  for (const [start, end] of intervals) {
    const from = Math.max(start, runEnd);
    if (end > from) covered += end - from;
    runEnd = Math.max(runEnd, end);
  }
  return covered / (high - low);
}

/**
 * Whether a null `depthDb` deep can come from a reflection that cuts at most
 * `deepestDb`: no deeper than that plus `BOUNDARY_NULL_GRADING.depth_margin_db`.
 * Null when the depth is not known. The one place a null's depth enters the
 * boundary-null grade.
 *
 * A noise-limited depth (`depthIsLowerBound`) is only a lower bound: deeper
 * than the surface can cut still rules it out (false), but otherwise the true
 * depth is unknown (null), so it never raises a grade.
 */
export function boundaryExplainsDepth(
  depthDb: number | undefined,
  deepestDb: number,
  depthIsLowerBound = false
): boolean | null {
  if (depthDb === undefined || !isFinite(depthDb)) return null;
  const explains = depthDb <= deepestDb + BOUNDARY_NULL_GRADING.depth_margin_db;
  return depthIsLowerBound && explains ? null : explains;
}

/**
 * The surfaces whose predicted first-order reflection delay matches a
 * reflection detected in `impulseResponse` (default detection: 50 ms window,
 * -15 dB threshold), within `GEOMETRY_DELAY_TOLERANCE_MS`. Each detected
 * reflection confirms every surface it matches, as `rew_analyze_impulse` lists them.
 */
export function impulseReflectionSurfaces(
  impulseResponse: ImpulseResponseData,
  placement: CausePlacement,
  dimensionsM: RoomDimensions
): RoomSurface[] {
  const predictions = firstOrderReflections(placement.source, placement.listener, dimensionsM);
  const delays = detectReflections(impulseResponse).map(r => r.delay_ms);
  return predictions
    .filter(p => delays.some(d => Math.abs(d - p.delay_ms) <= GEOMETRY_DELAY_TOLERANCE_MS))
    .map(p => p.surface);
}

/**
 * The measured speaker's placement for cause attribution, with the surfaces
 * the measurement's impulse response shows reflections from when it has one.
 * Undefined without a placement or room dimensions.
 */
export function causePlacement(
  placement: SpeakerPlacement | undefined,
  dimensionsM: RoomDimensions | undefined,
  impulseResponse: ImpulseResponseData | undefined
): CausePlacement | undefined {
  if (!placement || !dimensionsM) return placement;
  return impulseResponse
    ? { ...placement, impulse_reflection_surfaces: impulseReflectionSurfaces(impulseResponse, placement, dimensionsM) }
    : placement;
}

/**
 * The boundary nulls `placement` predicts at `frequencyHz`: every surface whose
 * predicted first cancellation's range covers it, with the deepest null that
 * surface can cut and whether the impulse response shows its reflection, plus
 * the chance of such a match. Higher-order cancellations, at odd multiples,
 * are not matched, so as not to widen the chance of a match.
 */
function matchingBoundaryNulls(
  frequencyHz: number,
  depthDb: number | undefined,
  placement: CausePlacement,
  dimensionsM: RoomDimensions,
  depthIsLowerBound = false
): { matches: PredictedBoundaryNull[]; chance: number } {
  const predicted = firstOrderReflections(placement.source, placement.listener, dimensionsM)
    .map(reflection => ({ reflection, predicted: predictedBoundaryNull(reflection) }));
  const confirmed = placement.impulse_reflection_surfaces;
  const matches = predicted
    .filter(({ predicted: p }) => inRange(frequencyHz, p.range_hz))
    .map(({ reflection, predicted: p }) => {
      const deepest = deepestBoundaryNullDb(reflection);
      return {
        surface: reflection.surface,
        speaker_id: placement.speaker_id,
        predicted_hz: p.frequency_hz,
        predicted_range_hz: p.range_hz,
        path_difference_m: reflection.path_difference_m,
        deepest_null_db: deepest,
        explains_depth: boundaryExplainsDepth(depthDb, deepest, depthIsLowerBound),
        confirmed_by_impulse_response: confirmed === undefined ? null : confirmed.includes(reflection.surface)
      };
    });
  return { matches, chance: boundaryMatchChance(frequencyHz, predicted.map(p => p.predicted)) };
}

/**
 * Whether a predicted boundary null supports a `likely` grade: the surface can
 * cut the null's depth, and the match is unlikely to be chance or the impulse
 * response shows the surface's reflection.
 */
function supportsLikely(p: PredictedBoundaryNull, chance: number): boolean {
  return p.explains_depth === true &&
    (chance <= BOUNDARY_NULL_GRADING.max_chance_for_likely || p.confirmed_by_impulse_response === true);
}

function percent(share: number): string {
  return `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%`;
}

/** "the front wall (predicted 100 Hz, range 90-113 Hz, path difference 1.71 m, can cut up to 8.8 dB)" */
function describePrediction(p: PredictedBoundaryNull): string {
  const { low_hz, high_hz } = p.predicted_range_hz;
  const range = high_hz === null ? `${low_hz.toFixed(0)} Hz and up` : `${low_hz.toFixed(0)}-${hz(high_hz)}`;
  return `the ${surfaceName(p.surface)} (predicted ${hz(p.predicted_hz)}, range ${range}, ` +
    `path difference ${p.path_difference_m.toFixed(2)} m, its reflection can cut at most ${p.deepest_null_db.toFixed(1)} dB)`;
}

/** What the depth, the chance and the impulse response say about one matching surface. */
function describeSupport(p: PredictedBoundaryNull, depthDb: number | undefined, depthIsLowerBound = false): string {
  const name = `the ${surfaceName(p.surface)}`;
  const parts: string[] = [];
  if (p.explains_depth === false) {
    parts.push(`this null is ${depthIsLowerBound ? 'at least ' : ''}${depthDb!.toFixed(1)} dB deep, more than ` +
      `${p.deepest_null_db.toFixed(1)} dB plus ${BOUNDARY_NULL_GRADING.depth_margin_db} dB, so ${name} alone cannot explain its depth`);
  } else if (p.explains_depth === null && depthIsLowerBound) {
    parts.push(`the null reaches the measurement's noise, so its true depth is unknown and whether ${name} can cut it ` +
      'is not checked; its depth supports no grade');
  } else if (p.explains_depth === null) {
    parts.push(`the null's depth was not given, so whether ${name} can cut it is not checked`);
  }
  if (p.confirmed_by_impulse_response === true) {
    parts.push(`the impulse response shows a reflection at ${name}'s predicted delay`);
  } else if (p.confirmed_by_impulse_response === false) {
    parts.push(`the impulse response shows no reflection at ${name}'s predicted delay`);
  }
  return parts.join('; ');
}

/**
 * Room-mode candidate: graded from the mode match when dimensions are given.
 * With a placement, only modes the positions make a plausible cause are
 * compared (`assessModeMatch`): none is offered when the nearest mode is one a
 * position sits on the node of (peak) or one both positions couple to (null).
 */
function roomModeCandidate(
  kind: FeatureForCauses['kind'],
  frequencyHz: number,
  dimensionsM?: RoomDimensions,
  placement?: CausePlacement
): CandidateCause | undefined {
  if (!dimensionsM) {
    return {
      cause: 'room_mode',
      grade: 'possible',
      evidence:
        'Below the transition frequency room modes are a common cause; room dimensions were not given, ' +
        'so no computed mode could be checked.'
    };
  }

  const positions = placement && { source: placement.source, listener: placement.listener };
  const { assessment, correlation, nearestMode: mode } = assessModeMatch(frequencyHz, dimensionsM, { kind, positions });
  if (assessment.status === 'no_mode_nearby' || !mode) return undefined;

  const causeMode: CauseMode = {
    frequency_hz: mode.frequency_hz,
    mode_type: mode.mode_type,
    dimension: mode.dimension,
    order: mode.order,
    match_error_percent: assessment.match_error_percent ?? 0,
    correlation: assessment.status,
    ...(assessment.nearest_mode_shape && { mode_shape: assessment.nearest_mode_shape })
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
 * from the boundary nulls the positions predict: 'likely' only when a matching
 * surface can cut the null's depth and the match is unlikely to be chance or
 * the impulse response shows that surface's reflection, else 'possible'.
 * Without one, 'possible', and not listed when the quarter wavelength is
 * longer than a plausible boundary distance.
 */
function sbirCandidate(
  frequencyHz: number,
  depthDb: number | undefined,
  dimensionsM?: RoomDimensions,
  placement?: CausePlacement,
  depthIsLowerBound = false
): CandidateCause | undefined {
  const metres = SPEED_OF_SOUND_M_S / (4 * frequencyHz);
  const feet = metres / METRES_PER_FOOT;
  const quarterWave = `A boundary about ${feet.toFixed(1)} ft (${metres.toFixed(2)} m) from the speaker would produce a null at ` +
    `${hz(frequencyHz)} (quarter-wave cancellation)`;

  if (placement && dimensionsM) {
    const { matches, chance } = matchingBoundaryNulls(frequencyHz, depthDb, placement, dimensionsM, depthIsLowerBound);
    const chanceText = `the predicted ranges of the six surfaces cover ${percent(chance)} of the ±½-octave band around ` +
      `${hz(frequencyHz)}, so a null at a random frequency would match one ${percent(chance)} of the time`;
    if (matches.length > 0) {
      const likely = matches.some(p => supportsLikely(p, chance));
      const support = matches
        .map(p => describeSupport(p, depthDb, depthIsLowerBound))
        .filter(text => text.length > 0);
      if (placement.impulse_reflection_surfaces === undefined) {
        support.push('the measurement has no impulse response that could show the reflection');
      }
      return {
        cause: 'sbir',
        grade: likely ? 'likely' : boundaryCauseGrade(),
        evidence:
          `The given positions of speaker ${placement.speaker_id} and the listener predict a boundary null here from ` +
          `${matches.map(describePrediction).join(' and from ')}; this null is at ${hz(frequencyHz)}` +
          (depthDb !== undefined ? `, ${depthIsLowerBound ? 'at least ' : ''}${depthDb.toFixed(1)} dB deep` : '') +
          `. Chance: ${chanceText}` +
          (support.length > 0 ? `; ${support.join('; ')}` : '') + '. ' +
          (likely
            ? 'A prediction from a rigid rectangular room: confirm by changing that distance and re-measuring.'
            : matches.some(p => p.confirmed_by_impulse_response === true && p.explains_depth === false)
              ? 'The null is deeper than that reflection can cut, so another cause adds to it: confirm by changing that distance and re-measuring.'
              : 'A position match alone does not make it likely: confirm by changing that distance and re-measuring.'),
        quarter_wave_distance: { metres, feet },
        predicted_boundary_nulls: matches,
        chance_match_probability: chance
      };
    }
    if (metres > CAUSE_ATTRIBUTION.sbir_max_quarter_wave_m) return undefined;
    return {
      cause: 'sbir',
      grade: boundaryCauseGrade(),
      evidence:
        `${quarterWave}, but the given positions of speaker ${placement.speaker_id} and the listener put no room boundary's ` +
        `first cancellation near ${hz(frequencyHz)}. A nearer surface (desk, stand, console), a higher-order cancellation ` +
        `from a wall (odd multiples of its first, which are not checked) or another cause may produce it. Chance: ${chanceText}.`,
      quarter_wave_distance: { metres, feet },
      predicted_boundary_nulls: [],
      chance_match_probability: chance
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

/** Whether the given speaker, and not the listener, sits near the mode's node. */
export function speakerOnlyNode(mode: CauseMode): boolean {
  const nodeAt = mode.mode_shape?.node_at ?? [];
  return nodeAt.includes('speaker') && !nodeAt.includes('listener');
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
 * speaker-boundary interference (see `sbirCandidate`), for a peak boundary
 * reinforcement (at most 'possible'). Above it: the speaker's own response or
 * a reflection, neither asserted; with a placement, a null up to
 * `BOUNDARY_NULL_GRADING.max_frequency_hz` also lists speaker-boundary
 * interference.
 */
export function assessCauses(
  feature: FeatureForCauses,
  dimensionsM?: RoomDimensions,
  placement?: CausePlacement
): CauseAssessment {
  const transition = transitionFrequency(dimensionsM);
  const below = feature.frequency_hz < transition.hz;
  const f = feature.frequency_hz;
  const placed = placement !== undefined && dimensionsM !== undefined;

  const listed: Array<CandidateCause | undefined> = below
    ? [
        roomModeCandidate(feature.kind, f, dimensionsM, placed ? placement : undefined),
        feature.kind === 'null' ? sbirCandidate(f, feature.depth_db, dimensionsM, placement, feature.depth_is_lower_bound === true) : boundaryGainCandidate()
      ]
    : feature.kind === 'null'
      ? [
          reflectionCandidate(),
          speakerResponseCandidate(feature.kind, transition.hz),
          placed && f <= BOUNDARY_NULL_GRADING.max_frequency_hz
            ? sbirCandidate(f, feature.depth_db, dimensionsM, placement, feature.depth_is_lower_bound === true)
            : undefined
        ]
      : [speakerResponseCandidate(feature.kind, transition.hz), reflectionCandidate()];

  const candidates = listed
    .filter((c): c is CandidateCause => c !== undefined)
    // Best supported first; the listed order otherwise
    .sort((a, b) => (a.grade === b.grade ? 0 : a.grade === 'likely' ? -1 : 1));

  // Only from a reported mode match; not when the given positions predict a boundary null
  // and the mode is only possible, nor for a null only the speaker sits near the node of
  const sbirPredicted = candidates.some(c => c.cause === 'sbir' && c.grade === 'likely');
  const speakerMoveMayNotMoveIt = candidates.some(c =>
    c.cause === 'room_mode' && c.mode?.correlation === 'matched' && (c.grade === 'likely' || !sbirPredicted) &&
    !(feature.kind === 'null' && speakerOnlyNode(c.mode))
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
    text += candidates.some(c => c.cause === 'sbir')
      ? `It lies above the transition frequency (${hz(transitionHz)}), where room modes are not the usual cause; a boundary near the speaker still can be. `
      : `It lies above the transition frequency (${hz(transitionHz)}), where room modes and speaker placement relative to walls are not the usual causes. `;
  }
  const reportedMode = candidates.find(c => c.cause === 'room_mode' && c.mode?.correlation === 'matched')?.mode;
  const nodeAt = reportedMode?.mode_shape?.node_at ?? [];
  if (feature.kind === 'null' && reportedMode && nodeAt.length > 0) {
    text += `The given positions put ${nodeAt.map(p => `the ${p}`).join(' and ')} near the node of the ` +
      `${describeMode(reportedMode)} (mode shapes assume a rigid rectangular room). `;
  }
  if (speakerMoveMayNotMoveIt) {
    text += 'It falls on a computed room mode, so repositioning the speaker may not move it. ';
  } else if (feature.kind === 'null' && reportedMode && speakerOnlyNode(reportedMode)) {
    text += 'Moving the speaker off that node may fill it. ';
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
  const predictedPossible = sbir.filter(c => c.grade === 'possible' && (c.predicted_boundary_nulls?.length ?? 0) > 0).length;
  const notPredicted = sbir.filter(c => c.grade === 'possible' && c.predicted_boundary_nulls?.length === 0).length;
  const unplaced = sbir.filter(c => c.grade === 'possible' && c.predicted_boundary_nulls === undefined).length;

  const sentences: string[] = [];
  if (likely > 0) {
    sentences.push(
      `Speaker-boundary interference is likely for ${likely} null(s): the given positions predict a boundary null there ` +
      'from a surface that can cut that deep, and the match is unlikely to be chance or the impulse response shows its reflection.'
    );
  }
  if (predictedPossible > 0) {
    sentences.push(
      `Speaker-boundary interference is a possible cause of ${predictedPossible} null(s) the given positions predict from a boundary; ` +
      'a position match alone does not make it likely.'
    );
  }
  if (notPredicted > 0) {
    sentences.push(`Speaker-boundary interference is a possible cause of ${notPredicted} null(s), though the given positions predict no room-boundary null there.`);
  }
  if (unplaced > 0) {
    sentences.push(`Speaker-boundary interference is a possible cause of ${unplaced} null(s); without speaker and listener positions it cannot be confirmed.`);
  }
  return sentences.join(' ');
}
