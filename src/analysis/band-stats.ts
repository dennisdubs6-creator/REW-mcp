/**
 * Band statistics
 *
 * The one implementation of band average, band range (max − min SPL; this is
 * what older outputs called "variance") and left/right deviation.
 */

import type { FrequencyResponseData } from '../types/index.js';
import { BAND_COVERAGE, type FrequencyRange } from './rules.js';

export interface BandStats {
  /** Mean SPL of the points inside the band. */
  average_db: number;
  /** Max − min SPL inside the band. */
  range_db: number;
  /** Number of points inside the band. */
  count: number;
}

/** Average, range and point count of `fr` between `minHz` and `maxHz` (inclusive). Zeros when empty. */
export function bandStats(fr: FrequencyResponseData, [minHz, maxHz]: FrequencyRange): BandStats {
  const { frequencies_hz, spl_db } = fr;
  let sum = 0;
  let max = -Infinity;
  let min = Infinity;
  let count = 0;

  for (let i = 0; i < frequencies_hz.length; i++) {
    if (frequencies_hz[i] >= minHz && frequencies_hz[i] <= maxHz) {
      const v = spl_db[i];
      sum += v;
      if (v > max) max = v;
      if (v < min) min = v;
      count++;
    }
  }

  if (count === 0) return { average_db: 0, range_db: 0, count: 0 };
  return { average_db: sum / count, range_db: max - min, count };
}

/** Range (max − min SPL) of `fr` in a band; 0 when the band holds no points. */
export function bandRangeDb(fr: FrequencyResponseData, range: FrequencyRange): number {
  return bandStats(fr, range).range_db;
}

/**
 * The part of a band both measurements cover, on which they can be compared
 * like for like; null when it is too little to speak for the band
 * (`BAND_COVERAGE`), or when either has too few points in it.
 */
export function sharedBand(a: FrequencyResponseData, b: FrequencyResponseData, [minHz, maxHz]: FrequencyRange): FrequencyRange | null {
  if (a.frequencies_hz.length === 0 || b.frequencies_hz.length === 0) return null;
  const from = Math.max(minHz, a.frequencies_hz[0], b.frequencies_hz[0]);
  const to = Math.min(maxHz, a.frequencies_hz[a.frequencies_hz.length - 1], b.frequencies_hz[b.frequencies_hz.length - 1]);
  if (to <= from || Math.log(to / from) / Math.log(maxHz / minHz) < BAND_COVERAGE.min_octave_fraction) return null;
  const shared: FrequencyRange = [from, to];
  return [a, b].every(fr => bandStats(fr, shared).count >= BAND_COVERAGE.min_points) ? shared : null;
}

/**
 * SPL of `fr` at `frequencyHz`, interpolated linearly in log-frequency.
 * Undefined outside the measured range.
 */
export function levelAt(fr: FrequencyResponseData, frequencyHz: number): number | undefined {
  const { frequencies_hz: f, spl_db: spl } = fr;
  const n = f.length;
  if (n === 0 || frequencyHz < f[0] || frequencyHz > f[n - 1]) return undefined;

  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (f[mid] <= frequencyHz) lo = mid;
    else hi = mid;
  }
  if (f[lo] === frequencyHz || hi === lo) return spl[lo];
  if (f[hi] === frequencyHz) return spl[hi];

  const t = Math.log(frequencyHz / f[lo]) / Math.log(f[hi] / f[lo]);
  return spl[lo] + t * (spl[hi] - spl[lo]);
}

export interface ChannelDeviation {
  /** Largest |left − right| at any left-channel frequency in the band. */
  max_deviation_db: number;
  /** |mean(left) − mean(right)| over the band, each on its own grid. */
  level_offset_db: number;
  /** Left-channel points compared. */
  points_compared: number;
}

/**
 * Left/right deviation in a band. The right channel is read at each left
 * frequency by interpolation, so channels measured on different grids compare.
 */
export function channelDeviation(
  left: FrequencyResponseData,
  right: FrequencyResponseData,
  range: FrequencyRange
): ChannelDeviation {
  const [minHz, maxHz] = range;
  let max = 0;
  let compared = 0;

  for (let i = 0; i < left.frequencies_hz.length; i++) {
    const freq = left.frequencies_hz[i];
    if (freq < minHz || freq > maxHz) continue;
    const r = levelAt(right, freq);
    if (r === undefined) continue;
    compared++;
    const d = Math.abs(left.spl_db[i] - r);
    if (d > max) max = d;
  }

  const l = bandStats(left, range);
  const r = bandStats(right, range);
  const level_offset_db = l.count > 0 && r.count > 0 ? Math.abs(l.average_db - r.average_db) : 0;

  return { max_deviation_db: max, level_offset_db, points_compared: compared };
}

/** Left − right differences at each left-channel frequency in `range` (right interpolated). */
function channelDifferences(
  left: FrequencyResponseData,
  right: FrequencyResponseData,
  [minHz, maxHz]: FrequencyRange
): number[] {
  const differences: number[] = [];
  for (let i = 0; i < left.frequencies_hz.length; i++) {
    const freq = left.frequencies_hz[i];
    if (freq < minHz || freq > maxHz) continue;
    const r = levelAt(right, freq);
    if (r !== undefined) differences.push(left.spl_db[i] - r);
  }
  return differences;
}

/**
 * Broadband left/right level offset: the median of left − right over `range`
 * (positive when left is louder). The median ignores narrow frequency-dependent
 * differences, so it is the part a level trim corrects. Undefined when the
 * channels share no points in the range.
 */
export function broadbandLevelOffset(
  left: FrequencyResponseData,
  right: FrequencyResponseData,
  range: FrequencyRange
): number | undefined {
  const differences = channelDifferences(left, right, range).sort((a, b) => a - b);
  const n = differences.length;
  if (n === 0) return undefined;
  const mid = n >> 1;
  return n % 2 ? differences[mid] : (differences[mid - 1] + differences[mid]) / 2;
}

/**
 * Largest |left − right − offsetDb| in `range`: the frequency-dependent
 * left/right deviation once a broadband offset is taken out. 0 when empty.
 */
export function deviationAfterOffset(
  left: FrequencyResponseData,
  right: FrequencyResponseData,
  range: FrequencyRange,
  offsetDb: number
): number {
  return channelDifferences(left, right, range).reduce((max, d) => Math.max(max, Math.abs(d - offsetDb)), 0);
}
