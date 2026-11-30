/**
 * The demo room: a computed room to try the tools on without a microphone.
 *
 * An image-source model of a rectangular room (every reflection up to the
 * length of the response, frequency-independent absorption) with a small
 * loudspeaker's low-frequency roll-off and a noise floor. The frequency
 * response is the Fourier transform of the impulse response, so modes,
 * boundary nulls, reflections and decay all come from the same geometry and a
 * moved speaker or added absorption changes all of them.
 *
 * It is synthetic and says so: each measurement carries `synthetic: true`,
 * which every advice output reports.
 */

import { powerSpectrum } from '../analysis/fft.js';
import { calculateQuickStats, pointsPerOctave } from '../analysis/peaks-nulls.js';
import { SPEED_OF_SOUND_M_S } from '../analysis/rules.js';
import type { FrequencyResponseData, ImpulseResponseData, StoredMeasurement } from '../types/index.js';

export interface DemoPosition {
  from_left: number;
  from_front: number;
  from_floor: number;
}

export type DemoSpeaker = 'L' | 'R';

/** The demo room, metres. The listener is a little off centre, as rooms are. */
export const DEMO_ROOM = { length: 5.2, width: 4.1, height: 2.65 } as const;
export const DEMO_LISTENER: DemoPosition = { from_left: 2.0, from_front: 3.1, from_floor: 1.15 };
export const DEMO_SPEAKERS: Record<DemoSpeaker, DemoPosition> = {
  L: { from_left: 1.3, from_front: 0.8, from_floor: 1.15 },
  R: { from_left: 2.8, from_front: 0.8, from_floor: 1.15 }
};

/** How absorbent every surface is (fraction of energy absorbed per reflection). */
export const DEMO_TREATMENTS = { none: 0.25, treated: 0.5 } as const;
export type DemoTreatment = keyof typeof DEMO_TREATMENTS;

const SAMPLE_RATE_HZ = 48000;
const DURATION_S = 0.8;
const PRE_ROLL_SAMPLES = 480;
/** The loudspeaker's roll-off: a Butterworth high-pass of this order and corner. */
const SPEAKER_CORNER_HZ = 45;
const NOISE_FLOOR_DB = -72;
const LEVEL_DB = 78;
const POINTS_PER_OCTAVE = 48;
const FFT_SIZE = 1 << 17;

/** Seeded uniform random numbers (mulberry32), so the demo is the same every time. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Second-order Butterworth high-pass, in place (bilinear transform). */
function highPass(samples: Float64Array, cornerHz: number): void {
  const w0 = (2 * Math.PI * cornerHz) / SAMPLE_RATE_HZ;
  const alpha = Math.sin(w0) / Math.SQRT2;
  const a0 = 1 + alpha;
  const b0 = (1 + Math.cos(w0)) / 2 / a0;
  const b1 = -(1 + Math.cos(w0)) / a0;
  const a1 = (-2 * Math.cos(w0)) / a0;
  const a2 = (1 - alpha) / a0;
  let z1 = 0;
  let z2 = 0;
  for (let n = 0; n < samples.length; n++) {
    const x = samples[n];
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b0 * x - a2 * y;
    samples[n] = y;
  }
}

/** Images of one coordinate: where they are and how many reflections made them. */
function axisImages(source: number, size: number, reach: number): Array<{ at: number; reflections: number }> {
  const images: Array<{ at: number; reflections: number }> = [];
  const n = Math.ceil(reach / (2 * size)) + 1;
  for (let k = -n; k <= n; k++) {
    images.push({ at: 2 * k * size + source, reflections: Math.abs(2 * k) });
    images.push({ at: 2 * k * size - source, reflections: Math.abs(2 * k - 1) });
  }
  return images;
}

/** The impulse response at the listener, direct sound normalised to 1 before the loudspeaker's roll-off. */
function impulseResponse(speaker: DemoPosition, absorption: number, seed: number): ImpulseResponseData {
  const reach = DURATION_S * SPEED_OF_SOUND_M_S;
  const reflection = Math.sqrt(1 - absorption);
  const direct = Math.hypot(
    speaker.from_left - DEMO_LISTENER.from_left,
    speaker.from_front - DEMO_LISTENER.from_front,
    speaker.from_floor - DEMO_LISTENER.from_floor
  );
  const directSample = Math.round((direct / SPEED_OF_SOUND_M_S) * SAMPLE_RATE_HZ);
  const samples = new Float64Array(Math.round(DURATION_S * SAMPLE_RATE_HZ));
  const xs = axisImages(speaker.from_left, DEMO_ROOM.width, reach);
  const ys = axisImages(speaker.from_front, DEMO_ROOM.length, reach);
  const zs = axisImages(speaker.from_floor, DEMO_ROOM.height, reach);
  for (const x of xs) {
    const dx = x.at - DEMO_LISTENER.from_left;
    for (const y of ys) {
      const dy = y.at - DEMO_LISTENER.from_front;
      const flat = dx * dx + dy * dy;
      if (flat > reach * reach) continue;
      for (const z of zs) {
        const dz = z.at - DEMO_LISTENER.from_floor;
        const distance = Math.sqrt(flat + dz * dz);
        const index = PRE_ROLL_SAMPLES + Math.round((distance / SPEED_OF_SOUND_M_S) * SAMPLE_RATE_HZ) - directSample;
        if (index >= samples.length) continue;
        samples[index] += (direct / distance) * Math.pow(reflection, x.reflections + y.reflections + z.reflections);
      }
    }
  }
  // Two sections: a fourth-order roll-off, as a ported loudspeaker has
  highPass(samples, SPEAKER_CORNER_HZ);
  highPass(samples, SPEAKER_CORNER_HZ);

  const uniform = random(seed);
  const noise = Math.pow(10, NOISE_FLOOR_DB / 20) * Math.sqrt(3);
  let peak = 0;
  for (let n = 0; n < samples.length; n++) {
    samples[n] += noise * (2 * uniform() - 1);
    if (Math.abs(samples[n]) > Math.abs(samples[peak])) peak = n;
  }
  return {
    samples: Array.from(samples),
    sample_rate_hz: SAMPLE_RATE_HZ,
    peak_index: peak,
    start_time_s: -peak / SAMPLE_RATE_HZ,
    duration_s: samples.length / SAMPLE_RATE_HZ
  };
}

/** The impulse response's spectrum on a logarithmic grid, 20 Hz to 20 kHz. No phase: the demo has no timing reference. */
function frequencyResponse(ir: ImpulseResponseData): FrequencyResponseData {
  const power = powerSpectrum(ir.samples, FFT_SIZE);
  const binHz = SAMPLE_RATE_HZ / FFT_SIZE;
  const frequencies_hz: number[] = [];
  const spl_db: number[] = [];
  for (let i = 0; ; i++) {
    const f = 20 * Math.pow(2, i / POINTS_PER_OCTAVE);
    if (f > 20000) break;
    const bin = f / binHz;
    const low = Math.floor(bin);
    const t = bin - low;
    frequencies_hz.push(f);
    spl_db.push(LEVEL_DB + 10 * Math.log10((1 - t) * power[low] + t * power[low + 1]));
  }
  return { frequencies_hz, spl_db, phase_degrees: frequencies_hz.map(() => 0) };
}

/** A measurement of the demo room, to store under `id`. */
export function demoMeasurement(
  id: string,
  speakerId: DemoSpeaker,
  position: DemoPosition,
  treatment: DemoTreatment
): StoredMeasurement {
  const ir = impulseResponse(position, DEMO_TREATMENTS[treatment], speakerId === 'L' ? 1 : 2);
  const fr = frequencyResponse(ir);
  return {
    id,
    metadata: { speaker_id: speakerId, condition: 'demo', notes: 'Synthetic demo room, not a measurement' },
    timestamp: new Date().toISOString(),
    frequency_response: { ...fr, points_per_octave: pointsPerOctave(fr.frequencies_hz) },
    impulse_response: ir,
    quick_stats: calculateQuickStats(fr),
    data_quality: { confidence: 'high', warnings: [] },
    parsed_file_metadata: { source_description: 'Synthetic demo room (image-source model), not a measurement' },
    synthetic: true
  };
}
