/**
 * Comparison-findings ticket 09: decay fails closed and bands do not leak.
 *
 * At the MCP tool seam (rew_analyze_decay), with synthetic impulse responses
 * whose truth is known: a decay time is reported only when the decay was
 * measured above the noise, the usable decay is never a placeholder, a band's
 * decay is not set by a mode below the band or by the band filter itself, and
 * the removed `calculateRT60Bands` is gone. No tool reports a broadband decay,
 * so the broadband checks call `calculateRT60Full` directly.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { buildImpulseResponse, startRewServer } from '../../test-support/index.js';
import type { ImpulseResponseFixture, ImpulseResponseSpec, RewTestServer, ToolJson } from '../../test-support/index.js';
import * as decayModule from '../../analysis/decay.js';
import { calculateRT60Full } from '../../analysis/decay.js';
import type { ImpulseResponseData } from '../../types/index.js';

/** The grid of the ticket: decay, tail level re direct sound, noise floor re peak. */
const T60S = [0.3, 0.6];
const TAIL_LEVELS_DB = [-10, -20, -30];
const NOISE_FLOORS_DB = [-25, -30, -35, -40, -45, -50, -55, -60];
const SEEDS = [1, 2];
/** Every frequency the tool analyses over its widest range: 20 Hz to 2 kHz, 12 points. */
const FULL_RANGE: [number, number] = [20, 2000];
/** Largest error of a T20 or T30 reported at high or medium confidence, as a fraction of the true decay. */
const MAX_CONFIDENT_ERROR = 0.3;
/** Largest amount the reported usable decay may exceed the fixture's decay range, dB. */
const MAX_USABLE_EXCESS_DB = 5;

interface DecayPoint {
  frequency_hz: number;
  t60_seconds: number;
  method: 't30' | 't20';
  usable_decay_db: number;
  relative_uncertainty: number;
  confidence: 'high' | 'medium' | 'low';
}

function measuredPoints(out: ToolJson): DecayPoint[] {
  return [...out.acceptable_frequencies, ...out.problematic_frequencies] as DecayPoint[];
}

/** The fixture's samples as the analysis sees them, for the broadband checks. */
function asImpulseResponse(fixture: ImpulseResponseFixture): ImpulseResponseData {
  return {
    samples: fixture.samples,
    sample_rate_hz: fixture.truth.sampleRateHz,
    peak_index: fixture.truth.peakIndex,
    start_time_s: fixture.truth.startTimeSeconds,
    duration_s: fixture.truth.sampleCount / fixture.truth.sampleRateHz
  };
}

function gridSpecs(): ImpulseResponseSpec[] {
  const specs: ImpulseResponseSpec[] = [];
  for (const t60Seconds of T60S) {
    for (const tailLevelDb of TAIL_LEVELS_DB) {
      for (const noiseFloorDb of NOISE_FLOORS_DB) {
        for (const seed of SEEDS) specs.push({ t60Seconds, tailLevelDb, noiseFloorDb, seed });
      }
    }
  }
  return specs;
}

const label = (spec: ImpulseResponseSpec): string =>
  `T60 ${spec.t60Seconds} s, tail ${spec.tailLevelDb} dB, noise ${spec.noiseFloorDb} dB, seed ${spec.seed}`;

describe('ticket cf-09: decay fails closed and bands do not leak', () => {
  let rew: RewTestServer;

  beforeAll(async () => {
    rew = await startRewServer();
  });

  afterAll(async () => {
    await rew.close();
  });

  async function decay(spec: ImpulseResponseSpec, range: [number, number] = FULL_RANGE): Promise<ToolJson> {
    const id = await rew.ingest(buildImpulseResponse(spec));
    return rew.callOk('rew_analyze_decay', { measurement_id: id, frequency_range_hz: range });
  }

  describe('the ticket grid: 0.3 and 0.6 s decays, tail -10 to -30 dB, noise -25 to -60 dB', () => {
    it('reports no T20 or T30 at high or medium confidence more than 30% from the truth, in any band', async () => {
      const wrong: string[] = [];
      let confident = 0;
      for (const spec of gridSpecs()) {
        for (const point of measuredPoints(await decay(spec))) {
          if (point.confidence !== 'high' && point.confidence !== 'medium') continue;
          confident++;
          const error = Math.abs(point.t60_seconds / spec.t60Seconds - 1);
          if (error > MAX_CONFIDENT_ERROR) {
            wrong.push(`${label(spec)}: ${point.frequency_hz.toFixed(0)} Hz ${point.method} ${point.t60_seconds.toFixed(2)} s ${point.confidence}`);
          }
        }
      }
      expect(wrong).toEqual([]);
      // The grid still holds confident readings: failing closed is not failing everything
      expect(confident).toBeGreaterThan(50);
    });

    it('reports no broadband T20 or T30 at high or medium confidence more than 30% from the truth', () => {
      const wrong: string[] = [];
      for (const spec of gridSpecs()) {
        const result = calculateRT60Full(asImpulseResponse(buildImpulseResponse(spec)));
        if (result.confidence !== 'high' && result.confidence !== 'medium') continue;
        for (const [metric, value] of [['T20', result.t20_seconds], ['T30', result.t30_seconds]] as const) {
          if (value !== null && Math.abs(value / spec.t60Seconds - 1) > MAX_CONFIDENT_ERROR) {
            wrong.push(`${label(spec)}: ${metric} ${value.toFixed(2)} s ${result.confidence}`);
          }
        }
      }
      expect(wrong).toEqual([]);
    });

    it('never reports a broadband usable decay more than 5 dB above the decay range, and never a placeholder', () => {
      for (const spec of gridSpecs()) {
        const fixture = buildImpulseResponse(spec);
        const result = calculateRT60Full(asImpulseResponse(fixture));
        if (result.usable_decay_db === null) {
          expect(result.t20_seconds, label(spec)).toBeNull();
          expect(result.t30_seconds, label(spec)).toBeNull();
          continue;
        }
        expect(result.usable_decay_db, label(spec))
          .toBeLessThanOrEqual(fixture.truth.decayDynamicRangeDb! + MAX_USABLE_EXCESS_DB);
      }
    });

    it('never reports a usable decay of 300 dB or another placeholder in any band', async () => {
      for (const spec of gridSpecs()) {
        const range = buildImpulseResponse(spec).truth.decayDynamicRangeDb!;
        for (const point of measuredPoints(await decay(spec))) {
          // Narrow bands scatter by a few dB around the broadband range; a placeholder would be far off
          expect(point.usable_decay_db, `${label(spec)} at ${point.frequency_hz.toFixed(0)} Hz`)
            .toBeLessThan(range + 10);
          if (point.confidence !== 'low') {
            expect(point.usable_decay_db, `${label(spec)} at ${point.frequency_hz.toFixed(0)} Hz`)
              .toBeLessThanOrEqual(range + MAX_USABLE_EXCESS_DB);
          }
        }
      }
    });
  });

  describe('no noise floor and not still falling', () => {
    // The decay starts 5 dB above the noise (tail -20 dB, noise -25 dB): there is no decay to fit above a floor
    const buried: ImpulseResponseSpec = { t60Seconds: 0.3, tailLevelDb: -20, noiseFloorDb: -25 };

    it('reports every band not measurable, saying no noise floor could be located', async () => {
      const out = await decay(buried);
      expect(measuredPoints(out)).toEqual([]);
      expect(out.not_measurable_frequencies).toHaveLength(12);
      expect(out.overall_assessment.quality).toBe('not_measurable');
      expect(out.noise_floor.status).toBe('not_measurable');
      expect(out.noise_floor.reason).toMatch(/no noise floor could be located/i);
      expect(out.noise_floor.reason).toMatch(/not still falling/i);
      expect(out.confidence_limitations.map((l: { code: string }) => l.code)).toContain('noise_floor_not_found');
    });

    it('gives T20 and T30 no broadband value and the usable decay no placeholder', () => {
      const result = calculateRT60Full(asImpulseResponse(buildImpulseResponse(buried)));
      expect(result.t20_seconds).toBeNull();
      expect(result.t30_seconds).toBeNull();
      expect(result.usable_decay_db).toBeNull();
      expect(result.confidence).toBe('uncertain');
      expect(result.noise_floor.status).toBe('not_measurable');
      if (result.noise_floor.status === 'not_measurable') {
        expect(result.noise_floor.reason).toMatch(/no noise floor could be located/i);
      }
    });
  });

  describe('a noise-free impulse response still reads its true decay', () => {
    it.each([0.3, 0.6])('a clean %s s room reads its decay broadband and at 250 Hz to 2 kHz', async t60 => {
      const fixture = buildImpulseResponse({ t60Seconds: t60 });
      const broadband = calculateRT60Full(asImpulseResponse(fixture));
      expect(broadband.noise_floor.status).toBe('not_measurable');
      expect(Math.abs(broadband.t30_seconds! / t60 - 1)).toBeLessThan(0.05);

      const out = await decay({ t60Seconds: t60 }, [250, 2000]);
      const points = measuredPoints(out).filter(p => p.frequency_hz >= 500);
      expect(points.length).toBeGreaterThan(0);
      for (const point of points) {
        expect(point.method).toBe('t30');
        expect(Math.abs(point.t60_seconds / t60 - 1), `${point.frequency_hz} Hz`).toBeLessThan(0.1);
      }
    });
  });

  describe('a mode below the band does not set its decay', () => {
    // True 0.20 s decay and one 45 Hz mode ringing for 1.0 s, 10 dB below the direct sound.
    // The comparison's filter read about 1.0 s at 125 Hz here at high confidence.
    const MODE_SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];
    const withMode = (seed: number): ImpulseResponseSpec => ({
      t60Seconds: 0.2,
      seed,
      modes: [{ frequencyHz: 45, t60Seconds: 1.0, levelDb: -10 }]
    });

    it.each([125, 250])('the %s Hz band reads within 25% of 0.20 s', async frequency => {
      const readings: number[] = [];
      for (const seed of MODE_SEEDS) {
        const points = measuredPoints(await decay(withMode(seed), [frequency, frequency]));
        expect(points, `seed ${seed}`).toHaveLength(1);
        readings.push(points[0].t60_seconds);
      }
      // One IR scatters in a narrow band (ISO 3382-2 Annex A), so the mean of the seeds is checked
      const mean = readings.reduce((a, b) => a + b, 0) / readings.length;
      expect(Math.abs(mean / 0.2 - 1), `readings ${readings.map(r => r.toFixed(2)).join(', ')}`).toBeLessThan(0.25);
      // No single IR reads anything like the mode's ringing
      for (const reading of readings) expect(reading).toBeLessThan(0.4);
    });

    it('still reads the mode in its own band', async () => {
      const [point] = measuredPoints(await decay(withMode(1), [45, 45]));
      expect(point.t60_seconds).toBeGreaterThan(0.8);
    });
  });

  describe('a band does not read its own filter', () => {
    it('reports a decay shorter than twice the band filter\'s own decay as not measurable, naming the filter', async () => {
      // A 0.05 s decay is shorter than twice what the 31.5-125 Hz band filters show on a single-sample pulse
      const out = await decay({ t60Seconds: 0.05 }, [31.5, 125]);
      const low = out.not_measurable_frequencies.filter((n: { frequency_hz: number }) => n.frequency_hz <= 125);
      expect(low.length).toBeGreaterThan(0);
      for (const entry of low) {
        expect(entry.reason).toMatch(/band filter/);
        expect(entry.reason).toMatch(/single-sample pulse/);
        expect(entry.reason).toMatch(/2×/);
      }
      expect(measuredPoints(out).filter(p => p.frequency_hz <= 63)).toEqual([]);
    });

    it('still measures the same short decay in a band whose filter decays much faster', async () => {
      const [point] = measuredPoints(await decay({ t60Seconds: 0.05 }, [1000, 1000]));
      expect(Math.abs(point.t60_seconds / 0.05 - 1)).toBeLessThan(0.1);
    });

    it('reports a single-sample pulse not measurable in every low band', async () => {
      const out = await decay({ t60Seconds: 0.01, tailLevelDb: -200 }, [31.5, 125]);
      expect(measuredPoints(out)).toEqual([]);
    });
  });

  describe('confidence reflects how far one impulse response scatters in its band', () => {
    it('reports a 63 Hz decay in a 0.3 s room at low confidence even with 60 dB of range', async () => {
      const out = await decay({ t60Seconds: 0.3, noiseFloorDb: -90, durationSeconds: 2 }, [63, 63]);
      const points = measuredPoints(out);
      expect(points).toHaveLength(1);
      expect(points[0].usable_decay_db).toBeGreaterThan(45);
      expect(points[0].relative_uncertainty).toBeGreaterThan(0.1);
      expect(points[0].confidence).toBe('low');
      const scatter = out.confidence_limitations.find((l: { code: string }) => l.code === 'decay_band_scatter');
      expect(scatter.detail).toMatch(/63 Hz/);
      expect(scatter.detail).toMatch(/ISO 3382-2/);
    });
  });

  it('removes calculateRT60Bands, which had no production caller and no filter guard', () => {
    expect(decayModule).not.toHaveProperty('calculateRT60Bands');
  });
});
