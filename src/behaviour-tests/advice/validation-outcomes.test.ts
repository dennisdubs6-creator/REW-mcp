/**
 * Ticket 06: validation distinguishes improved, unchanged, worsened and moved.
 *
 * After a change, `rew_optimize_room` validate_adjustment (and check_progress
 * given the pre-change measurement) reports what happened to the same
 * feature. A feature that moved is "moved", a change under 1 dB is
 * "unchanged", and a feature no longer detected is compared by the level the
 * after-measurement actually has at the original frequency, never 0 dB.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildBeforeAfter, nullAt, peakAt, startRewServer } from '../../test-support/index.js';
import type { FrequencyResponseSpec, RewTestServer, ToolJson } from '../../test-support/index.js';

let rew: RewTestServer;

beforeEach(async () => {
  rew = await startRewServer();
});

afterEach(async () => {
  await rew.close();
});

const READY = /ready to address (the )?next issue/i;

/** Ingest a before/after pair and validate the change at `frequencyHz`. */
async function validate(
  shared: FrequencyResponseSpec,
  before: FrequencyResponseSpec,
  after: FrequencyResponseSpec,
  target: { frequencyHz: number; category: string }
): Promise<ToolJson> {
  const pair = buildBeforeAfter(shared, before, after);
  const ids = await rew.ingestAll({ before: pair.before, after: pair.after });
  return rew.callOk('rew_optimize_room', {
    action: 'validate_adjustment',
    pre_measurement_id: ids.before,
    measurement_id: ids.after,
    target_frequency_hz: target.frequencyHz,
    target_category: target.category
  });
}

describe('Ticket 06: validation outcomes', () => {
  it('reports a 12 dB null that moved from 84 to 95 Hz at the same depth as moved, advising to re-measure and reassess', async () => {
    const out = await validate(
      { ripple: { amplitudeDb: 0.5 } },
      { features: [nullAt(84, 12, 5)] },
      { features: [nullAt(95, 12, 5)] },
      { frequencyHz: 84, category: 'sbir' }
    );

    expect(out.improvement_type).toBe('moved');
    expect(out.after_feature.detected).toBe(true);
    expect(Math.abs(out.after_feature.frequency_hz - 95)).toBeLessThan(3);
    expect(Math.abs(out.post_value_db - 12)).toBeLessThan(1.5);
    expect(out.next_action).toMatch(/re-measure/i);
    expect(out.next_action).toMatch(/reassess/i);
    expect(out.next_action).not.toMatch(READY);
    expect(out.summary).not.toMatch(/0\.0 dB/);
    expect(out.summary).toMatch(/moved/i);
  });

  it('reports a peak that changed by 0.2 dB across the 3 dB detection threshold as unchanged, with its real after-level', async () => {
    const out = await validate(
      {},
      { features: [peakAt(100, 3.1, 5)] },
      { features: [peakAt(100, 2.9, 5)] },
      { frequencyHz: 100, category: 'peak' }
    );

    expect(out.improvement_type).toBe('unchanged');
    expect(out.before_feature.detected).toBe(true);
    expect(out.after_feature.detected).toBe(false);
    expect(Math.abs(out.pre_value_db - 3.1)).toBeLessThan(0.3);
    expect(Math.abs(out.post_value_db - 2.9)).toBeLessThan(0.3);
    expect(Math.abs(out.improvement_db)).toBeLessThan(1);
    expect(out.improvement_percent).toBeLessThan(20);
    expect(out.next_action).not.toMatch(READY);
  });

  it('reports a real improvement (12 dB null to 5 dB at the same frequency) as improved and ready for the next issue', async () => {
    const out = await validate(
      {},
      { features: [nullAt(84, 12, 5)] },
      { features: [nullAt(84, 5, 5)] },
      { frequencyHz: 84, category: 'null' }
    );

    expect(out.improvement_type).toBe('improved');
    expect(Math.abs(out.pre_value_db - 12)).toBeLessThan(1);
    expect(Math.abs(out.post_value_db - 5)).toBeLessThan(1);
    expect(out.next_action).toMatch(READY);
  });

  it('reports a peak that grew from 6 to 10 dB as worsened', async () => {
    const out = await validate(
      {},
      { features: [peakAt(120, 6, 4)] },
      { features: [peakAt(120, 10, 4)] },
      { frequencyHz: 120, category: 'peak' }
    );

    expect(out.improvement_type).toBe('worsened');
    expect(out.improvement_db).toBeLessThan(-3);
    expect(out.next_action).not.toMatch(READY);
  });

  it('reports a null that genuinely disappeared (after is flat) as improved, with the after-level read from the measurement', async () => {
    const out = await validate(
      {},
      { features: [nullAt(84, 12, 5)] },
      {},
      { frequencyHz: 84, category: 'null' }
    );

    expect(out.improvement_type).toBe('improved');
    expect(out.after_feature.detected).toBe(false);
    expect(Math.abs(out.post_value_db)).toBeLessThan(0.5);
    expect(out.next_action).toMatch(READY);
  });

  it('reads a residual null below the detection threshold at its real depth, not 0 dB', async () => {
    const out = await validate(
      {},
      { features: [nullAt(84, 12, 5)] },
      { features: [nullAt(84, 2, 5)] },
      { frequencyHz: 84, category: 'null' }
    );

    expect(out.after_feature.detected).toBe(false);
    expect(Math.abs(out.post_value_db - 2)).toBeLessThan(0.5);
    expect(out.improvement_type).toBe('improved');
    expect(out.summary).not.toMatch(/to 0\.0 dB/);
  });

  // A change over 1 dB that stays in the same severity band is a small
  // improvement, not "ready" (comparison-findings ticket 10).
  it('calls changes under 1 dB unchanged and a change over 1 dB a change, whatever the size of the feature', async () => {
    const small = await validate(
      {},
      { features: [nullAt(84, 12, 5)] },
      { features: [nullAt(84, 11.4, 5)] },
      { frequencyHz: 84, category: 'null' }
    );
    expect(small.improvement_type).toBe('unchanged');
    expect(small.next_action).not.toMatch(READY);

    await rew.close();
    rew = await startRewServer();
    const larger = await validate(
      {},
      { features: [nullAt(84, 12, 5)] },
      { features: [nullAt(84, 10.5, 5)] },
      { frequencyHz: 84, category: 'null' }
    );
    expect(larger.improvement_type).toBe('slightly_improved');
    expect(larger.next_action).not.toMatch(READY);
  });

  it('check_progress given the pre-change measurement reports what happened to each feature', async () => {
    const pair = buildBeforeAfter(
      {},
      { features: [nullAt(84, 12, 5), peakAt(150, 8, 4)] },
      { features: [nullAt(95, 12, 5), peakAt(150, 3.5, 4)] }
    );
    const ids = await rew.ingestAll({ before: pair.before, after: pair.after });

    const out = await rew.callOk('rew_optimize_room', {
      action: 'check_progress',
      pre_measurement_id: ids.before,
      measurement_id: ids.after
    });

    const changes = out.feature_changes as Array<{ kind: string; outcome: string; before: { frequency_hz: number } }>;
    const nullChange = changes.find(c => c.kind === 'null' && Math.abs(c.before.frequency_hz - 84) < 3);
    const peakChange = changes.find(c => c.kind === 'peak' && Math.abs(c.before.frequency_hz - 150) < 5);
    expect(nullChange?.outcome).toBe('moved');
    expect(peakChange?.outcome).toBe('improved');
  });
});
