/**
 * Comparison findings, ticket 07: boundary nulls are graded likely only when
 * unlikely to be chance (.scratch/comparison-findings/issues/07-boundary-nulls-not-by-chance.md).
 *
 * With positions, a wall is the `likely` cause of a null only when it can cut
 * a null that deep and either the match would rarely arise by chance or the
 * impulse response shows that wall's reflection. Otherwise it is still named,
 * as `possible`, with the chance of the match. Boundary nulls are considered up
 * to 500 Hz whatever the transition frequency.
 *
 * Expected geometry is computed here from image sources, independently of the
 * production room model.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ROOM_LAYOUTS,
  buildFrequencyResponse,
  buildImpulseResponse,
  buildRoomResponse,
  createSeededRandom,
  nullAt,
  roomDimensionsArgument,
  roomImpulseSpec,
  startRewServer
} from '../../test-support/index.js';
import type { RewTestServer, ToolJson } from '../../test-support/index.js';
import { measurementStore } from '../../store/measurement.js';
import { assessCauses } from '../../analysis/causes.js';

const C = 343;
const PATH_UNCERTAINTY_M = 0.2;

interface Position { from_left: number; from_front: number; from_floor: number }
interface Room { length: number; width: number; height: number }

const SURFACES = ['front_wall', 'rear_wall', 'left_wall', 'right_wall', 'floor', 'ceiling'] as const;

/** Independent image-source model: per surface, Δ, predicted range and deepest null. */
function images(room: Room, speaker: Position, listener: Position) {
  const p = (q: Position) => [q.from_left, q.from_front, q.from_floor];
  const s = p(speaker);
  const l = p(listener);
  const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const direct = dist(s, l);
  const mirror = (axis: number, at: number) => s.map((v, i) => (i === axis ? 2 * at - v : v));
  const imgs: Record<(typeof SURFACES)[number], number[]> = {
    front_wall: mirror(1, 0),
    rear_wall: mirror(1, room.length),
    left_wall: mirror(0, 0),
    right_wall: mirror(0, room.width),
    floor: mirror(2, 0),
    ceiling: mirror(2, room.height)
  };
  return SURFACES.map(surface => {
    const reflected = dist(imgs[surface], l);
    const delta = reflected - direct;
    return {
      surface,
      delta,
      delayMs: (delta / C) * 1000,
      low: C / (2 * (delta + PATH_UNCERTAINTY_M)),
      high: delta > PATH_UNCERTAINTY_M ? C / (2 * (delta - PATH_UNCERTAINTY_M)) : Infinity,
      deepestDb: -20 * Math.log10(1 - direct / reflected)
    };
  });
}

/** Share of [f/√2, f·√2] covered by any predicted range, by dense sampling. */
function sampledChance(f: number, predicted: ReturnType<typeof images>): number {
  const low = f / Math.SQRT2;
  const high = f * Math.SQRT2;
  const n = 20000;
  let covered = 0;
  for (let i = 0; i < n; i++) {
    const x = low + ((i + 0.5) / n) * (high - low);
    if (predicted.some(p => x >= p.low && x <= p.high)) covered++;
  }
  return covered / n;
}

function schroeder(room: Room): number {
  return 2000 * Math.sqrt(0.3 / (room.length * room.width * room.height));
}

const TOOLS = ['rew_analyze_room', 'rew_analyze_room_modes', 'rew_optimize_room'] as const;
type Tool = (typeof TOOLS)[number];

let rew: RewTestServer;

beforeAll(async () => {
  rew = await startRewServer();
});

afterAll(async () => {
  await rew.close();
});

function dimensionsArg(room: Room, speaker: Position, listener: Position): Record<string, unknown> {
  return { ...room, unit: 'm', positions: { listener, speakers: { L: speaker } } };
}

function argsFor(tool: Tool, id: string, roomDimensions?: Record<string, unknown>): Record<string, unknown> {
  const base = { measurement_id: id, ...(roomDimensions && { room_dimensions: roomDimensions }) };
  return tool === 'rew_optimize_room' ? { action: 'get_recommendation', ...base } : base;
}

/** The cause assessment each tool reports for the null near `hz`. */
function nullCauses(tool: Tool, out: ToolJson, hz: number): ToolJson {
  const near = (f: number): boolean => Math.abs(f - hz) / hz < 0.05;
  if (tool === 'rew_optimize_room') {
    expect(near(out.recommendation.finding.frequency_hz), `the recommendation is about the null near ${hz} Hz`).toBe(true);
    return out.recommendation.causes;
  }
  const nulls = (tool === 'rew_analyze_room' ? out.analysis_sections.peaks_nulls.data.nulls : out.detected_nulls) as ToolJson[];
  const found = nulls.find(n => near(n.frequency_hz));
  expect(found, `${tool} detects the null near ${hz} Hz`).toBeDefined();
  return found!.causes;
}

function sbir(causes: ToolJson): ToolJson | undefined {
  return (causes.candidates as ToolJson[]).find(c => c.cause === 'sbir');
}

/** Ingest a frequency response, and attach an impulse response to the same measurement when given (as REW's API returns both). */
async function ingestWithImpulse(fr: ReturnType<typeof buildFrequencyResponse>, ir?: ReturnType<typeof buildImpulseResponse>): Promise<string> {
  const id = await rew.ingest(fr);
  if (ir) {
    const irId = await rew.ingest(ir);
    const measurement = measurementStore.get(id)!;
    measurementStore.store({ ...measurement, impulse_response: measurementStore.get(irId)!.impulse_response });
  }
  return id;
}

describe('cf-07: a position match alone is rarely likely, and its chance is stated', () => {
  it('a null at a random frequency below the transition is likely SBIR at most 10% of the time, per layout (5,000 per layout)', () => {
    const rates: number[] = [];
    for (const layout of ROOM_LAYOUTS) {
      const random = createSeededRandom(707);
      const transition = schroeder(layout.room);
      const placement = {
        speaker_id: 'L' as const,
        source: { x: layout.speaker.from_left, y: layout.speaker.from_front, z: layout.speaker.from_floor },
        listener: { x: layout.listener.from_left, y: layout.listener.from_front, z: layout.listener.from_floor }
      };
      let likely = 0;
      const n = 5000;
      for (let i = 0; i < n; i++) {
        const f = 40 * Math.pow(transition / 40, random.uniform());
        // 3 dB: shallow enough that every surface can cut it, so depth never rules a match out
        const causes = assessCauses({ kind: 'null', frequency_hz: f, depth_db: 3 }, layout.room, placement);
        if (sbir(causes)?.grade === 'likely') likely++;
      }
      rates.push(likely / n);
    }
    // Before this ticket: 48%, 47%, 50% and 59%
    for (const rate of rates) expect(rate).toBeLessThanOrEqual(0.1);
  });

  it('through the tool, random-frequency nulls are likely SBIR at most 10% of the time across the four layouts', async () => {
    let total = 0;
    let likely = 0;
    for (const layout of ROOM_LAYOUTS) {
      const random = createSeededRandom(17);
      const transition = schroeder(layout.room);
      for (let i = 0; i < 100; i++) {
        const f = 40 * Math.pow(transition / 40, random.uniform());
        const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(f, 8, 8)] }));
        const out = await rew.callOk('rew_analyze_room_modes', argsFor('rew_analyze_room_modes', id, roomDimensionsArgument(layout)));
        const candidate = sbir(nullCauses('rew_analyze_room_modes', out, f));
        total++;
        if (candidate?.grade === 'likely') likely++;
        if (candidate?.predicted_boundary_nulls?.length) {
          expect(candidate.evidence).toMatch(/cover \d+(\.\d)?% of the ±½-octave band around \d+ Hz/);
        }
      }
    }
    expect(total).toBe(400);
    expect(likely / total).toBeLessThanOrEqual(0.1);
  });
});

/**
 * On-axis case from the 3d-room spec: 5 × 4 × 2.5 m, speaker 0.857 m from the
 * front wall, the listener 3 m in front of it. Front-wall Δ = 1.714 m, a null
 * at 100 Hz (range 90-113 Hz), delay 1.714 / 343 = 5.0 ms.
 */
const ON_AXIS = {
  room: { length: 5, width: 4, height: 2.5 },
  speaker: { from_left: 1, from_front: 0.857, from_floor: 1.2 },
  listener: { from_left: 1, from_front: 3.857, from_floor: 1.2 }
};

describe('cf-07: on-axis boundary null', () => {
  const predicted = images(ON_AXIS.room, ON_AXIS.speaker, ON_AXIS.listener);
  const front = predicted.find(p => p.surface === 'front_wall')!;
  const dims = dimensionsArg(ON_AXIS.room, ON_AXIS.speaker, ON_AXIS.listener);

  it('the independent model agrees with the spec: 100 Hz, 90-113 Hz, 5.0 ms', () => {
    expect(C / (2 * front.delta)).toBeCloseTo(100, 0);
    expect(front.low).toBeCloseTo(89.6, 1);
    expect(front.high).toBeCloseTo(113.3, 1);
    expect(front.delayMs).toBeCloseTo(5.0, 1);
  });

  it.each(TOOLS)('%s: with positions only, SBIR is possible, names the front wall, its 90-113 Hz range and the chance', async tool => {
    const id = await ingestWithImpulse(buildFrequencyResponse({ features: [nullAt(100, 8, 8)] }));
    const out = await rew.callOk(tool, argsFor(tool, id, dims));
    const candidate = sbir(nullCauses(tool, out, 100));

    expect(candidate?.grade).toBe('possible');
    expect(candidate!.predicted_boundary_nulls.map((p: ToolJson) => p.surface)).toContain('front_wall');
    expect(candidate!.evidence).toMatch(/front wall \(predicted 100 Hz, range 90-113 Hz/);
    expect(candidate!.chance_match_probability).toBeCloseTo(sampledChance(100, predicted), 2);
    const shown = `${(candidate!.chance_match_probability * 100).toFixed(0)}%`;
    expect(candidate!.evidence).toContain(`cover ${shown} of the ±½-octave band around 100 Hz`);
    expect(candidate!.evidence).toMatch(/no impulse response/);
    expect(candidate!.evidence).toMatch(/A position match alone does not make it likely/);
  });

  it.each(TOOLS)('%s: with an impulse response showing the front-wall reflection at 5.0 ms, SBIR is likely', async tool => {
    const ir = buildImpulseResponse({
      t60Seconds: 0.3,
      tailLevelDb: -60,
      noiseFloorDb: -90,
      durationSeconds: 0.5,
      reflections: [{ delayMs: front.delayMs, levelDb: -4 }]
    });
    const id = await ingestWithImpulse(buildFrequencyResponse({ features: [nullAt(100, 8, 8)] }), ir);
    const out = await rew.callOk(tool, argsFor(tool, id, dims));
    const candidate = sbir(nullCauses(tool, out, 100));

    expect(candidate?.grade).toBe('likely');
    const frontPrediction = candidate!.predicted_boundary_nulls.find((p: ToolJson) => p.surface === 'front_wall');
    expect(frontPrediction.confirmed_by_impulse_response).toBe(true);
    expect(frontPrediction.explains_depth).toBe(true);
    expect(frontPrediction.deepest_null_db).toBeCloseTo(front.deepestDb, 2);
    expect(candidate!.evidence).toMatch(/the impulse response shows a reflection at the front wall's predicted delay/);
  });

  it('an impulse response whose only reflection matches no surface leaves SBIR possible', async () => {
    const ir = buildImpulseResponse({
      t60Seconds: 0.3,
      tailLevelDb: -60,
      noiseFloorDb: -90,
      durationSeconds: 0.5,
      reflections: [{ delayMs: 9.0, levelDb: -4 }]
    });
    expect(predicted.every(p => Math.abs(p.delayMs - 9.0) > 0.6)).toBe(true);
    const id = await ingestWithImpulse(buildFrequencyResponse({ features: [nullAt(100, 8, 8)] }), ir);
    const out = await rew.callOk('rew_analyze_room_modes', argsFor('rew_analyze_room_modes', id, dims));
    const candidate = sbir(nullCauses('rew_analyze_room_modes', out, 100));

    expect(candidate?.grade).toBe('possible');
    expect(candidate!.evidence).toMatch(/the impulse response shows no reflection at the front wall's predicted delay/);
  });
});

/**
 * 7 × 5 × 2.8 m, speaker (1.5, 1.0, 1.2), listener (2.5, 3.2, 1.2): the rear
 * wall's reflection arrives at about 0.25 of the direct amplitude, a null at
 * about 23 Hz that cuts at most 2.4 dB.
 */
const DEPTH_LAYOUT = {
  room: { length: 7, width: 5, height: 2.8 },
  speaker: { from_left: 1.5, from_front: 1.0, from_floor: 1.2 },
  listener: { from_left: 2.5, from_front: 3.2, from_floor: 1.2 }
};

describe('cf-07: a null deeper than the surface can cut is not likely from it', () => {
  const predicted = images(DEPTH_LAYOUT.room, DEPTH_LAYOUT.speaker, DEPTH_LAYOUT.listener);
  const rear = predicted.find(p => p.surface === 'rear_wall')!;
  const rearHz = C / (2 * rear.delta);
  const dims = dimensionsArg(DEPTH_LAYOUT.room, DEPTH_LAYOUT.speaker, DEPTH_LAYOUT.listener);
  // Every surface's reflection at its predicted delay and level, from the room-model fixture
  const { truth } = buildRoomResponse({ ...DEPTH_LAYOUT, include: 'reflections' });
  const ir = (): ReturnType<typeof buildImpulseResponse> =>
    buildImpulseResponse({ ...roomImpulseSpec(truth), tailLevelDb: -60, noiseFloorDb: -90, durationSeconds: 0.5 });

  it('the rear wall cuts at most 2.4 dB at 23 Hz (independent model and room-model fixture agree)', () => {
    expect(rearHz).toBeCloseTo(23.1, 1);
    expect(rear.deepestDb).toBeCloseTo(2.44, 2);
    expect(truth.reflections.find(r => r.surface === 'rear_wall')!.deepestNullDb).toBeCloseTo(rear.deepestDb, 2);
  });

  it('a 10 dB null at 23 Hz is not likely from the rear wall, even with its reflection in the impulse response; the evidence gives both depths', async () => {
    const id = await ingestWithImpulse(buildFrequencyResponse({ features: [nullAt(rearHz, 10, 8)] }), ir());
    const out = await rew.callOk('rew_analyze_room_modes', argsFor('rew_analyze_room_modes', id, dims));
    const candidate = sbir(nullCauses('rew_analyze_room_modes', out, rearHz));

    expect(candidate?.grade).toBe('possible');
    const rearPrediction = candidate!.predicted_boundary_nulls.find((p: ToolJson) => p.surface === 'rear_wall');
    expect(rearPrediction.confirmed_by_impulse_response).toBe(true);
    expect(rearPrediction.explains_depth).toBe(false);
    expect(rearPrediction.deepest_null_db).toBeCloseTo(rear.deepestDb, 2);
    expect(candidate!.evidence).toMatch(/rear wall \(.*can cut at most 2\.4 dB\)/);
    expect(candidate!.evidence).toMatch(/this null is \d+\.\d dB deep, more than 2\.4 dB plus 3 dB, so the rear wall alone cannot explain its depth/);
  });

  it('a 4 dB null at the same frequency, with the reflection in the impulse response, is likely', async () => {
    const id = await ingestWithImpulse(buildFrequencyResponse({ features: [nullAt(rearHz, 4, 8)] }), ir());
    const out = await rew.callOk('rew_analyze_room_modes', argsFor('rew_analyze_room_modes', id, dims));
    const candidate = sbir(nullCauses('rew_analyze_room_modes', out, rearHz));

    expect(candidate?.grade).toBe('likely');
    expect(candidate!.predicted_boundary_nulls.find((p: ToolJson) => p.surface === 'rear_wall').explains_depth).toBe(true);
  });
});

/**
 * A speaker 0.4 m from the front wall in a 5 × 4 × 2.5 m room (transition
 * 155 Hz), the listener 2.5 m in front: front-wall Δ = 0.8 m, a null at 214 Hz.
 */
const NEAR_WALL = {
  room: { length: 5, width: 4, height: 2.5 },
  speaker: { from_left: 1, from_front: 0.4, from_floor: 1.2 },
  listener: { from_left: 1, from_front: 2.9, from_floor: 1.2 }
};

describe('cf-07: boundary nulls above the transition frequency', () => {
  const dims = dimensionsArg(NEAR_WALL.room, NEAR_WALL.speaker, NEAR_WALL.listener);

  it('the independent model puts the front-wall null at 214 Hz, above the 155 Hz transition', () => {
    const front = images(NEAR_WALL.room, NEAR_WALL.speaker, NEAR_WALL.listener).find(p => p.surface === 'front_wall')!;
    expect(C / (2 * front.delta)).toBeCloseTo(214.4, 1);
    expect(schroeder(NEAR_WALL.room)).toBeCloseTo(155, 0);
  });

  it.each(TOOLS)('%s: the 214 Hz null lists SBIR naming the front wall, beside reflection and speaker response', async tool => {
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(214, 10, 8)] }));
    const out = await rew.callOk(tool, argsFor(tool, id, dims));
    const causes = nullCauses(tool, out, 214);
    const candidate = sbir(causes);

    expect(causes.region).toBe('above_transition');
    expect(candidate, 'SBIR is listed').toBeDefined();
    expect(candidate!.predicted_boundary_nulls.map((p: ToolJson) => p.surface)).toContain('front_wall');
    expect(candidate!.evidence).toMatch(/front wall/);
    const listed = (causes.candidates as ToolJson[]).map(c => c.cause);
    expect(listed).toEqual(expect.arrayContaining(['reflection', 'speaker_response', 'sbir']));
    expect(causes.explanation).not.toMatch(/speaker placement relative to walls are not the usual causes/);
  });

  it('rew_analyze_room advises trying the front-wall distance for the 214 Hz null', async () => {
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(214, 10, 8)] }));
    const out = await rew.callOk('rew_analyze_room', argsFor('rew_analyze_room', id, dims));
    const rec = (out.top_recommendations as ToolJson[]).find(r => r.feature?.kind === 'null');

    expect(rec?.action).toMatch(/try changing speaker L's distance from the front wall/);
  });

  it('a null above 500 Hz does not list SBIR, even with positions', () => {
    const placement = { speaker_id: 'L' as const, source: { x: 1, y: 0.1, z: 1.2 }, listener: { x: 1, y: 2.9, z: 1.2 } };
    const causes = assessCauses({ kind: 'null', frequency_hz: 600, depth_db: 6 }, NEAR_WALL.room, placement);
    expect(causes.candidates.map(c => c.cause)).not.toContain('sbir');
  });
});

describe('cf-07: room dimensions never remove an SBIR candidate', () => {
  it('for every layout, a null from 40 to 500 Hz that gets SBIR without dimensions gets it with dimensions and positions', () => {
    let compared = 0;
    for (const layout of [...ROOM_LAYOUTS, NEAR_WALL, ON_AXIS, DEPTH_LAYOUT]) {
      const placement = {
        speaker_id: 'L' as const,
        source: { x: layout.speaker.from_left, y: layout.speaker.from_front, z: layout.speaker.from_floor },
        listener: { x: layout.listener.from_left, y: layout.listener.from_front, z: layout.listener.from_floor }
      };
      for (let f = 40; f <= 500; f *= 1.01) {
        const without = assessCauses({ kind: 'null', frequency_hz: f, depth_db: 10 });
        if (!sbir(without)) continue;
        compared++;
        const withPositions = assessCauses({ kind: 'null', frequency_hz: f, depth_db: 10 }, layout.room, placement);
        expect(sbir(withPositions), `SBIR at ${f.toFixed(1)} Hz in ${JSON.stringify(layout.room)}`).toBeDefined();
      }
    }
    expect(compared).toBeGreaterThan(1000);
  });

  it.each(TOOLS)('%s: the 214 Hz null gets SBIR both without dimensions and with dimensions and positions', async tool => {
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(214, 10, 8)] }));
    const without = await rew.callOk(tool, argsFor(tool, id));
    const withPositions = await rew.callOk(tool, argsFor(tool, id, dimensionsArg(NEAR_WALL.room, NEAR_WALL.speaker, NEAR_WALL.listener)));

    expect(sbir(nullCauses(tool, without, 214))).toBeDefined();
    expect(sbir(nullCauses(tool, withPositions, 214))).toBeDefined();
  });
});

describe('cf-07: true boundary nulls from the room model', () => {
  /**
   * Each layout with one surface's reflection at a time (the others absorbing),
   * for every surface whose first null is between 30 and 500 Hz: the null the
   * room model produces there, graded with positions, with and without the
   * matching impulse response.
   */
  it('a true single-surface boundary null is likely SBIR with its impulse response when the surface can cut its depth, and never from positions alone', async () => {
    let detected = 0;
    let likelyWithImpulse = 0;
    let likelyWithout = 0;
    const report: string[] = [];
    for (const layout of ROOM_LAYOUTS) {
      for (const p of images(layout.room, layout.speaker, layout.listener)) {
        const nullHz = C / (2 * p.delta);
        if (nullHz < 30 || nullHz > 500) continue;
        const fr = buildRoomResponse({ ...layout, include: 'reflections', surfaces: [p.surface] });
        const ir = buildImpulseResponse({ ...roomImpulseSpec(fr.truth), tailLevelDb: -60, noiseFloorDb: -90, durationSeconds: 0.5 });
        const grade = async (withImpulse: boolean): Promise<string | undefined> => {
          const id = await ingestWithImpulse(fr, withImpulse ? ir : undefined);
          const out = await rew.callOk('rew_analyze_room', argsFor('rew_analyze_room', id, roomDimensionsArgument(layout)));
          const found = (out.analysis_sections.peaks_nulls.data.nulls as ToolJson[])
            .find(n => Math.abs(n.frequency_hz - nullHz) / nullHz < 0.03);
          if (!found) return undefined;
          const candidate = sbir(found.causes);
          expect(candidate?.predicted_boundary_nulls.map((q: ToolJson) => q.surface), `${p.surface} named at ${nullHz.toFixed(0)} Hz`)
            .toContain(p.surface);
          return { grade: candidate?.grade, depthDb: found.depth_db as number, hz: found.frequency_hz as number };
        };
        const withImpulse = await grade(true);
        if (withImpulse === undefined) continue;
        detected++;
        // The rule: likely when a surface whose range covers the null and whose predicted delay matches the
        // reflection in the impulse response (within 0.2 m of path) can cut that deep (its deepest plus 3 dB)
        const all = images(layout.room, layout.speaker, layout.listener);
        const explains = all.some(q =>
          withImpulse.hz >= q.low && withImpulse.hz <= q.high &&
          Math.abs(q.delayMs - p.delayMs) <= (PATH_UNCERTAINTY_M / C) * 1000 &&
          withImpulse.depthDb <= q.deepestDb + 3
        );
        expect(withImpulse.grade, `${p.surface} ${nullHz.toFixed(0)} Hz, ${withImpulse.depthDb.toFixed(1)} dB of ${p.deepestDb.toFixed(1)} dB`)
          .toBe(explains ? 'likely' : 'possible');
        if (withImpulse.grade === 'likely') likelyWithImpulse++;
        if ((await grade(false))?.grade === 'likely') likelyWithout++;
        report.push(`${p.surface} ${nullHz.toFixed(0)} Hz: ${withImpulse.grade}`);
      }
    }
    expect(detected, report.join('; ')).toBe(21);
    // Measured on the flanks, a strong reflection's null reads deeper than -20·log10(1 − direct / reflected): 3 of 21
    expect(likelyWithImpulse, report.join('; ')).toBe(18);
    expect(likelyWithout).toBe(0);
  });
});

describe('cf-07: without positions, output is unchanged', () => {
  /**
   * Cause assessments of nulls at 60, 100 and 214 Hz and a peak at 70 Hz,
   * without room dimensions and with dimensions only, as the code before this
   * ticket gave them (checked against it over 8,688 features). The 100 Hz
   * null no longer says repositioning the speaker may not move it: its mode
   * match is not informative, and comparison-findings ticket 08 sets that
   * flag only from a reported match.
   */
  const fixture = () => buildFrequencyResponse({ features: [nullAt(60, 10, 8), nullAt(100, 10, 8), nullAt(214, 10, 8)] });

  it('without room dimensions, rew_analyze_room_modes grades and words every null as before', async () => {
    const id = await rew.ingest(fixture());
    const out = await rew.callOk('rew_analyze_room_modes', { measurement_id: id });
    const summary = (out.detected_nulls as ToolJson[]).map(n => ({
      hz: Math.round(n.frequency_hz),
      candidates: (n.causes.candidates as ToolJson[]).map(c => `${c.cause}:${c.grade}`),
      keys: (n.causes.candidates as ToolJson[]).map(c => Object.keys(c).sort().join(',')),
      explanation: n.causes.explanation
    }));
    expect(summary).toEqual(EXPECTED_WITHOUT_DIMENSIONS);
  });

  it('with dimensions only, rew_analyze_room_modes grades and words every null as before', async () => {
    const id = await rew.ingest(fixture());
    const out = await rew.callOk('rew_analyze_room_modes', { measurement_id: id, room_dimensions: { ...ON_AXIS.room, unit: 'm' } });
    const summary = (out.detected_nulls as ToolJson[]).map(n => ({
      hz: Math.round(n.frequency_hz),
      candidates: (n.causes.candidates as ToolJson[]).map(c => `${c.cause}:${c.grade}`),
      keys: (n.causes.candidates as ToolJson[]).map(c => Object.keys(c).sort().join(',')),
      explanation: n.causes.explanation
    }));
    expect(summary).toEqual(EXPECTED_DIMENSIONS_ONLY);
    expect(JSON.stringify(out)).not.toMatch(/deepest_null_db|predicted_boundary_nulls|explains_depth/);
  });
});

const EXPECTED_WITHOUT_DIMENSIONS = [
  {
    "hz": 60,
    "candidates": [
      "room_mode:possible",
      "sbir:possible"
    ],
    "keys": [
      "cause,evidence,grade",
      "cause,evidence,grade,quarter_wave_distance"
    ],
    "explanation": "The cause of the null at 60 Hz is not determined from this measurement alone. Possible causes: a room mode; speaker-boundary interference (a boundary about 4.7 ft / 1.43 m from the speaker would produce a null here)."
  },
  {
    "hz": 100,
    "candidates": [
      "room_mode:possible",
      "sbir:possible"
    ],
    "keys": [
      "cause,evidence,grade",
      "cause,evidence,grade,quarter_wave_distance"
    ],
    "explanation": "The cause of the null at 100 Hz is not determined from this measurement alone. Possible causes: a room mode; speaker-boundary interference (a boundary about 2.8 ft / 0.86 m from the speaker would produce a null here)."
  },
  {
    "hz": 214,
    "candidates": [
      "room_mode:possible",
      "sbir:possible"
    ],
    "keys": [
      "cause,evidence,grade",
      "cause,evidence,grade,quarter_wave_distance"
    ],
    "explanation": "The cause of the null at 214 Hz is not determined from this measurement alone. Possible causes: a room mode; speaker-boundary interference (a boundary about 1.3 ft / 0.40 m from the speaker would produce a null here)."
  }
];
const EXPECTED_DIMENSIONS_ONLY = [
  {
    "hz": 60,
    "candidates": [
      "sbir:possible"
    ],
    "keys": [
      "cause,evidence,grade,quarter_wave_distance"
    ],
    "explanation": "The cause of the null at 60 Hz is not determined from this measurement alone. Possible causes: speaker-boundary interference (a boundary about 4.7 ft / 1.43 m from the speaker would produce a null here)."
  },
  {
    "hz": 100,
    "candidates": [
      "room_mode:possible",
      "sbir:possible"
    ],
    "keys": [
      "cause,evidence,grade,mode",
      "cause,evidence,grade,quarter_wave_distance"
    ],
    "explanation": "The cause of the null at 100 Hz is not determined from this measurement alone. Possible causes: the length axial mode #3 at 102.9 Hz; speaker-boundary interference (a boundary about 2.8 ft / 0.86 m from the speaker would produce a null here)."
  },
  {
    "hz": 214,
    "candidates": [
      "reflection:possible",
      "speaker_response:possible"
    ],
    "keys": [
      "cause,evidence,grade",
      "cause,evidence,grade"
    ],
    "explanation": "The cause of the null at 214 Hz is not determined from this measurement alone. Possible causes: a reflection combining with the direct sound (comb filtering); the speaker's own response. It lies above the transition frequency (155 Hz), where room modes and speaker placement relative to walls are not the usual causes."
  }
];
