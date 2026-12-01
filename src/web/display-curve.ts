/**
 * A frequency response as the web app draws it: the measured points, or a
 * fractional-octave smoothing of them, cut down to what a screen can show.
 *
 * For drawing only. Every analysis reads the measurement itself, never this
 * curve, so a smoothing chosen in the browser changes no finding.
 */

/** Smoothing the chart offers. `none` is the measurement as it is. */
export const DISPLAY_SMOOTHINGS = ['none', '1/12', '1/6', '1/3'] as const;

export type DisplaySmoothing = (typeof DISPLAY_SMOOTHINGS)[number];

/** Frequencies drawn, Hz: the audible range with a little margin. */
export const DISPLAY_RANGE_HZ: readonly [number, number] = [10, 24000];

/** Most points returned. More are thinned per column, keeping each column's lowest and highest point. */
export const MAX_DISPLAY_POINTS = 2400;

export interface DisplayCurve {
  frequencies_hz: number[];
  spl_db: number[];
  smoothing: DisplaySmoothing;
  /** Measured points in the drawn range, before any thinning. */
  measured_points: number;
}

/** Octave fraction N of a `1/N` smoothing; undefined for `none`. */
function octaveFraction(smoothing: DisplaySmoothing): number | undefined {
  return smoothing === 'none' ? undefined : Number(smoothing.slice(2));
}

/**
 * Power average over a window 1/N octave wide, centred on each point.
 * Each point is weighted by the log-frequency span it stands for, so
 * linearly and logarithmically spaced data give the same curve.
 */
function smooth(frequencies: number[], levels: number[], fraction: number): number[] {
  const count = frequencies.length;
  const logF = frequencies.map(f => Math.log2(f));
  const weight = logF.map((_, i) => {
    const below = i > 0 ? logF[i] - logF[i - 1] : logF[1] - logF[0];
    const above = i < count - 1 ? logF[i + 1] - logF[i] : below;
    return (below + above) / 2;
  });
  const power = levels.map(db => Math.pow(10, db / 10));
  const half = 1 / (2 * fraction);
  const out: number[] = new Array<number>(count);
  let lo = 0;
  let hi = 0;
  let sumPower = 0;
  let sumWeight = 0;
  for (let i = 0; i < count; i++) {
    while (hi < count && logF[hi] <= logF[i] + half) {
      sumPower += weight[hi] * power[hi];
      sumWeight += weight[hi];
      hi++;
    }
    while (logF[lo] < logF[i] - half) {
      sumPower -= weight[lo] * power[lo];
      sumWeight -= weight[lo];
      lo++;
    }
    out[i] = sumWeight > 0 ? 10 * Math.log10(sumPower / sumWeight) : levels[i];
  }
  return out;
}

/** At most `MAX_DISPLAY_POINTS`: per log-frequency column, the lowest and the highest point, in frequency order. */
function thin(frequencies: number[], levels: number[]): { frequencies: number[]; levels: number[] } {
  if (frequencies.length <= MAX_DISPLAY_POINTS) return { frequencies, levels };
  const columns = MAX_DISPLAY_POINTS / 2;
  const logLow = Math.log(frequencies[0]);
  const logSpan = Math.log(frequencies[frequencies.length - 1]) - logLow;
  const kept: number[] = [];
  let column = -1;
  let low = -1;
  let high = -1;
  const flush = (): void => {
    if (low < 0) return;
    kept.push(...(low === high ? [low] : [Math.min(low, high), Math.max(low, high)]));
  };
  frequencies.forEach((f, i) => {
    const c = Math.min(columns - 1, Math.floor(((Math.log(f) - logLow) / logSpan) * columns));
    if (c !== column) {
      flush();
      column = c;
      low = i;
      high = i;
      return;
    }
    if (levels[i] < levels[low]) low = i;
    if (levels[i] > levels[high]) high = i;
  });
  flush();
  return { frequencies: kept.map(i => frequencies[i]), levels: kept.map(i => levels[i]) };
}

/**
 * The curve to draw for a frequency response.
 *
 * Points outside {@link DISPLAY_RANGE_HZ} and points without a finite level
 * are left out. An empty response gives an empty curve.
 */
export function displayCurve(
  response: { frequencies_hz: number[]; spl_db: number[] },
  smoothing: DisplaySmoothing = 'none'
): DisplayCurve {
  const frequencies: number[] = [];
  const levels: number[] = [];
  response.frequencies_hz.forEach((f, i) => {
    const db = response.spl_db[i];
    if (!Number.isFinite(f) || !Number.isFinite(db) || f < DISPLAY_RANGE_HZ[0] || f > DISPLAY_RANGE_HZ[1]) return;
    // Strictly rising frequencies only: the smoothing window and the drawing both assume them
    if (frequencies.length > 0 && f <= frequencies[frequencies.length - 1]) return;
    frequencies.push(f);
    levels.push(db);
  });
  const fraction = octaveFraction(smoothing);
  const drawn = fraction !== undefined && frequencies.length > 1 ? smooth(frequencies, levels, fraction) : levels;
  const thinned = thin(frequencies, drawn);
  return {
    frequencies_hz: thinned.frequencies.map(f => Number(f.toFixed(3))),
    spl_db: thinned.levels.map(db => Number(db.toFixed(2))),
    smoothing,
    measured_points: frequencies.length
  };
}
