/**
 * Checks on a captured measurement before it is trusted as a channel.
 *
 * A sweep played from the wrong speaker gives a left and a right that are the
 * same measurement twice, which then reads as excellent symmetry. Repeated
 * sweeps of one speaker at one position differ by a few tenths of a dB; two
 * speakers differ by whole dB point to point, because each meets the room from
 * its own place.
 */

import type { FrequencyResponseData } from '../types/index.js';
import { levelAt } from './band-stats.js';

/** Band compared, Hz: above the noise-prone bottom and below where the microphone's direction matters. */
const COMPARED_BAND_HZ = [100, 8000] as const;
/** Fewest shared points for a comparison. */
const MIN_POINTS = 50;
/** Two measurements whose level-aligned difference scatters by less than this look like the same speaker, dB. */
export const SAME_SPEAKER_STD_DEV_DB = 0.5;

/**
 * Standard deviation of the point-to-point level difference of two responses
 * (a constant level offset does not count), dB. Undefined with too few shared
 * points to say.
 */
export function responseDifferenceStdDev(a: FrequencyResponseData, b: FrequencyResponseData): number | undefined {
  const differences: number[] = [];
  for (let i = 0; i < a.frequencies_hz.length; i++) {
    const f = a.frequencies_hz[i];
    if (f < COMPARED_BAND_HZ[0] || f > COMPARED_BAND_HZ[1]) continue;
    const other = levelAt(b, f);
    if (other !== undefined) differences.push(a.spl_db[i] - other);
  }
  if (differences.length < MIN_POINTS) return undefined;
  const mean = differences.reduce((sum, d) => sum + d, 0) / differences.length;
  return Math.sqrt(differences.reduce((sum, d) => sum + (d - mean) ** 2, 0) / (differences.length - 1));
}
