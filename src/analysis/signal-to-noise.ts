/**
 * Signal-to-noise per octave band, from an impulse response's tail
 * (comparison-findings ticket 13, docs/analysis-rules.md "Signal-to-noise").
 *
 * "Noise" here is the stationary floor the impulse response decays into,
 * found per octave band with the same Lundeby search decay uses
 * ({@link searchNoiseFloor}). It is not the room's ambient noise measured on
 * its own, and not REW's broadband `signalToNoisedB` figure.
 */

import type { DetectedNull, FrequencyResponseData, ImpulseResponseData, StoredMeasurement } from '../types/index.js';
import type { BandSignalToNoise, SignalToNoise } from '../types/signal-to-noise.js';
import { bandImpulseResponse, searchNoiseFloor } from './decay.js';

/** Nominal octave-band centres analysed, Hz (IEC 61260); bands above the decay limit for the sample rate are left out. */
export const SNR_OCTAVE_CENTRES_HZ = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;

/**
 * A null whose bottom is less than this far above the noise in its band is
 * noise-limited: its depth is a lower bound (spec default, revisit if wrong).
 */
export const SNR_NULL_MARGIN_DB = 10;

const SNR_METHOD =
  "Per octave band: the band's energy in the impulse response over the energy of the stationary noise floor its " +
  'tail decays into, taken across the whole response; this is how far the band\'s frequency response stands above ' +
  "the noise in it. Not the room's ambient noise measured separately, and not REW's broadband figure.";

const NO_IMPULSE_RESPONSE =
  'The measurement has no impulse response, so there is no tail to read the noise from. Fetch it with ' +
  'rew_api_get_measurement include_ir: true to measure it.';

/** Exact octave-band edges around a nominal centre (base-2, ±½ octave). */
function octaveEdges(centerHz: number): [number, number] {
  return [centerHz / Math.SQRT2, centerHz * Math.SQRT2];
}

function bandSignalToNoise(ir: ImpulseResponseData, centerHz: number): BandSignalToNoise {
  const notMeasurable = (reason: string): BandSignalToNoise => ({ center_hz: centerHz, status: 'not_measurable', reason });
  const band = bandImpulseResponse(ir, centerHz, 1);
  if (band.status !== 'filtered') return notMeasurable(band.reason);

  const { samples, sample_rate_hz, peak_index } = band.ir;
  const energy = new Float64Array(samples.length - peak_index);
  for (let i = 0; i < energy.length; i++) energy[i] = samples[peak_index + i] * samples[peak_index + i];
  const [low, high] = octaveEdges(centerHz);
  const search = searchNoiseFloor(energy, sample_rate_hz, high - low);

  if (search.status === 'still_decaying') {
    return notMeasurable(
      'The decay is still falling at the end of the impulse response in this band, so it reaches no noise floor: ' +
        'the noise is below what this response shows'
    );
  }
  if (search.status === 'not_found') return notMeasurable(search.reason);

  // The decay above the noise: noise-subtracted energy to the truncation point, plus the extrapolated tail
  let signal = search.compensation;
  for (let i = 0; i < search.truncation; i++) signal += energy[i] - search.noiseEnergy;
  // The noise across the whole response, as a frequency response of all of it holds it
  const noise = search.noiseEnergy * ir.samples.length;
  if (!(signal > 0) || !(noise > 0)) {
    return notMeasurable('The band holds no energy above its noise floor');
  }
  return { center_hz: centerHz, status: 'measured', snr_db: 10 * Math.log10(signal / noise) };
}

const cache = new WeakMap<ImpulseResponseData, SignalToNoise>();

/**
 * Signal-to-noise of an impulse response in each octave band from 31.5 Hz up
 * to the decay analysis limit. `measured` when at least one band could be
 * measured; each band says why when it could not.
 */
export function impulseSignalToNoise(ir: ImpulseResponseData): SignalToNoise {
  const cached = cache.get(ir);
  if (cached) return cached;
  const maxCentre = (ir.sample_rate_hz / 2) * 0.9;
  const bands = SNR_OCTAVE_CENTRES_HZ.filter(c => c <= maxCentre).map(c => bandSignalToNoise(ir, c));
  const result: SignalToNoise = bands.some(b => b.status === 'measured')
    ? { status: 'measured', method: SNR_METHOD, bands }
    : {
        status: 'not_measured',
        reason: 'No octave band of the impulse response shows a noise floor: ' +
          (bands.map(b => (b.status === 'not_measurable' ? `${b.center_hz} Hz: ${b.reason}` : '')).filter(Boolean)[0] ??
            'the response has no octave band within the analysis limits')
      };
  cache.set(ir, result);
  return result;
}

/** A measurement's per-band signal-to-noise: from its impulse response, or `not_measured` without one. */
export function signalToNoiseOf(measurement: StoredMeasurement): SignalToNoise {
  return measurement.impulse_response
    ? impulseSignalToNoise(measurement.impulse_response)
    : { status: 'not_measured', reason: NO_IMPULSE_RESPONSE };
}

/** The octave band (from `snr`) whose edges hold `frequencyHz`, if any. */
export function bandAt(snr: SignalToNoise, frequencyHz: number): BandSignalToNoise | undefined {
  if (snr.status !== 'measured') return undefined;
  return snr.bands.find(b => {
    const [low, high] = octaveEdges(b.center_hz);
    return frequencyHz >= low && frequencyHz < high;
  });
}

/**
 * Energy-mean level of a frequency response across one octave band, each
 * point weighted by the linear bandwidth it stands for (as the impulse
 * response's band energy sums it). Null when no point lies in the band.
 */
function bandPowerLevelDb(fr: FrequencyResponseData, centerHz: number): number | null {
  const [low, high] = octaveEdges(centerHz);
  const f = fr.frequencies_hz;
  let sum = 0;
  let weight = 0;
  for (let i = 0; i < f.length; i++) {
    if (f[i] < low || f[i] >= high) continue;
    const lower = i > 0 ? (f[i] + f[i - 1]) / 2 : f[i];
    const upper = i < f.length - 1 ? (f[i] + f[i + 1]) / 2 : f[i];
    const w = Math.max(upper - lower, 1e-9);
    sum += w * Math.pow(10, fr.spl_db[i] / 10);
    weight += w;
  }
  return weight > 0 ? 10 * Math.log10(sum / weight) : null;
}

/**
 * The noise level in the frequency response's own dB scale in the band that
 * holds `frequencyHz`: the band's mean level less its signal-to-noise. The
 * frequency response is taken to be the same measurement as the impulse
 * response, so its band level stands for the band's energy. Null when the
 * band's signal-to-noise is not measured or the response has no point in it.
 */
export function noiseLevelAt(fr: FrequencyResponseData, snr: SignalToNoise, frequencyHz: number): number | null {
  const band = bandAt(snr, frequencyHz);
  if (!band || band.status !== 'measured') return null;
  const level = bandPowerLevelDb(fr, band.center_hz);
  return level === null ? null : level - band.snr_db;
}

/**
 * Mark the nulls whose bottom is within {@link SNR_NULL_MARGIN_DB} of the
 * noise in their band: their depth is a lower bound (`depth_is_lower_bound`),
 * with the noise level beside it. Nulls well above the noise, or in a band
 * whose signal-to-noise is not measured, are returned unchanged.
 */
export function markNoiseLimitedNulls(
  fr: FrequencyResponseData,
  nulls: DetectedNull[],
  snr: SignalToNoise
): DetectedNull[] {
  if (snr.status !== 'measured') return nulls;
  return nulls.map(n => {
    const noise = noiseLevelAt(fr, snr, n.frequency_hz);
    if (noise === null || n.level_db - noise >= SNR_NULL_MARGIN_DB) return n;
    return { ...n, depth_is_lower_bound: true as const, noise_level_db: Math.round(noise * 10) / 10 };
  });
}
