/**
 * Room Mode Calculation and Analysis
 * 
 * Calculates theoretical room modes and correlates with detected peaks.
 */

import type {
  TheoreticalMode,
  RoomDimensions,
  DetectedPeak,
  DetectedNull,
  ModeCorrelation,
  ModeCorrelationAssessment,
  ModePositionsRule,
  ModeRuledOutByPositions,
  ModeShapeAtPositions,
  ConfidenceLevel,
  Severity
} from '../types/index.js';
import { MODE_COUPLING_THRESHOLD, SPEED_OF_SOUND_M_S as SPEED_OF_SOUND } from './rules.js';
import {
  describeNodePositions,
  describeShape,
  isPositionedModeCandidate,
  modeShapeAtPositions,
  type ModePositions
} from './mode-shape.js';

/**
 * Calculate axial modes for a single dimension (in meters)
 */
function calculateAxialModes(dimension: number, maxFreq: number, dimensionName: string): TheoreticalMode[] {
  const modes: TheoreticalMode[] = [];
  if (!isFinite(dimension) || dimension <= 0 || !isFinite(maxFreq) || maxFreq <= 0) {
    return modes;
  }

  const maxOrder = Math.min(200, Math.floor((2 * dimension * maxFreq) / SPEED_OF_SOUND));
  for (let order = 1; order <= maxOrder; order++) {
    const frequency = (order * SPEED_OF_SOUND) / (2 * dimension);
    if (frequency > maxFreq) break;

    modes.push({
      frequency_hz: frequency,
      mode_type: 'axial',
      dimension: dimensionName,
      order,
      detected_in_measurement: false
    });
  }

  return modes;
}

/**
 * Calculate tangential modes (dimensions in meters)
 */
function calculateTangentialModes(
  dim1: number,
  dim2: number,
  maxFreq: number,
  dimNames: [string, string]
): TheoreticalMode[] {
  const modes: TheoreticalMode[] = [];
  if (!isFinite(dim1) || dim1 <= 0 || !isFinite(dim2) || dim2 <= 0 || !isFinite(maxFreq) || maxFreq <= 0) {
    return modes;
  }

  const maxN1 = Math.min(50, Math.floor((2 * dim1 * maxFreq) / SPEED_OF_SOUND));
  const maxN2 = Math.min(50, Math.floor((2 * dim2 * maxFreq) / SPEED_OF_SOUND));

  for (let n1 = 1; n1 <= maxN1; n1++) {
    for (let n2 = 1; n2 <= maxN2; n2++) {
      const frequency = (SPEED_OF_SOUND / 2) * Math.sqrt(
        Math.pow(n1 / dim1, 2) + Math.pow(n2 / dim2, 2)
      );

      if (frequency > maxFreq) break;

      modes.push({
        frequency_hz: frequency,
        mode_type: 'tangential',
        dimension: `${dimNames[0]}-${dimNames[1]}`,
        order: n1 * 10 + n2, // Simple encoding
        detected_in_measurement: false
      });
    }
  }

  return modes;
}

/**
 * Calculate oblique modes (dimensions in meters)
 */
function calculateObliqueModes(
  dimensions: RoomDimensions,
  maxFreq: number
): TheoreticalMode[] {
  const modes: TheoreticalMode[] = [];
  const { length, width, height } = dimensions;
  if (
    !isFinite(length) || length <= 0 ||
    !isFinite(width) || width <= 0 ||
    !isFinite(height) || height <= 0 ||
    !isFinite(maxFreq) || maxFreq <= 0
  ) {
    return modes;
  }

  const maxNx = Math.min(20, Math.floor((2 * length * maxFreq) / SPEED_OF_SOUND));
  const maxNy = Math.min(20, Math.floor((2 * width * maxFreq) / SPEED_OF_SOUND));
  const maxNz = Math.min(20, Math.floor((2 * height * maxFreq) / SPEED_OF_SOUND));

  for (let nx = 1; nx <= maxNx; nx++) {
    for (let ny = 1; ny <= maxNy; ny++) {
      for (let nz = 1; nz <= maxNz; nz++) {
        const frequency = (SPEED_OF_SOUND / 2) * Math.sqrt(
          Math.pow(nx / length, 2) +
          Math.pow(ny / width, 2) +
          Math.pow(nz / height, 2)
        );

        if (frequency > maxFreq) break;

        modes.push({
          frequency_hz: frequency,
          mode_type: 'oblique',
          dimension: 'L-W-H',
          order: nx * 100 + ny * 10 + nz,
          detected_in_measurement: false
        });
      }
    }
  }

  return modes;
}

/**
 * Calculate all theoretical room modes (dimensions in meters)
 */
export function calculateTheoreticalModes(
  dimensions: RoomDimensions,
  maxFrequency: number = 300
): TheoreticalMode[] {
  const modes: TheoreticalMode[] = [];

  // Axial modes (strongest)
  modes.push(...calculateAxialModes(dimensions.length, maxFrequency, 'Length'));
  modes.push(...calculateAxialModes(dimensions.width, maxFrequency, 'Width'));
  modes.push(...calculateAxialModes(dimensions.height, maxFrequency, 'Height'));

  // Tangential modes (medium strength)
  modes.push(...calculateTangentialModes(dimensions.length, dimensions.width, maxFrequency, ['Length', 'Width']));
  modes.push(...calculateTangentialModes(dimensions.length, dimensions.height, maxFrequency, ['Length', 'Height']));
  modes.push(...calculateTangentialModes(dimensions.width, dimensions.height, maxFrequency, ['Width', 'Height']));

  // Oblique modes (weakest; cap at 200 Hz to keep mode count practical)
  modes.push(...calculateObliqueModes(dimensions, Math.min(maxFrequency, 200)));

  // Sort by frequency
  modes.sort((a, b) => a.frequency_hz - b.frequency_hz);

  return modes;
}

// ============================================================================
// Mode correlation
// ============================================================================

/**
 * Maximum frequency error, in percent of the mode frequency, for a feature to
 * be compared with a mode at all. Real rooms are not rigid rectangular boxes,
 * so measured modes sit a few percent away from the computed ones.
 */
export const MODE_MATCH_TOLERANCE_PERCENT = 3;

/**
 * Smallest error used when estimating the chance of a match. A detected
 * feature frequency is only known to within about half a point spacing
 * (0.7% at 48 points per octave), so a closer match is no more convincing.
 */
export const MODE_MATCH_ERROR_FLOOR_PERCENT = 1;

/**
 * A match is reported only when a random frequency would match this closely
 * at most this often (probability 0–1). Above it, correlation is reported as
 * not informative.
 */
export const MODE_MATCH_MAX_CHANCE = 0.1;

/** Confidence of a reported match from its chance probability (upper bounds, inclusive). */
const MATCH_CONFIDENCE_BY_CHANCE: ReadonlyArray<[number, ConfidenceLevel]> = [
  [0.04, 'high'],
  [0.07, 'medium'],
  [MODE_MATCH_MAX_CHANCE, 'low']
];

/** Low-order tangential modes used for correlation: index pairs with n1 + n2 ≤ 3. */
const LOW_ORDER_TANGENTIAL_INDICES: ReadonlyArray<[number, number]> = [[1, 1], [1, 2], [2, 1]];

/** Half-width of the band around a feature used to estimate the chance of a match: ±½ octave. */
const CHANCE_BAND_HALF_WIDTH = Math.SQRT2;

/**
 * Modes a feature is correlated against: all axial modes plus the low-order
 * tangential modes (1,1), (1,2) and (2,1) of each wall pair (dimensions in
 * metres). Higher tangential and oblique modes are weaker and so dense that a
 * match with one carries no information. Uses the same dimension names and
 * order encoding as `calculateTheoreticalModes`.
 */
export function calculateCorrelationCandidateModes(
  dimensions: RoomDimensions,
  maxFrequency: number
): TheoreticalMode[] {
  const modes: TheoreticalMode[] = [
    ...calculateAxialModes(dimensions.length, maxFrequency, 'Length'),
    ...calculateAxialModes(dimensions.width, maxFrequency, 'Width'),
    ...calculateAxialModes(dimensions.height, maxFrequency, 'Height')
  ];

  const pairs: Array<[number, number, string]> = [
    [dimensions.length, dimensions.width, 'Length-Width'],
    [dimensions.length, dimensions.height, 'Length-Height'],
    [dimensions.width, dimensions.height, 'Width-Height']
  ];
  for (const [dim1, dim2, name] of pairs) {
    if (!isFinite(dim1) || dim1 <= 0 || !isFinite(dim2) || dim2 <= 0) continue;
    for (const [n1, n2] of LOW_ORDER_TANGENTIAL_INDICES) {
      const frequency = (SPEED_OF_SOUND / 2) * Math.hypot(n1 / dim1, n2 / dim2);
      if (frequency > maxFrequency) continue;
      modes.push({
        frequency_hz: frequency,
        mode_type: 'tangential',
        dimension: name,
        order: n1 * 10 + n2,
        detected_in_measurement: false
      });
    }
  }

  return modes.sort((a, b) => a.frequency_hz - b.frequency_hz);
}

/**
 * Fraction of [low, high] covered by the union of windows ±halfWidth (a
 * fraction of each mode's frequency) around the modes: the probability that a
 * frequency drawn uniformly from the band lands that close to some mode.
 */
function bandCoverage(modes: TheoreticalMode[], low: number, high: number, halfWidth: number): number {
  const intervals = modes
    .map(m => [m.frequency_hz * (1 - halfWidth), m.frequency_hz * (1 + halfWidth)] as [number, number])
    .filter(([start, end]) => end > low && start < high)
    .map(([start, end]) => [Math.max(start, low), Math.min(end, high)] as [number, number])
    .sort((a, b) => a[0] - b[0]);

  let covered = 0;
  let runStart = -Infinity;
  let runEnd = -Infinity;
  for (const [start, end] of intervals) {
    if (start > runEnd) {
      if (runEnd > runStart) covered += runEnd - runStart;
      runStart = start;
      runEnd = end;
    } else {
      runEnd = Math.max(runEnd, end);
    }
  }
  if (runEnd > runStart) covered += runEnd - runStart;
  return covered / (high - low);
}

function describeMode(mode: TheoreticalMode): string {
  if (mode.mode_type === 'tangential') {
    return `${mode.dimension} tangential mode (${Math.floor(mode.order / 10)},${mode.order % 10})`;
  }
  return `${mode.dimension} mode #${mode.order}`;
}

function formatPercent(probability: number): string {
  return `${Math.round(probability * 100)}%`;
}

/** What a feature is, and the speaker and listener positions to weigh its modes by. */
export interface ModeMatchOptions {
  kind: 'peak' | 'null';
  /** Speaker and listener positions, metres; without them every candidate mode is compared. */
  positions?: ModePositions;
}

const MODE_SHAPE_ASSUMPTION = 'mode shapes assume a rigid rectangular room';

/** "the width mode #1 at 42.9 Hz (the listener sits near its node: shape 0.71 at the speaker, 0.00 at the listener)" */
function describeRuledOut(mode: TheoreticalMode, shape: ModeShapeAtPositions): string {
  const where = shape.node_at.length > 0
    ? `${describeNodePositions(shape.node_at)} ${shape.node_at.length > 1 ? 'sit' : 'sits'} near its node`
    : 'both positions couple to it, so neither sits near its node';
  return `the ${describeMode(mode)} at ${mode.frequency_hz.toFixed(1)} Hz (${where}: ${describeShape(shape)})`;
}

/**
 * Correlate one feature frequency with the room's modes (dimensions in metres).
 *
 * The nearest axial or low-order tangential mode within
 * `MODE_MATCH_TOLERANCE_PERCENT` is the candidate. With speaker and listener
 * positions, only modes the positions make a plausible cause are compared: for
 * a peak, modes both positions couple to; for a null, modes the speaker or the
 * listener sits near the node of (`MODE_COUPLING_THRESHOLD`, mode shapes of a
 * rigid rectangular room). The chance probability is the fraction of the
 * octave around the feature lying at least as close (floored at
 * `MODE_MATCH_ERROR_FLOOR_PERCENT`) to any compared mode. The match is
 * reported only when that probability is at most `MODE_MATCH_MAX_CHANCE`;
 * otherwise the correlation is not informative.
 */
export function assessModeMatch(
  frequencyHz: number,
  dimensions: RoomDimensions,
  options?: ModeMatchOptions
): { assessment: ModeCorrelationAssessment; correlation?: ModeCorrelation; nearestMode?: TheoreticalMode } {
  const bandLow = frequencyHz / CHANCE_BAND_HALF_WIDTH;
  const bandHigh = frequencyHz * CHANCE_BAND_HALF_WIDTH;
  const withinTolerance = (mode: TheoreticalMode): number | undefined => {
    const errorPercent = (Math.abs(frequencyHz - mode.frequency_hz) / mode.frequency_hz) * 100;
    return errorPercent > MODE_MATCH_TOLERANCE_PERCENT ? undefined : errorPercent;
  };
  // Modes just above the band still cover part of it.
  const allModes = calculateCorrelationCandidateModes(
    dimensions,
    bandHigh * (1 + MODE_MATCH_TOLERANCE_PERCENT / 100)
  );

  const positions = options?.positions;
  const kind = options?.kind ?? 'peak';
  const shapes = new Map<TheoreticalMode, ModeShapeAtPositions>();
  let candidates = allModes;
  let positionsRule: ModePositionsRule | undefined;
  const ruledOut: Array<{ mode: TheoreticalMode; shape: ModeShapeAtPositions }> = [];
  if (positions) {
    candidates = allModes.filter(mode => {
      const shape = modeShapeAtPositions(mode, dimensions, positions);
      if (!shape) return true;
      shapes.set(mode, shape);
      if (isPositionedModeCandidate(kind, shape)) return true;
      if (withinTolerance(mode) !== undefined) ruledOut.push({ mode, shape });
      return false;
    });
    positionsRule = {
      feature: kind,
      coupling_threshold: MODE_COUPLING_THRESHOLD,
      ruled_out_modes: ruledOut.map(({ mode, shape }): ModeRuledOutByPositions => ({
        frequency_hz: mode.frequency_hz,
        mode_type: mode.mode_type,
        dimension: mode.dimension,
        order: mode.order,
        mode_shape: shape
      }))
    };
  }
  const coupling = (mode: TheoreticalMode): number => {
    const shape = shapes.get(mode);
    return shape ? Math.abs(shape.at_speaker * shape.at_listener) : 0;
  };
  const inOctave = candidates.filter(m => m.frequency_hz >= bandLow && m.frequency_hz <= bandHigh).length;

  let nearest: { mode: TheoreticalMode; errorPercent: number } | undefined;
  for (const mode of candidates) {
    const errorPercent = withinTolerance(mode);
    if (errorPercent === undefined) continue;
    // Closest wins; at the same frequency the mode the positions couple to more strongly,
    // else axial over tangential (it is listed first and stronger).
    if (!nearest || errorPercent < nearest.errorPercent - 1e-9 ||
      (errorPercent < nearest.errorPercent + 1e-9 && coupling(mode) > coupling(nearest.mode) + 1e-9)) {
      nearest = { mode, errorPercent };
    }
  }

  const base = {
    tolerance_percent: MODE_MATCH_TOLERANCE_PERCENT,
    candidate_modes_in_octave: inOctave,
    ...(positionsRule && { positions_rule: positionsRule })
  };
  const noModeText = !positions
    ? 'axial or low-order tangential room mode'
    : kind === 'peak'
      ? 'axial or low-order tangential room mode both the speaker and the listener couple to'
      : 'axial or low-order tangential room mode the speaker or the listener sits near the node of';
  const candidateText = !positions
    ? 'axial and low-order tangential modes'
    : kind === 'peak'
      ? 'axial and low-order tangential modes both the speaker and the listener couple to'
      : 'axial and low-order tangential modes the speaker or the listener sits near the node of';
  const ruledOutText = ruledOut.length === 0
    ? ''
    : ` Not compared, from the given positions (${MODE_SHAPE_ASSUMPTION}): ` +
      ruledOut.map(({ mode, shape }) => describeRuledOut(mode, shape)).join('; ') +
      (kind === 'peak'
        ? '. A mode whose node a position sits on is barely excited or heard there, so it does not make a peak.'
        : '. A mode both positions couple to is excited and heard there, so it makes a peak, not a null.');

  if (!nearest) {
    return {
      assessment: {
        ...base,
        status: 'no_mode_nearby',
        explanation:
          `No ${noModeText} within ±${MODE_MATCH_TOLERANCE_PERCENT}% of ${frequencyHz.toFixed(1)} Hz.` + ruledOutText
      }
    };
  }

  const halfWidth = Math.max(nearest.errorPercent, MODE_MATCH_ERROR_FLOOR_PERCENT) / 100;
  const chance = bandCoverage(candidates, bandLow, bandHigh, halfWidth);
  const nearestShape = shapes.get(nearest.mode);
  const modeText = `${describeMode(nearest.mode)} at ${nearest.mode.frequency_hz.toFixed(1)} Hz`;
  const shapeText = !nearestShape
    ? ''
    : nearestShape.node_at.length > 0
      ? ` (${describeNodePositions(nearestShape.node_at)} ${nearestShape.node_at.length > 1 ? 'sit' : 'sits'} near its node: ` +
        `${describeShape(nearestShape)}; ${MODE_SHAPE_ASSUMPTION})`
      : ` (both positions couple to it: ${describeShape(nearestShape)}; ${MODE_SHAPE_ASSUMPTION})`;
  const errorText = `${nearest.errorPercent.toFixed(1)}% error`;
  const chanceText =
    `with ${inOctave} ${candidateText} in the octave around ` +
    `${frequencyHz.toFixed(1)} Hz, a random frequency lands this close to one about ` +
    `${formatPercent(chance)} of the time`;

  const matchedFields = {
    nearest_mode_hz: nearest.mode.frequency_hz,
    match_error_percent: nearest.errorPercent,
    chance_match_probability: chance,
    ...(nearestShape && { nearest_mode_shape: nearestShape })
  };

  if (chance > MODE_MATCH_MAX_CHANCE) {
    return {
      nearestMode: nearest.mode,
      assessment: {
        ...base,
        ...matchedFields,
        status: 'not_informative',
        explanation:
          `Near the ${modeText}${shapeText} (${errorText}), but mode correlation is not informative here: ` +
          `${chanceText}.` + ruledOutText
      }
    };
  }

  const confidence = MATCH_CONFIDENCE_BY_CHANCE.find(([limit]) => chance <= limit)?.[1] ?? 'low';
  return {
    nearestMode: nearest.mode,
    assessment: {
      ...base,
      ...matchedFields,
      status: 'matched',
      explanation:
        `Matches the ${modeText}${shapeText} (${errorText}); ${chanceText}, so a chance match is unlikely.` + ruledOutText
    },
    correlation: {
      theoretical_mode_hz: nearest.mode.frequency_hz,
      mode_type: nearest.mode.mode_type,
      dimension: nearest.mode.dimension,
      order: nearest.mode.order,
      match_error_percent: nearest.errorPercent,
      chance_match_probability: chance,
      confidence,
      ...(nearestShape && { mode_shape: nearestShape })
    }
  };
}

/**
 * Correlate detected peaks with the room's modes (dimensions and positions in
 * metres; see `assessModeMatch` for how positions select the modes). Every
 * peak gets a `mode_correlation_assessment`; only a `matched` one gets
 * `mode_correlation` and a room-mode classification at the match's confidence.
 */
export function correlatePeaksWithModes(
  peaks: DetectedPeak[],
  dimensions: RoomDimensions,
  positions?: ModePositions
): DetectedPeak[] {
  return peaks.map(peak => {
    const { assessment, correlation } = assessModeMatch(peak.frequency_hz, dimensions, { kind: 'peak', positions });

    if (correlation) {
      return {
        ...peak,
        mode_correlation: correlation,
        mode_correlation_assessment: assessment,
        classification: {
          type: `Room mode (${correlation.mode_type})`,
          confidence: correlation.confidence,
          reasoning: assessment.explanation
        }
      };
    }

    return { ...peak, mode_correlation_assessment: assessment };
  });
}

/**
 * Correlate detected nulls with the room's modes (dimensions and positions in
 * metres), by the same rule as peaks, except that with positions the modes
 * compared are those the speaker or the listener sits near the node of. Every
 * null gets a `mode_correlation_assessment`; only a `matched` one gets
 * `mode_correlation`.
 */
export function correlateNullsWithModes(
  nulls: DetectedNull[],
  dimensions: RoomDimensions,
  positions?: ModePositions
): DetectedNull[] {
  return nulls.map(null_ => {
    const { assessment, correlation } = assessModeMatch(null_.frequency_hz, dimensions, { kind: 'null', positions });
    return {
      ...null_,
      mode_correlation_assessment: assessment,
      ...(correlation && { mode_correlation: correlation })
    };
  });
}

/**
 * Flag the theoretical modes that matched a peak (mutates `theoreticalModes`).
 */
export function markDetectedModes(theoreticalModes: TheoreticalMode[], peaks: DetectedPeak[]): void {
  for (const peak of peaks) {
    const correlation = peak.mode_correlation;
    if (!correlation) continue;
    const mode = theoreticalModes.find(
      m =>
        m.mode_type === correlation.mode_type &&
        m.dimension === correlation.dimension &&
        Math.abs(m.frequency_hz - correlation.theoretical_mode_hz) < 1e-6
    );
    if (mode) {
      mode.detected_in_measurement = true;
      mode.matched_peak_hz = peak.frequency_hz;
    }
  }
}

/**
 * Calculate Schroeder frequency
 * Below this frequency, room modes dominate; above it, the room is more diffuse
 */
export function calculateSchroederFrequency(
  dimensions: RoomDimensions,
  rt60: number = 0.3 // Default RT60 in seconds
): number {
  const volume = dimensions.length * dimensions.width * dimensions.height;
  if (!isFinite(volume) || volume <= 0 || !isFinite(rt60) || rt60 <= 0) {
    return 0;
  }
  return 2000 * Math.sqrt(rt60 / volume);
}

// ============================================================================
// Mode distribution
// ============================================================================

/** Axial modes below this frequency are rated for distribution. */
const DISTRIBUTION_MAX_HZ = 200;

/** Axial modes of different dimensions within this percent of each other coincide. */
const COINCIDENCE_PERCENT = 3;

/** Fraction of axial modes that coincide with another dimension's: good ≤ 0.25, fair ≤ 0.5, else poor. */
const COINCIDENT_FRACTION_LIMITS = { good: 0.25, fair: 0.5 } as const;

/** Ratio between neighbouring distinct axial modes flagged as a gap (inclusive lower bounds). */
const GAP_RATIO_LIMITS = { minor: 1.5, moderate: 1.7, significant: 1.9 } as const;

export interface ModeDistributionResult {
  mode_spacing_quality: 'good' | 'fair' | 'poor';
  /** Groups of coincident axial modes from different dimensions (3 dimensions: significant, 2: moderate). */
  problematic_clusters: Array<{ frequencies_hz: number[]; severity: Severity }>;
  /** Spacing between neighbouring distinct axial modes, by frequency ratio. */
  mode_gaps: Array<{ range_hz: [number, number]; severity: Severity }>;
  /** Fraction (0–1) of axial modes below 200 Hz that coincide with another dimension's axial mode. */
  coincident_axial_fraction: number;
  /** How the rating was reached. */
  basis: string;
}

/**
 * Rate how evenly the room's axial modes are spread below 200 Hz
 * (dimensions in metres).
 *
 * Coincident axial modes (within 3%, from different dimensions) pile energy
 * onto one frequency, and wide gaps leave bands with no modal support; both
 * are what room-ratio guidance (Bolt, Louden, Sepmeyer) avoids. A cube, where
 * every axial mode is triple, rates poor; 1:1.4:1.9 rates good.
 */
export function assessModeDistribution(dimensions: RoomDimensions): ModeDistributionResult {
  const axial = [
    ...calculateAxialModes(dimensions.length, DISTRIBUTION_MAX_HZ, 'Length'),
    ...calculateAxialModes(dimensions.width, DISTRIBUTION_MAX_HZ, 'Width'),
    ...calculateAxialModes(dimensions.height, DISTRIBUTION_MAX_HZ, 'Height')
  ].sort((a, b) => a.frequency_hz - b.frequency_hz);

  const coincide = (a: TheoreticalMode, b: TheoreticalMode): boolean =>
    (Math.abs(a.frequency_hz - b.frequency_hz) / Math.min(a.frequency_hz, b.frequency_hz)) * 100 <=
    COINCIDENCE_PERCENT;

  const coincidentCount = axial.filter(m =>
    axial.some(other => other !== m && other.dimension !== m.dimension && coincide(m, other))
  ).length;
  const coincidentFraction = axial.length > 0 ? coincidentCount / axial.length : 0;

  // Group neighbouring axial modes within COINCIDENCE_PERCENT of the group's first mode.
  const groups: TheoreticalMode[][] = [];
  for (const mode of axial) {
    const current = groups[groups.length - 1];
    if (current && coincide(current[0], mode)) {
      current.push(mode);
    } else {
      groups.push([mode]);
    }
  }

  const clusters: ModeDistributionResult['problematic_clusters'] = [];
  for (const group of groups) {
    const dimensionCount = new Set(group.map(m => m.dimension)).size;
    if (dimensionCount >= 2) {
      clusters.push({
        frequencies_hz: group.map(m => m.frequency_hz),
        severity: dimensionCount >= 3 ? 'significant' : 'moderate'
      });
    }
  }

  const gaps: ModeDistributionResult['mode_gaps'] = [];
  for (let i = 1; i < groups.length; i++) {
    const low = groups[i - 1][0].frequency_hz;
    const high = groups[i][0].frequency_hz;
    const ratio = high / low;
    if (ratio >= GAP_RATIO_LIMITS.minor) {
      gaps.push({
        range_hz: [low, high],
        severity:
          ratio >= GAP_RATIO_LIMITS.significant ? 'significant'
          : ratio >= GAP_RATIO_LIMITS.moderate ? 'moderate'
          : 'minor'
      });
    }
  }

  const hasGap = (severity: Severity): boolean => gaps.some(g => g.severity === severity);
  let quality: ModeDistributionResult['mode_spacing_quality'] = 'good';
  if (coincidentFraction > COINCIDENT_FRACTION_LIMITS.fair || hasGap('significant')) {
    quality = 'poor';
  } else if (coincidentFraction > COINCIDENT_FRACTION_LIMITS.good || hasGap('moderate')) {
    quality = 'fair';
  }

  return {
    mode_spacing_quality: quality,
    problematic_clusters: clusters,
    mode_gaps: gaps,
    coincident_axial_fraction: coincidentFraction,
    basis:
      `${Math.round(coincidentFraction * 100)}% of the ${axial.length} axial modes below ` +
      `${DISTRIBUTION_MAX_HZ} Hz coincide (within ${COINCIDENCE_PERCENT}%) with another dimension's ` +
      `axial mode (good ≤ ${COINCIDENT_FRACTION_LIMITS.good * 100}%, fair ≤ ${COINCIDENT_FRACTION_LIMITS.fair * 100}%); ` +
      `widest gap between neighbouring axial modes is ${widestGapText(groups)}.`
  };
}

function widestGapText(groups: TheoreticalMode[][]): string {
  let widest = 1;
  for (let i = 1; i < groups.length; i++) {
    widest = Math.max(widest, groups[i][0].frequency_hz / groups[i - 1][0].frequency_hz);
  }
  return groups.length < 2 ? 'not defined (fewer than two distinct modes)' : `a ratio of ${widest.toFixed(2)}`;
}
