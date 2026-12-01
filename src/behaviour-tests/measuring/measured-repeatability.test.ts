/**
 * Comparison-findings ticket 12: repeatability is measured, not assumed.
 *
 * `rew_average_measurements` with `measurement_type: "repeats"` reports the
 * sample standard deviation (N − 1) of level-aligned sweeps per third-octave
 * band, names the worst band and any outlier sweep, and stores the figures on
 * the average. Validation and progress checks on that measurement count a
 * change under the larger of 1 dB and twice the standard deviation at the
 * feature's frequency as unchanged; without it they assume 1 dB and say so.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildFrequencyResponse, nullAt, startRewServer } from '../../test-support/index.js';
import type { FrequencyResponseFixture, FrequencyResponseSpec, RewTestServer, ToolJson } from '../../test-support/index.js';

let rew: RewTestServer;

beforeEach(async () => {
  rew = await startRewServer();
});

afterEach(async () => {
  await rew.close();
});

/** The fixture's REW text with `offsetDb(hz)` added to every SPL value. */
function withOffset(fixture: FrequencyResponseFixture, offsetDb: (hz: number) => number): string {
  return fixture.text
    .split('\n')
    .map(line => {
      const cols = line.trim().split(/\s+/);
      if (line.startsWith('*') || cols.length < 3) return line;
      const hz = Number(cols[0]);
      return `${cols[0]} ${(Number(cols[1]) + offsetDb(hz)).toFixed(4)} ${cols[2]}`;
    })
    .join('\n');
}

/** A bass offset: `db` up to 150 Hz, fading to 0 at 200 Hz, below the 200–2000 Hz level-alignment band. */
function bassOffset(db: number): (hz: number) => number {
  return hz => (hz <= 150 ? db : hz >= 200 ? 0 : db * (200 - hz) / 50);
}

async function ingestTexts(texts: string[]): Promise<string[]> {
  const ids: string[] = [];
  for (const text of texts) ids.push(await rew.ingest(text));
  return ids;
}

async function averageRepeats(ids: string[], extra: Record<string, unknown> = {}): Promise<ToolJson> {
  return rew.callOk('rew_average_measurements', { measurement_ids: ids, measurement_type: 'repeats', ...extra });
}

function codes(out: ToolJson): string[] {
  return (out.confidence_limitations as Array<{ code: string }>).map(l => l.code);
}

function limitationText(out: ToolJson, code: string): string {
  return (out.confidence_limitations as Array<{ code: string; detail: string }>).find(l => l.code === code)?.detail ?? '';
}

describe('CF ticket 12: rew_average_measurements measures repeatability of repeats', () => {
  it('reports 0.5 dB within 0.2 dB in every band for five copies with independent 0.5 dB noise', async () => {
    const shared: FrequencyResponseSpec = { features: [nullAt(80, 12, 5)] };
    const ids = await ingestTexts([1, 2, 3, 4, 5].map(seed =>
      buildFrequencyResponse({ ...shared, noise: { stdDb: 0.5, seed } }).text));

    const out = await averageRepeats(ids);
    const rep = out.repeatability;

    expect(rep.statistic).toBe('sample_std_dev_db');
    expect(rep.sweeps).toBe(5);
    expect(rep.bands.length).toBeGreaterThanOrEqual(30);
    expect(rep.bands[0].center_hz).toBe(20);
    expect(rep.bands.at(-1).center_hz).toBe(20000);
    for (const band of rep.bands) {
      expect(Math.abs(band.std_dev_db - 0.5), `band ${band.center_hz} Hz: ${band.std_dev_db}`).toBeLessThan(0.2);
    }
    expect(rep.outliers).toEqual([]);
  });

  it('names the worst band (about 5 dB below 100 Hz) where a median over frequency would hide it', async () => {
    // Independent 0.1 dB noise everywhere; below 100 Hz the sweeps are also
    // k·√10 dB apart for k = −2…2, a sample standard deviation of √10 · √2.5 = 5 dB
    const offsets = [-2, -1, 0, 1, 2].map(k => k * Math.sqrt(10));
    const ids = await ingestTexts(offsets.map((o, i) =>
      withOffset(buildFrequencyResponse({ noise: { stdDb: 0.1, seed: i + 1 } }), hz => (hz < 100 ? o : 0))));

    const out = await averageRepeats(ids);
    const rep = out.repeatability;
    const below = rep.bands.filter((b: { high_hz: number }) => b.high_hz <= 100);
    const above = rep.bands.filter((b: { low_hz: number }) => b.low_hz >= 100);

    expect(below.length).toBeGreaterThanOrEqual(6);
    for (const band of below) expect(Math.abs(band.std_dev_db - 5)).toBeLessThan(0.1);
    for (const band of above) expect(Math.abs(band.std_dev_db - 0.1)).toBeLessThan(0.05);
    expect(Math.abs(rep.worst_band.std_dev_db - 5)).toBeLessThan(0.1);
    expect(rep.worst_band.center_hz).toBeLessThan(100);
    const sorted = rep.bands.map((b: { std_dev_db: number }) => b.std_dev_db).sort((a: number, b: number) => a - b);
    expect(sorted[Math.floor(sorted.length / 2)]).toBeLessThan(0.5);
    expect(rep.outliers).toEqual([]);
  });

  it('names one sweep 3 dB away from four that agree as an outlier', async () => {
    const texts = [1, 2, 3, 4, 5].map(seed => buildFrequencyResponse({ noise: { stdDb: 0.2, seed } }));
    const ids = await ingestTexts(texts.map((fr, i) => (i === 2 ? withOffset(fr, bassOffset(3)) : fr.text)));

    const out = await averageRepeats(ids);
    const outliers = out.repeatability.outliers;

    expect(outliers.map((o: { measurement_id: string }) => o.measurement_id)).toEqual([ids[2]]);
    expect(outliers[0].band_center_hz).toBeLessThanOrEqual(160);
    expect(outliers[0].deviation_db).toBeGreaterThan(2.5);
    expect(out.repeatability.notes.join(' ')).toContain(`${ids[2]} is an outlier`);
  });

  it('says the estimate rests on two sweeps when given two', async () => {
    const ids = await ingestTexts([1, 2].map(seed => buildFrequencyResponse({ noise: { stdDb: 0.5, seed } }).text));

    const out = await averageRepeats(ids);

    expect(out.repeatability.sweeps).toBe(2);
    expect(out.repeatability.notes.join(' ')).toMatch(/rests on two sweeps/);
  });

  it('says repeats without re-seating the microphone measure noise, not position error', async () => {
    const ids = await ingestTexts([1, 2, 3].map(seed => buildFrequencyResponse({ noise: { stdDb: 0.5, seed } }).text));

    const out = await averageRepeats(ids);

    expect(out.repeatability.notes.join(' ')).toMatch(/without re-seating the microphone/);
  });

  it('reports no repeatability for positions (the default)', async () => {
    const ids = await ingestTexts([1, 2, 3].map(seed => buildFrequencyResponse({ noise: { stdDb: 0.5, seed } }).text));

    const out = await rew.callOk('rew_average_measurements', { measurement_ids: ids });

    expect(out).not.toHaveProperty('repeatability');
  });
});

/** Five repeats of a 15 dB null at 80 Hz whose bass level varies by ±2 dB (SD ≈ 1.58 dB below 150 Hz), averaged. */
async function repeatsWithNull(): Promise<string> {
  const fr = buildFrequencyResponse({ features: [nullAt(80, 15, 5)] });
  const ids = await ingestTexts([-2, -1, 0, 1, 2].map(k => withOffset(fr, bassOffset(k))));
  const out = await averageRepeats(ids);
  return out.averaged_measurement_id;
}

describe('CF ticket 12: validation reads the stored repeatability', () => {
  it('counts a 2 dB change under twice the measured standard deviation as unchanged, with feature_within_repeatability', async () => {
    const pre = await repeatsWithNull();
    const post = await rew.ingest(buildFrequencyResponse({ features: [nullAt(80, 13, 5)] }));

    const out = await rew.callOk('rew_optimize_room', {
      action: 'validate_adjustment',
      pre_measurement_id: pre,
      measurement_id: post,
      target_frequency_hz: 80,
      target_category: 'null'
    });

    expect(out.improvement_db).toBeGreaterThan(1.5);
    expect(out.improvement_db).toBeLessThan(2.5);
    expect(out.improvement_type).toBe('unchanged');
    expect(out.repeatability).toBe('measured');
    expect(out.repeatability_std_dev_db).toBeCloseTo(Math.sqrt(2.5), 1);
    expect(out.unchanged_bound_db).toBeCloseTo(2 * Math.sqrt(2.5), 1);
    expect(out.summary).toMatch(/twice the measured repeatability/);
    expect(codes(out)).toContain('feature_within_repeatability');
    expect(codes(out)).not.toContain('repeatability_not_measured');
    expect(limitationText(out, 'feature_within_repeatability')).toMatch(/Null at 80 Hz changed [12]\.\d dB, under 3\.\d dB/);
  });

  it('check_progress feature_changes use the same bound and carry feature_within_repeatability', async () => {
    const pre = await repeatsWithNull();
    const post = await rew.ingest(buildFrequencyResponse({ features: [nullAt(80, 13, 5)] }));

    const out = await rew.callOk('rew_optimize_room', {
      action: 'check_progress',
      pre_measurement_id: pre,
      measurement_id: post
    });

    const change = out.feature_changes.find((c: { kind: string; before: { frequency_hz: number } }) =>
      c.kind === 'null' && Math.abs(c.before.frequency_hz - 80) < 3);
    expect(change.outcome).toBe('unchanged');
    expect(change.repeatability_std_dev_db).toBeCloseTo(Math.sqrt(2.5), 1);
    expect(codes(out)).toContain('feature_within_repeatability');
  });

  it('still uses 1 dB when the change is above twice a small standard deviation', async () => {
    const fr = buildFrequencyResponse({ features: [nullAt(80, 15, 5)] });
    const ids = await ingestTexts([1, 2, 3, 4, 5].map(seed => withOffset(fr, () => 0.2 * (seed - 3) / 2)));
    const pre = (await averageRepeats(ids)).averaged_measurement_id;
    const post = await rew.ingest(buildFrequencyResponse({ features: [nullAt(80, 13, 5)] }));

    const out = await rew.callOk('rew_optimize_room', {
      action: 'validate_adjustment',
      pre_measurement_id: pre,
      measurement_id: post,
      target_frequency_hz: 80,
      target_category: 'null'
    });

    expect(out.repeatability).toBe('measured');
    expect(out.unchanged_bound_db).toBe(1);
    expect(out.improvement_type).toBe('slightly_improved');
    expect(codes(out)).not.toContain('feature_within_repeatability');
    expect(codes(out)).not.toContain('repeatability_not_measured');
  });
});

describe('CF ticket 12: without measured repeatability, 1 dB is assumed and said to be', () => {
  async function validateSingle(beforeDb: number, afterDb: number): Promise<ToolJson> {
    const pre = await rew.ingest(buildFrequencyResponse({ features: [nullAt(80, beforeDb, 5)] }));
    const post = await rew.ingest(buildFrequencyResponse({ features: [nullAt(80, afterDb, 5)] }));
    return rew.callOk('rew_optimize_room', {
      action: 'validate_adjustment',
      pre_measurement_id: pre,
      measurement_id: post,
      target_frequency_hz: 80,
      target_category: 'null'
    });
  }

  it.each([
    { beforeDb: 15, afterDb: 13, outcome: 'slightly_improved' },
    { beforeDb: 15, afterDb: 4, outcome: 'improved' },
    { beforeDb: 13, afterDb: 15, outcome: 'worsened' },
    { beforeDb: 15, afterDb: 14.6, outcome: 'unchanged' }
  ])('$beforeDb → $afterDb dB is $outcome, with repeatability_not_measured and the caveat in every text', async ({ beforeDb, afterDb, outcome }) => {
    const out = await validateSingle(beforeDb, afterDb);

    expect(out.improvement_type).toBe(outcome);
    expect(out.repeatability).toBe('assumed');
    expect(out.unchanged_bound_db).toBe(1);
    expect(codes(out)).toContain('repeatability_not_measured');
    expect(codes(out)).not.toContain('feature_within_repeatability');
    const texts = `${out.summary} ${out.explanation}`;
    expect(texts).not.toMatch(/(more than|within) measurement repeatability/);
    if (/repeatability/.test(texts)) expect(texts).toMatch(/assumed 1 dB measurement repeatability \(not measured\)/);
  });

  it('check_progress with a pre-measurement carries repeatability_not_measured', async () => {
    const pre = await rew.ingest(buildFrequencyResponse({ features: [nullAt(80, 15, 5)] }));
    const post = await rew.ingest(buildFrequencyResponse({ features: [nullAt(80, 14.6, 5)] }));

    const out = await rew.callOk('rew_optimize_room', { action: 'check_progress', pre_measurement_id: pre, measurement_id: post });

    expect(codes(out)).toContain('repeatability_not_measured');
    expect(limitationText(out, 'repeatability_not_measured')).toMatch(/measurement_type "repeats"/);
  });
});
