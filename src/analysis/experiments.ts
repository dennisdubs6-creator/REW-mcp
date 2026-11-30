/**
 * Discriminating experiments
 *
 * A null may be a boundary's reflection or a room mode, and one measurement
 * often cannot tell. Moving the speaker can: a boundary null's frequency
 * follows the path difference, a mode's stays. This module picks the smallest
 * speaker move whose predictions do not overlap, states each prediction before
 * the move, and reads the measurement taken after it.
 *
 * The prediction is relative. The measured null fixes the path difference (if
 * the boundary made it), so the tape-measure error of the positions mostly
 * cancels and only the change of path enters. What is left of it is carried as
 * a range over every combination of position and move errors.
 *
 * "Neither" is a result: in a small room several paths and modes add up, and a
 * null can do something no single cause predicts.
 */

import { detectIssues } from './peaks-nulls.js';
import { compareFeature, findFeature, isFeatureChange, readFeatureAt, readingOf } from './feature-matching.js';
import { distance, firstOrderReflections, predictedBoundaryNull, surfaceName } from './room-geometry.js';
import {
  BOUNDARY_NULL_GRADING,
  EXPERIMENT,
  FEATURE_MATCHING,
  GEOMETRY_PATH_UNCERTAINTY_M,
  LISTENER_MIN_SPEAKER_DISTANCE_M,
  SPEED_OF_SOUND_M_S
} from './rules.js';
import type { FrequencyResponseData, MeasurementRepeatability, Point3M, RoomDimensions, RoomSurface, SpeakerPlacement } from '../types/index.js';
import type { FeatureReading } from '../types/feature-matching.js';

/** A frequency range, Hz. */
export interface HzRange {
  low_hz: number;
  high_hz: number;
}

/** Where one cause puts the null after the move. */
export interface ExperimentPrediction {
  /** `boundary`: follows the path to `surface`; `stays`: does not move with the speaker, as a room mode's null. */
  hypothesis: 'boundary' | 'stays';
  surface?: RoomSurface;
  predicted_hz: number;
  /** Over the errors of the positions and the move; `stays`: the same-frequency tolerance. */
  predicted_range_hz: HzRange;
}

/** A speaker move, metres. */
export interface SpeakerMove {
  axis: 'x' | 'y';
  /** Signed: positive is away from the left wall (x) or the front wall (y). */
  distance_m: number;
  to: Point3M;
}

export interface ExperimentPlan {
  move: SpeakerMove;
  /** `stays` first, then each boundary the positions allow as a cause of the null. */
  predictions: ExperimentPrediction[];
  /** Boundaries whose prediction does not overlap `stays`: the move tells them apart from a mode. */
  distinguishes: RoomSurface[];
  /** Boundaries whose null would hardly move: the move says nothing about them. */
  does_not_distinguish: RoomSurface[];
}

export type ExperimentProposal =
  | { status: 'proposed'; plan: ExperimentPlan }
  | { status: 'not_proposed'; reason: string };

/** `frequencyHz` with the same-frequency tolerance either side: where a null that did not move is found. */
function staysRange(frequencyHz: number): HzRange {
  const factor = Math.pow(2, FEATURE_MATCHING.same_frequency_octaves);
  return { low_hz: frequencyHz / factor, high_hz: frequencyHz * factor };
}

function overlaps(a: HzRange, b: HzRange): boolean {
  return a.low_hz <= b.high_hz && b.low_hz <= a.high_hz;
}

function contains(range: HzRange, frequencyHz: number): boolean {
  return frequencyHz >= range.low_hz && frequencyHz <= range.high_hz;
}

function inside(point: Point3M, dimensions: RoomDimensions): boolean {
  const margin = EXPERIMENT.wall_clearance_m;
  return point.x >= margin && point.x <= dimensions.width - margin && point.y >= margin && point.y <= dimensions.length - margin;
}

function pathDifference(surface: RoomSurface, source: Point3M, listener: Point3M, dimensions: RoomDimensions): number {
  return firstOrderReflections(source, listener, dimensions).find(r => r.surface === surface)!.path_difference_m;
}

/** Boundaries that may have made a null at `frequencyHz`: those whose predicted first cancellation covers it. */
export function candidateBoundaries(frequencyHz: number, placement: SpeakerPlacement, dimensions: RoomDimensions): RoomSurface[] {
  return firstOrderReflections(placement.source, placement.listener, dimensions)
    .filter(r => {
      const { low_hz, high_hz } = predictedBoundaryNull(r).range_hz;
      return frequencyHz >= low_hz && (high_hz === null || frequencyHz <= high_hz);
    })
    .map(r => r.surface);
}

const ERROR_SIGNS = [-1, 1] as const;

/**
 * Where a boundary null measured at `frequencyHz` goes when the speaker moves:
 * the measured path difference plus the change the geometry gives, over every
 * combination of ± errors in both positions and in the move. Undefined when
 * the path difference could vanish.
 */
function predictBoundary(
  surface: RoomSurface,
  frequencyHz: number,
  placement: SpeakerPlacement,
  move: SpeakerMove,
  dimensions: RoomDimensions
): ExperimentPrediction | undefined {
  const measuredPath = SPEED_OF_SOUND_M_S / (2 * frequencyHz);
  const after = (source: Point3M, listener: Point3M, moved: number): number => {
    const to = { ...source, [move.axis]: source[move.axis] + moved };
    return measuredPath + pathDifference(surface, to, listener, dimensions) - pathDifference(surface, source, listener, dimensions);
  };
  const nominal = after(placement.source, placement.listener, move.distance_m);

  const e = GEOMETRY_PATH_UNCERTAINTY_M / 2;
  const paths: number[] = [nominal];
  for (const sx of ERROR_SIGNS) for (const sy of ERROR_SIGNS) for (const lx of ERROR_SIGNS) for (const ly of ERROR_SIGNS) for (const m of ERROR_SIGNS) {
    const source = { ...placement.source, x: placement.source.x + sx * e, y: placement.source.y + sy * e };
    const listener = { ...placement.listener, x: placement.listener.x + lx * e, y: placement.listener.y + ly * e };
    paths.push(after(source, listener, move.distance_m + m * EXPERIMENT.move_uncertainty_m));
  }
  const shortest = Math.min(...paths);
  if (shortest <= 0) return undefined;
  const hz = (path: number): number => SPEED_OF_SOUND_M_S / (2 * path);
  const reading = EXPERIMENT.frequency_reading_fraction;
  return {
    hypothesis: 'boundary',
    surface,
    predicted_hz: hz(nominal),
    predicted_range_hz: { low_hz: hz(Math.max(...paths)) * (1 - reading), high_hz: hz(shortest) * (1 + reading) }
  };
}

/** The predictions of one move for a null at `frequencyHz`, stated before it is made. */
export function predictMove(
  frequencyHz: number,
  placement: SpeakerPlacement,
  move: SpeakerMove,
  dimensions: RoomDimensions
): ExperimentPlan {
  const stays: ExperimentPrediction = { hypothesis: 'stays', predicted_hz: frequencyHz, predicted_range_hz: staysRange(frequencyHz) };
  const surfaces = candidateBoundaries(frequencyHz, placement, dimensions);
  const boundaries = surfaces
    .map(surface => predictBoundary(surface, frequencyHz, placement, move, dimensions))
    .filter((p): p is ExperimentPrediction => p !== undefined);
  const distinguishes = boundaries
    .filter(p => !overlaps(p.predicted_range_hz, stays.predicted_range_hz) && p.predicted_range_hz.high_hz <= BOUNDARY_NULL_GRADING.max_frequency_hz)
    .map(p => p.surface!);
  return {
    move,
    predictions: [stays, ...boundaries],
    distinguishes,
    does_not_distinguish: surfaces.filter(s => !distinguishes.includes(s))
  };
}

/** The move from one speaker position to another, when it is along one floor axis only. */
export function moveBetween(from: Point3M, to: Point3M): SpeakerMove | undefined {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const still = EXPERIMENT.move_uncertainty_m;
  if (Math.abs(dz) > still) return undefined;
  if (Math.abs(dx) > still && Math.abs(dy) <= still) return { axis: 'x', distance_m: dx, to };
  if (Math.abs(dy) > still && Math.abs(dx) <= still) return { axis: 'y', distance_m: dy, to };
  return undefined;
}

/** `range` widened by the same-frequency tolerance: a null this close to a prediction may still be it. */
function widened(range: HzRange): HzRange {
  return { low_hz: staysRange(range.low_hz).low_hz, high_hz: staysRange(range.high_hz).high_hz };
}

/** The boundaries whose prediction stands clear of `stays` and of every other boundary's: the move can single them out. */
function identifiable(plan: ExperimentPlan): RoomSurface[] {
  const boundaries = plan.predictions.filter(p => p.surface !== undefined);
  return plan.distinguishes.filter(surface => {
    const own = boundaries.find(p => p.surface === surface)!.predicted_range_hz;
    return boundaries.every(p => p.surface === surface || !overlaps(own, widened(p.predicted_range_hz)));
  });
}

/**
 * The smallest speaker move, up to `maxMoveM`, that can single out the most
 * boundaries (then tells the most apart from a null that stays), or why there is none.
 */
export function proposeExperiment(
  frequencyHz: number,
  placement: SpeakerPlacement,
  dimensions: RoomDimensions,
  maxMoveM: number
): ExperimentProposal {
  const candidates = candidateBoundaries(frequencyHz, placement, dimensions);
  if (candidates.length === 0) {
    return {
      status: 'not_proposed',
      reason: `The given positions put no boundary's first cancellation near ${frequencyHz.toFixed(0)} Hz, so there is no boundary prediction to test by moving the speaker.`
    };
  }
  let best: { plan: ExperimentPlan; single: number } | undefined;
  for (let step = 1; step * EXPERIMENT.move_step_m <= maxMoveM + 1e-9; step++) {
    for (const axis of ['y', 'x'] as const) {
      for (const sign of [1, -1]) {
        const distance_m = sign * step * EXPERIMENT.move_step_m;
        const to = { ...placement.source, [axis]: placement.source[axis] + distance_m };
        if (!inside(to, dimensions) || distance(to, placement.listener) < LISTENER_MIN_SPEAKER_DISTANCE_M) continue;
        const plan = predictMove(frequencyHz, placement, { axis, distance_m, to }, dimensions);
        if (plan.distinguishes.length === 0) continue;
        const single = identifiable(plan).length;
        // Moves are tried shortest first, so an equal one found later never wins
        if (!best || single > best.single || (single === best.single && plan.distinguishes.length > best.plan.distinguishes.length)) {
          best = { plan, single };
        }
      }
    }
  }
  if (!best) {
    return {
      status: 'not_proposed',
      reason:
        `No speaker move up to ${maxMoveM.toFixed(2)} m separates a boundary null (${candidates.map(surfaceName).join(', ')}) at ` +
        `${frequencyHz.toFixed(0)} Hz from one that stays, once the errors of the positions and the move are allowed for.`
    };
  }
  return { status: 'proposed', plan: best.plan };
}

/**
 * What the measurement after the move shows:
 * - `moved_as_predicted`: the null left its frequency and a new one is in the predicted range of a boundary;
 * - `stayed`: it is still there, and no new null is in any predicted range;
 * - `neither`: it left, and no new null is where a boundary predicts;
 * - `both`: it is still there and a new null is in a predicted range;
 * - `not_measurable`: it could not be read.
 */
export type ExperimentOutcome = 'moved_as_predicted' | 'stayed' | 'neither' | 'both' | 'not_measurable';

export interface ExperimentResult {
  outcome: ExperimentOutcome;
  /** The null before the move. */
  before?: FeatureReading;
  /** The level at its frequency after the move: the null still there, or what is there now. */
  at_same_frequency?: FeatureReading;
  /** New nulls (none there before) inside the predicted ranges. */
  in_predicted_range: Array<{ surface: RoomSurface; null: FeatureReading }>;
  /** Boundaries the outcome supports as the cause: the one whose prediction came true. */
  supported: RoomSurface[];
  /** Boundaries the outcome speaks against: predicted to move the null, which stayed. */
  contradicted: RoomSurface[];
  /** Boundaries this move could not test. */
  not_tested: RoomSurface[];
  reason: string;
}

/**
 * Read the response after the move against the predictions. Only boundaries
 * the move distinguishes are judged; a boundary is supported only by a null
 * that left its old frequency and is new inside that boundary's range alone.
 */
export function evaluateExperiment(
  plan: ExperimentPlan,
  frequencyHz: number,
  beforeFr: FrequencyResponseData,
  afterFr: FrequencyResponseData,
  repeatability: MeasurementRepeatability[] = []
): ExperimentResult {
  const none = { in_predicted_range: [], supported: [], contradicted: [], not_tested: plan.does_not_distinguish };
  const beforeIssues = detectIssues(beforeFr).list.issues;
  const found = findFeature(beforeIssues, 'null', frequencyHz);
  if (!found) {
    return { ...none, outcome: 'not_measurable', not_tested: [...plan.distinguishes, ...plan.does_not_distinguish], reason: `No null was detected at ${frequencyHz.toFixed(0)} Hz before the move.` };
  }
  const before = readingOf(found);
  const afterIssues = detectIssues(afterFr).list.issues;
  const nullsAfter = afterIssues.filter(i => i.kind === 'null');

  const same = findFeature(afterIssues, 'null', before.frequency_hz);
  const atSame = same ? readingOf(same) : readFeatureAt(afterFr, 'null', before.frequency_hz, before.q_factor);
  if (!atSame) {
    return { ...none, outcome: 'not_measurable', before, not_tested: [...plan.distinguishes, ...plan.does_not_distinguish], reason: 'The measurement after the move has no data around the null.' };
  }
  const isNew = (hz: number): boolean => findFeature(beforeIssues, 'null', hz) === null;
  const hits = plan.predictions
    .filter(p => p.surface && plan.distinguishes.includes(p.surface))
    .flatMap(p => nullsAfter
      .filter(n => contains(p.predicted_range_hz, n.frequency_hz) && isNew(n.frequency_hz) &&
        n.magnitude_db >= EXPERIMENT.min_depth_fraction * before.magnitude_db)
      .map(n => ({ surface: p.surface!, null: readingOf(n) })));

  const change = compareFeature(before, beforeIssues, afterFr, afterIssues, repeatability);
  // Still there: a null of its own at the old frequency. The flank of one that moved nearby also reads low there, and is not.
  const remains = same !== null && !hits.some(h => h.null.frequency_hz === same.frequency_hz) &&
    same.magnitude_db >= EXPERIMENT.min_depth_fraction * before.magnitude_db;
  const common = { before, at_same_frequency: atSame, in_predicted_range: hits, not_tested: plan.does_not_distinguish };
  const listed = (surfaces: RoomSurface[]): string => surfaces.map(surfaceName).join(', ');
  // Every boundary that may have put a null there, tested or not: more than one is not decided
  const hitSurfaces = [...new Set(hits.flatMap(h =>
    plan.predictions
      .filter(p => p.surface !== undefined && contains(widened(p.predicted_range_hz), h.null.frequency_hz))
      .map(p => p.surface!)))];

  if (remains && hits.length === 0) {
    return {
      ...common,
      outcome: 'stayed',
      supported: [],
      contradicted: plan.distinguishes,
      reason: `The null is still at ${atSame.frequency_hz.toFixed(0)} Hz (${atSame.magnitude_db.toFixed(1)} dB deep, ${before.magnitude_db.toFixed(1)} dB before), ` +
        `and no new null is where the ${listed(plan.distinguishes)} would put it.`
    };
  }
  if (remains) {
    return {
      ...common,
      outcome: 'both',
      supported: [],
      contradicted: [],
      reason: `The null is still there and a new one is where the ${listed(hitSurfaces)} predicts, so the move does not decide: more than one cause may act here.`
    };
  }
  if (hits.length === 0) {
    const moved = isFeatureChange(change) && change.outcome === 'moved' ? ` A null of similar depth is now at ${change.after.frequency_hz.toFixed(0)} Hz.` : '';
    return {
      ...common,
      outcome: 'neither',
      supported: [],
      contradicted: [],
      reason: `The null left ${before.frequency_hz.toFixed(0)} Hz, but no new one is where the ${listed(plan.distinguishes)} predicts.${moved} ` +
        'Neither prediction came true: several paths or modes may combine here.'
    };
  }
  return {
    ...common,
    outcome: 'moved_as_predicted',
    // Two boundaries predicting the same place are not told apart by it
    supported: hitSurfaces.length === 1 ? hitSurfaces : [],
    contradicted: [],
    reason: `The null left ${before.frequency_hz.toFixed(0)} Hz and a new one is at ${hits[0].null.frequency_hz.toFixed(0)} Hz, where the ${listed(hitSurfaces)} predicted it.` +
      (hitSurfaces.length > 1 ? ' More than one boundary predicts it there, so which one is not decided.' : '')
  };
}
