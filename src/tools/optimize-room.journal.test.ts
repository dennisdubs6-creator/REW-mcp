/**
 * The optimisation journal as rew_optimize_room uses it: an ID per
 * recommendation, the attempt recorded with its result, and earlier attempts
 * shown next to the issue, also after a restart.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  executeOptimizeRoom,
  type GetRecommendationResult,
  type ValidateAdjustmentResult
} from './optimize-room.js';
import { measurementStore } from '../store/measurement.js';
import { reloadJournal } from '../journal/index.js';
import type { StoredMeasurement } from '../types/index.js';

const F: number[] = [];
for (let i = 0; 20 * 2 ** (i / 96) <= 400; i++) F.push(20 * 2 ** (i / 96));

/** A flat response with one resonant peak. */
function store(id: string, peakHz: number, gainDb: number, rew_uuid?: string): void {
  const measurement: StoredMeasurement = {
    id,
    rew_uuid,
    metadata: { speaker_id: 'L', condition: 'journal' },
    timestamp: new Date().toISOString(),
    frequency_response: {
      frequencies_hz: F,
      spl_db: F.map(hz => 80 + gainDb / (1 + (10 * (hz / peakHz - peakHz / hz)) ** 2)),
      phase_degrees: F.map(() => 0)
    },
    quick_stats: {
      bass_avg_db: 80, midrange_avg_db: 80, treble_avg_db: 80,
      variance_20_200hz_db: 0, variance_200_2000hz_db: 0, variance_2000_20000hz_db: 0
    },
    data_quality: { confidence: 'high', warnings: [] },
    parsed_file_metadata: { measurement_name: `Sweep ${id}` }
  };
  measurementStore.store(measurement);
}

async function recommend(measurement_id: string, extra: Record<string, unknown> = {}): Promise<GetRecommendationResult> {
  const result = await executeOptimizeRoom({ action: 'get_recommendation', measurement_id, ...extra } as Parameters<typeof executeOptimizeRoom>[0]);
  expect(result.status).toBe('success');
  return result.data as GetRecommendationResult;
}

async function validate(args: Record<string, unknown>): Promise<ValidateAdjustmentResult> {
  const result = await executeOptimizeRoom({ action: 'validate_adjustment', ...args } as Parameters<typeof executeOptimizeRoom>[0]);
  expect(result.status).toBe('success');
  return result.data as ValidateAdjustmentResult;
}

describe('rew_optimize_room journal', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rew-optimize-journal-'));
    delete process.env.REW_MCP_DATA_DIR;
    reloadJournal();
    measurementStore.clear();

    // A 12 dB bump at 62 Hz, then the same bump reduced after an adjustment
    store('before', 62, 12, 'uuid-before');
    store('after', 62, 7);
  });

  afterEach(() => {
    delete process.env.REW_MCP_DATA_DIR;
    reloadJournal();
    rmSync(dir, { recursive: true, force: true });
  });

  it('gives a recommendation an ID and says the journal is not being kept', async () => {
    const result = await recommend('before');

    expect(result.recommendation_id).toMatch(/^rec_/);
    expect(result.earlier_attempts).toEqual([]);
    expect(result.journal?.persisted).toBe(false);
    expect(result.journal?.hint).toContain('REW_MCP_DATA_DIR');
    expect(result.next_steps).toContain('recommendation_id');
  });

  it('validates from the recommendation ID alone and records what was changed', async () => {
    const { recommendation_id } = await recommend('before');

    const result = await validate({
      measurement_id: 'after',
      recommendation_id,
      change_made: 'moved the left monitor 20 cm from the back wall'
    });

    // Target and before-measurement came from the journal entry
    expect(result.metric_name).toBe('Peak at 62 Hz');
    expect(result.improvement_type).toBe('partial');
    expect(result.journal).toMatchObject({ recorded: true, recommendation_id });
  });

  it('shows the earlier attempt next to the issue, and still gives the advice', async () => {
    const first = await recommend('before');
    await validate({
      measurement_id: 'after',
      recommendation_id: first.recommendation_id,
      change_made: 'moved the left monitor 20 cm from the back wall'
    });

    const again = await recommend('after');

    expect(again.recommendation.issue_frequency_hz).toBe(62);
    expect(again.recommendation.action).toBeTruthy();
    expect(again.recommendation_id).not.toBe(first.recommendation_id);
    expect(again.earlier_attempts).toHaveLength(1);
    expect(again.earlier_attempts![0]).toMatchObject({
      recommendation_id: first.recommendation_id,
      change_made: 'moved the left monitor 20 cm from the back wall',
      improvement_type: 'partial'
    });
    expect(again.earlier_attempts![0].summary).toContain('Peak at 62 Hz improved');
  });

  it('remembers across a restart when REW_MCP_DATA_DIR is set', async () => {
    process.env.REW_MCP_DATA_DIR = dir;
    const first = await recommend('before');
    expect(first.journal).toEqual({ persisted: true, path: join(dir, 'journal.json') });
    await validate({ measurement_id: 'after', recommendation_id: first.recommendation_id, change_made: 'toed the monitor in' });

    // The server restarts: nothing in memory, the journal file remains
    reloadJournal();

    const again = await recommend('after');
    expect(again.earlier_attempts).toHaveLength(1);
    expect(again.earlier_attempts![0].change_made).toBe('toed the monitor in');
  });

  it('does not show attempts from another setup or another channel', async () => {
    const first = await recommend('before', { setup_label: 'desk on north wall', channel: 'left' });
    await validate({ measurement_id: 'after', recommendation_id: first.recommendation_id });

    expect((await recommend('after', { setup_label: 'desk on north wall', channel: 'left' })).earlier_attempts).toHaveLength(1);
    expect((await recommend('after', { setup_label: 'desk on south wall', channel: 'left' })).earlier_attempts).toEqual([]);
    expect((await recommend('after', { setup_label: 'desk on north wall', channel: 'right' })).earlier_attempts).toEqual([]);
  });

  it('keeps the measurement identity: REW UUID when there is one, the store ID otherwise', async () => {
    process.env.REW_MCP_DATA_DIR = dir;
    const { recommendation_id } = await recommend('before');
    await validate({ measurement_id: 'after', recommendation_id });

    const { readRecommendationsResource } = await import('../resources/recommendations-resource.js');
    const [attempt] = readRecommendationsResource('default').attempts;

    expect(attempt.measurement).toEqual({ id: 'before', rew_uuid: 'uuid-before', name: 'Sweep before' });
    expect(attempt.outcome?.after).toEqual({ id: 'after', name: 'Sweep after' });
  });

  it('still validates with an ID the journal does not know, and says the attempt was not recorded', async () => {
    const result = await validate({
      measurement_id: 'after',
      pre_measurement_id: 'before',
      target_frequency_hz: 62,
      target_category: 'peak',
      recommendation_id: 'rec_unknown'
    });

    expect(result.improvement_type).toBe('partial');
    expect(result.journal).toMatchObject({ recorded: false, recommendation_id: 'rec_unknown' });
    expect(result.journal?.reason).toContain('no recommendation rec_unknown');
  });

  it('says so when validation is not tied to a recommendation', async () => {
    const result = await validate({
      measurement_id: 'after',
      pre_measurement_id: 'before',
      target_frequency_hz: 62,
      target_category: 'peak'
    });

    expect(result.journal?.recorded).toBe(false);
    expect(result.journal?.reason).toContain('No recommendation_id');
  });

  it('gives the advice even when the journal file is unreadable, and leaves the file alone', async () => {
    process.env.REW_MCP_DATA_DIR = dir;
    writeFileSync(join(dir, 'journal.json'), '{ not json');

    const result = await recommend('before');

    expect(result.recommendation.issue_frequency_hz).toBe(62);
    expect(result.recommendation_id).toBeUndefined();
    expect(result.journal?.error).toContain('could not be read');
  });
});
