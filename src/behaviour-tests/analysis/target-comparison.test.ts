/**
 * Ticket 14: target comparison aligns on a mid-band average and lists
 * distinct problems, observed through the rew_compare_to_target tool.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildFrequencyResponse, nullAt, peakAt, startRewServer } from '../../test-support/index.js';
import type { RewTestServer } from '../../test-support/index.js';

interface Band {
  band_name: string;
  average_deviation_db: number;
  assessment: string;
}

interface Deviation {
  frequency_hz: number;
  deviation_db: number;
  type: 'peak' | 'null';
}

const octavesApart = (a: number, b: number): number => Math.abs(Math.log2(a / b));

describe('ticket 14: rew_compare_to_target', () => {
  let rew: RewTestServer;

  beforeEach(async () => {
    rew = await startRewServer();
  });

  afterEach(async () => {
    await rew.close();
  });

  it('does not grade a flat response with a narrow 8 dB notch at 1 kHz as above target', async () => {
    const id = await rew.ingest(buildFrequencyResponse({ levelDb: 75, features: [nullAt(1000, 8, 10)] }));

    const out = await rew.callOk('rew_compare_to_target', { measurement_id: id, target_type: 'flat' });

    const bands = out.by_band as Band[];
    expect(bands.length).toBe(6);
    for (const band of bands) {
      expect(Math.abs(band.average_deviation_db)).toBeLessThan(1);
      // The notch sets the grade of the band it is in, and of no other
      if (band.band_name !== 'Mid') expect(band.assessment).toBe('excellent');
    }
    // Mean over 500 Hz - 2 kHz: the notch moves the alignment by its share of the band only
    expect(Math.abs(out.alignment_offset_db + 75)).toBeLessThan(1);
    const advice = (out.recommendations as string[]).join('\n');
    expect(advice).not.toMatch(/above target/);
    expect(advice).toMatch(/null at 1\.0 kHz/);
  });

  it('lists one worst deviation per feature, not adjacent points of the same one', async () => {
    const id = await rew.ingest(
      buildFrequencyResponse({ levelDb: 75, features: [nullAt(1000, 8, 10), peakAt(80, 6, 4)] })
    );

    const out = await rew.callOk('rew_compare_to_target', { measurement_id: id, target_type: 'flat' });

    const worst = out.worst_deviations as Deviation[];
    const nearNotch = worst.filter(d => octavesApart(d.frequency_hz, 1000) < 1 / 3);
    const nearPeak = worst.filter(d => octavesApart(d.frequency_hz, 80) < 1 / 3);
    expect(nearNotch).toHaveLength(1);
    expect(nearPeak).toHaveLength(1);
    expect(nearNotch[0].type).toBe('null');
    expect(Math.abs(nearNotch[0].deviation_db + 8)).toBeLessThan(1);
    expect(nearPeak[0].type).toBe('peak');
    expect(Math.abs(nearPeak[0].deviation_db - 6)).toBeLessThan(1);
    expect(worst[0].frequency_hz).toBe(nearNotch[0].frequency_hz);
  });

  it('rejects an alignment band whose min is not below its max', async () => {
    const id = await rew.ingest(buildFrequencyResponse());

    const out = await rew.call('rew_compare_to_target', { measurement_id: id, alignment_range_hz: [2000, 500] });

    expect(out.isError).toBe(true);
    expect(out.json.error_type).toBe('validation_error');
  });
});
