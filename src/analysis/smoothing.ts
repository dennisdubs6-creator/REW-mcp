/**
 * Fractional-octave smoothing
 */

/**
 * Smooth a magnitude response over a 1/`fraction` octave window centred on
 * each point, averaging power (not dB) as an analyser does.
 *
 * Frequencies must be ascending. Sparse data, where the window holds only the
 * point itself, comes back unchanged.
 */
export function smoothFractionalOctave(
  frequencies_hz: number[],
  spl_db: number[],
  fraction: number
): number[] {
  // Log-spaced data puts a point exactly on the window edge (4 steps at 96
  // points per octave for 1/12 octave). The margin keeps that point inside for
  // every centre; without it rounding decides, and the window size flickers.
  const halfWindow = Math.pow(2, 1 / (2 * fraction)) * (1 + 1e-9);
  const n = frequencies_hz.length;

  // Running sum of power, so each window is one subtraction
  const cumulativePower: number[] = [0];
  for (let i = 0; i < n; i++) {
    cumulativePower.push(cumulativePower[i] + Math.pow(10, spl_db[i] / 10));
  }

  const smoothed: number[] = [];
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < n; i++) {
    const minFreq = frequencies_hz[i] / halfWindow;
    const maxFreq = frequencies_hz[i] * halfWindow;
    while (frequencies_hz[lo] < minFreq) lo++;
    if (hi < i) hi = i;
    while (hi + 1 < n && frequencies_hz[hi + 1] <= maxFreq) hi++;

    const meanPower = (cumulativePower[hi + 1] - cumulativePower[lo]) / (hi - lo + 1);
    smoothed.push(10 * Math.log10(meanPower));
  }

  return smoothed;
}
