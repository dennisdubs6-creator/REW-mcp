/**
 * Peak and Null Detection
 * 
 * Detects peaks and nulls in frequency response data at the depth a user sees
 * on the REW graph: each is measured against a baseline that excludes the
 * feature itself (docs/analysis-rules.md, "Peak and null detection").
 */

import type { DetectedPeak, DetectedNull, FrequencyResponseData, QFactor } from '../types/index.js';
import type { DetectedIssue, DetectedIssues } from '../types/issues.js';
import {
  DETECTION_BASELINE,
  DETECTION_THRESHOLDS,
  FREQUENCY_RANGES,
  MIN_POINTS_PER_OCTAVE_FOR_PEAKS,
  SEVERITY_BANDS_DB,
  classifySeverity,
  type FrequencyRange
} from './rules.js';
import { bandStats } from './band-stats.js';
import { markNoiseLimitedNulls } from './signal-to-noise.js';
import type { SignalToNoise } from '../types/signal-to-noise.js';

type FeatureKind = 'peak' | 'null';

/** A peak or null found against its own baseline. */
interface Feature {
  frequency_hz: number;
  level_db: number;
  /** Level minus baseline: positive for peaks, negative for nulls. */
  deviation_db: number;
  q_factor: QFactor;
  /**
   * How far the feature stands out from the nearer of its two flanks (same
   * sign convention as `deviation_db`). A level on a slope or at a roll-off
   * knee deviates from the line through the flanks but not from both flanks.
   */
  prominence_db: number;
  /** Half-depth band (Hz) the feature occupies; used to report each feature once. */
  band_hz: [number, number];
}

const log2 = Math.log2;

/** Relative tolerance for frequency comparisons; absorbs the rounding of exported frequencies. */
const FREQUENCY_TOLERANCE = 1e-4;

/**
 * Lowest number of points in any one-octave span of `frequencies` (the
 * resolution narrow features are detected at). Spans shorter than an octave
 * report their average density. 0 for fewer than two points.
 */
export function pointsPerOctave(frequencies: number[]): number {
  const n = frequencies.length;
  if (n < 2) return 0;
  const first = frequencies[0];
  const last = frequencies[n - 1];
  if (!(first > 0) || !(last > first)) return 0;
  const tolerance = 1 + FREQUENCY_TOLERANCE;
  if (last < 2 * first / tolerance) {
    return Math.round((n - 1) / log2(last / first));
  }
  let lowest = Infinity;
  let j = 0;
  for (let i = 0; i < n && frequencies[i] * 2 <= last * tolerance; i++) {
    if (j < i) j = i;
    while (j + 1 < n && frequencies[j + 1] <= frequencies[i] * 2 * tolerance) j++;
    lowest = Math.min(lowest, j - i);
  }
  return lowest;
}

/** Points per octave carried on the measurement, or computed from its grid. */
function resolutionOf(fr: FrequencyResponseData): number {
  return fr.points_per_octave ?? pointsPerOctave(fr.frequencies_hz);
}

/**
 * Moving average over a window `widthOctaves` wide, centred (in log frequency)
 * on each point. Near the ends of the data the window shrinks symmetrically,
 * so a straight or monotonic response stays free of edge artefacts.
 */
function smoothOctaves(frequencies: number[], spl: number[], widthOctaves: number): number[] {
  const n = frequencies.length;
  const first = frequencies[0];
  const last = frequencies[n - 1];
  return frequencies.map((centre, i) => {
    const halfOctaves = Math.min(widthOctaves / 2, log2(centre / first), log2(last / centre));
    const ratio = Math.pow(2, halfOctaves) * (1 + FREQUENCY_TOLERANCE);
    let sum = spl[i];
    let count = 1;
    for (let j = i - 1; j >= 0 && frequencies[j] * ratio >= centre; j--, count++) sum += spl[j];
    for (let j = i + 1; j < n && frequencies[j] <= centre * ratio; j++, count++) sum += spl[j];
    return sum / count;
  });
}

/** The `k`-th smallest of `values` (0-based), reordering `values` in place (quickselect). */
function selectKth(values: number[], k: number): number {
  let lo = 0;
  let hi = values.length - 1;
  while (lo < hi) {
    const pivot = values[(lo + hi) >> 1];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (values[i] < pivot) i++;
      while (values[j] > pivot) j--;
      if (i <= j) {
        [values[i], values[j]] = [values[j], values[i]];
        i++;
        j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else break;
  }
  return values[k];
}

/** Median of `values`, reordering them in place. */
function medianInPlace(values: number[]): number {
  const mid = values.length >> 1;
  const upper = selectKth(values, mid);
  return values.length % 2 ? upper : (selectKth(values, mid - 1) + upper) / 2;
}

/** Index of the first frequency ≥ `hz`, or > `hz` when `strictly` (frequencies ascending). */
function firstIndexFrom(frequencies: number[], hz: number, strictly = false): number {
  let lo = 0;
  let hi = frequencies.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frequencies[mid] < hz || (strictly && frequencies[mid] === hz)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** A frequency range (Hz) that flanks leave out: another feature's own region. */
type Mask = [number, number];

/**
 * Most points a flank's median is taken over. A denser flank (a linear-spaced
 * export holds thousands of points per octave at the top) is read at an even
 * stride through its points, which keeps the statistic and bounds the work.
 */
const MAX_FLANK_POINTS = 256;

/**
 * Median level and median log-frequency of the points between `fromHz` and
 * `toHz`, leaving out points inside `masks` unless that leaves none; null
 * when the range holds no data.
 */
function flankLevel(
  frequencies: number[],
  spl: number[],
  fromHz: number,
  toHz: number,
  masks: readonly Mask[] = []
): { octave: number; level: number } | null {
  const from = firstIndexFrom(frequencies, fromHz);
  const to = firstIndexFrom(frequencies, toHz, true) - 1;
  if (to < from) return null;
  const stride = Math.ceil((to - from + 1) / MAX_FLANK_POINTS);
  const all: number[] = [];
  for (let i = from; i <= to; i += stride) all.push(i);
  const inMask = (i: number): boolean => masks.some(([low, high]) => frequencies[i] >= low && frequencies[i] <= high);
  const unmasked = masks.length > 0 ? all.filter(i => !inMask(i)) : all;
  const indices = unmasked.length > 0 ? unmasked : all;
  // The indices ascend with frequency, so the median octave is the middle one.
  const mid = indices.length >> 1;
  const octave = indices.length % 2
    ? log2(frequencies[indices[mid]])
    : (log2(frequencies[indices[mid - 1]]) + log2(frequencies[indices[mid]])) / 2;
  return { octave, level: medianInPlace(indices.map(i => spl[i])) };
}

/** The baseline at a candidate and the flank levels it was drawn through. */
interface Baseline {
  /** Baseline level at a frequency. */
  at: (hz: number) => number;
  /** Median level of the lower and upper flank. */
  flank_levels: [number, number];
}

/** Flank that must lie inside the data on each side of a candidate, in octaves. */
const MIN_FLANK_OCTAVES = 1 / 12;

/** Octaves excluded below and above a candidate when drawing its baseline. */
interface Exclusion {
  below: number;
  above: number;
}

/**
 * The exclusion for a feature `halfWidth` octaves wide (half-depth half-width):
 * `exclusion_feature_widths` feature widths, within the configured bounds, and
 * on each side no wider than leaves a flank inside the data.
 */
function exclusionFor(frequencies: number[], centreHz: number, halfWidth: number): Exclusion {
  const { min_exclusion_octaves: min, max_exclusion_octaves: max, exclusion_feature_widths: widths } = DETECTION_BASELINE;
  const wanted = Math.min(max, Math.max(min, widths * halfWidth));
  const room = (octavesToEdge: number): number => Math.min(wanted, octavesToEdge - MIN_FLANK_OCTAVES);
  return {
    below: room(log2(centreHz / frequencies[0])),
    above: room(log2(frequencies[frequencies.length - 1] / centreHz))
  };
}

/**
 * Baseline around `centreHz`: the straight line (in log frequency) through the
 * median levels of the two flanks outside the excluded region, its slope
 * limited to a plausible tilt. A flank leaves out the `masks` (other
 * features' own regions) unless nothing else is left in it. Null when a flank
 * holds no data.
 */
function flankBaseline(
  frequencies: number[],
  spl: number[],
  centreHz: number,
  level: number,
  exclusion: Exclusion,
  masks: readonly Mask[] = []
): Baseline | null {
  const width = DETECTION_BASELINE.flank_width_octaves;
  const lower = flankLevel(
    frequencies,
    spl,
    centreHz / Math.pow(2, exclusion.below + width),
    centreHz / Math.pow(2, exclusion.below),
    masks
  );
  const upper = flankLevel(
    frequencies,
    spl,
    centreHz * Math.pow(2, exclusion.above),
    centreHz * Math.pow(2, exclusion.above + width),
    masks
  );
  if (lower && upper) {
    const maxSlope = DETECTION_BASELINE.max_baseline_slope_db_per_octave;
    const slope = (upper.level - lower.level) / (upper.octave - lower.octave);
    const clamped = Math.max(-maxSlope, Math.min(maxSlope, slope));
    // Steeper than a tilt (a roll-off knee): pivot on the flank nearer the candidate's level, as the eye does.
    const pivot = clamped === slope || Math.abs(level - lower.level) <= Math.abs(level - upper.level) ? lower : upper;
    return {
      at: hz => pivot.level + clamped * (log2(hz) - pivot.octave),
      flank_levels: [lower.level, upper.level]
    };
  }
  return null;
}

/**
 * Frequency where the feature at `centre` comes back to half its depth, walking
 * in `direction`, interpolated in log frequency; null when the data ends first.
 */
function halfDepthPoint(
  frequencies: number[],
  spl: number[],
  centre: number,
  direction: 1 | -1,
  baseline: Baseline,
  deviation: number
): number | null {
  const half = Math.abs(deviation) / 2;
  const sign = Math.sign(deviation);
  const excess = (i: number): number => sign * (spl[i] - baseline.at(frequencies[i])) - half;
  for (let i = centre + direction; i >= 0 && i < frequencies.length; i += direction) {
    const here = excess(i);
    if (here <= 0) {
      const previous = i - direction;
      const before = excess(previous);
      const t = before / (before - here);
      const a = log2(frequencies[previous]);
      const b = log2(frequencies[i]);
      return Math.pow(2, a + t * (b - a));
    }
  }
  return null;
}

/**
 * Frequency of a feature's extremum: the midpoint (in log frequency) of its
 * top, the run of points around the extreme point at `index` that lie within
 * `top_depth_fraction` of the deviation of the extreme level, its ends
 * interpolated between points. Ripple on the top is averaged instead of
 * picked, and on an asymmetric feature the top sits at the extremum, not
 * between the half-depth points. A dip inside the top (the curve climbing
 * back by half that margin) ends it, so two peaks are never reported at the
 * dip between them.
 */
function topCentreHz(frequencies: number[], spl: number[], index: number, deviation: number): number {
  const sign = Math.sign(deviation);
  const margin = DETECTION_BASELINE.top_depth_fraction * Math.abs(deviation);
  const extreme = sign * spl[index];
  const edgeOctave = (direction: 1 | -1): number => {
    let lowest = extreme;
    let lowestAt = index;
    let last = index;
    for (let i = index + direction; i >= 0 && i < frequencies.length; i += direction) {
      const here = sign * spl[i];
      if (here <= extreme - margin) {
        const above = sign * spl[last];
        const t = (above - (extreme - margin)) / (above - here);
        return log2(frequencies[last]) + t * (log2(frequencies[i]) - log2(frequencies[last]));
      }
      if (here < lowest) {
        lowest = here;
        lowestAt = i;
      } else if (here - lowest > margin / 2) {
        return log2(frequencies[lowestAt]);
      }
      last = i;
    }
    return log2(frequencies[last]);
  };
  return Math.pow(2, (edgeOctave(-1) + edgeOctave(1)) / 2);
}

/**
 * Measure the candidate extremum at `index` against a baseline that excludes
 * the feature itself. The exclusion grows to the feature's own width over a
 * few passes, so broad features are not measured against their own skirts.
 * It grows only while the candidate stands out by at least half of
 * `requiredDb`, so a level that is not a feature never reaches out to a
 * distant, unrelated baseline.
 */
function measureFeature(
  frequencies: number[],
  spl: number[],
  index: number,
  requiredDb: number,
  masks: readonly Mask[] = []
): Feature | null {
  const centreHz = frequencies[index];
  let exclusion = exclusionFor(frequencies, centreHz, 0);
  let feature: Feature | null = null;
  // A neighbour's region is left out of the flanks; one that contains this candidate is its own (or the one it sits on).
  const neighbours = masks.filter(([low, high]) => centreHz < low || centreHz > high);

  for (let pass = 0; pass < DETECTION_BASELINE.baseline_iterations; pass++) {
    const baseline = flankBaseline(frequencies, spl, centreHz, spl[index], exclusion, neighbours);
    if (!baseline) return feature;

    const deviation = spl[index] - baseline.at(centreHz);
    if (deviation === 0) return null;
    const sign = Math.sign(deviation);
    const lowerHz = halfDepthPoint(frequencies, spl, index, -1, baseline, deviation);
    const upperHz = halfDepthPoint(frequencies, spl, index, 1, baseline, deviation);
    const lowerWidth = lowerHz === null ? null : log2(centreHz / lowerHz);
    const upperWidth = upperHz === null ? null : log2(upperHz / centreHz);
    if (lowerWidth === null && upperWidth === null) return null;
    // A side whose half-depth point lies outside the data mirrors the other side.
    const halfWidth = Math.max(lowerWidth ?? 0, upperWidth ?? 0);

    // A half-depth point is resolved when the baseline on its side could be
    // taken far enough out for the feature's width; where the data end too
    // soon, that side's baseline is the feature's own skirt and the half-depth
    // point is not really inside the data.
    const resolved = (width: number | null, excluded: number): boolean =>
      width !== null && excluded >= DETECTION_BASELINE.resolved_half_widths * halfWidth;
    const bothResolved = resolved(lowerWidth, exclusion.below) && resolved(upperWidth, exclusion.above);
    const bandHz: [number, number] = [
      lowerHz ?? centreHz / Math.pow(2, halfWidth),
      upperHz ?? centreHz * Math.pow(2, halfWidth)
    ];
    // Q is measured at half depth, about the geometric mean of the half-depth points.
    const halfDepthCentreHz = Math.sqrt(bandHz[0] * bandHz[1]);

    feature = {
      frequency_hz: topCentreHz(frequencies, spl, index, deviation),
      level_db: spl[index],
      deviation_db: deviation,
      prominence_db: sign * Math.min(...baseline.flank_levels.map(level => sign * (spl[index] - level))),
      q_factor: bothResolved ? halfDepthCentreHz / (bandHz[1] - bandHz[0]) : 'undetermined',
      band_hz: bandHz
    };

    const standsOut = Math.min(Math.abs(deviation), sign * feature.prominence_db) >= requiredDb / 2;
    const next = exclusionFor(frequencies, centreHz, halfWidth);
    const unchanged = Math.abs(next.below - exclusion.below) < 1e-3 && Math.abs(next.above - exclusion.above) < 1e-3;
    if (!standsOut || unchanged) break;
    exclusion = next;
  }
  return feature;
}

/**
 * Half-depth half-width, in octaves, of a feature with quality factor `q`
 * (the inverse of `q = f / (upper − lower)` with `f = √(lower·upper)`); 0
 * when Q is undetermined.
 */
function halfWidthOctavesForQ(q: QFactor): number {
  if (typeof q !== 'number' || !(q > 0)) return 0;
  return log2((1 + Math.sqrt(1 + 4 * q * q)) / (2 * q));
}

/** Level of `fr` at `hz`, interpolated in log frequency between the neighbouring points. */
function levelAt(frequencies: number[], spl: number[], hz: number): number {
  let i = 1;
  while (i < frequencies.length - 1 && frequencies[i] < hz) i++;
  const a = log2(frequencies[i - 1]);
  const b = log2(frequencies[i]);
  const t = b === a ? 0 : Math.max(0, Math.min(1, (log2(hz) - a) / (b - a)));
  return spl[i - 1] + t * (spl[i] - spl[i - 1]);
}

/** The level of a measurement at one frequency, against a detection baseline. */
export interface BaselineReading {
  frequency_hz: number;
  /** Level read from the unsmoothed data at `frequency_hz`. */
  level_db: number;
  /** Baseline level at `frequency_hz`. */
  baseline_db: number;
  /** `level_db − baseline_db`: positive above the baseline, negative below. */
  deviation_db: number;
}

/**
 * Read `fr` at `frequencyHz` against the baseline detection would draw there
 * for a feature of quality factor `q` (its exclusion window sized from that
 * width). Used to read an after-measurement at a before-feature's frequency
 * when no feature is detected there any more, so the comparison uses the
 * same baseline instead of assuming the feature is gone. Null when the
 * frequency lies outside the data or a flank of the baseline would.
 */
export function readAgainstBaseline(
  fr: FrequencyResponseData,
  frequencyHz: number,
  q: QFactor = 'undetermined'
): BaselineReading | null {
  const { frequencies_hz: f, spl_db: spl } = fr;
  if (f.length < 3 || !(frequencyHz > f[0]) || !(frequencyHz < f[f.length - 1])) return null;
  const level = levelAt(f, spl, frequencyHz);
  const exclusion = exclusionFor(f, frequencyHz, halfWidthOctavesForQ(q));
  if (!(exclusion.below > 0) || !(exclusion.above > 0)) return null;
  // As in detection, the flanks leave out the other features' own regions.
  const neighbours = neighbourMasks(fr).filter(([low, high]) => frequencyHz < low || frequencyHz > high);
  const baseline = flankBaseline(f, spl, frequencyHz, level, exclusion, neighbours);
  if (!baseline) return null;
  const baselineDb = baseline.at(frequencyHz);
  return { frequency_hz: frequencyHz, level_db: level, baseline_db: baselineDb, deviation_db: level - baselineDb };
}

/**
 * Find the peaks or nulls of `fr` between `minHz` and `maxHz` whose deviation
 * from their own baseline reaches `thresholdDb` (negative for nulls).
 *
 * Candidates are the local extrema of the lightly smoothed response; the level
 * is read from the unsmoothed data. Each feature is reported once: a weaker
 * candidate inside a stronger one's half-depth band is the same feature.
 */
function detectFeatures(
  fr: FrequencyResponseData,
  kind: FeatureKind,
  thresholdDb: number,
  minHz: number,
  maxHz: number,
  masks: readonly Mask[] = []
): Feature[] {
  const { frequencies_hz: f, spl_db: spl } = fr;
  const smoothed = smoothOctaves(f, spl, DETECTION_BASELINE.light_smoothing_octaves);
  const sign = kind === 'peak' ? 1 : -1;
  const candidates: Feature[] = [];
  if (f.length < 3) return candidates;
  // A candidate needs some exclusion and a flank on both sides inside the data.
  const margin = Math.pow(2, 2 * MIN_FLANK_OCTAVES);
  const lowest = Math.max(minHz, f[0] * margin);
  const highest = Math.min(maxHz, f[f.length - 1] / margin);

  for (let i = 1; i < f.length - 1; i++) {
    if (f[i] < lowest || f[i] > highest) continue;
    const here = sign * smoothed[i];
    if (!(here > sign * smoothed[i - 1] && here >= sign * smoothed[i + 1])) continue;
    // Read the level from the unsmoothed data: the most extreme point under the smoothing window.
    const index = extremeIndexNear(f, spl, i, sign, lowest, highest);
    const required = Math.abs(thresholdDb);
    const feature = measureFeature(f, spl, index, required, masks);
    if (!feature) continue;
    // It must reach the threshold against its baseline and stand out from each flank by half of it.
    if (sign * feature.deviation_db >= required && sign * feature.prominence_db >= required / 2) candidates.push(feature);
  }

  candidates.sort((a, b) => Math.abs(b.deviation_db) - Math.abs(a.deviation_db));
  const kept: Feature[] = [];
  for (const candidate of candidates) {
    const overlaps = kept.some(
      k =>
        (candidate.frequency_hz >= k.band_hz[0] && candidate.frequency_hz <= k.band_hz[1]) ||
        (k.frequency_hz >= candidate.band_hz[0] && k.frequency_hz <= candidate.band_hz[1])
    );
    if (!overlaps) kept.push(candidate);
  }
  return kept.sort((a, b) => a.frequency_hz - b.frequency_hz);
}

/**
 * The region of every peak and null in `fr` (each one's own exclusion
 * window), found over the whole data at the default thresholds. Detection
 * leaves these out of a candidate's flanks, so a neighbouring feature does
 * not move its baseline.
 */
function neighbourMasks(fr: FrequencyResponseData): Mask[] {
  const cached = neighbourMaskCache.get(fr);
  if (cached) return cached;
  const f = fr.frequencies_hz;
  const features = [
    ...detectFeatures(fr, 'peak', DETECTION_THRESHOLDS.peak_db, 0, Infinity),
    ...detectFeatures(fr, 'null', DETECTION_THRESHOLDS.null_db, 0, Infinity)
  ];
  const masks = features.map((feature): Mask => {
    const hz = feature.frequency_hz;
    const halfWidth = Math.max(log2(hz / feature.band_hz[0]), log2(feature.band_hz[1] / hz), 0);
    const window = exclusionFor(f, hz, halfWidth);
    return [hz / Math.pow(2, window.below), hz * Math.pow(2, window.above)];
  });
  neighbourMaskCache.set(fr, masks);
  return masks;
}

/**
 * Neighbour masks per response, so reading several frequencies of one
 * measurement (validation, progress checks) runs the first-pass detection once.
 */
const neighbourMaskCache = new WeakMap<FrequencyResponseData, Mask[]>();

/**
 * Index of the most extreme unsmoothed point (max for peaks, min for nulls)
 * within the smoothing window around `i`, between `lowestHz` and `highestHz`.
 */
function extremeIndexNear(
  frequencies: number[],
  spl: number[],
  i: number,
  sign: number,
  lowestHz: number,
  highestHz: number
): number {
  const halfRatio = Math.pow(2, DETECTION_BASELINE.light_smoothing_octaves / 2) * (1 + FREQUENCY_TOLERANCE);
  const from = Math.max(lowestHz, frequencies[i] / halfRatio);
  const to = Math.min(highestHz, frequencies[i] * halfRatio);
  let best = i;
  for (let j = i - 1; j >= 0 && frequencies[j] >= from; j--) {
    if (sign * spl[j] > sign * spl[best]) best = j;
  }
  for (let j = i + 1; j < frequencies.length && frequencies[j] <= to; j++) {
    if (sign * spl[j] > sign * spl[best]) best = j;
  }
  return best;
}

/**
 * Determine if GLM can address this issue
 * GLM corrects mainly with cuts (docs/glm-context.md): it can reduce peaks but does not fill deep nulls
 */
function isGLMAddressable(deviation: number, frequency: number): boolean {
  // GLM focuses on low frequencies (typically < 500 Hz)
  if (frequency > FREQUENCY_RANGES.glm[1]) return false;
  
  // GLM cuts peaks; it does not boost deep nulls
  if (deviation > 0) {
    // Peak - GLM can address with cut filter
    return deviation >= SEVERITY_BANDS_DB.minor; // Only worth addressing from 'minor' up
  } else {
    // Null - GLM cannot boost
    return false;
  }
}

/**
 * Detect peaks in frequency response
 */
export function detectPeaks(
  fr: FrequencyResponseData,
  options: {
    threshold_db?: number;
    min_frequency_hz?: number;
    max_frequency_hz?: number;
  } = {}
): DetectedPeak[] {
  const threshold = options.threshold_db ?? DETECTION_THRESHOLDS.peak_db;
  const minFreq = options.min_frequency_hz ?? FREQUENCY_RANGES.full[0];
  const maxFreq = options.max_frequency_hz ?? FREQUENCY_RANGES.full[1];
  
  return detectFeatures(fr, 'peak', threshold, minFreq, maxFreq, neighbourMasks(fr)).map(p => ({
    frequency_hz: p.frequency_hz,
    level_db: p.level_db,
    deviation_db: p.deviation_db,
    q_factor: p.q_factor,
    severity: classifySeverity(p.deviation_db),
    glm_addressable: isGLMAddressable(p.deviation_db, p.frequency_hz)
  }));
}

/**
 * Detect nulls in frequency response
 */
export function detectNulls(
  fr: FrequencyResponseData,
  options: {
    threshold_db?: number;
    min_frequency_hz?: number;
    max_frequency_hz?: number;
  } = {}
): DetectedNull[] {
  const threshold = options.threshold_db ?? DETECTION_THRESHOLDS.null_db;
  const minFreq = options.min_frequency_hz ?? FREQUENCY_RANGES.full[0];
  const maxFreq = options.max_frequency_hz ?? FREQUENCY_RANGES.full[1];
  
  return detectFeatures(fr, 'null', threshold, minFreq, maxFreq, neighbourMasks(fr)).map(n => ({
    frequency_hz: n.frequency_hz,
    level_db: n.level_db,
    depth_db: Math.abs(n.deviation_db),
    q_factor: n.q_factor,
    severity: classifySeverity(n.deviation_db),
    glm_addressable: isGLMAddressable(n.deviation_db, n.frequency_hz)
  }));
}

/**
 * Detect the issue list for a measurement: peaks and nulls under the shared
 * detection thresholds over `range` (default: the full analysed range).
 * Every tool that reports peaks or nulls calls this, so they all agree.
 *
 * With the measurement's signal-to-noise (`signalToNoiseOf`), a null whose
 * bottom is within 10 dB of the noise in its band is marked
 * `depth_is_lower_bound` (src/analysis/signal-to-noise.ts).
 */
export function detectIssues(
  fr: FrequencyResponseData,
  range: FrequencyRange = FREQUENCY_RANGES.full,
  thresholds: { peak_db: number; null_db: number } = DETECTION_THRESHOLDS,
  signalToNoise?: SignalToNoise
): DetectedIssues {
  const window = { min_frequency_hz: range[0], max_frequency_hz: range[1] };
  const peaks = detectPeaks(fr, { ...window, threshold_db: thresholds.peak_db });
  const detectedNulls = detectNulls(fr, { ...window, threshold_db: thresholds.null_db });
  const nulls = signalToNoise ? markNoiseLimitedNulls(fr, detectedNulls, signalToNoise) : detectedNulls;

  const issues: DetectedIssue[] = [
    ...peaks.map(p => ({
      kind: 'peak' as const,
      frequency_hz: p.frequency_hz,
      magnitude_db: p.deviation_db,
      q_factor: p.q_factor,
      severity: p.severity
    })),
    ...nulls.map(n => ({
      kind: 'null' as const,
      frequency_hz: n.frequency_hz,
      magnitude_db: n.depth_db,
      q_factor: n.q_factor,
      severity: n.severity,
      ...(n.depth_is_lower_bound && { depth_is_lower_bound: true as const })
    }))
  ].sort((a, b) => a.frequency_hz - b.frequency_hz);

  const points_per_octave = resolutionOf(fr);
  const peaks_may_be_missed = points_per_octave < MIN_POINTS_PER_OCTAVE_FOR_PEAKS;

  return {
    peaks,
    nulls,
    list: {
      frequency_range_hz: [range[0], range[1]],
      thresholds: { peak_db: thresholds.peak_db, null_db: thresholds.null_db },
      points_per_octave,
      peaks_may_be_missed,
      ...(peaks_may_be_missed && { resolution_warning: lowResolutionWarning(points_per_octave) }),
      issues
    }
  };
}

/** The documented "peaks may be missed" warning for a measurement at `pointsPerOctave`. */
export function lowResolutionWarning(pointsPerOctave: number): string {
  return `Peaks may be missed: the measurement has ${pointsPerOctave} points per octave, ` +
    `below the ${MIN_POINTS_PER_OCTAVE_FOR_PEAKS} needed to resolve narrow peaks and nulls; ` +
    'some may be absent or shallower than they are. Re-export from REW at a higher resolution (e.g. 1/48 octave).';
}

/**
 * Calculate quick statistics for frequency bands
 */
export function calculateQuickStats(fr: FrequencyResponseData): {
  bass_avg_db: number;
  midrange_avg_db: number;
  treble_avg_db: number;
  variance_20_200hz_db: number;
  variance_200_2000hz_db: number;
  variance_2000_20000hz_db: number;
} {
  const bass = bandStats(fr, FREQUENCY_RANGES.bass);
  const midrange = bandStats(fr, FREQUENCY_RANGES.midrange);
  const treble = bandStats(fr, FREQUENCY_RANGES.treble);

  // The stored quick-stats keys still say "variance"; the value is the band range.
  return {
    bass_avg_db: bass.average_db,
    midrange_avg_db: midrange.average_db,
    treble_avg_db: treble.average_db,
    variance_20_200hz_db: bass.range_db,
    variance_200_2000hz_db: midrange.range_db,
    variance_2000_20000hz_db: treble.range_db
  };
}
