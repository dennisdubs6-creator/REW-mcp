/**
 * Self-tests for the ground-truth fixture builder.
 *
 * These verify the fixtures numerically with small independent calculations
 * (half-depth bandwidth, Schroeder integration, Goertzel), not with the
 * production analysis code, so later tickets can trust the ground truth.
 */

import { describe, it, expect } from 'vitest';
import {
  buildBeforeAfter,
  buildFrequencyResponse,
  buildImpulseResponse,
  buildSpeakerSet,
  combineSpecs,
  createSeededRandom,
  formatJavaDouble,
  formatJavaFloat,
  nullAt,
  peakAt
} from './index.js';
import { parseREWExport } from '../parser/index.js';

// ---------------------------------------------------------------------------
// Independent helpers
// ---------------------------------------------------------------------------

/** Read FR text: `*` lines are comments, data lines are `freq spl phase`. */
function readFrText(text: string): { f: number[]; spl: number[]; phase: number[] } {
  const f: number[] = [];
  const spl: number[] = [];
  const phase: number[] = [];
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('*')) continue;
    const [a, b, c] = line.split(' ').map(Number);
    f.push(a);
    spl.push(b);
    phase.push(c);
  }
  return { f, spl, phase };
}

/** Bisect for x in [lo, hi] where g(x) crosses zero. */
function bisect(g: (x: number) => number, lo: number, hi: number): number {
  let a = lo;
  let b = hi;
  for (let i = 0; i < 200; i++) {
    const mid = (a + b) / 2;
    if (Math.sign(g(mid)) === Math.sign(g(a))) a = mid;
    else b = mid;
  }
  return (a + b) / 2;
}

/** Half-depth Q from sampled deviation data (linear interpolation of the crossings). */
function sampledDepthAndQ(f: number[], deviation: number[]): { centreHz: number; depthDb: number; q: number } {
  let centre = 0;
  for (let i = 1; i < deviation.length; i++) {
    if (Math.abs(deviation[i]) > Math.abs(deviation[centre])) centre = i;
  }
  const depth = deviation[centre];
  const half = depth / 2;
  const crosses = (i: number): boolean => Math.abs(deviation[i]) < Math.abs(half);
  let lo = centre;
  while (!crosses(lo)) lo--;
  let hi = centre;
  while (!crosses(hi)) hi++;
  const interp = (i: number, j: number): number =>
    f[i] + ((half - deviation[i]) / (deviation[j] - deviation[i])) * (f[j] - f[i]);
  const lower = interp(lo, lo + 1);
  const upper = interp(hi - 1, hi);
  return { centreHz: f[centre], depthDb: Math.abs(depth), q: f[centre] / (upper - lower) };
}

/** Schroeder backward-integrated decay in dB, from `start`. */
function schroederDb(samples: number[], start: number, end = samples.length): number[] {
  const curve = new Array<number>(end - start);
  let energy = 0;
  for (let n = end - 1; n >= start; n--) {
    energy += samples[n] * samples[n];
    curve[n - start] = energy;
  }
  const total = curve[0];
  return curve.map(e => 10 * Math.log10(e / total));
}

/** Decay time from a least-squares fit of the Schroeder curve between two levels. */
function decayTimeFromFit(curveDb: number[], sampleRateHz: number, fromDb: number, toDb: number): number {
  let n = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < curveDb.length; i++) {
    const y = curveDb[i];
    if (y > fromDb) continue;
    if (y < toDb) break;
    const x = i / sampleRateHz;
    n++;
    sx += x;
    sy += y;
    sxx += x * x;
    sxy += x * y;
  }
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  return -60 / slope;
}

/** Level in dB of the DFT bin at `frequencyHz` (Goertzel). */
function goertzelDb(samples: number[], sampleRateHz: number, frequencyHz: number): number {
  const coefficient = 2 * Math.cos((2 * Math.PI * frequencyHz) / sampleRateHz);
  let s1 = 0;
  let s2 = 0;
  for (const x of samples) {
    const s0 = x + coefficient * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return 10 * Math.log10(s1 * s1 + s2 * s2 - coefficient * s1 * s2);
}

const rms = (values: number[]): number => Math.sqrt(values.reduce((s, v) => s + v * v, 0) / values.length);

// ---------------------------------------------------------------------------
// Frequency response
// ---------------------------------------------------------------------------

describe('buildFrequencyResponse', () => {
  it.each([
    { feature: peakAt(50, 10, 2), label: '10 dB, Q=2 peak at 50 Hz' },
    { feature: peakAt(50, 10, 1), label: '10 dB, Q=1 peak at 50 Hz' },
    { feature: nullAt(120, 15, 8), label: '15 dB, Q=8 null at 120 Hz' },
    { feature: nullAt(84, 12, 3), label: '12 dB, Q=3 null at 84 Hz' }
  ])('model has exact depth and half-depth Q for a $label', ({ feature }) => {
    const fr = buildFrequencyResponse({ features: [feature] });
    const deviation = (hz: number): number => fr.levelAt(hz) - fr.baselineAt(hz);
    const sign = feature.kind === 'peak' ? 1 : -1;

    expect(deviation(feature.frequencyHz)).toBeCloseTo(sign * feature.depthDb, 9);

    const halfCrossing = (hz: number): number => deviation(hz) - (sign * feature.depthDb) / 2;
    const lower = bisect(halfCrossing, feature.frequencyHz / 8, feature.frequencyHz);
    const upper = bisect(halfCrossing, feature.frequencyHz, feature.frequencyHz * 8);
    expect(feature.frequencyHz / (upper - lower)).toBeCloseTo(feature.q, 6);
  });

  it('writes depth and Q that are recoverable from the exported text', () => {
    const feature = nullAt(120, 15, 8);
    const fr = buildFrequencyResponse({ pointsPerOctave: 96, features: [feature] });
    const { f, spl } = readFrText(fr.text);
    const measured = sampledDepthAndQ(f, spl.map((level, i) => level - fr.baselineAt(f[i])));

    expect(measured.centreHz).toBeGreaterThan(feature.frequencyHz * 0.99);
    expect(measured.centreHz).toBeLessThan(feature.frequencyHz * 1.01);
    expect(measured.depthDb).toBeGreaterThan(14.8);
    expect(measured.depthDb).toBeLessThanOrEqual(15.0001);
    expect(measured.q).toBeGreaterThan(feature.q * 0.97);
    expect(measured.q).toBeLessThan(feature.q * 1.03);
  });

  it('uses the requested log-spaced grid and level', () => {
    const fr = buildFrequencyResponse({ startHz: 20, endHz: 320, pointsPerOctave: 12, levelDb: 80 });
    const { f, spl } = readFrText(fr.text);

    expect(f).toHaveLength(4 * 12 + 1);
    expect(f[0]).toBe(20);
    expect(f[12]).toBeCloseTo(40, 3);
    expect(f[f.length - 1]).toBeCloseTo(320, 3);
    expect(spl.every(level => level === 80)).toBe(true);
    expect(fr.frequencies_hz).toEqual(f);
  });

  it('stacks several features and keeps each one at its own frequency', () => {
    const fr = buildFrequencyResponse({ features: [peakAt(50, 10, 2), nullAt(500, 12, 4), peakAt(4000, 6, 3)] });

    expect(fr.levelAt(50) - fr.baselineAt(50)).toBeCloseTo(10, 0);
    expect(fr.levelAt(500) - fr.baselineAt(500)).toBeCloseTo(-12, 0);
    expect(fr.levelAt(4000) - fr.baselineAt(4000)).toBeCloseTo(6, 0);
  });

  it('adds deterministic ripple of the given amplitude, and tilt around 1 kHz', () => {
    const fr = buildFrequencyResponse({ ripple: { amplitudeDb: 1.5 }, tiltDbPerOctave: -1 });
    const flat = (hz: number): number => 75 - Math.log2(hz / 1000);
    const residuals = fr.frequencies_hz.map(hz => fr.levelAt(hz) - flat(hz));

    expect(Math.max(...residuals)).toBeCloseTo(1.5, 2);
    expect(Math.min(...residuals)).toBeCloseTo(-1.5, 2);
    expect(fr.levelAt(1000)).toBeCloseTo(75, 9);
  });

  it('writes zero phase by default and minimum phase plus delay when asked', () => {
    expect(buildFrequencyResponse().phase_degrees.every(p => p === 0)).toBe(true);

    const delayed = buildFrequencyResponse({ startHz: 100, endHz: 200, pointsPerOctave: 96, phase: { delayMs: 1 } });
    const { f, phase } = readFrText(delayed.text);
    for (let i = 1; i < f.length; i++) {
      let step = phase[i] - phase[i - 1];
      if (step > 180) step -= 360;
      if (step < -180) step += 360;
      expect(step).toBeCloseTo(-360 * (f[i] - f[i - 1]) * 0.001, 1);
    }

    const peaking = buildFrequencyResponse({ features: [peakAt(1000, 10, 2)], phase: 'minimum', startHz: 1000, endHz: 1000 });
    expect(peaking.phase_degrees[0]).toBeCloseTo(0, 6);
    const inverted = buildFrequencyResponse({ phase: 'minimum', invertPolarity: true, startHz: 1000, endHz: 1000 });
    expect(inverted.phase_degrees[0]).toBe(180);
  });

  it('is deterministic: the same noise seed gives the same text, a new seed does not', () => {
    const spec = { noise: { stdDb: 0.5, seed: 7 } };
    expect(buildFrequencyResponse(spec).text).toBe(buildFrequencyResponse(spec).text);
    expect(buildFrequencyResponse({ noise: { stdDb: 0.5, seed: 8 } }).text).not.toBe(buildFrequencyResponse(spec).text);

    const noisy = buildFrequencyResponse({ noise: { stdDb: 0.5, seed: 7 } });
    const residuals = noisy.spl_db.map((level, i) => level - noisy.levelAt(noisy.frequencies_hz[i]));
    expect(rms(residuals)).toBeGreaterThan(0.4);
    expect(rms(residuals)).toBeLessThan(0.6);
  });

  it('writes the REW text export layout from docs/file-formats.md and the parser reads it back', () => {
    const fr = buildFrequencyResponse({ name: 'Left main', notes: 'synthetic', features: [peakAt(50, 10, 2)] });
    const lines = fr.text.trimEnd().split('\n');

    expect(lines[0]).toBe('* Freq(Hz) SPL(dB) Phase(degrees)');
    expect(lines).toContain('* Measurement: Left main');
    expect(lines).toContain('* Note: synthetic');
    expect(lines).toContain('* Response measured over: 20.0 to 20,000.0 Hz');
    expect(lines.filter(l => !l.startsWith('*')).every(l => /^\S+ \S+ \S+$/.test(l))).toBe(true);

    const parsed = parseREWExport(fr.text);
    expect(parsed.frequency_response.frequencies_hz).toEqual(fr.frequencies_hz);
    expect(parsed.frequency_response.spl_db).toEqual(fr.spl_db);
  });

  it('derives ingest metadata from labels', () => {
    expect(buildFrequencyResponse().metadata).toEqual({ speaker_id: 'L', condition: 'fixture' });
    expect(
      buildFrequencyResponse({ speakerId: 'Sub', condition: 'pos_2', micPositionId: 'mlp', notes: 'n' }).metadata
    ).toEqual({ speaker_id: 'Sub', condition: 'pos_2', mic_position_id: 'mlp', notes: 'n' });
  });
});

// ---------------------------------------------------------------------------
// Pairs and sets
// ---------------------------------------------------------------------------

describe('combineSpecs, buildBeforeAfter and buildSpeakerSet', () => {
  it('concatenates features and lets later fields win', () => {
    const combined = combineSpecs(
      { levelDb: 70, features: [peakAt(50, 6, 4)] },
      { levelDb: 72, features: [nullAt(90, 10, 5)] }
    );
    expect(combined.levelDb).toBe(72);
    expect(combined.features).toEqual([peakAt(50, 6, 4), nullAt(90, 10, 5)]);
  });

  it('builds a before/after pair that differs only where the specs differ', () => {
    const { before, after } = buildBeforeAfter(
      { noise: { stdDb: 0.3, seed: 3 } },
      { features: [nullAt(84, 12, 5)] },
      { features: [nullAt(95, 12, 5)] }
    );

    expect(before.metadata.condition).toBe('before');
    expect(after.metadata.condition).toBe('after');
    expect(before.levelAt(84) - before.baselineAt(84)).toBeCloseTo(-12, 6);
    expect(after.levelAt(95) - after.baselineAt(95)).toBeCloseTo(-12, 6);
    // Same noise realisation: far from both nulls the exports agree.
    const i = before.frequencies_hz.findIndex(hz => hz > 5000);
    expect(after.spl_db[i]).toBeCloseTo(before.spl_db[i], 2);
  });

  it('builds mains and sub whose LR4 crossover sums flat in magnitude and phase', () => {
    const set = buildSpeakerSet({ crossoverHz: 80 });
    if (!set.sub) throw new Error('expected a sub');
    const { left, sub } = set;

    expect(left.metadata.speaker_id).toBe('L');
    expect(set.right.metadata.speaker_id).toBe('R');
    expect(sub.metadata.speaker_id).toBe('Sub');
    expect(sub.frequencies_hz[sub.frequencies_hz.length - 1]).toBeLessThanOrEqual(1000);

    const crossoverIndex = left.frequencies_hz.findIndex(hz => Math.abs(hz - 80) < 0.01);
    expect(left.spl_db[crossoverIndex]).toBeCloseTo(75 - 6.02, 1);
    expect(sub.spl_db[crossoverIndex]).toBeCloseTo(75 - 6.02, 1);

    for (let i = 0; i < sub.frequencies_hz.length; i++) {
      const toComplex = (level: number, phaseDeg: number): [number, number] => {
        const magnitude = Math.pow(10, (level - 75) / 20);
        const rad = (phaseDeg * Math.PI) / 180;
        return [magnitude * Math.cos(rad), magnitude * Math.sin(rad)];
      };
      const [aRe, aIm] = toComplex(left.spl_db[i], left.phase_degrees[i]);
      const [bRe, bIm] = toComplex(sub.spl_db[i], sub.phase_degrees[i]);
      expect(20 * Math.log10(Math.hypot(aRe + bRe, aIm + bIm))).toBeCloseTo(0, 2);
    }
  });

  it('applies shared room features and per-speaker overrides; no sub means full-range mains', () => {
    const set = buildSpeakerSet({ room: { features: [nullAt(200, 10, 5)] }, right: { levelDb: 72 }, sub: false });

    expect(set.sub).toBeUndefined();
    expect(set.left.baselineAt(20)).toBeCloseTo(75, 6);
    expect(set.left.levelAt(1000) - set.right.levelAt(1000)).toBeCloseTo(3, 6);
    expect(set.right.levelAt(200) - set.right.baselineAt(200)).toBeCloseTo(-10, 6);
  });
});

// ---------------------------------------------------------------------------
// Impulse response
// ---------------------------------------------------------------------------

describe('buildImpulseResponse', () => {
  it.each([
    { t60Seconds: 0.3, sampleRateHz: 48000 },
    { t60Seconds: 1.2, sampleRateHz: 48000 },
    { t60Seconds: 0.6, sampleRateHz: 44100 }
  ])('has a Schroeder decay of $t60Seconds s at $sampleRateHz Hz', ({ t60Seconds, sampleRateHz }) => {
    const ir = buildImpulseResponse({ t60Seconds, sampleRateHz });
    const curve = schroederDb(ir.samples, ir.truth.peakIndex);

    expect(decayTimeFromFit(curve, sampleRateHz, -5, -35)).toBeCloseTo(t60Seconds, 1);
    expect(Math.abs(decayTimeFromFit(curve, sampleRateHz, -5, -35) / t60Seconds - 1)).toBeLessThan(0.03);
    expect(Math.abs(decayTimeFromFit(curve, sampleRateHz, -5, -25) / t60Seconds - 1)).toBeLessThan(0.03);
  });

  it('keeps the true decay above a noise floor at the requested level below peak', () => {
    const ir = buildImpulseResponse({ t60Seconds: 1.2, noiseFloorDb: -70 });
    const { truth, samples } = ir;
    const preRoll = samples.slice(0, truth.peakIndex);

    expect(20 * Math.log10(rms(preRoll))).toBeCloseTo(-70, 0);
    expect(truth.tailStartDb).toBeCloseTo(-20, 0);
    expect(truth.decayDynamicRangeDb).toBeCloseTo(50, 0);

    // Truncate where the envelope meets the floor; the decay above it is still 1.2 s.
    const crossing = truth.peakIndex + Math.round((truth.decayDynamicRangeDb ?? 0) / 60 * 1.2 * 48000);
    const curve = schroederDb(samples, truth.peakIndex, crossing);
    expect(Math.abs(decayTimeFromFit(curve, 48000, -5, -25) / 1.2 - 1)).toBeLessThan(0.05);
  });

  it('places a normalised direct sound at the pre-roll, plus reflections and modes', () => {
    const ir = buildImpulseResponse({
      t60Seconds: 0.4,
      tailLevelDb: -60,
      reflections: [{ delayMs: 5, levelDb: -6 }],
      modes: [{ frequencyHz: 45, t60Seconds: 1.5, levelDb: -30 }]
    });

    expect(ir.truth.peakIndex).toBe(480);
    expect(ir.truth.startTimeSeconds).toBeCloseTo(-0.01, 12);
    expect(ir.samples[480]).toBe(1);
    expect(ir.samples[480 + 240]).toBeCloseTo(Math.pow(10, -6 / 20), 1);
    // The mode's own decay is longer than the room's and its energy sits at 45 Hz.
    expect(goertzelDb(ir.samples, 48000, 45)).toBeGreaterThan(goertzelDb(ir.samples, 48000, 90) + 20);
    expect(ir.truth.sampleCount).toBe(Math.round((0.01 + 1.5 * 1.5) * 48000));
  });

  it('band-limits the IR with a low-pass for sub measurements', () => {
    const ir = buildImpulseResponse({ t60Seconds: 0.5, lowpass: { frequencyHz: 80, order: 4 } });

    expect(goertzelDb(ir.samples, 48000, 40) - goertzelDb(ir.samples, 48000, 640)).toBeGreaterThan(50);
  });

  it('is deterministic per seed, with independent tail and noise streams', () => {
    expect(buildImpulseResponse({ t60Seconds: 0.3, seed: 5 }).samples).toEqual(
      buildImpulseResponse({ t60Seconds: 0.3, seed: 5 }).samples
    );
    expect(buildImpulseResponse({ t60Seconds: 0.3, seed: 6 }).samples).not.toEqual(
      buildImpulseResponse({ t60Seconds: 0.3, seed: 5 }).samples
    );
    const clean = buildImpulseResponse({ t60Seconds: 0.3 });
    const noisy = buildImpulseResponse({ t60Seconds: 0.3, noiseFloorDb: -60 });
    expect(noisy.samples[1000] - clean.samples[1000]).toBeLessThan(0.01);
  });

  it('writes Format A exactly as docs/file-formats.md specifies', () => {
    const ir = buildImpulseResponse({ t60Seconds: 0.3, durationSeconds: 0.5, name: 'Room IR' });
    const lines = ir.text.split('\n');

    expect(ir.toText('one-column')).toBe(ir.text);
    expect(lines.slice(0, 4)).toEqual([
      'Impulse Response data saved by REW V5.19',
      'IR is normalised',
      'IR window has not been applied',
      'IR is not the min phase version'
    ]);
    expect(lines[6]).toBe('Measurement: Room IR');
    expect(lines.slice(9, 15)).toEqual([
      '4.33353241533041E-4 // Peak value before normalisation',
      '480 // Peak index',
      '24000 // Response length',
      '2.0833333333333333E-5 // Sample interval (seconds)',
      '-0.01 // Start time (seconds)',
      ''
    ]);
    expect(lines.some(line => line.startsWith('*'))).toBe(false);

    const values = lines.slice(15).filter(Boolean);
    expect(values).toHaveLength(24000);
    expect(values.every(v => /^-?\d+\.\d+(E-?\d+)?$/.test(v))).toBe(true);
    values.forEach((v, i) => expect(Math.abs(Number(v) - ir.samples[i])).toBeLessThan(1e-7 * Math.max(1, Math.abs(ir.samples[i])) + 1e-12));
  });

  it('writes Format B exactly as docs/file-formats.md specifies', () => {
    const ir = buildImpulseResponse({ t60Seconds: 0.3, durationSeconds: 0.5, sampleRateHz: 44100, format: 'two-column' });
    const lines = ir.text.trimEnd().split('\n');

    expect(lines[0]).toBe('* REW V5.30 impulse response');
    expect(lines[1]).toBe('* Sample Rate: 44100');
    expect(lines).toHaveLength(2 + 22050);
    expect(lines[2]).toMatch(/^0\.000000\t-?\d+\.\d{9}$/);
    const [time, amplitude] = lines[2 + 441].split('\t').map(Number);
    expect(time).toBeCloseTo(0.01, 6);
    expect(amplitude).toBe(1);
  });

  it('formats numbers like Java (REW) does', () => {
    expect(formatJavaDouble(1 / 48000)).toBe('2.0833333333333333E-5');
    expect(formatJavaDouble(-1)).toBe('-1.0');
    expect(formatJavaDouble(4.33353241533041e-4)).toBe('4.33353241533041E-4');
    expect(formatJavaDouble(0.25)).toBe('0.25');
    expect(formatJavaFloat(-3.1990022e-4)).toBe('-3.1990022E-4');
    expect(formatJavaFloat(4.7188485e-4)).toBe('4.7188485E-4');
    expect(formatJavaFloat(1)).toBe('1.0');
    expect(formatJavaFloat(0)).toBe('0.0');
    expect(formatJavaFloat(0.012345678912)).toBe('0.012345679');
  });
});

describe('createSeededRandom', () => {
  it('repeats per seed and produces unit-variance Gaussians', () => {
    const a = createSeededRandom(42);
    const b = createSeededRandom(42);
    const draws = Array.from({ length: 20000 }, () => a.gaussian());
    expect(Array.from({ length: 20000 }, () => b.gaussian())).toEqual(draws);
    expect(Math.abs(draws.reduce((s, v) => s + v, 0) / draws.length)).toBeLessThan(0.03);
    expect(rms(draws)).toBeCloseTo(1, 1);
  });
});
