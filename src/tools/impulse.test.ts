/**
 * rew_analyze_impulse: what it reports, and what it says it could not measure.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildImpulseResponse, startRewServer } from '../test-support/index.js';
import type { RewTestServer, ToolJson } from '../test-support/index.js';

let rew: RewTestServer;

beforeAll(async () => {
  rew = await startRewServer();
});

afterAll(async () => {
  await rew.close();
});

async function analyse(spec: Parameters<typeof buildImpulseResponse>[0]): Promise<ToolJson> {
  return rew.callOk('rew_analyze_impulse', { measurement_id: await rew.ingest(buildImpulseResponse(spec)) });
}

describe('rew_analyze_impulse: clarity', () => {
  it('reads a dry room as it is, not as its noise tail', async () => {
    const out = await analyse({ t60Seconds: 0.3, tailLevelDb: -10, noiseFloorDb: -50, durationSeconds: 4 });

    expect(out.clarity_metrics.status).toBe('measured');
    expect(out.clarity_metrics.c50_db).toBeGreaterThan(8);
    expect(out.summary.primary_issues.join()).not.toMatch(/clarity/i);
  });

  it('gives no clarity figure and no clarity issue when the noise hides the decay', async () => {
    const out = await analyse({ t60Seconds: 0.15, tailLevelDb: -26, noiseFloorDb: -45, durationSeconds: 4 });

    expect(out.clarity_metrics.status).toBe('not_measurable');
    expect(out.clarity_metrics.c50_db).toBeUndefined();
    expect(out.summary.primary_issues.join()).not.toMatch(/clarity/i);
    const limitations = out.confidence_limitations as ToolJson[];
    expect(limitations.find(l => l.code === 'not_measurable' && /clarity/i.test(l.detail))).toBeDefined();
  });
});
