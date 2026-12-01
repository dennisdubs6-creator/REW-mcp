/**
 * Shared analysis rules
 *
 * The one owner of the numbers every analysis tool must agree on: peak/null
 * detection thresholds, severity bands, analysed frequency ranges, the
 * left/right balance bands and the speed of sound. Tools read from here and
 * never re-derive a severity or threshold of their own.
 *
 * docs/analysis-rules.md ("Shared rules") states these values.
 */

import type { Severity } from '../types/index.js';

// ============================================================================
// Physical constants
// ============================================================================

/** Speed of sound in air at about 20 °C, in metres per second. */
export const SPEED_OF_SOUND_M_S = 343;

/** Metres in one foot. */
export const METRES_PER_FOOT = 0.3048;

/** The same speed of sound in feet per second (343 m/s ≈ 1125.3 ft/s). */
export const SPEED_OF_SOUND_FT_S = SPEED_OF_SOUND_M_S / METRES_PER_FOOT;

/**
 * Plausible room size, metres (inclusive), for the shared `room_dimensions`
 * input. Outside it the input is rejected: a 4 x 3 x 2.5 room typed in metres
 * but labelled feet (1.2 x 0.9 x 0.8 m) fails the minimums.
 */
export const ROOM_DIMENSION_LIMITS_M = {
  length: [1.5, 50],
  width: [1.5, 50],
  height: [1.8, 15]
} as const;

// ============================================================================
// Peak/null detection
// ============================================================================

/**
 * Detection thresholds against the local baseline. A peak must rise at least
 * `peak_db` above it, a null fall at least `null_db` (negative) below it.
 * Equal to the floor of the 'minor' severity band, so every detected feature
 * has a severity of at least 'minor'.
 */
export const DETECTION_THRESHOLDS = {
  peak_db: 3,
  null_db: -3
} as const;

/**
 * How the local baseline and the extrema are found (docs/analysis-rules.md,
 * "Peak and null detection"). All widths are in octaves.
 *
 * - Candidates are the local extrema of the response after `light_smoothing_octaves`
 *   of smoothing; the reported level is read from the unsmoothed data.
 * - The baseline at a candidate is a straight line (in log frequency) through
 *   the median levels of two flanks, each `flank_width_octaves` wide, that
 *   start `exclusion` octaves either side of the candidate. The exclusion is
 *   `exclusion_feature_widths` times the feature's half-depth half-width, at
 *   least `min_exclusion_octaves` and at most `max_exclusion_octaves`, found in
 *   `baseline_iterations` passes, so the feature itself never sets its own baseline.
 * - The line's slope is limited to `max_baseline_slope_db_per_octave`, a
 *   steep tilt rather than a roll-off. Past that (a speaker's roll-off knee),
 *   the line runs through the flank whose level is nearer the candidate's, so
 *   a peak just above a roll-off is not measured from the bottom of the slope.
 * - A half-depth point is resolved when the baseline on its side lies at
 *   least `resolved_half_widths` feature half-widths away. Otherwise (the data
 *   end too close to the feature, or never return to half depth) the Q is
 *   'undetermined'.
 * - The flanks leave out every other peak and null's own exclusion window
 *   (found at the default thresholds), so a neighbour does not move the baseline.
 * - The reported frequency is the extremum: the midpoint of the feature's top,
 *   the points within `top_depth_fraction` of its depth of the extreme level.
 * - Near either end of the data the exclusion shrinks to leave a twelfth of
 *   an octave of flank; candidates within a sixth of an octave of an end are
 *   not assessed.
 */
export const DETECTION_BASELINE = {
  light_smoothing_octaves: 1 / 12,
  flank_width_octaves: 0.5,
  min_exclusion_octaves: 0.25,
  max_exclusion_octaves: 2,
  exclusion_feature_widths: 4,
  baseline_iterations: 3,
  max_baseline_slope_db_per_octave: 3,
  resolved_half_widths: 1.5,
  top_depth_fraction: 0.15
} as const;

/**
 * Resolution below which narrow peaks and nulls may fall between points
 * (docs/guardrails.md: peak detection needs ≥ 24 points per octave).
 */
export const MIN_POINTS_PER_OCTAVE_FOR_PEAKS = 24;

/** Severity bands by absolute deviation from the baseline, in dB (inclusive lower bounds). */
export const SEVERITY_BANDS_DB = {
  significant: 10,
  moderate: 6,
  minor: 3
} as const;

/** Severity of a peak or null from its deviation (sign ignored). */
export function classifySeverity(deviationDb: number): Severity {
  const abs = Math.abs(deviationDb);
  if (abs >= SEVERITY_BANDS_DB.significant) return 'significant';
  if (abs >= SEVERITY_BANDS_DB.moderate) return 'moderate';
  if (abs >= SEVERITY_BANDS_DB.minor) return 'minor';
  return 'negligible';
}

/** Severities ordered from least to most severe. */
export const SEVERITY_ORDER: readonly Severity[] = ['negligible', 'minor', 'moderate', 'significant'];

/** The worse of a list of severities ('negligible' when empty). */
export function worstSeverity(severities: Severity[]): Severity {
  return severities.reduce<Severity>(
    (worst, s) => (SEVERITY_ORDER.indexOf(s) > SEVERITY_ORDER.indexOf(worst) ? s : worst),
    'negligible'
  );
}

/**
 * The tolerance the optimisation workflow aims for, dB. For bass smoothness it
 * is a band range (max − min, `SMOOTHNESS_RANGE_DB.good`), not ± about a mean.
 */
export const TARGET_TOLERANCE_DB = 3;

// ============================================================================
// Frequency ranges (Hz, inclusive)
// ============================================================================

/**
 * Transition frequency (Hz) between the modal region and the region where the
 * room behaves statistically, used when room dimensions are not known. With
 * dimensions it is the room's Schroeder frequency (see `CAUSE_ATTRIBUTION`).
 */
export const DEFAULT_TRANSITION_FREQUENCY_HZ = 300;

export const FREQUENCY_RANGES = {
  /** Full analysed range for the issue list. */
  full: [20, 20000],
  /** Modal region (default transition frequency) analysed by the room-modes tool. */
  modal: [20, DEFAULT_TRANSITION_FREQUENCY_HZ],
  /** Region where GLM applies correction. */
  glm: [20, 500],
  /** Bass smoothness band for progress and validation. */
  smoothness: [40, 200],
  /** Crossover region for sub integration. */
  crossover: [40, 100],
  /** Left/right comparison band for balance checks. */
  lr_balance: [40, 200],
  /** Band the broadband left/right level offset is measured over. */
  lr_level_offset: [60, 20000],
  /** Sub-bass band checked for over-flat GLM correction. */
  sub_bass: [20, 40],
  /** Quick-stats bands. */
  bass: [20, 200],
  midrange: [200, 2000],
  treble: [2000, 20000]
} as const satisfies Record<string, readonly [number, number]>;

export type FrequencyRange = readonly [number, number];

/**
 * How much of a band two measurements must both cover for a verdict about the
 * band: at least `min_octave_fraction` of its width in octaves, with at least
 * `min_points` points of each in that part (docs/analysis-rules.md, "Band range").
 */
export const BAND_COVERAGE = { min_octave_fraction: 0.5, min_points: 2 } as const;

/** How far inside a band's edge data may end and still span the band: one point of a 1/48-octave grid. */
export const BAND_EDGE_TOLERANCE_OCTAVES = 1 / 48;

// ============================================================================
// Before/after comparison
// ============================================================================

/**
 * How a before-feature is paired with an after-feature (docs/analysis-rules.md,
 * "Before/after feature matching"):
 *
 * - An after-feature of the same kind within `match_window_octaves` of the
 *   before-feature (about what a placement change shifts a feature by) is the
 *   same feature; the nearest one wins.
 * - At the same frequency (within `same_frequency_octaves`), a change in
 *   depth under the unchanged bound is "unchanged", whatever the size of
 *   the feature; otherwise improved or worsened. The bound is the larger of
 *   `unchanged_db` and `repeatability_factor` times the measured standard
 *   deviation at the feature's frequency (`REPEATABILITY`); `unchanged_db`
 *   (an assumed repeatability) when none was measured.
 * - Further away with a similar depth it has "moved". Similar is a change
 *   under `unchanged_db` or `moved_depth_fraction` of the before depth,
 *   whichever is larger: a feature's measured depth shifts by more than
 *   repeatability when its baseline flanks move with it.
 * - A before-feature with no after-feature in the match window, that is gone
 *   at its own frequency, has also "moved" when a new after-feature of the
 *   same kind and similar depth lies within `moved_window_octaves` (a new
 *   feature has no before-feature of its kind within the match window, so a
 *   feature that was already there is never taken for a moved one).
 * - Only a feature that is now under the detection threshold, or at least
 *   one severity step lower, is resolved ("ready for the next issue"); a
 *   smaller one in the same severity band is a small improvement.
 */
export const FEATURE_MATCHING = {
  match_window_octaves: 1 / 3,
  moved_window_octaves: 1,
  same_frequency_octaves: 1 / 12,
  unchanged_db: 1,
  moved_depth_fraction: 0.25,
  /**
   * With measured repeatability, the unchanged bound at a feature's frequency
   * is the larger of `unchanged_db` and this many standard deviations there.
   */
  repeatability_factor: 2
} as const;

/**
 * Measured repeatability of repeated sweeps (docs/analysis-rules.md,
 * "Measured repeatability"):
 *
 * - third-octave bands from `lowest_band_hz` to `highest_band_hz` (nominal
 *   centres), each holding at least `min_points_per_band` points of the
 *   sweeps' common grid;
 * - a sweep is an outlier in a band when its RMS difference from the
 *   per-point median of all sweeps exceeds both `outlier_min_db` and
 *   `outlier_factor` times the median of the other sweeps' differences;
 *   needs at least `outlier_min_sweeps` sweeps.
 */
export const REPEATABILITY = {
  lowest_band_hz: 20,
  highest_band_hz: 20000,
  min_points_per_band: 3,
  outlier_min_db: 1.5,
  outlier_factor: 3,
  outlier_min_sweeps: 3
} as const;

/**
 * Treatment before and after (docs/analysis-rules.md, "Treatment validation"):
 *
 * - decay is compared in these octave bands;
 * - a decay changed when the difference exceeds `decay_factor` times the
 *   combined standard deviation of the two readings (ISO 3382-2 Annex A);
 * - a reflection changed when its level did by more than
 *   `reflection_unchanged_db`, assumed and not measured, read within
 *   `reflection_window_ms` of the same delay;
 * - reflections from `reflection_threshold_db` up are followed, at most
 *   `max_reflections`, strongest first.
 */
export const TREATMENT_VALIDATION = {
  decay_bands_hz: [31.5, 63, 125, 250, 500, 1000, 2000, 4000],
  decay_factor: 2,
  reflection_unchanged_db: 2,
  reflection_window_ms: 0.25,
  reflection_threshold_db: -20,
  max_reflections: 6
} as const;

/**
 * Discriminating experiments (docs/analysis-rules.md, "Experiments"):
 *
 * - speaker moves are tried in `move_step_m` steps, up to `default_max_move_m`
 *   unless the caller allows more, and never closer than `wall_clearance_m` to a wall;
 * - a move is made to within `move_uncertainty_m` and a null's frequency read
 *   to within `frequency_reading_fraction`;
 * - a null in a predicted range counts when it is at least
 *   `min_depth_fraction` as deep as the null was.
 */
export const EXPERIMENT = {
  move_step_m: 0.05,
  default_max_move_m: 0.3,
  wall_clearance_m: 0.15,
  move_uncertainty_m: 0.03,
  frequency_reading_fraction: 0.02,
  min_depth_fraction: 0.5
} as const;

// ============================================================================
// Band smoothness and balance zones
// ============================================================================

/** Bass smoothness (range in the smoothness band): good ≤ 3 dB, acceptable ≤ 5 dB. */
export const SMOOTHNESS_RANGE_DB = { good: TARGET_TOLERANCE_DB, acceptable: 5 } as const;

/** Crossover-region range: good ≤ 4 dB, acceptable ≤ 6 dB. */
export const CROSSOVER_RANGE_DB = { good: 4, acceptable: 6 } as const;

/**
 * Left/right deviation bands, dB: below `excellent` is excellent, below `good`
 * good, below `fair` fair, otherwise poor.
 */
export const LR_DEVIATION_DB = { excellent: 1, good: 2, fair: 3 } as const;

/**
 * Left/right difference in band range, dB, for imaging impact: below `none`
 * none, below `minor` minor, below `moderate` moderate, otherwise significant.
 */
export const LR_RANGE_DIFFERENCE_DB = { none: 2, minor: 4, moderate: 6 } as const;

/** Sub-bass range below which GLM correction is flagged as over-flat. */
export const SUB_BASS_FLATNESS_DB = 2;

/**
 * Broadband left/right level offset (median of left − right over
 * `FREQUENCY_RANGES.lr_level_offset`) at and above which a level trim is
 * recommended, dB: the 'excellent' balance band.
 */
export const LR_LEVEL_TRIM_MIN_DB = LR_DEVIATION_DB.excellent;

// ============================================================================
// Cause attribution
// ============================================================================

/**
 * How candidate causes of a peak or null are graded (docs/analysis-rules.md,
 * "Cause attribution").
 *
 * - `schroeder_rt60_s`: RT60 assumed for the Schroeder frequency
 *   2000·√(RT60 / V) when room dimensions are given; it is the transition
 *   frequency below which room modes and boundary/placement causes are offered.
 * - `sbir_max_quarter_wave_m`: largest speaker-to-boundary distance considered
 *   for speaker-boundary interference. A null whose quarter wavelength is
 *   longer is not offered SBIR as a candidate.
 */
export const CAUSE_ATTRIBUTION = {
  schroeder_rt60_s: 0.3,
  sbir_max_quarter_wave_m: 2
} as const;

/**
 * How a null the speaker and listener positions predict from a room boundary
 * is graded (docs/analysis-rules.md, "Boundary nulls from positions").
 *
 * - `depth_margin_db`: a null may be this much deeper than the deepest the
 *   surface's reflection can produce, -20·log10(1 − direct / reflected path),
 *   and still be explained by it.
 * - `max_chance_for_likely`: largest chance (0–1) that a random frequency
 *   falls in a surface's predicted range, over the ±½-octave band around the
 *   null, for a position match alone to grade `likely`; the mode test's
 *   `high` bound.
 * - `max_frequency_hz`: boundary nulls are considered up to this frequency,
 *   whatever the transition frequency.
 */
export const BOUNDARY_NULL_GRADING = {
  depth_margin_db: 3,
  max_chance_for_likely: 0.04,
  max_frequency_hz: 500
} as const;

/**
 * Smallest magnitude (0–1) of a mode's pressure shape at a position for that
 * position to couple to the mode (docs/analysis-rules.md, "Mode shapes at the
 * given positions"). Below it the position sits near the mode's node. With
 * speaker and listener positions, a peak is compared only with modes both
 * positions couple to, a null only with modes the speaker or the listener sits
 * near the node of. 0.3 is about -10 dB from the antinode; the four layouts of
 * the comparison-findings spec keep a chance match at or below
 * `MODE_MATCH_MAX_CHANCE` with it.
 */
export const MODE_COUPLING_THRESHOLD = 0.3;

// ============================================================================
// Room geometry (speaker and listener positions)
// ============================================================================

/**
 * Smallest distance from any room boundary a speaker or listener position may
 * have, metres. A flush-mounted speaker is entered at this distance.
 */
export const POSITION_MIN_BOUNDARY_CLEARANCE_M = 0.05;

/** Smallest distance between the listener and any speaker, metres. */
export const LISTENER_MIN_SPEAKER_DISTANCE_M = 0.3;

/**
 * Uncertainty in a predicted reflection's path difference, metres: about
 * ±0.1 m on each of the speaker and listener positions as a tape measure gives
 * them. A predicted boundary null is the range c / (2(Δ ± this)).
 */
export const GEOMETRY_PATH_UNCERTAINTY_M = 0.2;

/**
 * Tolerance when matching a measured reflection delay to a predicted one, ms:
 * the path uncertainty as a time (about 0.58 ms).
 */
export const GEOMETRY_DELAY_TOLERANCE_MS = (GEOMETRY_PATH_UNCERTAINTY_M / SPEED_OF_SOUND_M_S) * 1000;
