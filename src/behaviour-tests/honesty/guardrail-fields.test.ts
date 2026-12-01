/**
 * Ticket 15: every advice-producing tool output carries
 * `human_judgment_required: true` and `confidence_limitations`
 * (docs/guardrails.md), and the limitations are derived from what the call
 * was actually given: a sparse call lists what was missing or weak, a fully
 * specified one does not.
 *
 * At the MCP tool seam: ingest synthetic measurements, call each tool, and
 * assert on the two fields the user's assistant relays.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  buildFrequencyResponse,
  buildImpulseResponse,
  buildSpeakerSet,
  nullAt,
  peakAt,
  startRewServer,
  type RewTestServer,
  type ToolJson
} from '../../test-support/index.js';

/**
 * Registered tools that give no room-acoustics advice, each with the reason.
 * A tool registered later must be added here or to `ADVICE_SCENARIOS`.
 */
const NOT_ADVICE: Record<string, string> = {
  rew_ingest_measurement:
    'Parses and stores a measurement; its data_quality warnings feed the confidence_limitations of the tools that analyse it',
  rew_room_scan: 'Reads the room\'s geometry from a scan; the tools that use it carry geometry_predicted',
  rew_average_measurements: 'Builds a derived measurement (a spatial average); gives no advice about it',
  rew_api_connect: 'Live REW API: connection control',
  rew_api_list_measurements: 'Live REW API: lists what REW holds',
  rew_api_get_measurement: 'Live REW API: fetches and stores a measurement (data transfer, like ingest)',
  rew_api_measure: 'Live REW API: triggers a measurement',
  rew_api_audio: 'Live REW API: audio device configuration',
  rew_api_generator: 'Live REW API: signal generator control',
  rew_api_spl_meter: 'Live REW API: SPL meter readings',
  rew_api_measure_workflow: 'Live REW API: measurement orchestration',
  rew_api_calibrate_spl:
    'Live REW API: playback-level set-up guidance against an SPL meter reading, not advice about the room',
  rew_api_check_levels: 'Live REW API: input-gain set-up guidance from a level reading, not advice about the room',
  rew_demo_room: 'Loads the computed demo room; advice made from it carries synthetic_demo',
  rew_notebook: 'Stores and returns measurements, logged text and the results of other tools; gives no advice of its own',
  rew_api_measurement_session: 'Live REW API: measurement session state',
  rew_api_capture: 'Live REW API: records a measurement the user takes by hand; its data quality feeds the tools that analyse it',
  rew_api_measurement_commands: 'Live REW API: runs REW commands on a measurement',
  rew_api_measurement_eq: "Live REW API: relays REW's own EQ settings and filter results",
  rew_api_import: 'Live REW API: imports data into REW',
  rew_api_eq: "Live REW API: REW's global EQ defaults",
  rew_api_groups: 'Live REW API: measurement groups',
  rew_api_rta: 'Live REW API: real-time analyser control'
};

interface Limitation {
  code: string;
  detail: string;
}

function limitationsOf(out: ToolJson): Limitation[] {
  return out.confidence_limitations as Limitation[];
}

function codes(out: ToolJson): string[] {
  return limitationsOf(out).map(l => l.code);
}

/** The guardrail fields are present and well formed. */
function expectGuardrailFields(out: ToolJson): void {
  expect(out.human_judgment_required).toBe(true);
  expect(Array.isArray(out.confidence_limitations)).toBe(true);
  for (const l of limitationsOf(out)) {
    expect(typeof l.code).toBe('string');
    expect(l.detail.length).toBeGreaterThan(20);
  }
}

describe('ticket 15: guardrail fields on every advice output', () => {
  let rew: RewTestServer;

  beforeEach(async () => {
    rew = await startRewServer();
  });

  afterEach(async () => {
    await rew.close();
  });

  // --------------------------------------------------------------------------
  // Measurements
  // --------------------------------------------------------------------------

  /** A measurement from one position at REW's coarse 1/12-octave export, with a deep null. */
  const sparseResponse = () => buildFrequencyResponse({ pointsPerOctave: 12, features: [nullAt(84, 15, 8)] });

  /** A 48-PPO measurement with one null. */
  const fineResponse = (seed = 0) =>
    buildFrequencyResponse({
      features: [nullAt(84, 15, 8), peakAt(400 + seed, 0.5, 4)],
      ...(seed > 0 && { condition: `position_${seed}` })
    });

  /** A spatial average of three 48-PPO positions (not a single position). */
  async function averagedResponse(): Promise<string> {
    const ids = [await rew.ingest(fineResponse(1)), await rew.ingest(fineResponse(2)), await rew.ingest(fineResponse(3))];
    const avg = await rew.callOk('rew_average_measurements', { measurement_ids: ids });
    return avg.averaged_measurement_id as string;
  }

  const room = { length: 5.2, width: 3.8, height: 2.6, unit: 'm' };

  /** A room whose front wall predicts a null near 100 Hz for the left speaker. */
  const placedRoom = {
    length: 5.2, width: 3.8, height: 2.6, unit: 'm',
    positions: { listener: { from_left: 1.9, from_front: 3.0, from_floor: 1.2 }, speakers: { L: { from_left: 1.4, from_front: 0.9, from_floor: 1.2 } } }
  };

  /** An impulse response whose header gives no sample rate, with a high noise floor and one reflection. */
  function sparseImpulse(): string {
    const ir = buildImpulseResponse({
      t60Seconds: 0.6,
      noiseFloorDb: -40,
      durationSeconds: 1,
      reflections: [{ delayMs: 3, levelDb: -6 }]
    });
    return ir.text
      .split('\n')
      .filter(line => !/sample interval/i.test(line))
      .join('\n');
  }

  /** A clean 48 kHz impulse response with plenty of decay above its noise floor. */
  const cleanImpulse = () => buildImpulseResponse({ t60Seconds: 0.4, noiseFloorDb: -90 });

  // --------------------------------------------------------------------------
  // Every advice-producing tool, sparse and fully specified
  // --------------------------------------------------------------------------

  interface Scenario {
    /** A sparse call: limitations it must list. */
    sparse: () => Promise<ToolJson>;
    sparseCodes: string[];
    /** The same call fully specified: the sparse codes it must no longer list. */
    full?: () => Promise<ToolJson>;
    resolvedCodes?: string[];
  }

  const ADVICE_SCENARIOS: Record<string, Scenario> = {
    rew_analyze_room: {
      sparse: async () => {
        const set = buildSpeakerSet({ sub: { phase: 'none' }, left: { pointsPerOctave: 12, phase: 'none', features: [nullAt(84, 15, 8)] } });
        const ids = await rew.ingestAll({ left: set.left, sub: set.sub! });
        return rew.callOk('rew_analyze_room', { measurement_id: ids.left, sub_measurement_id: ids.sub, glm_in_use: true });
      },
      sparseCodes: [
        'low_frequency_resolution',
        'single_measurement_position',
        'room_dimensions_not_given',
        'causes_not_confirmed',
        'no_phase_data',
        'not_analysed',
        'glm_post_only'
      ],
      full: async () => {
        const set = buildSpeakerSet({ room: { features: [nullAt(84, 15, 8)] } });
        const ids = await rew.ingestAll({ left: set.left, right: set.right, sub: set.sub! });
        const avg = await rew.callOk('rew_average_measurements', { measurement_ids: [ids.left, ids.right] });
        return rew.callOk('rew_analyze_room', {
          measurement_id: avg.averaged_measurement_id,
          pre_measurement_id: ids.left,
          left_measurement_id: ids.left,
          right_measurement_id: ids.right,
          sub_measurement_id: ids.sub,
          room_dimensions: room
        });
      },
      resolvedCodes: [
        'low_frequency_resolution',
        'single_measurement_position',
        'room_dimensions_not_given',
        'no_phase_data',
        'not_analysed',
        'glm_post_only'
      ]
    },

    rew_checkup: {
      sparse: async () => rew.callOk('rew_checkup', {
        left_measurement_id: await rew.ingest(buildFrequencyResponse({ pointsPerOctave: 12, features: [nullAt(84, 15, 8)] }))
      }),
      sparseCodes: ['low_frequency_resolution', 'single_measurement_position', 'room_dimensions_not_given', 'causes_not_confirmed', 'not_analysed'],
      full: async () => {
        const set = buildSpeakerSet({ room: { features: [nullAt(84, 15, 8)] } });
        const ids = await rew.ingestAll({ left: set.left, right: set.right, sub: set.sub! });
        return rew.callOk('rew_checkup', {
          left_measurement_id: ids.left, right_measurement_id: ids.right, sub_measurement_id: ids.sub, room_dimensions: room
        });
      },
      resolvedCodes: ['low_frequency_resolution', 'room_dimensions_not_given', 'not_analysed']
    },

    'rew_optimize_room:get_recommendation': {
      sparse: async () => {
        const set = buildSpeakerSet({ sub: { phase: 'none' }, left: { pointsPerOctave: 12, phase: 'none', features: [nullAt(84, 15, 8)] } });
        const ids = await rew.ingestAll({ left: set.left, sub: set.sub! });
        return rew.callOk('rew_optimize_room', {
          action: 'get_recommendation',
          measurement_id: ids.left,
          left_measurement_id: ids.left,
          sub_measurement_id: ids.sub
        });
      },
      sparseCodes: [
        'low_frequency_resolution',
        'single_measurement_position',
        'room_dimensions_not_given',
        'causes_not_confirmed',
        'no_phase_data',
        'not_analysed'
      ],
      full: async () => {
        const set = buildSpeakerSet({ room: { features: [nullAt(84, 15, 8)] } });
        const ids = await rew.ingestAll({ left: set.left, right: set.right, sub: set.sub! });
        const avg = await rew.callOk('rew_average_measurements', { measurement_ids: [ids.left, ids.right] });
        return rew.callOk('rew_optimize_room', {
          action: 'get_recommendation',
          measurement_id: avg.averaged_measurement_id,
          left_measurement_id: ids.left,
          right_measurement_id: ids.right,
          sub_measurement_id: ids.sub,
          room_dimensions: room
        });
      },
      resolvedCodes: ['low_frequency_resolution', 'single_measurement_position', 'room_dimensions_not_given', 'no_phase_data', 'not_analysed']
    },

    'rew_optimize_room:validate_adjustment': {
      sparse: async () => {
        const pre = await rew.ingest(buildFrequencyResponse({ pointsPerOctave: 12, features: [nullAt(84, 15, 8)] }));
        const post = await rew.ingest(buildFrequencyResponse({ startHz: 200, features: [nullAt(1000, 6, 4)] }));
        return rew.callOk('rew_optimize_room', {
          action: 'validate_adjustment',
          pre_measurement_id: pre,
          measurement_id: post,
          target_frequency_hz: 84,
          target_category: 'null'
        });
      },
      sparseCodes: ['low_frequency_resolution', 'single_measurement_position', 'not_measurable'],
      full: async () => {
        const pre = await rew.ingest(fineResponse());
        const post = await averagedResponse();
        return rew.callOk('rew_optimize_room', {
          action: 'validate_adjustment',
          pre_measurement_id: pre,
          measurement_id: post,
          target_frequency_hz: 84,
          target_category: 'null'
        });
      },
      resolvedCodes: ['low_frequency_resolution', 'single_measurement_position', 'not_measurable']
    },

    'rew_optimize_room:validate_treatment': {
      sparse: async () => rew.callOk('rew_optimize_room', {
        action: 'validate_treatment',
        pre_measurement_id: await rew.ingest(buildImpulseResponse({ t60Seconds: 0.9, noiseFloorDb: -80, seed: 5, reflections: [{ delayMs: 3, levelDb: -5 }] })),
        measurement_id: await rew.ingest(buildImpulseResponse({ t60Seconds: 0.4, noiseFloorDb: -80, seed: 6 }))
      }),
      sparseCodes: ['change_not_attributed', 'reflection_repeatability_assumed'],
      full: async () => rew.callOk('rew_optimize_room', {
        action: 'validate_treatment',
        pre_measurement_id: await rew.ingest(buildImpulseResponse({ t60Seconds: 0.9, noiseFloorDb: -80, seed: 5 })),
        measurement_id: await rew.ingest(buildImpulseResponse({ t60Seconds: 0.4, noiseFloorDb: -80, seed: 6 })),
        return_measurement_id: await rew.ingest(buildImpulseResponse({ t60Seconds: 0.9, noiseFloorDb: -80, seed: 7 }))
      }),
      resolvedCodes: ['change_not_attributed']
    },

    'rew_optimize_room:propose_experiment': {
      sparse: async () => rew.callOk('rew_optimize_room', {
        action: 'propose_experiment',
        measurement_id: await rew.ingest(buildFrequencyResponse({ pointsPerOctave: 12, features: [nullAt(100, 12, 4)] })),
        target_frequency_hz: 100,
        room_dimensions: placedRoom
      }),
      sparseCodes: ['low_frequency_resolution', 'geometry_predicted', 'experiment_assumptions'],
      full: async () => rew.callOk('rew_optimize_room', {
        action: 'propose_experiment',
        measurement_id: await rew.ingest(buildFrequencyResponse({ features: [nullAt(100, 12, 4)] })),
        target_frequency_hz: 100,
        room_dimensions: placedRoom
      }),
      resolvedCodes: ['low_frequency_resolution']
    },

    'rew_optimize_room:evaluate_experiment': {
      sparse: async () => rew.callOk('rew_optimize_room', {
        action: 'evaluate_experiment',
        pre_measurement_id: await rew.ingest(buildFrequencyResponse({ pointsPerOctave: 12, features: [nullAt(100, 12, 4)] })),
        measurement_id: await rew.ingest(buildFrequencyResponse({ pointsPerOctave: 12, features: [nullAt(100, 12, 4)], condition: 'moved' })),
        target_frequency_hz: 100,
        room_dimensions: placedRoom,
        moved_to: { from_left: 1.4, from_front: 0.6, from_floor: 1.2 }
      }),
      sparseCodes: ['low_frequency_resolution', 'geometry_predicted', 'experiment_assumptions'],
      full: async () => rew.callOk('rew_optimize_room', {
        action: 'evaluate_experiment',
        pre_measurement_id: await rew.ingest(buildFrequencyResponse({ features: [nullAt(100, 12, 4)] })),
        measurement_id: await rew.ingest(buildFrequencyResponse({ features: [nullAt(100, 12, 4)], condition: 'moved' })),
        target_frequency_hz: 100,
        room_dimensions: placedRoom,
        moved_to: { from_left: 1.4, from_front: 0.6, from_floor: 1.2 }
      }),
      resolvedCodes: ['low_frequency_resolution']
    },

    'rew_optimize_room:check_progress': {
      sparse: async () => {
        const id = await rew.ingest(sparseResponse());
        return rew.callOk('rew_optimize_room', { action: 'check_progress', measurement_id: id });
      },
      sparseCodes: ['low_frequency_resolution', 'single_measurement_position', 'criterion_not_measured'],
      full: async () => {
        const set = buildSpeakerSet({ room: { features: [nullAt(84, 15, 8)] } });
        const ids = await rew.ingestAll({ left: set.left, right: set.right, sub: set.sub! });
        const avg = await rew.callOk('rew_average_measurements', { measurement_ids: [ids.left, ids.right] });
        return rew.callOk('rew_optimize_room', {
          action: 'check_progress',
          measurement_id: avg.averaged_measurement_id,
          left_measurement_id: ids.left,
          right_measurement_id: ids.right,
          sub_measurement_id: ids.sub
        });
      },
      resolvedCodes: ['low_frequency_resolution', 'single_measurement_position']
    },

    rew_analyze_room_modes: {
      sparse: async () => {
        const id = await rew.ingest(sparseResponse());
        return rew.callOk('rew_analyze_room_modes', { measurement_id: id });
      },
      sparseCodes: ['low_frequency_resolution', 'single_measurement_position', 'room_dimensions_not_given', 'causes_not_confirmed'],
      full: async () => rew.callOk('rew_analyze_room_modes', { measurement_id: await averagedResponse(), room_dimensions: room }),
      resolvedCodes: ['low_frequency_resolution', 'single_measurement_position', 'room_dimensions_not_given']
    },

    rew_analyze_decay: {
      sparse: async () => {
        const id = await rew.ingest(sparseImpulse());
        return rew.callOk('rew_analyze_decay', { measurement_id: id });
      },
      sparseCodes: ['sample_rate_assumed', 'single_measurement_position', 'no_frequency_response'],
      full: async () => rew.callOk('rew_analyze_decay', { measurement_id: await rew.ingest(cleanImpulse()) }),
      resolvedCodes: ['sample_rate_assumed', 'decay_not_measurable', 'decay_low_confidence']
    },

    rew_analyze_impulse: {
      sparse: async () => {
        const id = await rew.ingest(sparseImpulse());
        return rew.callOk('rew_analyze_impulse', { measurement_id: id });
      },
      sparseCodes: ['sample_rate_assumed', 'reflection_source_unconfirmed'],
      full: async () => rew.callOk('rew_analyze_impulse', { measurement_id: await rew.ingest(cleanImpulse()) }),
      resolvedCodes: ['sample_rate_assumed']
    },

    rew_interpret_with_glm_context: {
      sparse: async () => {
        const id = await rew.ingest(sparseResponse());
        return rew.callOk('rew_interpret_with_glm_context', { measurement_id: id });
      },
      sparseCodes: ['low_frequency_resolution', 'single_measurement_position', 'glm_post_only', 'causes_not_confirmed'],
      full: async () => {
        const pre = await rew.ingest(buildFrequencyResponse({ features: [peakAt(60, 9, 4), peakAt(125, 7, 4)] }));
        const post = await averagedResponse();
        return rew.callOk('rew_interpret_with_glm_context', { measurement_id: post, pre_measurement_id: pre });
      },
      resolvedCodes: ['low_frequency_resolution', 'single_measurement_position', 'glm_post_only']
    },

    rew_compare_to_target: {
      sparse: async () => {
        const id = await rew.ingest(buildFrequencyResponse({ pointsPerOctave: 12, endHz: 200 }));
        return rew.callOk('rew_compare_to_target', { measurement_id: id });
      },
      sparseCodes: ['low_frequency_resolution', 'single_measurement_position', 'alignment_fallback', 'partial_range'],
      full: async () => rew.callOk('rew_compare_to_target', { measurement_id: await averagedResponse() }),
      resolvedCodes: ['low_frequency_resolution', 'single_measurement_position', 'alignment_fallback', 'partial_range']
    },

    rew_compare_measurements: {
      sparse: async () => {
        const a = await rew.ingest(buildFrequencyResponse({ pointsPerOctave: 12, endHz: 1000 }));
        const b = await rew.ingest(buildFrequencyResponse({ endHz: 1000, features: [nullAt(84, 10, 6)] }));
        return rew.callOk('rew_compare_measurements', { measurement_ids: [a, b], comparison_type: 'placement_comparison' });
      },
      sparseCodes: ['low_frequency_resolution', 'single_measurement_position', 'partial_range'],
      full: async () => {
        const a = await rew.ingest(fineResponse());
        const b = await averagedResponse();
        return rew.callOk('rew_compare_measurements', { measurement_ids: [a, b], comparison_type: 'before_after' });
      },
      resolvedCodes: ['low_frequency_resolution', 'single_measurement_position', 'partial_range']
    }
  };

  /** The tool name of a scenario key (`tool` or `tool:action`). */
  const toolOf = (key: string): string => key.split(':')[0];

  it('classifies every registered tool as advice-producing (with a scenario) or not (with a reason)', async () => {
    const { tools } = await rew.client.listTools();
    const registered = tools.map(t => t.name).sort();
    const advice = new Set(Object.keys(ADVICE_SCENARIOS).map(toolOf));

    for (const name of registered) {
      const classified = advice.has(name) || name in NOT_ADVICE;
      expect(classified, `${name} is not classified: add a scenario to ADVICE_SCENARIOS or a reason to NOT_ADVICE`).toBe(true);
      expect(advice.has(name) && name in NOT_ADVICE, `${name} is in both lists`).toBe(false);
    }
    // No stale entries for tools that are no longer registered
    for (const name of [...advice, ...Object.keys(NOT_ADVICE)]) {
      expect(registered).toContain(name);
    }
    // Every rew_optimize_room action is covered
    const actions = Object.keys(ADVICE_SCENARIOS).filter(k => toolOf(k) === 'rew_optimize_room').map(k => k.split(':')[1]);
    const optimize = tools.find(t => t.name === 'rew_optimize_room');
    const actionEnum = (optimize?.inputSchema.properties as Record<string, { enum?: string[] }>).action.enum;
    expect(actions.sort()).toEqual([...(actionEnum ?? [])].sort());
  });

  describe.each(Object.keys(ADVICE_SCENARIOS))('%s', key => {
    const scenario = ADVICE_SCENARIOS[key];

    it('carries human_judgment_required and lists what a sparse call was missing', async () => {
      const out = await scenario.sparse();

      expectGuardrailFields(out);
      for (const code of scenario.sparseCodes) {
        expect(codes(out), `expected ${code} in ${JSON.stringify(limitationsOf(out), null, 2)}`).toContain(code);
      }
    });

    if (scenario.full) {
      it('lists fewer limitations when the call is fully specified, and not the ones it resolved', async () => {
        const sparse = await scenario.sparse();
        await rew.close();
        rew = await startRewServer();
        const full = await scenario.full!();

        expectGuardrailFields(full);
        for (const code of scenario.resolvedCodes ?? []) {
          expect(codes(full), `did not expect ${code} in ${JSON.stringify(limitationsOf(full), null, 2)}`).not.toContain(code);
        }
        expect(limitationsOf(full).length).toBeLessThan(limitationsOf(sparse).length);
      });
    }
  });

  // --------------------------------------------------------------------------
  // The limitations are specific to the call
  // --------------------------------------------------------------------------

  describe('limitations name what was missing for this call', () => {
    it('names the measurement and its resolution', async () => {
      const id = await rew.ingest(sparseResponse());
      const out = await rew.callOk('rew_analyze_room_modes', { measurement_id: id });

      const resolution = limitationsOf(out).find(l => l.code === 'low_frequency_resolution');
      expect(resolution?.detail).toContain(id);
      expect(resolution?.detail).toMatch(/12 points per octave/);
    });

    it('says when room-mode correlation is not informative and when a Q could not be measured', async () => {
      const id = await rew.ingest(buildFrequencyResponse({ startHz: 40, features: [nullAt(60, 10, 1), peakAt(132, 6, 6)] }));
      const out = await rew.callOk('rew_analyze_room_modes', { measurement_id: id, room_dimensions: room });

      expect(codes(out)).toContain('mode_correlation_not_informative');
      const undeterminedQ = out.detected_issues.issues.filter((i: { q_factor: unknown }) => i.q_factor === 'undetermined');
      expect(undeterminedQ.length).toBeGreaterThan(0);
      expect(limitationsOf(out).find(l => l.code === 'q_undetermined')?.detail)
        .toContain(`at ${undeterminedQ[0].frequency_hz.toFixed(0)} Hz`);
    });

    it('lists each progress criterion that was not measured, with its reason', async () => {
      const left = await rew.ingest(fineResponse());
      const out = await rew.callOk('rew_optimize_room', { action: 'check_progress', measurement_id: left, left_measurement_id: left });

      const notMeasured = limitationsOf(out).filter(l => l.code === 'criterion_not_measured');
      expect(notMeasured.map(l => l.detail.split(' ')[0]).sort()).toEqual(['lr_balance', 'sub_integration']);
      expect(notMeasured.find(l => l.detail.startsWith('lr_balance'))?.detail).toMatch(/right_measurement_id/);
    });

    it('says the sub delay is ambiguous when it could be off by whole cycles', async () => {
      const set = buildSpeakerSet({ sub: { lowpass: { frequencyHz: 80, order: 1, alignment: 'butterworth' } } });
      const ids = await rew.ingestAll({ left: set.left, sub: set.sub! });
      const out = await rew.callOk('rew_analyze_room', { measurement_id: ids.left, sub_measurement_id: ids.sub });

      expect(codes(out)).toContain('sub_delay_ambiguous');
      expect(codes(out)).not.toContain('no_phase_data');
    });

    it('reports decay frequencies that could not be measured', async () => {
      const ir = buildImpulseResponse({ t60Seconds: 0.6, noiseFloorDb: -30, durationSeconds: 1 });
      const out = await rew.callOk('rew_analyze_decay', { measurement_id: await rew.ingest(ir) });

      expect(out.not_measurable_frequencies.length).toBeGreaterThan(0);
      const limitation = limitationsOf(out).find(l => l.code === 'decay_not_measurable');
      expect(limitation?.detail).toContain(`${out.not_measurable_frequencies.length} of`);
    });

    it('says when a band-range validation stands in for an analysis it does not run', async () => {
      const pre = await rew.ingest(fineResponse());
      const post = await rew.ingest(fineResponse());
      const out = await rew.callOk('rew_optimize_room', {
        action: 'validate_adjustment',
        pre_measurement_id: pre,
        measurement_id: post,
        target_frequency_hz: 60,
        target_category: 'sub_integration'
      });

      expect(codes(out)).toContain('proxy_metric');
    });

    it('keeps rew_compare_measurements analysis_limitations as the limitation details', async () => {
      const a = await rew.ingest(buildFrequencyResponse({ pointsPerOctave: 12 }));
      const b = await rew.ingest(fineResponse());
      const out = await rew.callOk('rew_compare_measurements', { measurement_ids: [a, b], comparison_type: 'before_after' });

      expect(out.analysis_limitations).toEqual(limitationsOf(out).map(l => l.detail));
    });
  });
});
