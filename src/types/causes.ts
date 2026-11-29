/**
 * Candidate causes of a peak or null, each graded from the evidence present
 * (docs/guardrails.md, "Never Claim Certainty About Causes").
 */

import type { ModeCorrelationStatus, ModeShapeAtPositions, ModeType, PlaceableSpeakerId, RoomSurface, SpeakerPlacement } from './index.js';

/**
 * What may produce a peak or null.
 *
 * - `room_mode`: a standing wave of the room (below the transition frequency);
 * - `sbir`: speaker-boundary interference, quarter-wave cancellation from a nearby boundary (nulls);
 * - `boundary_gain`: reinforcement from a nearby boundary (peaks);
 * - `speaker_response`: the speaker's own response (driver, crossover, cabinet);
 * - `reflection`: a reflection from a nearby surface combining with the direct sound (comb filtering).
 */
export type CauseKind = 'room_mode' | 'sbir' | 'boundary_gain' | 'speaker_response' | 'reflection';

/**
 * How strongly the evidence given supports a cause. Derived from the inputs
 * present, never fixed: `likely` only when a measured correlation supports it
 * (a room-mode match unlikely to be chance, or a boundary null the given
 * positions predict from a surface that can cut that deep, when the match is
 * unlikely to be chance or the impulse response shows that surface's
 * reflection); `possible` when it fits but the evidence that would confirm it
 * was not given.
 */
export type EvidenceGrade = 'likely' | 'possible';

/**
 * A boundary null the given speaker and listener positions predict at a
 * feature's frequency: a prediction from a rigid rectangular room, not a measurement.
 */
export interface PredictedBoundaryNull {
  surface: RoomSurface;
  speaker_id: PlaceableSpeakerId;
  /** First cancellation of the reflection off `surface`, c / (2Δ). */
  predicted_hz: number;
  /** From ±0.2 m on the path difference; `high_hz` null when there is no upper bound. */
  predicted_range_hz: { low_hz: number; high_hz: number | null };
  /** Reflected path minus direct path. */
  path_difference_m: number;
  /** Deepest null this reflection can cut, -20·log10(1 − direct / reflected path), dB. */
  deepest_null_db: number;
  /**
   * Whether the null is no deeper than `deepest_null_db` plus the 3 dB margin;
   * null when the null's depth was not given.
   */
  explains_depth: boolean | null;
  /**
   * Whether the same measurement's impulse response shows a reflection at this
   * surface's predicted delay; null when the measurement has no impulse response.
   */
  confirmed_by_impulse_response: boolean | null;
}

/**
 * The measured speaker's placement as cause attribution uses it: the positions
 * and, when the measurement has an impulse response, the surfaces whose
 * predicted reflection delay matches a reflection detected in it (empty when
 * none does, absent when there is no impulse response).
 */
export interface CausePlacement extends SpeakerPlacement {
  impulse_reflection_surfaces?: RoomSurface[];
}

/** The computed room mode a feature falls on. */
export interface CauseMode {
  frequency_hz: number;
  mode_type: ModeType;
  dimension: string;
  order: number;
  match_error_percent: number;
  /** `matched`: unlikely to be chance; `not_informative`: modes are so dense a chance match is likely. */
  correlation: Exclude<ModeCorrelationStatus, 'no_mode_nearby'>;
  /** The mode's shape at the given speaker and listener positions; absent without positions. */
  mode_shape?: ModeShapeAtPositions;
}

export interface CandidateCause {
  cause: CauseKind;
  grade: EvidenceGrade;
  /** The evidence the grade rests on, and what is missing to confirm it. */
  evidence: string;
  /**
   * `sbir`: distance from the speaker of a boundary that would produce a null
   * at this frequency (a quarter wavelength). Information, not an instruction.
   */
  quarter_wave_distance?: { metres: number; feet: number };
  /**
   * `sbir`, present only when speaker and listener positions were used: the
   * surfaces whose predicted boundary null covers this frequency (empty when
   * none does).
   */
  predicted_boundary_nulls?: PredictedBoundaryNull[];
  /**
   * `sbir`, present only when positions were used: the share (0–1) of the
   * ±½-octave band around the null that the six surfaces' predicted ranges
   * cover, the chance that a null at a random frequency matches one.
   */
  chance_match_probability?: number;
  /** `room_mode`: the computed mode, when room dimensions were given. */
  mode?: CauseMode;
}

export interface CauseAssessment {
  /** Transition frequency used, Hz: the Schroeder frequency with room dimensions, else the default. */
  transition_frequency_hz: number;
  transition_basis: 'schroeder' | 'default';
  /** Where the feature lies relative to the transition frequency. */
  region: 'below_transition' | 'above_transition';
  /** Candidate causes, best supported first. Never one asserted cause. */
  candidates: CandidateCause[];
  /**
   * True only when the feature's room-mode match is itself reported (`matched`)
   * and is not outranked by a likely boundary null, and, for a null, the
   * listener (not only the speaker) sits near the mode's node: repositioning
   * the speaker may not move it.
   */
  speaker_move_may_not_move_it: boolean;
  /** The candidates in a sentence, worded to their grades. */
  explanation: string;
}
