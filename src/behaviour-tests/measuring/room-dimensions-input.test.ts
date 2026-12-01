/**
 * Ticket 11: room dimensions with an explicit unit, and validated inputs.
 *
 * Every tool that takes room dimensions takes the same `room_dimensions`
 * input `{ length, width, height, unit: 'm' | 'ft' }` (unit required), so
 * metres are never read as feet; implausible rooms, malformed GLM input and
 * unknown optimisation categories are validation errors at the tool seam.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildFrequencyResponse, nullAt, peakAt, startRewServer } from '../../test-support/index.js';
import type { RewTestServer, ToolJson } from '../../test-support/index.js';

const METRES_PER_FOOT = 0.3048;

/** The review's room: 4 x 3 x 2.5 m = 30 m³, Schroeder 2000·√(0.3 / 30) = 200 Hz. */
const ROOM_M = { length: 4, width: 3, height: 2.5, unit: 'm' } as const;
const ROOM_FT = {
  length: 4 / METRES_PER_FOOT,
  width: 3 / METRES_PER_FOOT,
  height: 2.5 / METRES_PER_FOOT,
  unit: 'ft'
} as const;
const SCHROEDER_HZ = 200;

const DIMENSION_TOOLS = ['rew_analyze_room', 'rew_analyze_room_modes', 'rew_optimize_room'] as const;

let rew: RewTestServer;

beforeAll(async () => {
  rew = await startRewServer();
});

afterAll(async () => {
  await rew.close();
});

/** Minimal valid arguments for a dimension-taking tool, plus `extra`. */
function argsFor(tool: (typeof DIMENSION_TOOLS)[number], id: string, extra: Record<string, unknown>): Record<string, unknown> {
  return tool === 'rew_optimize_room'
    ? { action: 'get_recommendation', measurement_id: id, ...extra }
    : { measurement_id: id, ...extra };
}

/** Every Schroeder / transition frequency each tool reports for a measurement with one low peak. */
async function schroederFrequencies(roomDimensions: Record<string, unknown>): Promise<Record<string, number[]>> {
  const id = await rew.ingest(buildFrequencyResponse({ features: [peakAt(60, 10, 4)] }));

  const room = await rew.callOk('rew_analyze_room', { measurement_id: id, room_dimensions: roomDimensions });
  const modes = await rew.callOk('rew_analyze_room_modes', { measurement_id: id, room_dimensions: roomDimensions });
  const optimize = await rew.callOk('rew_optimize_room', {
    action: 'get_recommendation',
    measurement_id: id,
    room_dimensions: roomDimensions
  });

  const roomFeatureCauses = (room.top_recommendations as ToolJson[])
    .filter(r => r.causes)
    .map(r => r.causes.transition_frequency_hz as number);
  const modesFeatureCauses = [...(modes.detected_peaks as ToolJson[]), ...(modes.detected_nulls as ToolJson[])]
    .map(f => f.causes.transition_frequency_hz as number);

  return {
    rew_analyze_room: [
      room.analysis_sections.room_modes.data.schroeder_frequency_hz,
      room.analysis_sections.peaks_nulls.data.transition_frequency_hz,
      ...roomFeatureCauses
    ],
    rew_analyze_room_modes: modesFeatureCauses,
    rew_optimize_room: [optimize.recommendation.causes.transition_frequency_hz]
  };
}

describe('ticket 11: one room-dimensions input with an explicit unit', () => {
  it('every tool that takes dimensions advertises the same room_dimensions input with a required unit', async () => {
    const { tools } = await rew.client.listTools();
    const withDimensions = tools.filter(t =>
      Object.keys((t.inputSchema.properties ?? {}) as Record<string, unknown>).some(k => /dimension/i.test(k))
    );

    // rew_analyze_impulse takes it too (3d-room ticket 02), to match reflections to the room's surfaces
    expect(withDimensions.map(t => t.name).sort()).toEqual([...DIMENSION_TOOLS, 'rew_analyze_impulse', 'rew_checkup', 'rew_notebook'].sort());
    const schemas = withDimensions.map(t => {
      const props = t.inputSchema.properties as Record<string, ToolJson>;
      expect(Object.keys(props).filter(k => /dimension/i.test(k))).toEqual(['room_dimensions']);
      // The numbers, or a saved layout's name (room-scan ticket 01)
      expect(props.room_dimensions.anyOf[1].required).toEqual(['saved']);
      return props.room_dimensions.anyOf[0];
    });
    for (const schema of schemas) {
      expect(schema.required).toEqual(expect.arrayContaining(['length', 'width', 'height', 'unit']));
      expect(schema.properties.unit.enum).toEqual(['m', 'ft']);
      // Same shape everywhere (descriptions aside)
      expect(Object.keys(schema.properties)).toEqual(Object.keys(schemas[0].properties));
    }
  });

  it('a 4 x 3 x 2.5 m room gives a 200 Hz Schroeder frequency from every tool, in metres and in feet', async () => {
    const fromMetres = await schroederFrequencies(ROOM_M);
    const fromFeet = await schroederFrequencies(ROOM_FT);

    for (const tool of DIMENSION_TOOLS) {
      expect(fromMetres[tool].length, `${tool} reports a Schroeder frequency`).toBeGreaterThan(0);
      for (const hz of [...fromMetres[tool], ...fromFeet[tool]]) {
        expect(hz, tool).toBeCloseTo(SCHROEDER_HZ, 6);
      }
    }
  });

  it('the review scenario (metres typed into a feet input) is rejected, not reported as a 1189 Hz room', async () => {
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(84, 15, 8)] }));
    const outcome = await rew.call('rew_analyze_room', {
      measurement_id: id,
      room_dimensions: { length: 4, width: 3, height: 2.5, unit: 'ft' }
    });

    expect(outcome.isError).toBe(true);
    expect(outcome.json.error_type).toBe('validation_error');
    // Says what was received, in which unit, and that it would be plausible in metres
    expect(outcome.json.message).toContain('room_dimensions.length');
    expect(outcome.json.message).toMatch(/4 ft \(1\.22 m\)/);
    expect(outcome.json.message).toMatch(/unit 'm'/);
    expect(outcome.json.message).toContain('room_dimensions.height');
  });

  it.each(DIMENSION_TOOLS)('%s: dimensions without a unit are a validation error', async tool => {
    const id = await rew.ingest(buildFrequencyResponse({}));
    const outcome = await rew.call(tool, argsFor(tool, id, { room_dimensions: { length: 5, width: 4, height: 2.5 } }));

    expect(outcome.isError).toBe(true);
    expect(outcome.json.error_type).toBe('validation_error');
    expect(outcome.json.message).toContain('room_dimensions.unit');
  });

  it('the full-calibration prompt asks for the unit and says how to pass the dimensions', async () => {
    const prompt = await rew.client.getPrompt({ name: 'rew_calibration_full', arguments: { room_dimensions: '4x3x2.5 m' } });
    const text = (prompt.messages[0].content as { text: string }).text;

    expect(text).toContain('4x3x2.5 m');
    expect(text).toMatch(/room_dimensions \{ length, width, height, unit \}/);
    expect(text).toMatch(/if no unit is stated, ask/i);
  });

  it('the old room_dimensions_m input of rew_analyze_room_modes is gone (validation error, not silently ignored)', async () => {
    const id = await rew.ingest(buildFrequencyResponse({}));
    const outcome = await rew.call('rew_analyze_room_modes', {
      measurement_id: id,
      room_dimensions_m: { length: 5, width: 4, height: 2.5 }
    });

    expect(outcome.isError).toBe(true);
    expect(outcome.json.error_type).toBe('validation_error');
    expect(outcome.json.message).toContain('room_dimensions_m');
  });
});

describe('ticket 11: implausible rooms are rejected', () => {
  const implausible: Array<[string, Record<string, unknown>, RegExp]> = [
    ['a 0.5 m long room', { length: 0.5, width: 4, height: 2.5, unit: 'm' }, /room_dimensions\.length: 0\.5 m /],
    ['a 1 m high room', { length: 5, width: 4, height: 1, unit: 'm' }, /room_dimensions\.height: 1 m /],
    ['a 200 m wide room', { length: 5, width: 200, height: 2.5, unit: 'm' }, /room_dimensions\.width: 200 m /],
    ['a 300 ft long room', { length: 300, width: 15, height: 9, unit: 'ft' }, /room_dimensions\.length: 300 ft \(91\.44 m\)/],
    ['a 3 ft high room', { length: 20, width: 15, height: 3, unit: 'ft' }, /room_dimensions\.height: 3 ft \(0\.91 m\)/]
  ];

  for (const tool of DIMENSION_TOOLS) {
    it.each(implausible)(`${tool}: %s is a validation error naming the value and unit`, async (_label, dims, message) => {
      const id = await rew.ingest(buildFrequencyResponse({}));
      const outcome = await rew.call(tool, argsFor(tool, id, { room_dimensions: dims }));

      expect(outcome.isError).toBe(true);
      expect(outcome.json.error_type).toBe('validation_error');
      expect(outcome.json.message).toMatch(message);
      expect(outcome.json.message).toMatch(/plausible/);
    });
  }

  it('an unknown unit is a validation error', async () => {
    const id = await rew.ingest(buildFrequencyResponse({}));
    const outcome = await rew.call('rew_analyze_room', {
      measurement_id: id,
      room_dimensions: { length: 5, width: 4, height: 2.5, unit: 'feet' }
    });

    expect(outcome.isError).toBe(true);
    expect(outcome.json.error_type).toBe('validation_error');
    expect(outcome.json.message).toContain('room_dimensions.unit');
  });
});

describe('ticket 11: GLM interpretation input', () => {
  it.each([
    ['a non-string measurement_id', { measurement_id: 42 }],
    ['an unknown glm_version', { measurement_id: 'x', glm_version: 'glm5' }],
    ['an unknown key', { measurement_id: 'x', detected_peaks: [] }]
  ])('rejects %s with a validation error', async (_label, args) => {
    const outcome = await rew.call('rew_interpret_with_glm_context', args);

    expect(outcome.isError).toBe(true);
    expect(outcome.json.error_type).toBe('validation_error');
  });
});

describe('ticket 11: optimisation inputs', () => {
  it('target_category is an enumeration of the categories validation handles', async () => {
    const { tools } = await rew.client.listTools();
    const optimize = tools.find(t => t.name === 'rew_optimize_room')!;
    const props = optimize.inputSchema.properties as Record<string, ToolJson>;

    expect([...props.target_category.enum].sort()).toEqual(
      ['lr_symmetry', 'null', 'peak', 'room_modes', 'sbir', 'sub_integration'].sort()
    );
  });

  it('an unknown target_category is a validation error, not a silent "bass range" validation', async () => {
    const pair = await rew.ingestAll({
      before: buildFrequencyResponse({ features: [peakAt(60, 10, 4)] }),
      after: buildFrequencyResponse({ features: [peakAt(60, 4, 4)] })
    });
    const outcome = await rew.call('rew_optimize_room', {
      action: 'validate_adjustment',
      measurement_id: pair.after,
      pre_measurement_id: pair.before,
      target_frequency_hz: 60,
      target_category: 'bass'
    });

    expect(outcome.isError).toBe(true);
    expect(outcome.json.error_type).toBe('validation_error');
    expect(outcome.json.message).toContain('target_category');
  });

  it('every issue_category get_recommendation returns is accepted back as target_category', async () => {
    const pair = await rew.ingestAll({
      before: buildFrequencyResponse({ features: [nullAt(84, 15, 8)] }),
      after: buildFrequencyResponse({ features: [nullAt(84, 6, 8)] })
    });
    const rec = await rew.callOk('rew_optimize_room', { action: 'get_recommendation', measurement_id: pair.before });
    const validated = await rew.callOk('rew_optimize_room', {
      action: 'validate_adjustment',
      measurement_id: pair.after,
      pre_measurement_id: pair.before,
      target_frequency_hz: rec.recommendation.issue_frequency_hz,
      target_category: rec.recommendation.issue_category
    });

    expect(validated.improvement_type).toBe('improved');
  });

  it('session_id, which had no effect, is no longer accepted', async () => {
    const { tools } = await rew.client.listTools();
    const optimize = tools.find(t => t.name === 'rew_optimize_room')!;
    expect(Object.keys(optimize.inputSchema.properties as object)).not.toContain('session_id');

    const id = await rew.ingest(buildFrequencyResponse({}));
    const outcome = await rew.call('rew_optimize_room', {
      action: 'get_recommendation',
      measurement_id: id,
      session_id: 'abc'
    });
    expect(outcome.isError).toBe(true);
    expect(outcome.json.error_type).toBe('validation_error');
    expect(outcome.json.message).toContain('session_id');
  });

  it('room_dimensions has an effect on get_recommendation: causes are graded against the room', async () => {
    const id = await rew.ingest(buildFrequencyResponse({ features: [peakAt(60, 10, 4)] }));
    const without = await rew.callOk('rew_optimize_room', { action: 'get_recommendation', measurement_id: id });
    const withRoom = await rew.callOk('rew_optimize_room', {
      action: 'get_recommendation',
      measurement_id: id,
      room_dimensions: ROOM_M
    });

    expect(without.recommendation.causes.transition_basis).toBe('default');
    expect(withRoom.recommendation.causes.transition_basis).toBe('schroeder');
  });
});
