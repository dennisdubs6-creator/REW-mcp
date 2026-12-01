/**
 * Left/right symmetry over bands the two channels do not both cover: such a
 * band is left out, and the pair is not assessed when none remain. Ratings
 * over full-range pairs are tested in index.test.ts.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { interpretLRSymmetry } from './lr-symmetry.js';
import { buildFrequencyResponse, startRewServer } from '../test-support/index.js';
import type { RewTestServer, ToolJson } from '../test-support/index.js';
import type { FrequencyResponseData } from '../types/index.js';

/** 1/24-octave data from `lowHz` to `highHz` at `levelDb`. */
function trace(lowHz: number, highHz: number, levelDb: (hz: number) => number = () => 80): FrequencyResponseData {
  const f: number[] = [];
  for (let hz = lowHz; hz <= highHz * 1.0001; hz *= 2 ** (1 / 24)) f.push(hz);
  return { frequencies_hz: f, spl_db: f.map(levelDb) };
}

const EMPTY: FrequencyResponseData = { frequencies_hz: [], spl_db: [] };

type Assessed = Extract<ReturnType<typeof interpretLRSymmetry>, { data: { overall_rating: unknown } }>;

describe('interpretLRSymmetry over bands the channels do not share', () => {
  it('leaves out every band above a left channel that ends at 200 Hz', () => {
    const result = interpretLRSymmetry(trace(20, 200), trace(20, 20000)) as Assessed;

    expect(result.data.band_symmetry.map(b => b.band_name)).toEqual(['Bass']);
    expect(result.data.bands_not_compared.map(b => b.band_name)).toEqual(['Midrange', 'Upper Midrange', 'Treble']);
    expect(result.summary).toMatch(/not compared/i);
    expect(result.summary).toContain('Treble');
    expect(result.not_compared).toContain('Midrange');
    expect(result.confidence).not.toBe('high');
    expect(result.recommendations).toEqual([]);
  });

  it.each([
    ['a bass-only left and an empty right', trace(20, 200), EMPTY],
    ['two empty channels', EMPTY, EMPTY],
    ['channels with nothing in common', trace(20, 100), trace(2000, 4000)],
    ['a left that ends where the first band starts', trace(20, 65), trace(20, 20000)]
  ])('does not assess %s', (_, left, right) => {
    for (const result of [interpretLRSymmetry(left, right), interpretLRSymmetry(right, left)]) {
      expect(result.data).toMatchObject({ status: 'cannot_assess' });
      expect(result.severity).toBe('cannot_assess');
      expect(result.recommendations).toEqual([]);
      expect(result.summary).not.toMatch(/excellent|good|fair|poor/);
    }
  });

  it('compares only the part of a band both channels cover', () => {
    // 6 dB down per octave above 200 Hz on both; the left stops at 1 kHz
    const tilt = (hz: number): number => 80 - (hz > 200 ? 6 * Math.log2(hz / 200) : 0);
    const result = interpretLRSymmetry(trace(20, 1000, tilt), trace(20, 20000, tilt)) as Assessed;
    const midrange = result.data.band_symmetry.find(b => b.band_name === 'Midrange')!;

    expect(midrange.level_deviation_db).toBeLessThan(0.2);
    expect(midrange.range_deviation_db).toBeLessThan(0.2);
    expect(midrange.frequency_range_hz[1]).toBeLessThan(1010);
    expect(result.recommendations).toEqual([]);
  });

  it('does not call an offset seen in some bands one across the range', () => {
    const result = interpretLRSymmetry(trace(20, 200, () => 83), trace(20, 20000));
    const text = JSON.stringify([result.summary, result.recommendations]);

    expect(text).not.toContain('across the range');
    expect(text).toContain('across the part compared (Bass)');
  });

  it('gives no percentage of a level and no score', () => {
    const result = interpretLRSymmetry(trace(20, 20000, () => 83), trace(20, 20000));

    expect(result.summary).toContain('3.0 dB deviation');
    expect(result.summary).not.toContain('%');
    expect(result.data).not.toHaveProperty('asymmetry_score');
    expect(JSON.stringify(result.data)).not.toContain('deviation_percentage');
  });
});

describe('the tools that report left/right symmetry', () => {
  let rew: RewTestServer;
  beforeEach(async () => {
    rew = await startRewServer();
  });
  afterEach(async () => {
    await rew.close();
  });

  async function pair(leftRange: [number, number], rightRange: [number, number]): Promise<[string, string]> {
    return [
      await rew.ingest(buildFrequencyResponse({ startHz: leftRange[0], endHz: leftRange[1], speakerId: 'L' })),
      await rew.ingest(buildFrequencyResponse({ startHz: rightRange[0], endHz: rightRange[1], speakerId: 'R' }))
    ];
  }

  const notCompared = (out: ToolJson): string | undefined =>
    (out.confidence_limitations as ToolJson[]).find(l => l.code === 'not_analysed' && l.detail.startsWith('Left against right'))?.detail;

  it('rew_checkup lists a pair with no shared band as not assessed, with no left_right finding', async () => {
    const [left, right] = await pair([20, 100], [2000, 4000]);
    const out = await rew.callOk('rew_checkup', { left_measurement_id: left, right_measurement_id: right });

    expect(out.findings.filter((f: ToolJson) => f.kind === 'left_right')).toEqual([]);
    expect(out.not_assessed.find((n: ToolJson) => n.what === 'Left against right')?.reason).toMatch(/too little data in common/);
    expect(notCompared(out)).toBeDefined();
  });

  it('rew_checkup names the bands it left out', async () => {
    const [left, right] = await pair([20, 200], [20, 20000]);
    const out = await rew.callOk('rew_checkup', { left_measurement_id: left, right_measurement_id: right });

    expect(out.not_assessed.find((n: ToolJson) => n.what === 'Left against right')?.reason).toContain('Midrange');
  });

  it('rew_analyze_room gives the pair no rating and no severity', async () => {
    const [left, right] = await pair([20, 100], [2000, 4000]);
    const out = await rew.callOk('rew_analyze_room', {
      measurement_id: left,
      left_measurement_id: left,
      right_measurement_id: right
    });

    expect(out.analysis_sections.lr_symmetry.severity).toBe('cannot_assess');
    expect(out.analysis_sections.lr_symmetry.data.status).toBe('cannot_assess');
    expect(out.overall_severity).not.toBe('cannot_assess');
    expect(out.overall_summary).toContain('L/R symmetry: cannot assess');
    expect(notCompared(out)).toBeDefined();
  });

  it('rew_optimize_room does not report a 0 dB deviation it did not measure', async () => {
    const [left, right] = await pair([20, 100], [2000, 4000]);
    const out = await rew.callOk('rew_optimize_room', {
      action: 'get_recommendation',
      measurement_id: left,
      left_measurement_id: left,
      right_measurement_id: right
    });

    expect(out.lr_deviation_db).toBeUndefined();
    expect(notCompared(out)).toContain('40-200 Hz');
    expect(out.recommendation.reason).toContain('Left against right was not compared');
  });

  it('a level trim rew_optimize_room recommends is confirmed by the check it names', async () => {
    const at = async (levelDb: number, speakerId: 'L' | 'R'): Promise<string> =>
      rew.ingest(buildFrequencyResponse({ levelDb, speakerId }));
    const left = await at(78, 'L');
    const right = await at(75, 'R');
    const checkup = await rew.callOk('rew_checkup', { left_measurement_id: left, right_measurement_id: right });
    expect(checkup.next_step).toMatch(/left_right finding by measuring both speakers again and running rew_checkup/);

    const out = await rew.callOk('rew_optimize_room', {
      action: 'get_recommendation',
      measurement_id: left,
      left_measurement_id: left,
      right_measurement_id: right
    });
    expect(out.recommendation.action).toMatch(/trim the left/i);
    expect(out.next_steps).toContain('rew_analyze_room');
    expect(out.next_steps).toContain('level_offset');
    expect(out.next_steps).not.toMatch(/call validate_adjustment/);

    const trimmed = await at(75, 'L');
    const after = await rew.callOk('rew_analyze_room', {
      measurement_id: trimmed,
      left_measurement_id: trimmed,
      right_measurement_id: right
    });
    expect(after.analysis_sections.lr_symmetry.data.level_offset.trim_recommended).toBe(false);
  });
});
