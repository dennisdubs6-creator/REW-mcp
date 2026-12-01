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

describe('rew_analyze_impulse: a reflection without usable positions', () => {
  it.each([
    ['0.7 m of extra path', 2],
    ['2 m of extra path', 6]
  ])('names no surface and asks to find it first, at %s', async (_label, delayMs) => {
    const out = await analyse({
      t60Seconds: 0.3,
      tailLevelDb: -60,
      noiseFloorDb: -90,
      durationSeconds: 0.5,
      reflections: [{ delayMs, levelDb: -4 }]
    });

    const reflection = (out.early_reflections as ToolJson[]).find(r => Math.abs(r.delay_ms - delayMs) < 0.1)!;
    expect(reflection.severity).toBe('severe');
    expect(reflection.suggested_treatment.action).toBe(
      'Find the surface with a mirror at the listening position (or a blanket over the desk, then measure again) before treating anything'
    );
    expect(reflection.likely_source.confidence).toBe('uncertain');
    expect(reflection.suggested_treatment.confidence).toBe('uncertain');
    expect(reflection.likely_source.surface).not.toMatch(/wall|desk|floor|ceiling/i);
    expect(out.comb_filtering_risk.primary_concern.source).not.toMatch(/wall|desk|floor|ceiling/i);
    expect(out.summary.recommended_priority[0].action).toMatch(/^Find the surface/);
    expect(JSON.stringify(out)).not.toMatch(/Add absorption/);
  });
});
