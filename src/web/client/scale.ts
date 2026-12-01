/**
 * The arithmetic of the response chart: axes, ticks, reading a level off a
 * curve, and how numbers are written. No DOM, so it is tested directly.
 */

/** The frequency spans the chart offers, Hz. `bass` is where the checkup looks for peaks and nulls. */
export const CHART_RANGES = {
  bass: [20, 500],
  full: [20, 20000]
} as const satisfies Record<string, readonly [number, number]>;

export type ChartRange = keyof typeof CHART_RANGES;

export interface Curve {
  frequencies_hz: number[];
  spl_db: number[];
}

/** Where a frequency sits between `low` and `high` on a log axis: 0 at `low`, 1 at `high`. */
export function logPosition(hz: number, low: number, high: number): number {
  return (Math.log(hz) - Math.log(low)) / (Math.log(high) - Math.log(low));
}

/** The frequency at a position on the same axis; the inverse of {@link logPosition}. */
export function frequencyAt(position: number, low: number, high: number): number {
  return Math.exp(Math.log(low) + position * (Math.log(high) - Math.log(low)));
}

/** Gridlines of a log frequency axis: 1, 2 and 5 of each decade carry a label, the rest are fainter. */
export function frequencyTicks(low: number, high: number): { major: number[]; minor: number[] } {
  const major: number[] = [];
  const minor: number[] = [];
  for (let exponent = Math.floor(Math.log10(low)); Math.pow(10, exponent) <= high; exponent++) {
    for (let k = 1; k <= 9; k++) {
      // Rounded, so 3 × 10 is 30 and not 30.000000000000004
      const f = Number((k * Math.pow(10, exponent)).toPrecision(12));
      if (f < low || f > high) continue;
      (k === 1 || k === 2 || k === 5 ? major : minor).push(f);
    }
  }
  return { major, minor };
}

/** "45", "120", "1k", "2.5k". */
export function formatHz(hz: number): string {
  if (hz >= 1000) return `${Number((hz / 1000).toFixed(hz >= 10000 ? 1 : 2))}k`;
  return `${Number(hz.toFixed(hz < 100 ? 1 : 0))}`;
}

/**
 * The level of a curve at a frequency, dB, interpolated in log frequency.
 * Undefined outside the curve: a level is never extended past the data.
 */
export function levelAt(curve: Curve, hz: number): number | undefined {
  const f = curve.frequencies_hz;
  const last = f.length - 1;
  if (last < 0 || hz < f[0] || hz > f[last]) return undefined;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (f[mid] <= hz) lo = mid;
    else hi = mid;
  }
  if (f[lo] === hz || lo === hi) return curve.spl_db[lo];
  const t = (Math.log(hz) - Math.log(f[lo])) / (Math.log(f[hi]) - Math.log(f[lo]));
  return curve.spl_db[lo] + t * (curve.spl_db[hi] - curve.spl_db[lo]);
}

export interface DbAxis {
  low: number;
  high: number;
  step: number;
  ticks: number[];
}

/**
 * A dB axis that holds every curve between `low` and `high` Hz: padded, on
 * whole steps of 5, 10 or 20 dB, and at least 30 dB tall so a flat response
 * is not stretched to look rough. Undefined when no curve has a point there.
 */
export function dbAxis(curves: Curve[], low: number, high: number): DbAxis | undefined {
  let min = Infinity;
  let max = -Infinity;
  for (const curve of curves) {
    curve.frequencies_hz.forEach((f, i) => {
      const db = curve.spl_db[i];
      if (f < low || f > high || !Number.isFinite(db)) return;
      min = Math.min(min, db);
      max = Math.max(max, db);
    });
  }
  if (!(min <= max)) return undefined;
  const MIN_SPAN = 30;
  if (max - min < MIN_SPAN) {
    const middle = (max + min) / 2;
    min = middle - MIN_SPAN / 2;
    max = middle + MIN_SPAN / 2;
  }
  const span = max - min;
  const step = span <= 40 ? 5 : span <= 80 ? 10 : 20;
  const pad = 0.05 * span;
  const axisLow = Math.floor((min - pad) / step) * step;
  const axisHigh = Math.ceil((max + pad) / step) * step;
  const ticks: number[] = [];
  for (let db = axisLow; db <= axisHigh + 1e-9; db += step) ticks.push(db);
  return { low: axisLow, high: axisHigh, step, ticks };
}
