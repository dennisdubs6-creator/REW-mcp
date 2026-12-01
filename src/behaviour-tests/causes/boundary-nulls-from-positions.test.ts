/**
 * 3D room, ticket 01: speaker and listener positions, and boundary-null grading
 * (.scratch/3d-room/issues/01-positions-and-boundary-nulls.md).
 *
 * `room_dimensions` takes optional positions; a null that the measured
 * speaker's position predicts from a room boundary is an SBIR cause naming the
 * boundary (`likely` only on the further evidence of comparison-findings
 * ticket 07), one it does not predict stays `possible`, and every output that
 * used positions says the grade is a prediction.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildFrequencyResponse, buildImpulseResponse, nullAt, startRewServer } from '../../test-support/index.js';
import { measurementStore } from '../../store/measurement.js';
import type { RewTestServer, ToolJson } from '../../test-support/index.js';

const METRES_PER_FOOT = 0.3048;

/**
 * 5 x 4 x 2.5 m room (Schroeder 155 Hz). Speaker L 0.857 m from the front wall,
 * the listener 3 m in front of it at the same height: the front-wall reflection
 * travels 1.714 m further, a null at 343 / (2 · 1.714) = 100 Hz (range
 * 90-113 Hz). Below the transition frequency the positions also predict nulls
 * at 75 Hz (rear wall) and 46 Hz (right wall), and none near 130 Hz.
 */
const LAYOUT_M = {
  length: 5,
  width: 4,
  height: 2.5,
  unit: 'm',
  positions: {
    listener: { from_left: 1, from_front: 3.857, from_floor: 1.2 },
    speakers: { L: { from_left: 1, from_front: 0.857, from_floor: 1.2 } }
  }
} as const;

function inFeet(layout: typeof LAYOUT_M): Record<string, unknown> {
  const ft = (m: number): number => m / METRES_PER_FOOT;
  const point = (p: { from_left: number; from_front: number; from_floor: number }) => ({
    from_left: ft(p.from_left), from_front: ft(p.from_front), from_floor: ft(p.from_floor)
  });
  return {
    length: ft(layout.length),
    width: ft(layout.width),
    height: ft(layout.height),
    unit: 'ft',
    positions: { listener: point(layout.positions.listener), speakers: { L: point(layout.positions.speakers.L) } }
  };
}

const PREDICTED_HZ = 100;
const UNPREDICTED_HZ = 130;

const TOOLS = ['rew_analyze_room', 'rew_analyze_room_modes', 'rew_optimize_room'] as const;
type Tool = (typeof TOOLS)[number];

let rew: RewTestServer;

beforeAll(async () => {
  rew = await startRewServer();
});

afterAll(async () => {
  await rew.close();
});

function argsFor(tool: Tool, id: string, roomDimensions: Record<string, unknown>): Record<string, unknown> {
  return tool === 'rew_optimize_room'
    ? { action: 'get_recommendation', measurement_id: id, room_dimensions: roomDimensions }
    : { measurement_id: id, room_dimensions: roomDimensions };
}

/** The cause assessment each tool reports for the null near `hz`. */
function nullCauses(tool: Tool, out: ToolJson, hz: number): ToolJson {
  const near = (f: number): boolean => Math.abs(f - hz) / hz < 0.05;
  if (tool === 'rew_optimize_room') {
    expect(near(out.recommendation.finding.frequency_hz)).toBe(true);
    return out.recommendation.causes;
  }
  const nulls = (tool === 'rew_analyze_room'
    ? out.analysis_sections.peaks_nulls.data.nulls
    : out.detected_nulls) as ToolJson[];
  const found = nulls.find(n => near(n.frequency_hz));
  expect(found, `${tool} detects the null near ${hz} Hz`).toBeDefined();
  return found!.causes;
}

function sbir(causes: ToolJson): ToolJson | undefined {
  return (causes.candidates as ToolJson[]).find(c => c.cause === 'sbir');
}

function codes(out: ToolJson): string[] {
  return (out.confidence_limitations as ToolJson[]).map(l => l.code);
}

async function call(tool: Tool, hz: number, roomDimensions: Record<string, unknown>, speakerId: 'L' | 'R' | 'Combined' = 'L'): Promise<ToolJson> {
  const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(hz, 15, 8)], speakerId }));
  return rew.callOk(tool, argsFor(tool, id, roomDimensions));
}

describe('3d-01: a null the positions predict names the boundary as an SBIR cause', () => {
  it.each(TOOLS)('%s: the 100 Hz null names the front wall as SBIR, labelled a prediction', async tool => {
    const out = await call(tool, PREDICTED_HZ, LAYOUT_M);
    const candidate = sbir(nullCauses(tool, out, PREDICTED_HZ));

    // Position match alone, and 15 dB is deeper than the front wall can cut (cf-07): possible
    expect(candidate?.grade).toBe('possible');
    expect(candidate?.predicted_boundary_nulls).toHaveLength(1);
    const predicted = candidate!.predicted_boundary_nulls[0];
    expect(predicted.surface).toBe('front_wall');
    expect(predicted.speaker_id).toBe('L');
    expect(predicted.predicted_hz).toBeCloseTo(100.06, 1);
    expect(predicted.path_difference_m).toBeCloseTo(1.714, 3);
    expect(candidate!.evidence).toMatch(/front wall/);
    expect(candidate!.evidence).toMatch(/speaker L/);

    expect(codes(out)).toContain('geometry_predicted');
    expect(out.room_positions_used).toEqual({
      speaker_id: 'L',
      speaker: LAYOUT_M.positions.speakers.L,
      listener: LAYOUT_M.positions.listener,
      unit: 'm'
    });
    expect(JSON.stringify(out)).not.toContain('no tool takes speaker-to-boundary distances');
  });

  it('rew_analyze_room leads its advice with the front wall, over a room mode that is only possible', async () => {
    // Likely SBIR needs more than positions (cf-07): an 8 dB null the front wall can cut, and an
    // impulse response showing its reflection at the predicted 5.0 ms
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(PREDICTED_HZ, 8, 8)] }));
    const irId = await rew.ingest(buildImpulseResponse({
      t60Seconds: 0.3, tailLevelDb: -60, noiseFloorDb: -90, durationSeconds: 0.5,
      reflections: [{ delayMs: (1.714 / 343) * 1000, levelDb: -4 }]
    }));
    measurementStore.store({ ...measurementStore.get(id)!, impulse_response: measurementStore.get(irId)!.impulse_response });
    const out = await rew.callOk('rew_analyze_room', argsFor('rew_analyze_room', id, LAYOUT_M));
    const rec = (out.top_recommendations as ToolJson[]).find(r => r.feature?.kind === 'null');
    const causes = nullCauses('rew_analyze_room', out, PREDICTED_HZ);

    // The room has a length mode near 100 Hz, but mode correlation is not informative there
    const mode = (causes.candidates as ToolJson[]).find(c => c.cause === 'room_mode');
    expect(mode?.grade).toBe('possible');
    expect(causes.candidates[0].cause).toBe('sbir');
    expect(causes.speaker_move_may_not_move_it).toBe(false);
    expect(rec?.action).toMatch(/^Try changing speaker L's distance from the front wall/);
    expect(rec?.action).toMatch(/Do not boost it with EQ/);
    expect(rec?.action).not.toMatch(/repositioning the speaker may not move it/);
    expect(out.overall_summary).toMatch(/likely for 1 null/);
  });

  it.each(TOOLS)('%s: a null the positions do not predict keeps SBIR possible, and says so', async tool => {
    const out = await call(tool, UNPREDICTED_HZ, LAYOUT_M);
    const candidate = sbir(nullCauses(tool, out, UNPREDICTED_HZ));

    expect(candidate?.grade).toBe('possible');
    expect(candidate?.predicted_boundary_nulls).toEqual([]);
    expect(candidate?.evidence).toMatch(/put no room boundary's first cancellation near 13\d Hz/);
    expect(candidate?.evidence).toMatch(/higher-order cancellation/);
    expect(candidate?.quarter_wave_distance).toBeDefined();
    expect(codes(out)).toContain('geometry_predicted');
  });

  it.each(TOOLS)('%s: the same layout in feet gives the same grades and predicted frequency', async tool => {
    const metres = sbir(nullCauses(tool, await call(tool, PREDICTED_HZ, LAYOUT_M), PREDICTED_HZ));
    const feet = sbir(nullCauses(tool, await call(tool, PREDICTED_HZ, inFeet(LAYOUT_M)), PREDICTED_HZ));

    expect(feet?.grade).toBe(metres?.grade);
    expect(feet?.predicted_boundary_nulls.map((p: ToolJson) => p.surface)).toEqual(
      metres?.predicted_boundary_nulls.map((p: ToolJson) => p.surface)
    );
    expect(feet?.predicted_boundary_nulls[0].predicted_hz).toBeCloseTo(metres?.predicted_boundary_nulls[0].predicted_hz, 6);
  });
});

describe('3d-01: positions that do not apply to the measurement', () => {
  it.each([
    ['Combined', /Combined/],
    ['R', /no position was given for speaker R/]
  ] as const)('a %s measurement is graded as without positions, and the limitation says why', async (speakerId, reason) => {
    const out = await call('rew_analyze_room', PREDICTED_HZ, LAYOUT_M, speakerId);
    const candidate = sbir(nullCauses('rew_analyze_room', out, PREDICTED_HZ));

    expect(candidate?.grade).toBe('possible');
    expect(candidate?.predicted_boundary_nulls).toBeUndefined();
    expect(out.room_positions_used).toBeUndefined();
    expect(codes(out)).not.toContain('geometry_predicted');
    const notUsed = (out.confidence_limitations as ToolJson[]).find(
      l => l.code === 'not_analysed' && /Room positions were given but not used/.test(l.detail)
    );
    expect(notUsed?.detail).toMatch(reason);
    // causes_not_confirmed gives the same reason
    const notConfirmed = (out.confidence_limitations as ToolJson[]).find(l => l.code === 'causes_not_confirmed');
    expect(notConfirmed?.detail).toMatch(
      speakerId === 'Combined' ? /a Combined measurement has no single speaker position/ : /no position was given for the measured speaker/
    );
  });

  it('without positions the limitation says positions were not given, not that no tool takes them', async () => {
    const { positions: _positions, ...dimensionsOnly } = LAYOUT_M;
    const out = await call('rew_analyze_room', PREDICTED_HZ, dimensionsOnly);
    const notConfirmed = (out.confidence_limitations as ToolJson[]).find(l => l.code === 'causes_not_confirmed');

    expect(sbir(nullCauses('rew_analyze_room', out, PREDICTED_HZ))?.predicted_boundary_nulls).toBeUndefined();
    expect(notConfirmed?.detail).toMatch(/speaker and listener positions were not given/);
    expect(JSON.stringify(out)).not.toContain('no tool takes speaker-to-boundary distances');
  });
});

describe('3d-01: positions are validated', () => {
  const withPositions = (positions: Record<string, unknown>): Record<string, unknown> => ({ ...LAYOUT_M, positions });
  const L = LAYOUT_M.positions.speakers.L;
  const listener = LAYOUT_M.positions.listener;

  const invalid: Array<[string, Record<string, unknown>, RegExp]> = [
    [
      'a listener outside the room',
      withPositions({ listener: { ...listener, from_front: 5.2 }, speakers: { L } }),
      /room_dimensions\.positions\.listener\.from_front: 5\.2 m is outside the room/
    ],
    [
      'a speaker closer than 0.05 m to the floor',
      withPositions({ listener, speakers: { L: { ...L, from_floor: 0.02 } } }),
      /room_dimensions\.positions\.speakers\.L\.from_floor: .*closer than 0\.05 m/
    ],
    [
      'a listener closer than 0.3 m to a speaker',
      withPositions({ listener: { ...L, from_front: 1 }, speakers: { L } }),
      /room_dimensions\.positions\.listener: the listener is 0\.14 m from speaker L; it must be at least 0\.3 m away/
    ],
    [
      'swapped from_left and from_front',
      withPositions({ listener, speakers: { L: { from_left: 4.5, from_front: 1, from_floor: 1.2 } } }),
      /speakers\.L\.from_left: .*Did you swap from_left and from_front\?/
    ],
    [
      'a Combined speaker position',
      withPositions({ listener, speakers: { L, Combined: L } }),
      /room_dimensions\.positions\.speakers: .*Combined/
    ],
    [
      'no speaker positions',
      withPositions({ listener, speakers: {} }),
      /room_dimensions\.positions\.speakers: give the position of at least one speaker/
    ]
  ];

  for (const tool of TOOLS) {
    it.each(invalid)(`${tool}: %s is a validation error with its path`, async (_label, dims, message) => {
      const id = await rew.ingest(buildFrequencyResponse({}));
      const outcome = await rew.call(tool, argsFor(tool, id, dims));

      expect(outcome.isError).toBe(true);
      expect(outcome.json.error_type).toBe('validation_error');
      expect(outcome.json.message).toMatch(message);
    });
  }

  it('a swap in the other direction gets the same hint', async () => {
    // A 6 m wide, 4 m long room: from_front 5 exceeds the length but fits the width
    const dims = {
      length: 4, width: 6, height: 2.5, unit: 'm',
      positions: { listener: { from_left: 3, from_front: 3, from_floor: 1.2 }, speakers: { L: { from_left: 1, from_front: 5, from_floor: 1.2 } } }
    };
    const id = await rew.ingest(buildFrequencyResponse({}));
    const outcome = await rew.call('rew_analyze_room', { measurement_id: id, room_dimensions: dims });

    expect(outcome.json.message).toMatch(/speakers\.L\.from_front: .*Did you swap from_left and from_front\?/);
  });
});

describe('3d-01 review fixes', () => {
  it('a null inside a surface\'s range is matched even when the predicted centre is above the transition frequency', async () => {
    // Ceiling: path difference 0.970 m, predicted 177 Hz (range 147-221 Hz); transition 155 Hz
    const out = await call('rew_analyze_room_modes', 150, LAYOUT_M);
    const candidate = sbir(nullCauses('rew_analyze_room_modes', out, 150));

    // A position match alone is possible (cf-07)
    expect(candidate?.grade).toBe('possible');
    expect(candidate?.predicted_boundary_nulls.map((p: ToolJson) => p.surface)).toEqual(['ceiling']);
  });

  it('a null no wall predicts gets advice about nearby objects, not walls', async () => {
    const out = await call('rew_analyze_room', UNPREDICTED_HZ, LAYOUT_M);
    const rec = (out.top_recommendations as ToolJson[]).find(r => r.feature?.kind === 'null');

    expect(rec?.action).toMatch(/nearby objects \(desk, stand, console\)/);
    expect(rec?.action).not.toMatch(/nearby walls/);
  });

  it('the GLM section of rew_analyze_room grades a remaining null with the same positions', async () => {
    const pre = await rew.ingest(buildFrequencyResponse({ features: [nullAt(PREDICTED_HZ, 15, 8)], condition: 'pre_glm' }));
    const post = await rew.ingest(buildFrequencyResponse({ features: [nullAt(PREDICTED_HZ, 15, 8)], condition: 'post_glm' }));
    const out = await rew.callOk('rew_analyze_room', { measurement_id: post, pre_measurement_id: pre, room_dimensions: LAYOUT_M });

    const persistent = (out.analysis_sections.glm_comparison.data.glm_persistent as ToolJson[]).find(p => sbir(p.causes));
    expect(persistent, 'the null persists after GLM').toBeDefined();
    // The same grade in both sections; a position match alone is possible (cf-07)
    expect(sbir(persistent!.causes)?.grade).toBe('possible');
    expect(sbir(persistent!.causes)?.predicted_boundary_nulls.map((p: ToolJson) => p.surface)).toEqual(['front_wall']);
    expect(sbir(nullCauses('rew_analyze_room', out, PREDICTED_HZ))?.grade).toBe('possible');
    expect(JSON.stringify(out.analysis_sections.glm_comparison)).not.toMatch(/positions were not given/);
  });

  it('a tool that takes no positions says so, not that they were not given', async () => {
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(PREDICTED_HZ, 15, 8)] }));
    const out = await rew.callOk('rew_interpret_with_glm_context', { measurement_id: id });
    const notConfirmed = (out.confidence_limitations as ToolJson[]).find(l => l.code === 'causes_not_confirmed');

    expect(notConfirmed?.detail).toMatch(/this tool does not take speaker and listener positions/);
  });
});
