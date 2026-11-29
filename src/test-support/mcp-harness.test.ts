/**
 * The tool seam: built fixtures are ingested and analysed through the same
 * in-memory MCP client the server integration test uses.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  buildFrequencyResponse,
  buildImpulseResponse,
  buildSpeakerSet,
  ingestArguments,
  nullAt,
  peakAt,
  startRewServer
} from './index.js';
import type { RewTestServer } from './index.js';

describe('MCP harness with ground-truth fixtures', () => {
  let rew: RewTestServer;

  beforeEach(async () => {
    rew = await startRewServer();
  });

  afterEach(async () => {
    await rew.close();
  });

  it('ingests a built frequency response and analyses it with rew_analyze_room_modes', async () => {
    const fr = buildFrequencyResponse({ features: [peakAt(50, 10, 2), nullAt(120, 15, 8)] });

    const ingest = await rew.callOk('rew_ingest_measurement', ingestArguments(fr));
    expect(ingest.summary.data_points).toBe(fr.frequencies_hz.length);
    expect(ingest.summary.frequency_range_hz).toEqual([20, fr.frequencies_hz[fr.frequencies_hz.length - 1]]);
    expect(ingest.summary.has_phase_data).toBe(false);

    const result = await rew.callOk('rew_analyze_room_modes', { measurement_id: ingest.measurement_id });
    expect(result.analysis_type).toBe('room_mode_analysis');
    expect(result.measurement_id).toBe(ingest.measurement_id);
    expect(result.detected_nulls.some((n: { frequency_hz: number }) => Math.abs(n.frequency_hz / 120 - 1) < 0.02)).toBe(true);
  });

  it('ingests a two-column impulse response and recovers its decay with rew_analyze_decay', async () => {
    const ir = buildImpulseResponse({ t60Seconds: 1.2, noiseFloorDb: -90, format: 'two-column' });

    const id = await rew.ingest(ir);
    const decay = await rew.callOk('rew_analyze_decay', { measurement_id: id });

    expect(decay.analysis_type).toBe('decay_analysis');
    expect(Math.abs(decay.overall_assessment.average_bass_t60_seconds / 1.2 - 1)).toBeLessThan(0.1);
  });

  it('ingests a left/right/sub set by key and passes the ids to rew_analyze_room', async () => {
    const ids = await rew.ingestAll(buildSpeakerSet({ room: { features: [nullAt(63, 12, 6)] } }));

    expect(Object.keys(ids).sort()).toEqual(['left', 'right', 'sub']);
    const room = await rew.callOk('rew_analyze_room', {
      measurement_id: ids.left,
      left_measurement_id: ids.left,
      right_measurement_id: ids.right,
      sub_measurement_id: ids.sub
    });
    expect(room.analysis_sections.sub_integration).toBeDefined();
  });

  it('reports tool errors through call() and throws from callOk()', async () => {
    const missing = await rew.call('rew_analyze_room_modes', { measurement_id: 'no_such_measurement' });

    expect(missing.isError).toBe(true);
    expect(missing.json.error_type).toBe('measurement_not_found');
    await expect(rew.callOk('rew_analyze_room_modes', { measurement_id: 'no_such_measurement' })).rejects.toThrow(
      /measurement_not_found/
    );
  });

  it('starts each server with an empty measurement store', async () => {
    await rew.ingest(buildFrequencyResponse());
    await rew.close();
    rew = await startRewServer();

    expect(await rew.ingest(buildFrequencyResponse())).toBe('l_fixture');
  });
});
