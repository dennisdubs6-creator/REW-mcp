/**
 * Ticket fr-03: did treatment shorten the decay or weaken a reflection?
 *
 * Decay is compared per octave band against the scatter ISO 3382-2 gives one
 * reading, reflections at the same delay; a third measurement with the change
 * undone tells what the change made from what drifted.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildFrequencyResponse, buildImpulseResponse, startRewServer, type ReflectionSpec, type RewTestServer, type ToolJson } from '../../test-support/index.js';
import { compareTreatment, type TreatmentPosition } from '../../optimization/treatment.js';
import type { ImpulseResponseData } from '../../types/index.js';

const fixture = (t60Seconds: number, seed: number, reflections: ReflectionSpec[] = []) =>
  buildImpulseResponse({ t60Seconds, seed, reflections, noiseFloorDb: -85, tailLevelDb: -22, condition: `t${seed}` });

function ir(t60Seconds: number, seed: number): ImpulseResponseData {
  const f = buildImpulseResponse({ t60Seconds, seed, noiseFloorDb: -85, tailLevelDb: -10 });
  return { samples: f.samples, sample_rate_hz: 48000, peak_index: f.truth.peakIndex, start_time_s: 0, duration_s: f.samples.length / 48000 };
}

let rew: RewTestServer;
beforeEach(async () => { rew = await startRewServer(); });
afterEach(async () => rew.close());

const band = (out: ToolJson, hz: number): ToolJson => out.decay.find((b: ToolJson) => b.center_hz === hz);

async function validate(before: ReturnType<typeof fixture>, after: ReturnType<typeof fixture>, returned?: ReturnType<typeof fixture>): Promise<ToolJson> {
  return rew.callOk('rew_optimize_room', {
    action: 'validate_treatment',
    pre_measurement_id: await rew.ingest(before),
    measurement_id: await rew.ingest(after),
    ...(returned && { return_measurement_id: await rew.ingest(returned) })
  });
}

describe('decay', () => {
  it('that shortened by more than the scatter is shorter, with both readings and the bound', async () => {
    const out = await validate(fixture(0.8, 1), fixture(0.35, 2));
    for (const hz of [250, 500, 1000]) {
      const b = band(out, hz);
      expect(b.verdict).toBe('shorter');
      expect(b.before.t60_seconds).toBeCloseTo(0.8, 0);
      expect(-b.change_seconds).toBeGreaterThan(b.unchanged_bound_seconds);
      expect(b.attribution).toBe('not_tested');
    }
    expect(out.next_action).toMatch(/Take the treatment out/);
  });

  it('that did not change is rarely given a verdict (about 1 in 20 per band)', () => {
    let verdicts = 0;
    let bands = 0;
    for (let seed = 0; seed < 12; seed++) {
      for (const b of compareTreatment([{ before: ir(0.5, 100 + seed), after: ir(0.5, 200 + seed) }]).decay) {
        bands++;
        if (b.verdict !== 'unchanged') verdicts++;
      }
    }
    expect(bands).toBe(96);
    expect(verdicts / bands).toBeLessThan(0.08);
  }, 60000);

  it('is seen in the bass from several positions where one position cannot tell', () => {
    const positions = (n: number, offset: number): TreatmentPosition[] =>
      Array.from({ length: n }, (_, i) => ({ before: ir(0.6, 300 + offset + i), after: ir(0.4, 400 + offset + i) }));
    const detected = (n: number): number => {
      let count = 0;
      for (let trial = 0; trial < 6; trial++) {
        const b = compareTreatment(positions(n, trial * 10)).decay.find(d => d.center_hz === 63);
        if (b?.verdict === 'shorter') count++;
      }
      return count;
    };
    const one = detected(1);
    expect(one).toBeLessThan(6);
    expect(detected(4)).toBeGreaterThan(one);
  }, 60000);

  it('that got longer is worse, and is not answered with more of the same', async () => {
    const quietTail = (t60Seconds: number, seed: number) => buildImpulseResponse({ t60Seconds, seed, noiseFloorDb: -95, tailLevelDb: -34 });
    const out = await validate(quietTail(0.35, 2), quietTail(0.9, 1));
    expect(band(out, 500).verdict).toBe('longer');
    expect(out.next_action).toMatch(/Worse/);
  });

  it('a measurement too noisy to read is not measurable, never unchanged', async () => {
    const noisy = buildImpulseResponse({ t60Seconds: 0.5, seed: 8, noiseFloorDb: -35, tailLevelDb: -22 });
    const out = await validate(fixture(0.8, 1), noisy);
    const b = band(out, 250);
    expect(b.verdict).toBe('not_measurable');
    expect(b.reason.length).toBeGreaterThan(20);
    expect(b).not.toHaveProperty('after');
  });
});

describe('undoing the change', () => {
  it('attributes a difference that went away', async () => {
    const out = await validate(fixture(0.8, 1), fixture(0.35, 2), fixture(0.8, 3));
    expect(band(out, 500)).toMatchObject({ verdict: 'shorter', attribution: 'attributed' });
    expect(out.next_action).toMatch(/Keep it/);
  });

  it('does not attribute one that stayed', async () => {
    const out = await validate(fixture(0.8, 1), fixture(0.35, 2), fixture(0.35, 3));
    expect(band(out, 500)).toMatchObject({ verdict: 'shorter', attribution: 'not_attributed' });
    expect(out.summary).toMatch(/not shown to have made them/);
    expect(out.next_action).toMatch(/repeat all three/);
  });
});

describe('reflections', () => {
  const strong = [{ delayMs: 3, levelDb: -5 }, { delayMs: 7, levelDb: -9 }];
  const at = (out: ToolJson, ms: number): ToolJson => out.reflections.find((r: ToolJson) => Math.abs(r.delay_ms - ms) < 0.1);

  it('are followed at the same delay', async () => {
    const out = await validate(fixture(0.4, 1, strong), fixture(0.4, 1, [{ delayMs: 3, levelDb: -15 }, { delayMs: 7, levelDb: -9 }]));
    expect(at(out, 3)).toMatchObject({ verdict: 'weaker' });
    expect(at(out, 3).change_db).toBeLessThan(-6);
    expect(at(out, 7)).toMatchObject({ verdict: 'unchanged' });
  });

  it('that came back when the change was undone are attributed to it', async () => {
    const out = await validate(fixture(0.4, 1, strong), fixture(0.4, 2, [strong[1]]), fixture(0.4, 3, strong));
    expect(at(out, 3)).toMatchObject({ verdict: 'weaker', attribution: 'attributed' });
  });
});

describe('the same room measured the same', () => {
  it('shows no reflection change, even where two arrivals lie within the reading window', () => {
    const f = buildImpulseResponse({ t60Seconds: 0.4, seed: 1, tailLevelDb: -40, reflections: [{ delayMs: 2.8, levelDb: -12 }, { delayMs: 3, levelDb: -8 }, { delayMs: 3.4, levelDb: -5 }] });
    const same = { samples: f.samples, sample_rate_hz: 48000, peak_index: f.truth.peakIndex, start_time_s: 0, duration_s: 1 };
    const { reflections } = compareTreatment([{ before: same, after: same }]);
    expect(Array.isArray(reflections) && reflections.length).toBeGreaterThan(0);
    expect((reflections as Array<{ verdict: string }>).every(r => r.verdict === 'unchanged')).toBe(true);
  });

  it('a silent response is not measurable', () => {
    const before = ir(0.4, 1);
    const silent = { ...before, samples: before.samples.map(() => 0) };
    const { decay, reflections } = compareTreatment([{ before, after: silent }]);
    expect(decay.every(b => b.verdict === 'not_measurable')).toBe(true);
    expect((reflections as Array<{ verdict: string }>).every(r => r.verdict === 'not_measurable')).toBe(true);
  });
});

describe('what it refuses', () => {
  it('different speakers, a measurement given twice, and one without an impulse response', async () => {
    const left = await rew.ingest(fixture(0.5, 1));
    const right = await rew.ingest(fixture(0.5, 2), { speaker_id: 'R' });
    const call = (args: Record<string, unknown>) => rew.call('rew_optimize_room', { action: 'validate_treatment', ...args });
    expect((await call({ pre_measurement_id: left, measurement_id: right })).json.message).toMatch(/different speakers/);
    expect((await call({ pre_measurement_id: left, measurement_id: left })).json.message).toMatch(/given twice/);
    expect((await call({ measurement_id: left })).json.message).toMatch(/pre_measurement_id/);
    const after = await rew.ingest(fixture(0.3, 3));
    const repeated = await call({
      pre_measurement_id: left, measurement_id: after, additional_positions: [{ pre_measurement_id: left, measurement_id: after }]
    });
    expect(repeated.json.message).toMatch(/given twice/);
    const responseOnly = await rew.ingest(buildFrequencyResponse({}));
    expect((await call({ pre_measurement_id: left, measurement_id: responseOnly })).json.message).toMatch(/no impulse response/);
  });
});
