/**
 * Measured repeatability
 *
 * How much repeated sweeps of one position differ: the sample standard
 * deviation (N − 1), in dB, of level-aligned sweeps, per third-octave band.
 * The worst band is reported, never a median over frequency, which would
 * hide a band where the sweeps disagree (docs/analysis-rules.md, "Measured
 * repeatability").
 *
 * Validation reads the result from the averaged measurement: a change under
 * the larger of 1 dB and twice the standard deviation at a feature's
 * frequency is unchanged (`unchangedBoundDb()` in feature-matching.ts).
 */

import { alignSPL, findCommonFrequencyGrid, interpolateSPL } from './averaging.js';
import { FEATURE_MATCHING, REPEATABILITY } from './rules.js';
import type {
  FrequencyResponseData,
  MeasurementRepeatability,
  RepeatabilityBand,
  RepeatabilityOutlier,
  StoredMeasurement
} from '../types/index.js';

/** IEC 61260 nominal third-octave centres, 20 Hz to 20 kHz (band index −17 to 13 around 1 kHz). */
const NOMINAL_CENTRES_HZ = [
  20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800,
  1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000
];
const FIRST_BAND_INDEX = -17;

/** Third-octave bands (nominal centre and exact base-10 edges) within the configured range. */
function thirdOctaveBands(): Array<{ center_hz: number; low_hz: number; high_hz: number }> {
  return NOMINAL_CENTRES_HZ
    .map((center_hz, i) => {
      const exact = 1000 * Math.pow(10, (FIRST_BAND_INDEX + i) / 10);
      return { center_hz, low_hz: exact * Math.pow(10, -1 / 20), high_hz: exact * Math.pow(10, 1 / 20) };
    })
    .filter(b => b.center_hz >= REPEATABILITY.lowest_band_hz && b.center_hz <= REPEATABILITY.highest_band_hz);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function round(value: number, decimals = 3): number {
  const f = Math.pow(10, decimals);
  return Math.round(value * f) / f;
}

/** Level of each sweep at each frequency of their common grid that all of them cover. */
function levelsOnCommonGrid(sweeps: FrequencyResponseData[]): { grid: number[]; levels: number[][] } {
  const common = findCommonFrequencyGrid(sweeps);
  const grid: number[] = [];
  const levels: number[][] = sweeps.map(() => []);
  for (const freq of common) {
    const values = sweeps.map(s => interpolateSPL(s, freq));
    if (values.some(v => v === null)) continue;
    grid.push(freq);
    values.forEach((v, i) => levels[i].push(v!.spl));
  }
  return { grid, levels };
}

/** Sample variance (N − 1) of `values`. */
function sampleVariance(values: number[]): number {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return values.reduce((a, v) => a + (v - mean) * (v - mean), 0) / (values.length - 1);
}

/**
 * Repeatability of `sweeps`, repeated measurements of one position, each
 * level-aligned over `alignmentRangeHz` first (the same mean-level alignment
 * averaging uses). Null when fewer than two sweeps share at least one band.
 */
export function measureRepeatability(
  sweeps: FrequencyResponseData[],
  ids: string[],
  alignmentRangeHz: [number, number]
): MeasurementRepeatability | null {
  if (sweeps.length < 2) return null;
  const { aligned } = alignSPL(sweeps, alignmentRangeHz);
  const { grid, levels } = levelsOnCommonGrid(aligned);

  const bands: RepeatabilityBand[] = [];
  const deviationsByBand: Array<{ center_hz: number; deviations: number[] }> = [];
  for (const band of thirdOctaveBands()) {
    const indices = grid
      .map((f, i) => (f >= band.low_hz && f < band.high_hz ? i : -1))
      .filter(i => i >= 0);
    if (indices.length < REPEATABILITY.min_points_per_band) continue;

    let varianceSum = 0;
    const squaredDeviation = sweeps.map(() => 0);
    for (const p of indices) {
      const values = levels.map(l => l[p]);
      varianceSum += sampleVariance(values);
      const mid = median(values);
      values.forEach((v, i) => { squaredDeviation[i] += (v - mid) * (v - mid); });
    }
    bands.push({
      center_hz: band.center_hz,
      low_hz: round(band.low_hz, 1),
      high_hz: round(band.high_hz, 1),
      std_dev_db: round(Math.sqrt(varianceSum / indices.length)),
      points: indices.length
    });
    deviationsByBand.push({ center_hz: band.center_hz, deviations: squaredDeviation.map(s => Math.sqrt(s / indices.length)) });
  }
  if (bands.length === 0) return null;

  const worst = bands.reduce((a, b) => (b.std_dev_db > a.std_dev_db ? b : a));
  return {
    statistic: 'sample_std_dev_db',
    sweeps: sweeps.length,
    source_measurement_ids: [...ids],
    level_alignment_range_hz: [alignmentRangeHz[0], alignmentRangeHz[1]],
    bands,
    worst_band: { center_hz: worst.center_hz, std_dev_db: worst.std_dev_db },
    outliers: sweeps.length >= REPEATABILITY.outlier_min_sweeps ? outliersOf(ids, deviationsByBand) : []
  };
}

/**
 * Sweeps that, in some band, differ from the per-point median by more than
 * `outlier_min_db` and `outlier_factor` times the median difference of the
 * other sweeps; each named once, at its worst band.
 */
function outliersOf(ids: string[], byBand: Array<{ center_hz: number; deviations: number[] }>): RepeatabilityOutlier[] {
  const outliers: RepeatabilityOutlier[] = [];
  ids.forEach((id, i) => {
    let worst: RepeatabilityOutlier | null = null;
    for (const { center_hz, deviations } of byBand) {
      const others = deviations.filter((_, j) => j !== i);
      const bound = Math.max(REPEATABILITY.outlier_min_db, REPEATABILITY.outlier_factor * median(others));
      if (deviations[i] > bound && (!worst || deviations[i] > worst.deviation_db)) {
        worst = { measurement_id: id, band_center_hz: center_hz, deviation_db: round(deviations[i], 2) };
      }
    }
    if (worst) outliers.push(worst);
  });
  return outliers;
}

/** The band of `repeatability` that holds `frequencyHz`; null when none does. */
export function repeatabilityBandAt(repeatability: MeasurementRepeatability, frequencyHz: number): RepeatabilityBand | null {
  return repeatability.bands.find(b => frequencyHz >= b.low_hz && frequencyHz < b.high_hz) ?? null;
}

/**
 * The standard deviation at `frequencyHz`, dB: the largest among the
 * measurements' repeatability that covers it (a before/after pair is as
 * uncertain as its less repeatable side). Null when none covers it.
 */
export function stdDevAt(repeatability: MeasurementRepeatability[], frequencyHz: number): number | null {
  const values = repeatability
    .map(r => repeatabilityBandAt(r, frequencyHz)?.std_dev_db)
    .filter((v): v is number => v !== undefined);
  return values.length > 0 ? Math.max(...values) : null;
}

/** The largest standard deviation over the bands overlapping `range`, dB; null when none is known. */
export function worstStdDevIn(repeatability: MeasurementRepeatability[], range: readonly [number, number]): number | null {
  const values = repeatability.flatMap(r =>
    r.bands.filter(b => b.high_hz > range[0] && b.low_hz <= range[1]).map(b => b.std_dev_db)
  );
  return values.length > 0 ? Math.max(...values) : null;
}

/** The unchanged bound for a standard deviation: the larger of 1 dB and twice it. */
export function boundForStdDev(stdDevDb: number | null): number {
  return stdDevDb === null
    ? FEATURE_MATCHING.unchanged_db
    : Math.max(FEATURE_MATCHING.unchanged_db, FEATURE_MATCHING.repeatability_factor * stdDevDb);
}

/** Notes for a repeatability result: few sweeps, outliers, what repeats without re-seating measure. */
export function repeatabilityNotes(repeatability: MeasurementRepeatability): string[] {
  const notes: string[] = [];
  if (repeatability.sweeps === 2) {
    notes.push('The repeatability estimate rests on two sweeps: a standard deviation from two values is very uncertain. Take at least three, ideally five, repeats.');
  }
  for (const o of repeatability.outliers) {
    notes.push(`Sweep ${o.measurement_id} is an outlier: it differs from the others by ${o.deviation_db.toFixed(1)} dB around ${o.band_center_hz} Hz, ` +
      'much more than they differ among themselves. Check it (a moved microphone, a noise burst) and consider re-measuring without it.');
  }
  notes.push('Repeats without re-seating the microphone measure noise and system repeatability, not how much a small change of position moves the response.');
  return notes;
}

/** The measured repeatability the measurements carry (stored by `rew_average_measurements` for repeats). */
export function measuredRepeatability(...measurements: Array<StoredMeasurement | undefined>): MeasurementRepeatability[] {
  return measurements
    .map(m => m?.repeatability)
    .filter((r): r is MeasurementRepeatability => r !== undefined);
}

/**
 * How the unchanged bound was set, for the texts: "twice the measured
 * repeatability (…)" or "an assumed 1 dB repeatability (not measured)".
 */
export function repeatabilityPhrase(boundDb: number, stdDevDb: number | null): string {
  if (stdDevDb === null) {
    return `the assumed ${FEATURE_MATCHING.unchanged_db} dB measurement repeatability (not measured)`;
  }
  if (boundDb > FEATURE_MATCHING.unchanged_db) {
    return `${boundDb.toFixed(1)} dB, twice the measured repeatability (standard deviation ${stdDevDb.toFixed(2)} dB) at this frequency`;
  }
  return `the ${FEATURE_MATCHING.unchanged_db} dB minimum (measured repeatability here is a standard deviation of ${stdDevDb.toFixed(2)} dB)`;
}
