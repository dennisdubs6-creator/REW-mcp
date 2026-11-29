/**
 * Synthetic impulse-response measurements with known ground truth, exported in
 * either REW impulse-response text format (docs/file-formats.md section 2).
 */

import { createSeededRandom } from './prng.js';
import { toIngestMetadata } from './frequency-response.js';
import type {
  ImpulseResponseFixture,
  ImpulseResponseFormat,
  ImpulseResponseSpec,
  ImpulseResponseTruth
} from './types.js';

/** Value written on Format A's "Peak value before normalisation" line. */
const PEAK_VALUE_BEFORE_NORMALISATION = 4.33353241533041e-4;
const LN_1000 = Math.log(1000);

/**
 * Format a number the way Java's `Double.toString` does (REW is a Java app):
 * plain decimal in [1e-3, 1e7), otherwise `d.dddE-n`; always with a fraction.
 */
export function formatJavaDouble(value: number): string {
  if (value === 0) return '0.0';
  const magnitude = Math.abs(value);
  if (magnitude >= 1e-3 && magnitude < 1e7) {
    const plain = String(value);
    return plain.includes('.') ? plain : `${plain}.0`;
  }
  return toJavaExponential(value.toExponential());
}

/**
 * Format a sample the way Java's `Float.toString` does, to 8 significant digits:
 * plain decimal in [1e-3, 1e7), otherwise `d.dddddddE-n` (e.g. `-3.1990022E-4`).
 */
export function formatJavaFloat(value: number): string {
  if (value === 0) return '0.0';
  const magnitude = Math.abs(value);
  if (magnitude >= 1e-3 && magnitude < 1e7) {
    const plain = String(Number(value.toPrecision(8)));
    return plain.includes('.') ? plain : `${plain}.0`;
  }
  return toJavaExponential(value.toExponential(7));
}

/** Turn JS exponential notation (`2.50e-5`, `1e+7`) into Java's (`2.5E-5`, `1.0E7`). */
function toJavaExponential(jsExponential: string): string {
  const [mantissa, exponent] = jsExponential.split('e');
  let digits = mantissa.includes('.') ? mantissa.replace(/0+$/, '') : `${mantissa}.`;
  if (digits.endsWith('.')) digits += '0';
  return `${digits}E${Number(exponent)}`;
}

/** Apply a cascade of digital Butterworth low-pass biquads (bilinear transform), in place. */
function applyButterworthLowpass(samples: number[], sampleRateHz: number, cutoffHz: number, order: number): void {
  if (order < 2 || order % 2 !== 0) {
    throw new Error(`Low-pass order must be even and >= 2, got ${order}`);
  }
  const w0 = (2 * Math.PI * cutoffHz) / sampleRateHz;
  const cosW0 = Math.cos(w0);
  for (let section = 1; section <= order / 2; section++) {
    const q = 1 / (2 * Math.cos(((2 * section - 1) * Math.PI) / (2 * order)));
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    const b0 = (1 - cosW0) / 2 / a0;
    const b1 = (1 - cosW0) / a0;
    const b2 = b0;
    const a1 = (-2 * cosW0) / a0;
    const a2 = (1 - alpha) / a0;
    let z1 = 0;
    let z2 = 0;
    for (let n = 0; n < samples.length; n++) {
      const x = samples[n];
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      samples[n] = y;
    }
  }
}

/** Format A: REW's standard one-column export with un-starred header and `//` comments. */
function formatOneColumn(spec: ImpulseResponseSpec, samples: number[], truth: ImpulseResponseTruth): string {
  const lines = [
    'Impulse Response data saved by REW V5.19',
    'IR is normalised',
    'IR window has not been applied',
    'IR is not the min phase version',
    'Source: Synthetic ground-truth fixture',
    'Dated: 20-Jan-2024 14:30:00',
    `Measurement: ${spec.name ?? 'Synthetic IR fixture'}`,
    'Excitation:  256k Log Swept Sine, 1 sweep at -12.0 dB FS',
    `Response measured over: 2.2 to ${(truth.sampleRateHz / 2).toLocaleString('en-US', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1
    })} Hz`,
    `${formatJavaDouble(PEAK_VALUE_BEFORE_NORMALISATION)} // Peak value before normalisation`,
    `${truth.peakIndex} // Peak index`,
    `${truth.sampleCount} // Response length`,
    `${formatJavaDouble(1 / truth.sampleRateHz)} // Sample interval (seconds)`,
    `${formatJavaDouble(truth.startTimeSeconds)} // Start time (seconds)`,
    ''
  ];
  for (const sample of samples) lines.push(formatJavaFloat(sample));
  return lines.join('\n') + '\n';
}

/** Format B: `*` comment header with `Sample Rate:`, then tab-separated time and amplitude. */
function formatTwoColumn(samples: number[], truth: ImpulseResponseTruth): string {
  const lines = ['* REW V5.30 impulse response', `* Sample Rate: ${truth.sampleRateHz}`];
  for (let i = 0; i < samples.length; i++) {
    lines.push(`${(i / truth.sampleRateHz).toFixed(6)}\t${samples[i].toFixed(9)}`);
  }
  return lines.join('\n') + '\n';
}

/**
 * Build an impulse response: a unit direct-sound spike, a diffuse tail of
 * exponentially decaying white noise whose Schroeder decay is exactly
 * `t60Seconds`, optional reflections, ringing modes, low-pass and a stationary
 * noise floor. Normalised so the peak |sample| is 1.0 (the noise floor is added
 * afterwards at `noiseFloorDb` RMS relative to that peak).
 *
 * @example
 * const ir = buildImpulseResponse({ t60Seconds: 1.2, noiseFloorDb: -80 });
 * ir.text;                   // Format A (REW standard)
 * ir.toText('two-column');   // Format B
 */
export function buildImpulseResponse(spec: ImpulseResponseSpec): ImpulseResponseFixture {
  const sampleRateHz = spec.sampleRateHz ?? 48000;
  const preRollSeconds = spec.preRollSeconds ?? 0.01;
  const longestT60 = Math.max(spec.t60Seconds, ...(spec.modes ?? []).map(m => m.t60Seconds));
  const durationSeconds = spec.durationSeconds ?? preRollSeconds + Math.max(1, 1.5 * longestT60);
  const sampleCount = Math.round(durationSeconds * sampleRateHz);
  const directIndex = Math.round(preRollSeconds * sampleRateHz);
  if (!(spec.t60Seconds > 0) || directIndex >= sampleCount) {
    throw new Error('Impulse response needs t60Seconds > 0 and preRollSeconds < durationSeconds');
  }
  const seed = spec.seed ?? 1;
  const directSound = spec.directSound ?? true;

  // Build each component separately so the tail's energy can be measured after filtering.
  const tail = new Array<number>(sampleCount).fill(0);
  const tailRandom = createSeededRandom(seed);
  const tailAmplitude = directSound ? Math.pow(10, (spec.tailLevelDb ?? -20) / 20) : 1;
  const tailOnset =
    directIndex + Math.max(directSound ? 1 : 0, Math.round(((spec.tailOnsetMs ?? 0) / 1000) * sampleRateHz));
  const tailDecayPerSample = LN_1000 / (spec.t60Seconds * sampleRateHz);
  for (let n = tailOnset; n < sampleCount; n++) {
    tail[n] = tailAmplitude * Math.exp(-tailDecayPerSample * (n - tailOnset)) * tailRandom.gaussian();
  }

  const rest = new Array<number>(sampleCount).fill(0);
  if (directSound) rest[directIndex] = 1;
  for (const reflection of spec.reflections ?? []) {
    const index = directIndex + Math.round((reflection.delayMs / 1000) * sampleRateHz);
    if (index < sampleCount) rest[index] += Math.pow(10, reflection.levelDb / 20);
  }
  for (const mode of spec.modes ?? []) {
    const amplitude = Math.pow(10, mode.levelDb / 20);
    const decay = LN_1000 / (mode.t60Seconds * sampleRateHz);
    const omega = (2 * Math.PI * mode.frequencyHz) / sampleRateHz;
    for (let n = directIndex; n < sampleCount; n++) {
      const k = n - directIndex;
      rest[n] += amplitude * Math.exp(-decay * k) * Math.sin(omega * k);
    }
  }

  if (spec.lowpass) {
    applyButterworthLowpass(tail, sampleRateHz, spec.lowpass.frequencyHz, spec.lowpass.order ?? 4);
    applyButterworthLowpass(rest, sampleRateHz, spec.lowpass.frequencyHz, spec.lowpass.order ?? 4);
  }

  const samples = tail.map((value, n) => value + rest[n]);
  const peakBeforeNormalisation = samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  for (let n = 0; n < sampleCount; n++) samples[n] /= peakBeforeNormalisation;

  // Energy-equivalent initial RMS of the tail: an envelope a·e^(-δn) holds a²/(1 - e^(-2δ)).
  let tailEnergy = 0;
  for (let n = tailOnset; n < sampleCount; n++) tailEnergy += tail[n] * tail[n];
  const tailStartRms = Math.sqrt(tailEnergy * (1 - Math.exp(-2 * tailDecayPerSample))) / peakBeforeNormalisation;
  const tailStartDb = 20 * Math.log10(tailStartRms);

  const noiseFloorDb = spec.noiseFloorDb ?? null;
  if (noiseFloorDb !== null) {
    const noiseRandom = createSeededRandom((seed ^ 0x5bd1e995) >>> 0);
    const noiseRms = Math.pow(10, noiseFloorDb / 20);
    for (let n = 0; n < sampleCount; n++) samples[n] += noiseRms * noiseRandom.gaussian();
  }

  let peakIndex = 0;
  for (let n = 1; n < sampleCount; n++) {
    if (Math.abs(samples[n]) > Math.abs(samples[peakIndex])) peakIndex = n;
  }

  const truth: ImpulseResponseTruth = {
    t60Seconds: spec.t60Seconds,
    sampleRateHz,
    peakIndex,
    startTimeSeconds: -peakIndex / sampleRateHz,
    sampleCount,
    tailStartDb,
    noiseFloorDb,
    decayDynamicRangeDb: noiseFloorDb === null ? null : tailStartDb - noiseFloorDb
  };
  const toText = (format: ImpulseResponseFormat): string =>
    format === 'one-column' ? formatOneColumn(spec, samples, truth) : formatTwoColumn(samples, truth);

  return {
    kind: 'impulse_response',
    spec,
    metadata: toIngestMetadata(spec),
    samples,
    truth,
    text: toText(spec.format ?? 'one-column'),
    toText
  };
}
