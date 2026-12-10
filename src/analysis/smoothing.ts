/**
 * Fractional-octave power smoothing.
 * NaN-safe (non-finite samples are skipped instead of poisoning prefix sums)
 * and shifted by max SPL to avoid floating-point overflow/underflow.
 */

import type { FrequencyResponseData } from "./types.js";

export function smoothFractionalOctave(
  fr: FrequencyResponseData,
  fraction: number,
): FrequencyResponseData {
  const { frequencies_hz, spl_db } = fr;
  const n = Math.min(frequencies_hz.length, spl_db.length);
  if (n === 0 || !(fraction > 0)) return fr;

  let maxDb = -Infinity;
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(spl_db[i]) && spl_db[i] > maxDb) {
      maxDb = spl_db[i];
    }
  }
  if (!Number.isFinite(maxDb)) return fr;

  const halfWindow = Math.pow(2, 1 / (2 * fraction));
  const prefixPower = new Float64Array(n + 1);
  const prefixCount = new Int32Array(n + 1);

  for (let i = 0; i < n; i++) {
    const db = spl_db[i];
    if (Number.isFinite(db) && frequencies_hz[i] > 0) {
      prefixPower[i + 1] = prefixPower[i] + Math.pow(10, (db - maxDb) / 10);
      prefixCount[i + 1] = prefixCount[i] + 1;
    } else {
      prefixPower[i + 1] = prefixPower[i];
      prefixCount[i + 1] = prefixCount[i];
    }
  }

  const smoothed = new Array<number>(n);
  let lo = 0;
  let hi = 0;

  for (let i = 0; i < n; i++) {
    const f = frequencies_hz[i];
    if (!Number.isFinite(f) || f <= 0) {
      smoothed[i] = spl_db[i];
      continue;
    }
    const minFreq = f / halfWindow;
    const maxFreq = f * halfWindow;
    while (lo < n && frequencies_hz[lo] < minFreq) lo++;
    if (hi < i) hi = i;
    while (hi + 1 < n && frequencies_hz[hi + 1] <= maxFreq) hi++;

    const count = prefixCount[hi + 1] - prefixCount[lo];
    if (count <= 0) {
      smoothed[i] = spl_db[i];
    } else {
      const meanRelPower = (prefixPower[hi + 1] - prefixPower[lo]) / count;
      smoothed[i] = maxDb + 10 * Math.log10(Math.max(meanRelPower, 1e-30));
    }
  }

  return {
    frequencies_hz: frequencies_hz.slice(0, n),
    spl_db: smoothed,
    phase_degrees: fr.phase_degrees.slice(0, n),
    smoothing: fr.smoothing,
    unit: fr.unit,
  };
}
