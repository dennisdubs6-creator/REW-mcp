/**
 * rew_average_measurements: what may be averaged, what the result says was
 * averaged, and what the stored average claims to be.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildFrequencyResponse, buildImpulseResponse, startRewServer } from '../test-support/index.js';
import type { RewTestServer, ToolJson } from '../test-support/index.js';
import { measurementStore } from '../store/measurement.js';
import { isSpatialAverage } from '../interpretation/guardrails.js';

let rew: RewTestServer;

beforeEach(async () => {
  rew = await startRewServer();
});

afterEach(async () => {
  await rew.close();
});

function codes(out: ToolJson): string[] {
  return (out.confidence_limitations as Array<{ code: string }>).map(l => l.code);
}

/** A 75 dB flat export with the same phase at every point (0 is what REW writes for "no phase"). */
function flatWithPhase(phaseDeg: number): string {
  const rows = Array.from({ length: 200 }, (_, i) => `${(20 * Math.pow(1000, i / 199)).toFixed(3)} 75.000 ${phaseDeg.toFixed(1)}`);
  return ['* Freq(Hz) SPL(dB) Phase(degrees)', ...rows].join('\n');
}

describe('an impulse-only measurement among the inputs', () => {
  it('is left out: the level, the count and the sources are those of the responses', async () => {
    const a = await rew.ingest(flatWithPhase(0));
    const ir = await rew.ingest(buildImpulseResponse({ t60Seconds: 0.3, durationSeconds: 0.5 }));
    const b = await rew.ingest(flatWithPhase(0));

    const out = await rew.callOk('rew_average_measurements', { measurement_ids: [a, ir, b] });

    expect(out.quick_stats.midrange_avg_db).toBeCloseTo(75, 6);
    expect(out.input_measurements).toBe(2);
    expect(out.alignment_offsets_db).toEqual([0, 0]);
    expect(out.source_measurements.map((s: { id: string }) => s.id)).toEqual([a, b]);
    expect(out.warnings.join(' ')).toMatch(new RegExp(`${ir}.*no frequency response`));
    const stored = measurementStore.get(out.averaged_measurement_id)!;
    expect(stored.metadata.notes).toContain('from 2 measurements');
    expect(stored.parsed_file_metadata.source_description).not.toContain(ir);
  });

  it('takes its weight with it', async () => {
    const loud = await rew.ingest(flatWithPhase(0).replaceAll('75.000', '85.000'));
    const ir = await rew.ingest(buildImpulseResponse({ t60Seconds: 0.3, durationSeconds: 0.5 }));
    const quiet = await rew.ingest(flatWithPhase(0));

    const out = await rew.callOk('rew_average_measurements', {
      measurement_ids: [loud, ir, quiet], method: 'db', align_spl: false, weights: [0, 0.5, 1]
    });

    expect(out.quick_stats.midrange_avg_db).toBeCloseTo(75, 6);
  });

  it('does not let a weight list of the wrong length match by accident', async () => {
    const loud = await rew.ingest(flatWithPhase(0).replaceAll('75.000', '85.000'));
    const ir = await rew.ingest(buildImpulseResponse({ t60Seconds: 0.3, durationSeconds: 0.5 }));
    const quiet = await rew.ingest(flatWithPhase(0));

    const out = await rew.callOk('rew_average_measurements', {
      measurement_ids: [loud, ir, quiet], method: 'db', align_spl: false, weights: [0, 1]
    });

    expect(out.quick_stats.midrange_avg_db).toBeCloseTo(80, 6);
    expect(out.warnings.join(' ')).toMatch(/using equal weights/);
  });

  it('is left out of the repeatability figures too', async () => {
    const ids = [];
    for (const seed of [1, 2, 3]) ids.push(await rew.ingest(buildFrequencyResponse({ noise: { stdDb: 0.5, seed } })));
    const ir = await rew.ingest(buildImpulseResponse({ t60Seconds: 0.3, durationSeconds: 0.5 }));

    const out = await rew.callOk('rew_average_measurements', { measurement_ids: [ir, ...ids], measurement_type: 'repeats' });

    expect(out.repeatability.sweeps).toBe(3);
    expect(out.repeatability.source_measurement_ids).toEqual(ids);
  });
});

describe('what the stored average is called', () => {
  async function average(measurement_type: 'repeats' | 'positions'): Promise<string> {
    const ids = [];
    for (const seed of [1, 2, 3]) ids.push(await rew.ingest(buildFrequencyResponse({ noise: { stdDb: 0.5, seed } })));
    return (await rew.callOk('rew_average_measurements', { measurement_ids: ids, measurement_type })).averaged_measurement_id;
  }

  it('repeats of one position stay one position', async () => {
    const id = await average('repeats');
    expect(isSpatialAverage(measurementStore.get(id)!)).toBe(false);
    expect(measurementStore.get(id)!.parsed_file_metadata.source_description).toMatch(/^Repeated sweeps of one position/);
    expect(codes(await rew.callOk('rew_analyze_room', { measurement_id: id }))).toContain('single_measurement_position');
  });

  it('positions are a spatial average', async () => {
    const id = await average('positions');
    expect(isSpatialAverage(measurementStore.get(id)!)).toBe(true);
    expect(codes(await rew.callOk('rew_analyze_room', { measurement_id: id }))).not.toContain('single_measurement_position');
  });
});

describe('phase-dependent averaging of an input without phase', () => {
  it.each([['vector', 'rms'], ['rms_phase', 'rms'], ['db_phase', 'db']])('%s falls back to %s and says so', async (method, used) => {
    const withPhase = await rew.ingest(flatWithPhase(180));
    const without = await rew.ingest(flatWithPhase(0));

    const out = await rew.callOk('rew_average_measurements', { measurement_ids: [withPhase, without], method });

    expect(out.method_used).toBe(used);
    expect(out.quick_stats.midrange_avg_db).toBeCloseTo(75, 6);
    expect(out.warnings.join(' ')).toMatch(new RegExp(`${method}.*phase.*${used}`));
    const stored = measurementStore.get(out.averaged_measurement_id)!;
    expect(stored.frequency_response.phase_degrees).toEqual([]);
    expect(stored.data_quality.confidence).not.toBe('high');
    expect(stored.data_quality.warnings.map(w => w.type)).toContain('missing_phase');
    expect(stored.metadata.notes).toContain(`using ${used} method`);
  });
});
