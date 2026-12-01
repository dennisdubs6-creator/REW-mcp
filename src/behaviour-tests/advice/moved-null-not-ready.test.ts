/**
 * Comparison-findings ticket 10: a moved or barely changed null is never
 * "ready for the next issue".
 *
 * `rew_optimize_room` validate_adjustment says "ready" only when the issue is
 * gone, below the detection threshold, or at least one severity step lower.
 * A null that reappears up to an octave away at a similar depth is `moved`,
 * naming where it went; a null that shrank by more than repeatability but
 * stays in the same severity band is a small improvement to keep working on.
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
  before: FrequencyResponseSpec,
  after: FrequencyResponseSpec,
  target: { frequencyHz: number; category: string },
  shared: FrequencyResponseSpec = {}
): Promise<ToolJson> {
  await rew.close();
  rew = await startRewServer();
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

describe('CF ticket 10: a null that moved beyond a third of an octave', () => {
  it('reports a 15 dB null that moved from 80 to 105 Hz as moved, naming 105 Hz, not ready', async () => {
    const out = await validate(
      { features: [nullAt(80, 15, 5)] },
      { features: [nullAt(105, 15, 5)] },
      { frequencyHz: 80, category: 'null' }
    );

    expect(out.improvement_type).toBe('moved');
    expect(out.after_feature.detected).toBe(true);
    expect(Math.abs(out.after_feature.frequency_hz - 105)).toBeLessThan(3);
    expect(out.summary).toMatch(/10[4-6] Hz/);
    expect(out.next_action).toMatch(/10[4-6] Hz/);
    expect(out.next_action).not.toMatch(READY);
    expect(out.summary).not.toMatch(/improved/i);
  });

  it.each([
    { from: 80, to: 150, beforeDb: 15, afterDb: 12 },
    { from: 100, to: 55, beforeDb: 12, afterDb: 14 },
    { from: 60, to: 110, beforeDb: 14, afterDb: 11 }
  ])('reports a null moved $from → $to Hz ($beforeDb → $afterDb dB, within an octave and 25%) as moved', async ({ from, to, beforeDb, afterDb }) => {
    const out = await validate(
      { features: [nullAt(from, beforeDb, 5)] },
      { features: [nullAt(to, afterDb, 5)] },
      { frequencyHz: from, category: 'sbir' }
    );

    expect(out.improvement_type).toBe('moved');
    expect(Math.abs(Math.log2(out.after_feature.frequency_hz / to))).toBeLessThan(1 / 24);
    expect(out.next_action).not.toMatch(READY);
  });

  it('check_progress reports the 80 → 105 Hz null as moved too', async () => {
    const pair = buildBeforeAfter({}, { features: [nullAt(80, 15, 5)] }, { features: [nullAt(105, 15, 5)] });
    const ids = await rew.ingestAll({ before: pair.before, after: pair.after });
    const out = await rew.callOk('rew_optimize_room', {
      action: 'check_progress',
      pre_measurement_id: ids.before,
      measurement_id: ids.after
    });

    const changes = out.feature_changes as Array<{ kind: string; outcome: string; before: { frequency_hz: number }; after: { frequency_hz: number } }>;
    const change = changes.find(c => c.kind === 'null' && Math.abs(c.before.frequency_hz - 80) < 3);
    expect(change?.outcome).toBe('moved');
    expect(Math.abs((change?.after.frequency_hz ?? 0) - 105)).toBeLessThan(3);
  });
});

describe('CF ticket 10: what is not a move', () => {
  it('does not pair a gone null with a null that was already there before', async () => {
    const out = await validate(
      { features: [nullAt(80, 15, 5), nullAt(130, 15, 5)] },
      { features: [nullAt(130, 15, 5)] },
      { frequencyHz: 80, category: 'null' }
    );

    expect(out.improvement_type).toBe('improved');
    expect(out.after_feature.detected).toBe(false);
    expect(out.next_action).toMatch(READY);
  });

  it('does not call a new null more than an octave away a move', async () => {
    const out = await validate(
      { features: [nullAt(80, 15, 5)] },
      { features: [nullAt(175, 15, 5)] },
      { frequencyHz: 80, category: 'null' }
    );

    expect(out.improvement_type).toBe('improved');
    expect(out.after_feature.detected).toBe(false);
  });

  it('does not call a new null of clearly different depth a move', async () => {
    const out = await validate(
      { features: [nullAt(80, 15, 5)] },
      { features: [nullAt(105, 6, 5)] },
      { frequencyHz: 80, category: 'null' }
    );

    expect(out.improvement_type).toBe('improved');
    expect(out.after_feature.detected).toBe(false);
  });

  it('still reports a null moved 84 → 95 Hz as moved and a gone null as improved and ready', async () => {
    const moved = await validate(
      { features: [nullAt(84, 12, 5)] },
      { features: [nullAt(95, 12, 5)] },
      { frequencyHz: 84, category: 'sbir' },
      { ripple: { amplitudeDb: 0.5 } }
    );
    expect(moved.improvement_type).toBe('moved');
    expect(moved.next_action).not.toMatch(READY);

    const gone = await validate({ features: [nullAt(84, 12, 5)] }, {}, { frequencyHz: 84, category: 'null' });
    expect(gone.improvement_type).toBe('improved');
    expect(gone.next_action).toMatch(READY);
  });
});

describe('CF ticket 10: ready needs the issue gone or a severity step lower', () => {
  it('reports a null that went from 14.4 to 13.3 dB as a small improvement to keep working on', async () => {
    // Parametric depths chosen so the measured depths are 14.4 and 13.3 dB.
    const out = await validate(
      { features: [nullAt(84, 15.1, 5)] },
      { features: [nullAt(84, 13.9, 5)] },
      { frequencyHz: 84, category: 'null' }
    );

    expect(out.pre_value_db).toBeCloseTo(14.4, 1);
    expect(out.post_value_db).toBeCloseTo(13.3, 1);
    expect(out.improvement_type).toBe('slightly_improved');
    expect(out.improvement_db).toBeGreaterThan(1);
    expect(out.summary).toMatch(/small improvement/i);
    expect(out.summary).toMatch(/significant/i);
    expect(out.next_action).toMatch(/keep working/i);
    expect(out.next_action).not.toMatch(READY);
  });

  it('reports a peak that stays in the moderate band (9 → 7 dB) as a small improvement', async () => {
    const out = await validate(
      { features: [peakAt(120, 9, 4)] },
      { features: [peakAt(120, 7, 4)] },
      { frequencyHz: 120, category: 'peak' }
    );

    expect(out.improvement_type).toBe('slightly_improved');
    expect(out.next_action).not.toMatch(READY);
  });

  it('reports a null one severity step lower (8 → 5 dB, moderate → minor) as improved and ready', async () => {
    const out = await validate(
      { features: [nullAt(84, 8, 5)] },
      { features: [nullAt(84, 5, 5)] },
      { frequencyHz: 84, category: 'null' }
    );

    expect(out.improvement_type).toBe('improved');
    expect(out.next_action).toMatch(READY);
  });

  it('reports a null now below the detection threshold (12 → 2 dB) as improved and ready', async () => {
    const out = await validate(
      { features: [nullAt(84, 12, 5)] },
      { features: [nullAt(84, 2, 5)] },
      { frequencyHz: 84, category: 'null' }
    );

    expect(out.improvement_type).toBe('improved');
    expect(out.after_feature.detected).toBe(false);
    expect(out.next_action).toMatch(READY);
  });
});
