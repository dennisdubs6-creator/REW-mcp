/**
 * Ticket fr-04: a speaker move that tells a boundary null from one that stays.
 *
 * The predictions are stated before the move; "neither" and "both" are
 * results. Rooms come from the independent room model, with tape-measure and
 * move errors added, and the wrong-verdict rate is bounded.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  buildFrequencyResponse,
  buildImpulseResponse,
  buildRoomResponse,
  createSeededRandom,
  nullAt,
  ROOM_LAYOUTS,
  ROOM_LAYOUT_5x4x2_5,
  startRewServer,
  type RewTestServer,
  type RoomPositionM,
  type ToolJson
} from '../../test-support/index.js';
import { evaluateExperiment, predictMove, proposeExperiment } from '../../analysis/experiments.js';
import { measurementStore } from '../../store/measurement.js';
import { detectIssues } from '../../analysis/peaks-nulls.js';
import type { FrequencyResponseData, Point3M, RoomSurface } from '../../types/index.js';

const C = 343;
const { room } = ROOM_LAYOUT_5x4x2_5;
const SPEAKER: RoomPositionM = { from_left: 1.2, from_front: 0.9, from_floor: 1.2 };
const LISTENER: RoomPositionM = { from_left: 2.0, from_front: 3.0, from_floor: 1.2 };

/** Front-wall first null by an independent image source. */
function frontWallNullHz(s: RoomPositionM): number {
  const d = (front: number): number => Math.hypot(s.from_left - LISTENER.from_left, front - LISTENER.from_front, s.from_floor - LISTENER.from_floor);
  return C / (2 * (d(-s.from_front) - d(s.from_front)));
}

const dims = (speaker = SPEAKER): Record<string, unknown> => ({ ...room, unit: 'm', positions: { listener: LISTENER, speakers: { L: speaker } } });
const reflection = (speaker: RoomPositionM, surface: RoomSurface = 'front_wall') =>
  buildRoomResponse({ room, speaker, listener: LISTENER, include: 'reflections', surfaces: [surface] });

let rew: RewTestServer;
beforeEach(async () => { rew = await startRewServer(); });
afterEach(async () => rew.close());

const call = (args: Record<string, unknown>): Promise<ToolJson> => rew.callOk('rew_optimize_room', args);
const F0 = frontWallNullHz(SPEAKER);

async function propose(id: string, extra: Record<string, unknown> = {}): Promise<ToolJson> {
  return call({ action: 'propose_experiment', measurement_id: id, target_frequency_hz: F0, room_dimensions: dims(), ...extra });
}

describe('proposing', () => {
  it('states where each cause puts the null before anything is moved', async () => {
    const out = await propose(await rew.ingest(reflection(SPEAKER)));
    expect(out.status).toBe('proposed');
    const moved = { ...SPEAKER, ...out.move.to };
    const front = out.predictions.find((p: ToolJson) => p.surface === 'front_wall');
    expect(front.predicted_hz / frontWallNullHz(moved)).toBeCloseTo(1, 1);
    expect(front.predicted_range_hz.low_hz).toBeLessThan(frontWallNullHz(moved));
    expect(front.predicted_range_hz.high_hz).toBeGreaterThan(frontWallNullHz(moved));
    const stays = out.predictions.find((p: ToolJson) => p.hypothesis === 'stays');
    const overlap = front.predicted_range_hz.low_hz <= stays.predicted_range_hz.high_hz && stays.predicted_range_hz.low_hz <= front.predicted_range_hz.high_hz;
    expect(overlap).toBe(false);
    expect(out.move.instruction).toMatch(/cm .*front wall/);
  });

  it('keeps to the move allowed, and proposes none when that is too small to tell', async () => {
    const id = await rew.ingest(reflection(SPEAKER));
    const out = await propose(id, { max_move: 0.05 });
    expect(out.status).toBe('not_proposed');
    expect(out.reason).toMatch(/errors of the positions/);
    expect(out).not.toHaveProperty('move');
  });

  it('reads the other speaker as evidence, not proof', async () => {
    const id = await rew.ingest(reflection(SPEAKER));
    const same = await rew.ingest(buildFrequencyResponse({ features: [nullAt(F0, 10, 4)], speakerId: 'R' }));
    const flat = await rew.ingest(buildFrequencyResponse({ speakerId: 'R', condition: 'flat' }));
    expect((await propose(id, { other_speaker_measurement_id: same })).other_speaker).toMatchObject({ status: 'present', reading: expect.stringMatching(/does not decide/) });
    expect((await propose(id, { other_speaker_measurement_id: flat })).other_speaker.status).toBe('absent');
  });

  it('needs positions, a null there, and one speaker', async () => {
    const id = await rew.ingest(reflection(SPEAKER));
    const combined = await rew.ingest(reflection(SPEAKER), { speaker_id: 'Combined' });
    const bad = (args: Record<string, unknown>) => rew.call('rew_optimize_room', { action: 'propose_experiment', target_frequency_hz: F0, measurement_id: id, ...args });
    expect((await bad({ room_dimensions: { ...room, unit: 'm' } })).json.message).toMatch(/positions/);
    expect((await bad({ room_dimensions: dims(), target_frequency_hz: 30 })).json.message).toMatch(/No null/);
    expect((await bad({ room_dimensions: dims(), measurement_id: combined })).json.message).toMatch(/Combined/);
  });
});

describe('evaluating', () => {
  async function run(before: ReturnType<typeof reflection> | ReturnType<typeof buildFrequencyResponse>, afterOf: (s: RoomPositionM) => ReturnType<typeof reflection> | ReturnType<typeof buildFrequencyResponse>): Promise<ToolJson> {
    const pre = await rew.ingest(before);
    const plan = await propose(pre);
    expect(plan.status).toBe('proposed');
    const post = await rew.ingest(afterOf(plan.move.to), { condition: 'moved' });
    return call({
      action: 'evaluate_experiment', pre_measurement_id: pre, measurement_id: post,
      target_frequency_hz: F0, room_dimensions: dims(), moved_to: plan.move.to
    });
  }

  it('a front-wall null that follows the speaker makes the front wall likely', async () => {
    const out = await run(reflection(SPEAKER), reflection);
    expect(out.outcome).toBe('moved_as_predicted');
    expect(out.supported).toEqual(['front_wall']);
    expect(out.causes).toEqual([expect.objectContaining({ cause: 'sbir', surface: 'front_wall', grade: 'likely' })]);
  });

  it('a null that stays speaks against the boundaries tested and confirms nothing', async () => {
    const fixed = (): ReturnType<typeof buildFrequencyResponse> => buildFrequencyResponse({ features: [nullAt(F0, 10, 5)] });
    const out = await run(fixed(), fixed);
    expect(out.outcome).toBe('stayed');
    expect(out.causes.filter((c: ToolJson) => c.grade === 'unlikely').map((c: ToolJson) => c.surface)).toContain('front_wall');
    expect(out.causes.find((c: ToolJson) => c.cause === 'room_mode').grade).toBe('possible');
  });

  it('a null that goes where nothing predicts is neither', async () => {
    const out = await run(buildFrequencyResponse({ features: [nullAt(F0, 10, 5)] }), () => buildFrequencyResponse({ features: [nullAt(F0 * 1.9, 10, 5)] }));
    expect(out).toMatchObject({ outcome: 'neither', supported: [], contradicted: [], causes: [] });
  });

  it('a null in both places does not decide', async () => {
    const out = await run(
      buildFrequencyResponse({ features: [nullAt(F0, 10, 14)] }),
      s => buildFrequencyResponse({ features: [nullAt(F0, 10, 14), nullAt(frontWallNullHz(s), 10, 14)] })
    );
    expect(out).toMatchObject({ outcome: 'both', supported: [], contradicted: [] });
  });

  it('a null deeper than the wall can cut is not made likely by moving', async () => {
    const out = await run(
      buildFrequencyResponse({ features: [nullAt(F0, 28, 6)] }),
      s => buildFrequencyResponse({ features: [nullAt(frontWallNullHz(s), 28, 6)] })
    );
    expect(out.outcome).toBe('moved_as_predicted');
    expect(out.causes[0]).toMatchObject({ surface: 'front_wall', grade: 'possible', evidence: expect.stringMatching(/deeper than/) });
  });

  it('refuses a move it cannot read', async () => {
    const pre = await rew.ingest(reflection(SPEAKER));
    const post = await rew.ingest(reflection(SPEAKER), { condition: 'moved' });
    const attempt = (moved_to: RoomPositionM) => rew.call('rew_optimize_room', {
      action: 'evaluate_experiment', pre_measurement_id: pre, measurement_id: post, target_frequency_hz: F0, room_dimensions: dims(), moved_to
    });
    expect((await attempt({ from_left: 1.4, from_front: 1.2, from_floor: 1.2 })).json.message).toMatch(/only/);
    expect((await attempt({ ...SPEAKER })).json.message).toMatch(/differ/);
    expect((await attempt({ ...SPEAKER, from_front: 0.95 })).json.message).toMatch(/separates no boundary/);
    expect((await attempt({ ...SPEAKER, from_front: -1 })).json.message).toMatch(/outside/);
  });
});

describe('what the evidence does not reach', () => {
  it('a boundary whose range the measurement does not cover is untested, not contradicted', async () => {
    const pre = await rew.ingest(buildFrequencyResponse({ features: [nullAt(F0, 10, 5)] }));
    const plan = await propose(pre);
    const front = plan.predictions.find((p: ToolJson) => p.surface === 'front_wall').predicted_range_hz;
    // Ends inside the predicted range, whichever side of the null it is on
    const limits = front.low_hz > F0 ? { startHz: 20, endHz: front.low_hz * 1.02 } : { startHz: front.high_hz * 0.98, endHz: 20000 };
    const post = await rew.ingest(buildFrequencyResponse({ features: [nullAt(F0, 10, 5)], condition: 'moved', ...limits }));
    const out = await call({
      action: 'evaluate_experiment', pre_measurement_id: pre, measurement_id: post, target_frequency_hz: F0, room_dimensions: dims(), moved_to: plan.move.to
    });
    expect(out.not_tested).toContain('front_wall');
    expect(out.contradicted).not.toContain('front_wall');
    expect(out.causes.filter((c: ToolJson) => c.surface === 'front_wall')).toEqual([]);
  });

  it('a null that reaches the noise does not make a wall likely', async () => {
    const depth = 9;
    const pre = await rew.ingest(buildFrequencyResponse({ features: [nullAt(F0, depth, 6)] }));
    const plan = await propose(pre);
    const post = await rew.ingest(buildFrequencyResponse({ features: [nullAt(frontWallNullHz(plan.move.to), depth, 6)], condition: 'moved' }));
    const args = { action: 'evaluate_experiment', pre_measurement_id: pre, measurement_id: post, target_frequency_hz: F0, room_dimensions: dims(), moved_to: plan.move.to };
    expect((await call(args)).causes[0]).toMatchObject({ surface: 'front_wall', grade: 'likely' });
    // The same response with an impulse response whose noise is as high as its signal at the null
    const noisy = buildImpulseResponse({ t60Seconds: 0.3, noiseFloorDb: -42, tailLevelDb: -20, seed: 3 });
    measurementStore.store({
      ...measurementStore.get(pre)!,
      impulse_response: { samples: noisy.samples, sample_rate_hz: 48000, peak_index: noisy.truth.peakIndex, start_time_s: 0, duration_s: noisy.samples.length / 48000 }
    });
    const out = await call(args);
    expect(out.causes[0]).toMatchObject({ surface: 'front_wall', grade: 'possible', evidence: expect.stringMatching(/reaches the noise/) });
    expect(out.confidence_limitations.map((l: ToolJson) => l.code)).toContain('low_snr');
  });

  it('a speaker close to the front wall can still be moved sideways', () => {
    const placement = { speaker_id: 'L' as const, source: { x: 1.0, y: 0.1, z: 1.2 }, listener: { x: 2, y: 2.6, z: 1.2 } };
    const d = (x: number): number => Math.hypot(x - 2, 0.1 - 2.6);
    const leftWallNull = C / (2 * (d(-1.0) - d(1.0)));
    const proposal = proposeExperiment(leftWallNull, placement, room, 0.3);
    expect(proposal).toMatchObject({ status: 'proposed', plan: { move: { axis: 'x' }, distinguishes: expect.arrayContaining(['left_wall']) } });
  });

  it('a speaker measurement that does not reach the null says nothing about it', async () => {
    const id = await rew.ingest(reflection(SPEAKER));
    const sub = await rew.ingest(buildFrequencyResponse({ startHz: 20, endHz: F0 / 2, speakerId: 'Sub' }));
    expect((await propose(id, { other_speaker_measurement_id: sub })).other_speaker.status).toBe('cannot_assess');
  });

  it('a path that vanishes gives a range at the top, never a negative or inverted one', () => {
    const source = { x: 1.2, y: 0.3, z: 1.2 };
    const placement = { speaker_id: 'L' as const, source, listener: { x: 2, y: 3, z: 1.2 } };
    const { predictions } = predictMove(440, placement, { axis: 'y', distance_m: -0.25, to: { ...source, y: 0.05 } }, room);
    const front = predictions.find(p => p.surface === 'front_wall')!;
    expect(front.predicted_range_hz.low_hz).toBeGreaterThan(440);
    expect(front.predicted_range_hz.high_hz).toBeGreaterThanOrEqual(front.predicted_range_hz.low_hz);
    expect(Number.isFinite(front.predicted_hz)).toBe(true);
  });

  it('says with the result how often it decides nothing', async () => {
    const out = await propose(await rew.ingest(reflection(SPEAKER)));
    expect(out.confidence_limitations.find((l: ToolJson) => l.code === 'experiment_assumptions').detail).toMatch(/not decided/);
  });
});

describe('over rooms with tape-measure errors', () => {
  it('is rarely wrong about a single reflection', () => {
    const random = createSeededRandom(11);
    const jitter = (size: number): number => size * (2 * random.uniform() - 1);
    const point = (p: RoomPositionM): Point3M => ({ x: p.from_left, y: p.from_front, z: p.from_floor });
    const data = (f: FrequencyResponseData): FrequencyResponseData => ({ frequencies_hz: f.frequencies_hz, spl_db: f.spl_db, phase_degrees: f.phase_degrees });
    let right = 0;
    let wrong = 0;
    let stayedRight = 0;
    let stayedWrong = 0;
    for (const layout of ROOM_LAYOUTS) {
      for (const surface of ['front_wall', 'left_wall', 'rear_wall'] as const) {
        for (let trial = 0; trial < 8; trial++) {
          const vary = (p: RoomPositionM): RoomPositionM => ({ ...p, from_left: Math.max(0.35, p.from_left + jitter(0.3)), from_front: Math.max(0.35, p.from_front + jitter(0.2)) });
          const tape = (p: RoomPositionM): RoomPositionM => ({ ...p, from_left: p.from_left + jitter(0.07), from_front: p.from_front + jitter(0.07) });
          const speaker = vary(layout.speaker);
          const listener = vary(layout.listener);
          const measure = (s: RoomPositionM): FrequencyResponseData =>
            data(buildRoomResponse({ room: layout.room, speaker: s, listener, include: 'reflections', surfaces: [surface], noise: { stdDb: 0.3, seed: trial + 1 } }));
          const before = measure(speaker);
          const placement = { speaker_id: 'L' as const, source: point(tape(speaker)), listener: point(tape(listener)) };
          for (const issue of detectIssues(before, [20, 400]).list.issues.filter(i => i.kind === 'null')) {
            const proposal = proposeExperiment(issue.frequency_hz, placement, layout.room, 0.3);
            if (proposal.status === 'not_proposed') continue;
            const { move } = proposal.plan;
            const distance = move.distance_m + jitter(0.02);
            const moved = move.axis === 'x' ? { ...speaker, from_left: speaker.from_left + distance } : { ...speaker, from_front: speaker.from_front + distance };
            const result = evaluateExperiment(proposal.plan, issue.frequency_hz, before, measure(moved));
            for (const s of result.supported) if (s === surface) right++; else wrong++;
            if (result.contradicted.length > 0) if (result.contradicted.includes(surface)) stayedWrong++; else stayedRight++;
          }
        }
      }
    }
    expect(right).toBeGreaterThan(30);
    expect(wrong / (right + wrong)).toBeLessThan(0.07);
    expect(stayedWrong / Math.max(1, stayedRight + stayedWrong)).toBeLessThan(0.1);
  }, 60000);
});
