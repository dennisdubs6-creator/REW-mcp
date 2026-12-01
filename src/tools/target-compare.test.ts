/**
 * rew_compare_to_target: the figures and advice of its result.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildFrequencyResponse, nullAt, peakAt, startRewServer } from '../test-support/index.js';
import type { RewTestServer, ToolJson } from '../test-support/index.js';

let rew: RewTestServer;

beforeAll(async () => {
  rew = await startRewServer();
});

afterAll(async () => {
  await rew.close();
});

async function compare(features: NonNullable<Parameters<typeof buildFrequencyResponse>[0]>['features']): Promise<ToolJson> {
  const id = await rew.ingest(buildFrequencyResponse({ levelDb: 75, features }));
  return rew.callOk('rew_compare_to_target', { measurement_id: id, target_type: 'flat' });
}

describe('rew_compare_to_target', () => {
  it('reports the largest deviation of each band and grades on it', async () => {
    const out = await compare([peakAt(90, 12, 4), nullAt(130, 12, 4)]);

    const bass = (out.by_band as ToolJson[]).find(b => b.band_name === 'Bass')!;
    expect(bass.max_deviation_db).toBeGreaterThan(10);
    expect(bass.assessment).toBe('poor');
    expect((out.recommendations as string[]).join('\n')).toMatch(/Bass \(60-200 Hz\) deviates by up to 1\d\.\d dB/);
  });

  it('gives a narrow null no boost, no level advice and no above/below-target balance', async () => {
    const out = await compare([nullAt(1000, 14, 8)]);

    const advice = (out.recommendations as string[]).join('\n');
    expect(advice).toMatch(/Mid \(500-2000 Hz\) deviates by up to 1\d\.\d dB/);
    expect(advice).not.toMatch(/boost|level adjustment/i);
    expect(advice).not.toMatch(/Mid[^\n]*(above|below) target/);
  });

  it('never suggests a level adjustment or a boost for a band missing as a whole', async () => {
    const id = await rew.ingest(buildFrequencyResponse({ levelDb: 75 }));
    for (const [low, high] of [[20, 200], [2500, 20000]]) {
      const out = await rew.callOk('rew_compare_to_target', {
        measurement_id: id,
        target_type: 'custom',
        custom_curve_points: [
          { frequency_hz: 20, level_db: low === 20 ? 12 : 0 },
          { frequency_hz: 300, level_db: 0 },
          { frequency_hz: 2000, level_db: 0 },
          { frequency_hz: 6000, level_db: high === 20000 ? 12 : 0 },
          { frequency_hz: 20000, level_db: high === 20000 ? 12 : 0 }
        ]
      });
      const advice = (out.recommendations as string[]).join('\n');
      expect(advice).toMatch(/below target/);
      expect(advice).not.toMatch(/boost|level adjustment/i);
    }
  });
});
