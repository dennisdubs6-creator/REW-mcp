/**
 * Ticket 12: decay respects the noise floor.
 *
 * At the MCP tool seam: decay times come only from the part of the impulse
 * response above the noise floor (Lundeby-style truncation of the Schroeder
 * integral), the reported noise floor is the one measured in the IR, T30/T20
 * are reported only with enough usable decay, confidence follows the usable
 * dynamic range, and modal ringing is reported only against a real peak.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildFrequencyResponse, buildImpulseResponse, peakAt, startRewServer } from '../../test-support/index.js';
import type { ImpulseResponseSpec, RewTestServer, ToolJson } from '../../test-support/index.js';
import { measurementStore } from '../../store/measurement.js';

/** The IR length that reproduced the review finding (2^17 samples at 48 kHz). */
const LONG_IR_SECONDS = 131072 / 48000;

/**
 * Achievable accuracy of an octave-band decay time on the synthetic diffuse
 * tail, as a fraction of the true T60. The tail is white noise, so one IR's
 * reading in a band scatters with the band's bandwidth × T60 (ISO 3382-2
 * Annex: σ(T30)/T30 ≈ 0.55·√(1/(B·T))). At 31.5 Hz a 0.3 s room has B·T ≈ 7,
 * one IR scatters by about ±35 % (1σ) and the band filter's ringing adds a
 * +5–15 % bias, so the low bands are checked on the mean of several IRs (seeds)
 * with every single IR inside a gross bound; at 1 kHz and above one IR reads
 * within ±5 %.
 */
const TOLERANCE = {
  /** Mean of {@link SEEDS} IRs at 31.5 Hz. */
  mean31: 0.2,
  /** Mean of {@link SEEDS} IRs at 63 Hz. */
  mean63: 0.15,
  /** Mean of {@link SEEDS} IRs at 250 Hz and above. */
  meanMid: 0.05,
  /** One IR at 1 kHz and above. */
  single: 0.05,
  /** Every single IR at 31.5 and 63 Hz: [low, high] × T60. The noise tail read 3–27× before the fix. */
  grossLow: [0.4, 2.5] as const
};
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];

interface DecayPoint {
  frequency_hz: number;
  t60_seconds: number;
  method: 't30' | 't20';
  usable_decay_db: number;
  confidence: 'high' | 'medium' | 'low';
  decay_character?: string;
  correlated_peak?: { frequency_hz: number };
}

/** The single measured point the tool reported (acceptable or problematic). */
function onlyPoint(out: ToolJson): DecayPoint {
  const points = [...out.acceptable_frequencies, ...out.problematic_frequencies] as DecayPoint[];
  expect(out.not_measurable_frequencies).toEqual([]);
  expect(points).toHaveLength(1);
  return points[0];
}

describe('ticket 12: decay respects the noise floor', () => {
  let rew: RewTestServer;

  beforeEach(async () => {
    rew = await startRewServer();
  });

  afterEach(async () => {
    await rew.close();
  });

  async function decayAt(spec: ImpulseResponseSpec, frequencyHz: number): Promise<ToolJson> {
    const id = await rew.ingest(buildImpulseResponse(spec));
    return rew.callOk('rew_analyze_decay', {
      measurement_id: id,
      frequency_range_hz: [frequencyHz, frequencyHz]
    });
  }

  /** T60 read at each frequency for the IR built with each of {@link SEEDS}, as a fraction of `t60Seconds`. */
  async function ratiosOverSeeds(spec: ImpulseResponseSpec, frequencies: number[]): Promise<Map<number, number[]>> {
    const ratios = new Map<number, number[]>(frequencies.map(f => [f, []]));
    for (const seed of SEEDS) {
      const id = await rew.ingest(buildImpulseResponse({ ...spec, seed }));
      for (const freq of frequencies) {
        const out = await rew.callOk('rew_analyze_decay', { measurement_id: id, frequency_range_hz: [freq, freq] });
        ratios.get(freq)!.push(onlyPoint(out).t60_seconds / spec.t60Seconds);
      }
    }
    return ratios;
  }

  const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / values.length;

  function expectLowBands(ratios: Map<number, number[]>): void {
    for (const [freq, tolerance] of [[31.5, TOLERANCE.mean31], [63, TOLERANCE.mean63]] as const) {
      const values = ratios.get(freq)!;
      expect(Math.abs(mean(values) - 1), `${freq} Hz mean ratio ${mean(values)}`).toBeLessThan(tolerance);
      for (const v of values) {
        expect(v, `${freq} Hz`).toBeGreaterThan(TOLERANCE.grossLow[0]);
        expect(v, `${freq} Hz`).toBeLessThan(TOLERANCE.grossLow[1]);
      }
    }
  }

  describe('a room with white noise 60 dB below peak in a 131072-sample IR', () => {
    const noisy = (t60Seconds: number): ImpulseResponseSpec =>
      ({ t60Seconds, noiseFloorDb: -60, durationSeconds: LONG_IR_SECONDS });

    it.each([0.3, 0.6, 1.2])('a %s s room reads its decay time at 31.5 and 63 Hz, not the noise tail', async t60 => {
      expectLowBands(await ratiosOverSeeds(noisy(t60), [31.5, 63]));
    });

    it('a 0.3 s room reads 0.30 s at 250 Hz to 2 kHz', async () => {
      const ratios = await ratiosOverSeeds(noisy(0.3), [250, 500, 1000, 2000]);
      for (const [freq, values] of ratios) {
        expect(Math.abs(mean(values) - 1), `${freq} Hz`).toBeLessThan(TOLERANCE.meanMid);
      }
    });

    it.each([1000, 2000])('one 0.3 s IR reads 0.30 s at %s Hz', async freq => {
      const point = onlyPoint(await decayAt(noisy(0.3), freq));
      expect(point.method).toBe('t30');
      expect(Math.abs(point.t60_seconds / 0.3 - 1)).toBeLessThan(TOLERANCE.single);
    });

    it('reports no problematic decay where the room is fine', async () => {
      const id = await rew.ingest(buildImpulseResponse(noisy(0.3)));
      const out = await rew.callOk('rew_analyze_decay', { measurement_id: id });
      expect(out.problematic_frequencies).toEqual([]);
      expect(out.overall_assessment.quality).toBe('good');
    });
  });

  describe('clean impulse responses still read correctly', () => {
    it.each([0.3, 0.6, 1.2])('a %s s room reads its decay time at 31.5 and 63 Hz', async t60 => {
      expectLowBands(await ratiosOverSeeds({ t60Seconds: t60 }, [31.5, 63]));
    });

    it.each([0.3, 0.6, 1.2])('a %s s room reads its decay time at 250 Hz to 2 kHz', async t60 => {
      const ratios = await ratiosOverSeeds({ t60Seconds: t60 }, [250, 500, 1000, 2000]);
      for (const [freq, values] of ratios) {
        expect(Math.abs(mean(values) - 1), `${freq} Hz`).toBeLessThan(TOLERANCE.meanMid);
      }
    });

    it.each([0.3, 0.6, 1.2])('one %s s IR reads its decay time by T30 at 1 and 2 kHz', async t60 => {
      for (const freq of [1000, 2000]) {
        const point = onlyPoint(await decayAt({ t60Seconds: t60 }, freq));
        expect(point.method).toBe('t30');
        expect(Math.abs(point.t60_seconds / t60 - 1)).toBeLessThan(TOLERANCE.single);
      }
    });
  });

  describe('noise floor', () => {
    it.each([-50, -60, -80])('reports the measured noise floor of %s dB re peak', async noiseFloorDb => {
      const out = await decayAt({ t60Seconds: 0.3, noiseFloorDb, durationSeconds: LONG_IR_SECONDS }, 250);
      expect(out.noise_floor.status).toBe('measured');
      expect(out.noise_floor.level_db).toBeGreaterThan(noiseFloorDb - 1);
      expect(out.noise_floor.level_db).toBeLessThan(noiseFloorDb + 1);
    });

    it('reports the usable decay above the floor, matching the true dynamic range', async () => {
      const fixture = buildImpulseResponse({ t60Seconds: 0.3, noiseFloorDb: -60, durationSeconds: LONG_IR_SECONDS });
      const id = await rew.ingest(fixture);
      for (const freq of [63, 250, 1000]) {
        const out = await rew.callOk('rew_analyze_decay', { measurement_id: id, frequency_range_hz: [freq, freq] });
        const point = onlyPoint(out);
        expect(Math.abs(point.usable_decay_db - fixture.truth.decayDynamicRangeDb!)).toBeLessThan(3);
      }
    });

    it('says the noise floor was not measured when the decay never reaches one', async () => {
      const out = await decayAt({ t60Seconds: 0.3 }, 250);
      expect(out.noise_floor.status).toBe('not_measurable');
      expect(out.noise_floor.reason).toMatch(/noise floor/i);
      expect(out.noise_floor.level_db).toBeUndefined();
    });
  });

  describe('T30 and T20 need enough usable decay', () => {
    it('reports T30 with 40 dB of usable decay', async () => {
      const point = onlyPoint(await decayAt({ t60Seconds: 0.5, noiseFloorDb: -60 }, 250));
      expect(point.method).toBe('t30');
      expect(point.t60_seconds).toBeCloseTo(0.5, 1);
    });

    it('falls back to T20 with 30 dB of usable decay', async () => {
      const point = onlyPoint(await decayAt({ t60Seconds: 0.5, noiseFloorDb: -50 }, 250));
      expect(point.method).toBe('t20');
      expect(point.usable_decay_db).toBeLessThan(35);
      expect(point.t60_seconds).toBeGreaterThan(0.45);
      expect(point.t60_seconds).toBeLessThan(0.55);
    });

    it('reports not measurable with 20 dB of usable decay, giving the range as the reason', async () => {
      const out = await decayAt({ t60Seconds: 0.5, noiseFloorDb: -40 }, 250);
      expect([...out.acceptable_frequencies, ...out.problematic_frequencies]).toEqual([]);
      expect(out.not_measurable_frequencies).toHaveLength(1);
      expect(out.not_measurable_frequencies[0].reason).toMatch(/noise floor/i);
      expect(out.not_measurable_frequencies[0].reason).toMatch(/25 dB/);
      expect(out.overall_assessment.quality).toBe('not_measurable');
    });
  });

  describe('confidence comes from the usable dynamic range', () => {
    it.each([
      [-90, 'high'],
      [-60, 'medium'],
      [-50, 'low']
    ] as const)('noise at %s dB gives %s confidence', async (noiseFloorDb, confidence) => {
      const out = await decayAt({ t60Seconds: 0.5, noiseFloorDb, durationSeconds: LONG_IR_SECONDS }, 250);
      expect(onlyPoint(out).confidence).toBe(confidence);
      expect(out.analysis_confidence).toBe(confidence);
    });

    it('carries the band confidence into the recommendation', async () => {
      const out = await decayAt({ t60Seconds: 1.0, noiseFloorDb: -50, durationSeconds: LONG_IR_SECONDS }, 100);
      expect(out.problematic_frequencies).toHaveLength(1);
      expect(out.recommendations[0].confidence).toBe('low');
    });
  });

  describe('modal ringing is reported against a real frequency-response peak', () => {
    const ringing: ImpulseResponseSpec = {
      t60Seconds: 0.3,
      modes: [{ frequencyHz: 50, levelDb: -6, t60Seconds: 1.2 }],
      durationSeconds: 2.5
    };

    it('reports modal ringing when the frequency response has a peak in the band', async () => {
      const id = await rew.ingest(buildImpulseResponse(ringing));
      const fr = buildFrequencyResponse({ features: [peakAt(50, 10, 6)] });
      measurementStore.get(id)!.frequency_response = {
        frequencies_hz: fr.frequencies_hz,
        spl_db: fr.spl_db,
        phase_degrees: fr.phase_degrees
      };

      const out = await rew.callOk('rew_analyze_decay', { measurement_id: id, frequency_range_hz: [50, 50] });

      expect(out.peak_correlation.status).toBe('assessed');
      const point = onlyPoint(out);
      expect(point.t60_seconds).toBeGreaterThan(0.5);
      expect(point.decay_character).toBe('long_decay_at_response_peak');
      expect(point.correlated_peak!.frequency_hz).toBeGreaterThan(47);
      expect(point.correlated_peak!.frequency_hz).toBeLessThan(53);
    });

    it('does not claim modal ringing without a frequency response, and says why', async () => {
      const out = await decayAt(ringing, 50);

      expect(out.peak_correlation.status).toBe('cannot_assess');
      expect(out.peak_correlation.reason).toMatch(/frequency response/i);
      const point = onlyPoint(out);
      expect(point.t60_seconds).toBeGreaterThan(0.5);
      expect(point.decay_character).not.toBe('long_decay_at_response_peak');
      expect(point.correlated_peak).toBeUndefined();
    });

    it('does not claim modal ringing when the frequency response has no peak in the band', async () => {
      const id = await rew.ingest(buildImpulseResponse(ringing));
      const fr = buildFrequencyResponse({ features: [peakAt(400, 10, 6)] });
      measurementStore.get(id)!.frequency_response = {
        frequencies_hz: fr.frequencies_hz,
        spl_db: fr.spl_db,
        phase_degrees: fr.phase_degrees
      };

      const out = await rew.callOk('rew_analyze_decay', { measurement_id: id, frequency_range_hz: [50, 50] });

      expect(out.peak_correlation.status).toBe('assessed');
      expect(onlyPoint(out).decay_character).not.toBe('long_decay_at_response_peak');
    });
  });
});
