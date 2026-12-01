/**
 * A room is not called well optimized from what was not measured: left against
 * right on a sliver of the band, or a sub whose crossover dip was not assessed.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildFrequencyResponse, startRewServer } from '../../test-support/index.js';
import type { FrequencyResponseSpec } from '../../test-support/types.js';
import type { RewTestServer, ToolJson } from '../../test-support/index.js';

describe('get_recommendation with part of the data', () => {
  let rew: RewTestServer;
  beforeAll(async () => { rew = await startRewServer(); });
  afterAll(async () => { await rew.close(); });

  const ingest = (spec: FrequencyResponseSpec): Promise<string> => rew.ingest(buildFrequencyResponse(spec));
  const recommend = (args: Record<string, string>): Promise<ToolJson> =>
    rew.callOk('rew_optimize_room', { action: 'get_recommendation', ...args });

  function expectNotCalledOptimal(out: ToolJson, what: RegExp): void {
    expect(out.recommendation.issue_category).toBe('none');
    expect(out.recommendation.action).not.toMatch(/well optimized/);
    expect(out.recommendation.expected_improvement).not.toMatch(/already optimal/);
    expect(out.recommendation.confidence).not.toBe('high');
    expect(out.recommendation.reason).toMatch(what);
    expect(JSON.stringify(out.confidence_limitations)).toMatch(what);
  }

  it('does not compare left and right on a sliver of the band', async () => {
    const out = await recommend({
      measurement_id: await ingest({}),
      left_measurement_id: await ingest({ speakerId: 'L' }),
      right_measurement_id: await ingest({ speakerId: 'R', startHz: 195 })
    });
    expectNotCalledOptimal(out, /not compared.*40-200 Hz/);
    expect(out.lr_deviation_db).toBeUndefined();
  });

  it('says when the dip at the crossover was not assessed', async () => {
    const lr4 = { frequencyHz: 80, order: 4 as const, alignment: 'linkwitz-riley' as const };
    const out = await recommend({
      measurement_id: await ingest({ startHz: 70, phase: 'minimum', highpass: lr4 }),
      sub_measurement_id: await ingest({ endHz: 90, phase: 'minimum', lowpass: lr4 })
    });
    expectNotCalledOptimal(out, /crossover/);
  });

  it('still says well optimized when everything asked for was compared', async () => {
    const out = await recommend({
      measurement_id: await ingest({}),
      left_measurement_id: await ingest({ speakerId: 'L' }),
      right_measurement_id: await ingest({ speakerId: 'R' })
    });
    expect(out.recommendation.action).toMatch(/well optimized/);
  });
});
