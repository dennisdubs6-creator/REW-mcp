/**
 * Fractional-octave smoothing
 *
 * An unsmoothed sweep holds tens of thousands of points whose fine structure
 * (comb filtering, noise) is not audible and is not a room problem. Analysis
 * that looks for peaks, nulls or rolloff smooths the response first.
 */

import type { FrequencyResponseData } from '../types/index.js';

/**
 * Smooth SPL over a window of 1/fraction octave centred on each point,
 * averaging power. Frequencies must ascend. Phase is passed through.
 *
 * Points spaced wider than the window are returned unchanged, so already
 * smoothed or coarse data is not smoothed twice.
 */
export function smoothFractionalOctave(
  fr: FrequencyResponseData,
  fraction: number
): FrequencyResponseData {
  const { frequencies_hz, spl_db } = fr;
  const n = frequencies_hz.length;
  if (n === 0 || !(fraction > 0)) return fr;

  const halfWindow = Math.pow(2, 1 / (2 * fraction));

  // prefix[i] = summed power of points 0..i-1
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    prefix[i + 1] = prefix[i] + Math.pow(10, spl_db[i] / 10);
  }

  const smoothed = new Array<number>(n);
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < n; i++) {
    const minFreq = frequencies_hz[i] / halfWindow;
    const maxFreq = frequencies_hz[i] * halfWindow;
    while (frequencies_hz[lo] < minFreq) lo++;
    if (hi < i) hi = i;
    while (hi + 1 < n && frequencies_hz[hi + 1] <= maxFreq) hi++;

    const meanPower = (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1);
    smoothed[i] = 10 * Math.log10(Math.max(meanPower, 1e-30));
  }

  return {
    frequencies_hz,
    spl_db: smoothed,
    phase_degrees: fr.phase_degrees
  };
}
