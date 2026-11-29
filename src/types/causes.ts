/**
 * Candidate causes of a peak or null, each graded from the evidence present
 * (docs/guardrails.md, "Never Claim Certainty About Causes").
 */

import type { ModeCorrelationStatus, ModeType } from './index.js';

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
 * (a room-mode match unlikely to be chance); `possible` when it fits but the
 * evidence that would confirm it was not given.
 */
export type EvidenceGrade = 'likely' | 'possible';

/** The computed room mode a feature falls on. */
export interface CauseMode {
  frequency_hz: number;
  mode_type: ModeType;
  dimension: string;
  order: number;
  match_error_percent: number;
  /** `matched`: unlikely to be chance; `not_informative`: modes are so dense a chance match is likely. */
  correlation: Exclude<ModeCorrelationStatus, 'no_mode_nearby'>;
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
  /** True when the feature falls on a computed room mode: repositioning the speaker may not move it. */
  speaker_move_may_not_move_it: boolean;
  /** The candidates in a sentence, worded to their grades. */
  explanation: string;
}
