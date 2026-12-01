/**
 * 3D room, ticket 02: reflection surfaces from positions
 * (.scratch/3d-room/issues/02-reflection-surfaces.md).
 *
 * With speaker and listener positions, each early reflection lists the room
 * surfaces whose predicted first-order delay matches it, with the reflection
 * point; a reflection no surface explains is reported as unmatched.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildImpulseResponse, startRewServer } from '../../test-support/index.js';
import type { RewTestServer, ToolJson } from '../../test-support/index.js';

const METRES_PER_FOOT = 0.3048;
const C = 343;

/**
 * 6 x 4 x 3 m room; speaker L at (from_left 1, from_front 1, from_floor 1.5),
 * the listener 2 m in front of it. Predicted delays after the direct sound:
 * left wall (2√2 − 2) m / c = 2.415 ms, floor and ceiling (√13 − 2) m / c =
 * 4.681 ms (a tie), front wall 2 m / c = 5.831 ms.
 */
const LAYOUT_M = {
  length: 6,
  width: 4,
  height: 3,
  unit: 'm',
  positions: {
    listener: { from_left: 1, from_front: 3, from_floor: 1.5 },
    speakers: { L: { from_left: 1, from_front: 1, from_floor: 1.5 } }
  }
} as const;

const LEFT_WALL_MS = ((2 * Math.SQRT2 - 2) / C) * 1000;
const FLOOR_CEILING_MS = ((Math.sqrt(13) - 2) / C) * 1000;
/** Tolerance: 0.2 m of path uncertainty as a time. */
const TOLERANCE_MS = (0.2 / C) * 1000;

let rew: RewTestServer;

beforeAll(async () => {
  rew = await startRewServer();
});

afterAll(async () => {
  await rew.close();
});

async function analyse(
  delayMs: number,
  roomDimensions?: Record<string, unknown>,
  speakerId: 'L' | 'R' | 'Combined' = 'L'
): Promise<ToolJson> {
  const ir = buildImpulseResponse({
    t60Seconds: 0.3,
    tailLevelDb: -60,
    noiseFloorDb: -90,
    durationSeconds: 0.5,
    reflections: [{ delayMs, levelDb: -4 }],
    speakerId
  });
  const id = await rew.ingest(ir);
  return rew.callOk('rew_analyze_impulse', {
    measurement_id: id,
    ...(roomDimensions && { room_dimensions: roomDimensions })
  });
}

/** The one detected reflection near `delayMs`. */
function reflectionNear(out: ToolJson, delayMs: number): ToolJson {
  const found = (out.early_reflections as ToolJson[]).find(r => Math.abs(r.delay_ms - delayMs) < 0.1);
  expect(found, `a reflection is detected near ${delayMs.toFixed(2)} ms`).toBeDefined();
  return found!;
}

function codes(out: ToolJson): string[] {
  return (out.confidence_limitations as ToolJson[]).map(l => l.code);
}

describe('3d-02: reflections matched to the room surfaces', () => {
  it('a spike at the predicted left-wall delay lists the left wall, with its reflection point', async () => {
    const out = await analyse(LEFT_WALL_MS, LAYOUT_M);
    const reflection = reflectionNear(out, LEFT_WALL_MS);

    expect(reflection.surface_candidates).toHaveLength(1);
    const [candidate] = reflection.surface_candidates;
    expect(candidate.surface).toBe('left_wall');
    expect(candidate.predicted_delay_ms).toBeCloseTo(LEFT_WALL_MS, 6);
    expect(Math.abs(candidate.residual_ms)).toBeLessThan(0.05);
    // Half-way between speaker and listener, on the left wall
    expect(candidate.reflection_point.from_left).toBeCloseTo(0, 9);
    expect(candidate.reflection_point.from_front).toBeCloseTo(2, 9);
    expect(candidate.reflection_point.from_floor).toBeCloseTo(1.5, 9);
    expect(candidate.unit).toBe('m');

    expect(reflection.likely_source.surface).toBe('Left wall');
    expect(reflection.likely_source.reasoning).toMatch(/mirror at the reflection point/);
    expect(reflection.suggested_treatment.action).toBe(
      'Add absorption/diffusion at the reflection point on the left wall, after confirming it with a mirror'
    );
  });

  it('two surfaces whose delays tie are both listed, and likely_source names both', async () => {
    const out = await analyse(FLOOR_CEILING_MS, LAYOUT_M);
    const reflection = reflectionNear(out, FLOOR_CEILING_MS);

    expect(reflection.surface_candidates.map((c: ToolJson) => c.surface).sort()).toEqual(['ceiling', 'floor']);
    expect(reflection.likely_source.surface).toMatch(/^(Floor or ceiling|Ceiling or floor)$/);
  });

  it('a 1.5 ms desk bounce that no surface predicts is unmatched, never forced onto a wall', async () => {
    const out = await analyse(1.5, LAYOUT_M);
    const reflection = reflectionNear(out, 1.5);

    expect(reflection.surface_candidates).toEqual([]);
    expect(reflection.likely_source.surface).not.toMatch(/wall|floor|ceiling/i);
    expect(reflection.likely_source.reasoning).toMatch(/No room surface predicts a reflection 1\.50 ms after the direct sound/);
    expect(reflection.likely_source.confidence).toBe('low');
    expect(reflection.suggested_treatment.action).toMatch(/Find the nearer surface/);
  });

  it.each([
    ['just inside', 0.9, 1],
    ['just outside', 1.2, 0]
  ] as const)('a reflection %s the tolerance of the left-wall prediction', async (_label, fraction, matches) => {
    const out = await analyse(LEFT_WALL_MS + fraction * TOLERANCE_MS, LAYOUT_M);
    const reflection = reflectionNear(out, LEFT_WALL_MS + fraction * TOLERANCE_MS);

    expect(reflection.surface_candidates).toHaveLength(matches);
  });

  it('a layout in feet gives the reflection point in feet', async () => {
    const ft = (m: number): number => m / METRES_PER_FOOT;
    const feet = {
      length: ft(6), width: ft(4), height: ft(3), unit: 'ft',
      positions: {
        listener: { from_left: ft(1), from_front: ft(3), from_floor: ft(1.5) },
        speakers: { L: { from_left: ft(1), from_front: ft(1), from_floor: ft(1.5) } }
      }
    };
    const [candidate] = reflectionNear(await analyse(LEFT_WALL_MS, feet), LEFT_WALL_MS).surface_candidates;

    expect(candidate.surface).toBe('left_wall');
    expect(candidate.unit).toBe('ft');
    expect(candidate.reflection_point.from_front).toBeCloseTo(ft(2), 6);
  });

  it('carries geometry_predicted and room_positions_used instead of reflection_source_unconfirmed', async () => {
    const out = await analyse(LEFT_WALL_MS, LAYOUT_M);

    expect(codes(out)).toContain('geometry_predicted');
    expect(codes(out)).not.toContain('reflection_source_unconfirmed');
    expect(out.room_positions_used).toEqual({
      speaker_id: 'L',
      speaker: LAYOUT_M.positions.speakers.L,
      listener: LAYOUT_M.positions.listener,
      unit: 'm'
    });
  });
});

describe('3d-02: without a placement, the path-length estimate is unchanged', () => {
  it('without positions: no surface_candidates, and reflection_source_unconfirmed', async () => {
    const out = await analyse(LEFT_WALL_MS);
    const reflection = reflectionNear(out, LEFT_WALL_MS);

    expect(reflection.surface_candidates).toBeUndefined();
    expect(reflection.likely_source.surface).toBeTruthy();
    expect(codes(out)).toContain('reflection_source_unconfirmed');
    expect(codes(out)).not.toContain('geometry_predicted');
    expect(out.room_positions_used).toBeUndefined();
  });

  it.each([
    ['Combined', /Combined/],
    ['R', /no position was given for speaker R/]
  ] as const)('a %s measurement falls back to the path-length estimate, and says why', async (speakerId, reason) => {
    const out = await analyse(LEFT_WALL_MS, LAYOUT_M, speakerId);
    const reflection = reflectionNear(out, LEFT_WALL_MS);
    const limitations = out.confidence_limitations as ToolJson[];

    expect(reflection.surface_candidates).toBeUndefined();
    expect(codes(out)).toContain('reflection_source_unconfirmed');
    expect(limitations.find(l => l.code === 'not_analysed')?.detail).toMatch(reason);
    expect(limitations.find(l => l.code === 'reflection_source_unconfirmed')?.detail).toMatch(
      speakerId === 'Combined' ? /a Combined measurement has no single speaker position/ : /no position was given for the measured speaker/
    );
  });

  it('invalid positions are a validation error with their path', async () => {
    const id = await rew.ingest(buildImpulseResponse({ t60Seconds: 0.3 }));
    const outcome = await rew.call('rew_analyze_impulse', {
      measurement_id: id,
      room_dimensions: { ...LAYOUT_M, positions: { ...LAYOUT_M.positions, listener: { from_left: 1, from_front: 6.5, from_floor: 1.5 } } }
    });

    expect(outcome.isError).toBe(true);
    expect(outcome.json.error_type).toBe('validation_error');
    expect(outcome.json.message).toMatch(/room_dimensions\.positions\.listener\.from_front/);
  });
});
