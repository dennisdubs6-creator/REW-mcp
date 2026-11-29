/**
 * Synthetic frequency-response measurements with known ground truth.
 *
 * The response is evaluated analytically (s-domain, no sampling-rate warping)
 * as a product of complex transfer functions, so magnitude and phase agree and
 * every feature's depth and Q are exact by construction.
 */

import { createSeededRandom } from './prng.js';
import type {
  CrossoverFilterSpec,
  FeatureSpec,
  FrequencyResponseFixture,
  FrequencyResponseSpec,
  IngestMetadata,
  MeasurementLabel
} from './types.js';

const DEFAULTS = {
  startHz: 20,
  endHz: 20000,
  pointsPerOctave: 48,
  levelDb: 75
} as const;

/** Written precision of the export columns. */
const FREQUENCY_DECIMALS = 4;
const SPL_DECIMALS = 4;
const PHASE_DECIMALS = 3;

interface Complex {
  re: number;
  im: number;
}

const multiply = (a: Complex, b: Complex): Complex => ({
  re: a.re * b.re - a.im * b.im,
  im: a.re * b.im + a.im * b.re
});

const divide = (a: Complex, b: Complex): Complex => {
  const denominator = b.re * b.re + b.im * b.im;
  return {
    re: (a.re * b.re + a.im * b.im) / denominator,
    im: (a.im * b.re - a.re * b.im) / denominator
  };
};

/** A peak of `depthDb` at `frequencyHz` with quality factor `q` (half-depth bandwidth). */
export function peakAt(frequencyHz: number, depthDb: number, q: number): FeatureSpec {
  return { kind: 'peak', frequencyHz, depthDb, q };
}

/** A null (dip) of `depthDb` below the baseline at `frequencyHz` with quality factor `q`. */
export function nullAt(frequencyHz: number, depthDb: number, q: number): FeatureSpec {
  return { kind: 'null', frequencyHz, depthDb, q };
}

/** Complex response of one parametric feature at `frequencyHz`. */
function featureResponse(feature: FeatureSpec, frequencyHz: number): Complex {
  const gainDb = feature.kind === 'peak' ? feature.depthDb : -feature.depthDb;
  const a = Math.pow(10, gainDb / 40);
  const w = frequencyHz / feature.frequencyHz;
  const real = 1 - w * w;
  return divide({ re: real, im: (w * a) / feature.q }, { re: real, im: w / (a * feature.q) });
}

/** Complex response of a Butterworth section of order `order` (normalised frequency `w`). */
function butterworthResponse(order: number, w: number, type: 'highpass' | 'lowpass'): Complex {
  let result: Complex = { re: 1, im: 0 };
  for (let k = 1; k <= order; k++) {
    const angle = (Math.PI * (2 * k + order - 1)) / (2 * order);
    const pole: Complex = { re: Math.cos(angle), im: Math.sin(angle) };
    const minusPole: Complex = { re: -pole.re, im: -pole.im };
    if (type === 'lowpass') {
      // (-p) / (jw - p)
      result = multiply(result, divide(minusPole, { re: -pole.re, im: w - pole.im }));
    } else {
      // (-p·jw) / (1 - p·jw)
      const pJw = multiply(pole, { re: 0, im: w });
      result = multiply(result, divide({ re: -pJw.re, im: -pJw.im }, { re: 1 - pJw.re, im: -pJw.im }));
    }
  }
  return result;
}

/** Complex response of a crossover filter. */
function crossoverResponse(
  filter: CrossoverFilterSpec,
  frequencyHz: number,
  type: 'highpass' | 'lowpass'
): Complex {
  const order = filter.order ?? 4;
  const alignment = filter.alignment ?? 'linkwitz-riley';
  const w = frequencyHz / filter.frequencyHz;
  if (alignment === 'butterworth') {
    return butterworthResponse(order, w, type);
  }
  if (order % 2 !== 0) {
    throw new Error(`Linkwitz-Riley filters need an even order, got ${order}`);
  }
  const half = butterworthResponse(order / 2, w, type);
  return multiply(half, half);
}

/** Log2 of frequency relative to the 1 kHz pivot. */
const octavesFrom1k = (frequencyHz: number): number => Math.log2(frequencyHz / 1000);

/** Noise-free model: magnitude (dB) and unwrapped phase (degrees), with or without features. */
function evaluateModel(
  spec: FrequencyResponseSpec,
  frequencyHz: number,
  includeFeatures: boolean
): { levelDb: number; phaseDeg: number } {
  let response: Complex = { re: 1, im: 0 };
  if (includeFeatures) {
    for (const feature of spec.features ?? []) {
      response = multiply(response, featureResponse(feature, frequencyHz));
    }
  }
  if (spec.highpass) response = multiply(response, crossoverResponse(spec.highpass, frequencyHz, 'highpass'));
  if (spec.lowpass) response = multiply(response, crossoverResponse(spec.lowpass, frequencyHz, 'lowpass'));

  const magnitudeDb = 10 * Math.log10(response.re * response.re + response.im * response.im);
  const octaves = octavesFrom1k(frequencyHz);
  let levelDb = (spec.levelDb ?? DEFAULTS.levelDb) + magnitudeDb + (spec.tiltDbPerOctave ?? 0) * octaves;
  if (spec.ripple) {
    const cycles = spec.ripple.cyclesPerOctave ?? 3;
    const phaseRad = ((spec.ripple.phaseDeg ?? 0) * Math.PI) / 180;
    levelDb += spec.ripple.amplitudeDb * Math.sin(2 * Math.PI * cycles * octaves + phaseRad);
  }

  let phaseDeg = (Math.atan2(response.im, response.re) * 180) / Math.PI;
  if (typeof spec.phase === 'object') phaseDeg -= 360 * frequencyHz * (spec.phase.delayMs / 1000);
  if (spec.invertPolarity) phaseDeg += 180;
  return { levelDb, phaseDeg };
}

/** Wrap degrees into (-180, 180]. */
function wrapDegrees(deg: number): number {
  const wrapped = ((((deg + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 ? 180 : wrapped;
}

const round = (value: number, decimals: number): number => Number(value.toFixed(decimals));

/** Log-spaced frequency grid, `startHz · 2^(i/ppo)` up to `endHz`. */
export function logFrequencyGrid(startHz: number, endHz: number, pointsPerOctave: number): number[] {
  if (!(startHz > 0) || !(endHz >= startHz) || !(pointsPerOctave > 0)) {
    throw new Error(`Invalid frequency grid: ${startHz}..${endHz} Hz at ${pointsPerOctave} PPO`);
  }
  const count = Math.floor(Math.log2(endHz / startHz) * pointsPerOctave + 1e-9) + 1;
  return Array.from({ length: count }, (_, i) => startHz * Math.pow(2, i / pointsPerOctave));
}

/** Ingest metadata from fixture labels (defaults: speaker `L`, condition `fixture`). */
export function toIngestMetadata(label: MeasurementLabel): IngestMetadata {
  const metadata: IngestMetadata = {
    speaker_id: label.speakerId ?? 'L',
    condition: label.condition ?? 'fixture'
  };
  if (label.micPositionId !== undefined) metadata.mic_position_id = label.micPositionId;
  if (label.notes !== undefined) metadata.notes = label.notes;
  return metadata;
}

const formatRangeHz = (hz: number): string =>
  hz.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/**
 * Build a frequency-response measurement exported as REW text
 * (docs/file-formats.md section 1).
 *
 * @example
 * const fr = buildFrequencyResponse({ features: [peakAt(50, 10, 2), nullAt(120, 15, 8)] });
 * fr.baselineAt(120) - fr.levelAt(120); // 15 (true depth)
 */
export function buildFrequencyResponse(spec: FrequencyResponseSpec = {}): FrequencyResponseFixture {
  const startHz = spec.startHz ?? DEFAULTS.startHz;
  const endHz = spec.endHz ?? DEFAULTS.endHz;
  const grid = logFrequencyGrid(startHz, endHz, spec.pointsPerOctave ?? DEFAULTS.pointsPerOctave);
  const phaseMode = spec.phase ?? 'none';
  const random = spec.noise ? createSeededRandom(spec.noise.seed ?? 1) : null;

  const frequencies_hz: number[] = [];
  const spl_db: number[] = [];
  const phase_degrees: number[] = [];
  for (const frequencyHz of grid) {
    const model = evaluateModel(spec, frequencyHz, true);
    const noiseDb = random && spec.noise ? spec.noise.stdDb * random.gaussian() : 0;
    frequencies_hz.push(round(frequencyHz, FREQUENCY_DECIMALS));
    spl_db.push(round(model.levelDb + noiseDb, SPL_DECIMALS));
    phase_degrees.push(phaseMode === 'none' ? 0 : round(wrapDegrees(model.phaseDeg), PHASE_DECIMALS));
  }

  return {
    kind: 'frequency_response',
    spec,
    metadata: toIngestMetadata(spec),
    frequencies_hz,
    spl_db,
    phase_degrees,
    levelAt: (frequencyHz: number): number => evaluateModel(spec, frequencyHz, true).levelDb,
    baselineAt: (frequencyHz: number): number => evaluateModel(spec, frequencyHz, false).levelDb,
    text: frequencyResponseText(spec, startHz, endHz, { frequencies_hz, spl_db, phase_degrees })
  };
}

/**
 * Round a frequency-response point to the precision the export writes
 * (frequency, SPL and phase in that order).
 */
export function roundFrequencyResponsePoint(
  frequencyHz: number,
  splDb: number,
  phaseDeg: number
): [number, number, number] {
  return [round(frequencyHz, FREQUENCY_DECIMALS), round(splDb, SPL_DECIMALS), round(wrapDegrees(phaseDeg), PHASE_DECIMALS)];
}

/** REW "Export measurement as text" content for already-rounded columns. */
export function frequencyResponseText(
  label: MeasurementLabel,
  startHz: number,
  endHz: number,
  columns: { frequencies_hz: number[]; spl_db: number[]; phase_degrees: number[] }
): string {
  const metadata = toIngestMetadata(label);
  const header = [
    '* Freq(Hz) SPL(dB) Phase(degrees)',
    `* Measurement: ${label.name ?? `Synthetic ${metadata.speaker_id} ${metadata.condition}`}`,
    '* Dated: 20-Jan-2024 14:30:00',
    '* Source: Synthetic ground-truth fixture',
    '* Excitation: 256k Log Swept Sine',
    `* Response measured over: ${formatRangeHz(startHz)} to ${formatRangeHz(endHz)} Hz`
  ];
  if (label.notes !== undefined) header.push(`* Note: ${label.notes}`);
  const { frequencies_hz, spl_db, phase_degrees } = columns;
  const rows = frequencies_hz.map(
    (f, i) =>
      `${f.toFixed(FREQUENCY_DECIMALS)} ${spl_db[i].toFixed(SPL_DECIMALS)} ${phase_degrees[i].toFixed(PHASE_DECIMALS)}`
  );
  return [...header, ...rows].join('\n') + '\n';
}
