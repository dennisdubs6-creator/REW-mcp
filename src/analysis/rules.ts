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

/** The same speed of sound in feet per second (343 m/s ≈ 1125.3 ft/s). */
export const SPEED_OF_SOUND_FT_S = SPEED_OF_SOUND_M_S / 0.3048;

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

/** The ±dB tolerance the optimisation workflow aims for. */
export const TARGET_TOLERANCE_DB = 3;

// ============================================================================
// Frequency ranges (Hz, inclusive)
// ============================================================================

export const FREQUENCY_RANGES = {
  /** Full analysed range for the issue list. */
  full: [20, 20000],
  /** Modal region (default transition frequency) analysed by the room-modes tool. */
  modal: [20, 300],
  /** Region where GLM applies correction. */
  glm: [20, 500],
  /** Bass smoothness band for progress and validation. */
  smoothness: [40, 200],
  /** Crossover region for sub integration. */
  crossover: [40, 100],
  /** Left/right comparison band for balance checks. */
  lr_balance: [40, 200],
  /** Sub-bass band checked for over-flat GLM correction. */
  sub_bass: [20, 40],
  /** Quick-stats bands. */
  bass: [20, 200],
  midrange: [200, 2000],
  treble: [2000, 20000]
} as const satisfies Record<string, readonly [number, number]>;

export type FrequencyRange = readonly [number, number];

// ============================================================================
// Before/after comparison
// ============================================================================

/**
 * Change below which a feature counts as unchanged, scaled by its size:
 * < 6 dB → 1 dB, 6–10 dB → 2 dB, ≥ 10 dB → 3 dB.
 */
export function getUnchangedThreshold(deviationDb: number): number {
  const abs = Math.abs(deviationDb);
  if (abs < SEVERITY_BANDS_DB.moderate) return 1;
  if (abs < SEVERITY_BANDS_DB.significant) return 2;
  return 3;
}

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
