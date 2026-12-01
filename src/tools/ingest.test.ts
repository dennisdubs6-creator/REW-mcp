/**
 * rew_ingest_measurement: what an impulse-only import does not measure.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildFrequencyResponse, buildImpulseResponse, ingestArguments, startRewServer } from '../test-support/index.js';
import type { RewTestServer } from '../test-support/index.js';
import { tuiEventBus } from '../events/index.js';

let rew: RewTestServer;

beforeEach(async () => {
  rew = await startRewServer();
});

afterEach(async () => {
  await rew.close();
});

describe('an impulse-only import', () => {
  it('reports levels and range as not measured, not as zero', async () => {
    const events: unknown[] = [];
    const listen = (payload: unknown) => events.push(payload);
    tuiEventBus.on('workflow:measurement_ingested', listen);
    const out = await rew.callOk('rew_ingest_measurement', ingestArguments(buildImpulseResponse({ t60Seconds: 0.3, durationSeconds: 0.5 })));
    tuiEventBus.off('workflow:measurement_ingested', listen);

    expect(out.quick_stats).toEqual({ status: 'not_measured', reason: expect.stringMatching(/no frequency response/) });
    expect(out.summary.frequency_range_hz).toBeNull();
    expect(out.summary.overall_level_db).toBeNull();
    expect(out.summary.data_points).toBe(0);
    expect(JSON.stringify(events)).not.toMatch(/bass_avg_db|\[0,0\]/);
    expect(events).toHaveLength(1);
  });

  it('a frequency response still reports its figures', async () => {
    const out = await rew.callOk('rew_ingest_measurement', ingestArguments(buildFrequencyResponse()));

    expect(out.quick_stats.bass_avg_db).toBeGreaterThan(0);
    expect(out.summary.frequency_range_hz[0]).toBe(20);
    expect(out.summary.overall_level_db).toBeGreaterThan(0);
  });
});
