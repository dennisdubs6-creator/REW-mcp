/**
 * rew_interpret_with_glm_context: a measurement without a frequency response
 * is refused, not read as a flat, well-calibrated system.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildFrequencyResponse, buildImpulseResponse, startRewServer } from '../test-support/index.js';
import type { RewTestServer } from '../test-support/index.js';

let rew: RewTestServer;

beforeEach(async () => {
  rew = await startRewServer();
});

afterEach(async () => {
  await rew.close();
});

describe('an impulse-only measurement', () => {
  it('is refused as the measurement to interpret', async () => {
    const id = await rew.ingest(buildImpulseResponse({ t60Seconds: 0.3, durationSeconds: 0.5 }));
    const out = await rew.call('rew_interpret_with_glm_context', { measurement_id: id });

    expect(out.isError).toBe(true);
    expect(out.json.error_type).toBe('insufficient_data');
    expect(out.json.message).toContain(id);
    expect(out.json.message).toMatch(/no frequency response/);
    expect(JSON.stringify(out.json)).not.toMatch(/well calibrated|excellent|ready/i);
  });

  it('is refused as the pre-GLM measurement', async () => {
    const pre = await rew.ingest(buildImpulseResponse({ t60Seconds: 0.3, durationSeconds: 0.5 }));
    const post = await rew.ingest(buildFrequencyResponse());
    const out = await rew.call('rew_interpret_with_glm_context', { measurement_id: post, pre_measurement_id: pre });

    expect(out.isError).toBe(true);
    expect(out.json.error_type).toBe('insufficient_data');
    expect(out.json.message).toContain(pre);
    expect(out.json.message).toMatch(/Pre-GLM measurement/);
  });

  it('a frequency response is still interpreted', async () => {
    const id = await rew.ingest(buildFrequencyResponse());
    const out = await rew.callOk('rew_interpret_with_glm_context', { measurement_id: id });

    expect(out.interpretation_type).toBe('single_measurement');
  });
});
