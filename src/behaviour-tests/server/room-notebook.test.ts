/**
 * Ticket fr-05: the room notebook.
 *
 * Off unless a directory is named; append-only; a layout belongs to the
 * measurement it was saved with; damage and newer formats are reported, not
 * guessed at; verdicts are the server's own.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildFrequencyResponse, buildImpulseResponse, nullAt, startRewServer, type RewTestServer, type ToolJson } from '../../test-support/index.js';
import { measurementStore } from '../../store/measurement.js';

let rew: RewTestServer;
let dir: string;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rew-notebook-'));
  process.env.REW_NOTEBOOK_DIR = dir;
  rew = await startRewServer();
});
afterEach(async () => {
  delete process.env.REW_NOTEBOOK_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
  await rew.close();
});

const note = (args: Record<string, unknown>): Promise<ToolJson> => rew.callOk('rew_notebook', { room: 'studio', ...args });
const tryNote = (args: Record<string, unknown>) => rew.call('rew_notebook', { room: 'studio', ...args });
const LAYOUT = {
  length: 5, width: 4, height: 2.5, unit: 'm',
  positions: { listener: { from_left: 2, from_front: 3, from_floor: 1.2 }, speakers: { L: { from_left: 1.2, from_front: 0.6, from_floor: 1.2 } } }
};
const measured = (condition: string, depthDb = 12): Promise<string> =>
  rew.ingest(buildFrequencyResponse({ features: [nullAt(88, depthDb, 6)], condition }));

/** A new server process: an empty store over the same notebook. */
async function restart(): Promise<void> {
  await rew.close();
  rew = await startRewServer();
  expect(measurementStore.count).toBe(0);
}

describe('off by default', () => {
  it('writes nothing and says how to turn it on', async () => {
    delete process.env.REW_NOTEBOOK_DIR;
    const id = await measured('a');
    for (const args of [{ action: 'open' }, { action: 'save_measurement', measurement_id: id }, { action: 'log', entry: 'note', text: 'x' }]) {
      const out = await tryNote(args);
      expect(out.json).toMatchObject({ error_type: 'notebook_disabled', suggestion: expect.stringContaining('REW_NOTEBOOK_DIR') });
    }
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('refuses a relative directory and a room name that is a path', async () => {
    process.env.REW_NOTEBOOK_DIR = 'notes';
    expect((await tryNote({ action: 'open' })).json.error_type).toBe('notebook_unusable');
    process.env.REW_NOTEBOOK_DIR = dir;
    expect((await tryNote({ action: 'open', room: '../elsewhere' })).json.error_type).toBe('validation_error');
  });
});

describe('weeks later', () => {
  it('a restarted server knows what was measured, changed and planned, and analyses it the same', async () => {
    const id = await measured('baseline');
    const before = await rew.callOk('rew_analyze_room', { measurement_id: id, room_dimensions: LAYOUT });
    await note({ action: 'save_measurement', measurement_id: id, room_dimensions: LAYOUT, note: 'desk against the wall' });
    await note({ action: 'log', entry: 'plan', text: 'move the desk off the wall' });
    await restart();

    const opened = await note({ action: 'open' });
    expect(opened.open_plan).toBe('move the desk off the wall');
    expect(opened.measurements).toHaveLength(1);
    expect(opened.measurements[0]).toMatchObject({ speaker_id: 'L', condition: 'baseline', note: 'desk against the wall', layout: LAYOUT, changes_since: [] });

    const { loaded } = await note({ action: 'load_measurements' });
    const after = await rew.callOk('rew_analyze_room', { measurement_id: loaded[0].measurement_id, room_dimensions: opened.measurements[0].layout });
    expect(after).toEqual(before);
  });

  it('keeps an impulse response exactly', async () => {
    const ir = buildImpulseResponse({ t60Seconds: 0.5, seed: 2 });
    const id = await rew.ingest(ir);
    const { saved } = await note({ action: 'save_measurement', measurement_id: id });
    const samples = measurementStore.get(id)!.impulse_response!.samples;
    await restart();
    const { loaded } = await note({ action: 'load_measurements', notebook_ids: [saved.notebook_id] });
    expect(measurementStore.get(loaded[0].measurement_id)!.impulse_response!.samples).toEqual(samples);
  });

  it('loads beside another measurement with the same ID without replacing it', async () => {
    await note({ action: 'save_measurement', measurement_id: await measured('baseline', 12) });
    await restart();
    const other = await measured('baseline', 4);
    const { loaded } = await note({ action: 'load_measurements' });
    expect(loaded[0].measurement_id).not.toBe(other);
    expect(measurementStore.count).toBe(2);
    // Loading again finds it
    expect((await note({ action: 'load_measurements' })).loaded).toEqual(loaded);
  });
});

describe('a layout belongs to its measurement', () => {
  it('is not carried over to a later one, and a change is shown beside the earlier one', async () => {
    await note({ action: 'save_measurement', measurement_id: await measured('before'), room_dimensions: LAYOUT });
    await note({ action: 'log', entry: 'change', text: 'speakers 20 cm forward' });
    const between = await note({ action: 'open' });
    expect(between.unmeasured_changes).toEqual(['speakers 20 cm forward']);
    await note({ action: 'save_measurement', measurement_id: await measured('after', 6) });
    const out = await note({ action: 'open' });
    expect(out.measurements[0]).toMatchObject({ condition: 'before', layout: LAYOUT, changes_since: ['speakers 20 cm forward'] });
    expect(out.measurements[1]).toMatchObject({ condition: 'after', changes_since: [] });
    expect(out.measurements[1]).not.toHaveProperty('layout');
    expect(out.unmeasured_changes).toEqual([]);
  });

  it('saving an earlier measurement again changes nothing about it and measures nothing', async () => {
    const before = await measured('before');
    await note({ action: 'save_measurement', measurement_id: before, room_dimensions: LAYOUT });
    const after = (await note({ action: 'save_measurement', measurement_id: await measured('after', 6) })).saved.notebook_id;
    await note({ action: 'log', entry: 'change', text: 'rug added' });
    const again = await note({ action: 'save_measurement', measurement_id: before, room_dimensions: { ...LAYOUT, length: 9 } });
    expect(again.message).toMatch(/already in room/);
    const out = await note({ action: 'open' });
    expect(out.measurements.map((m: ToolJson) => m.condition)).toEqual(['before', 'after']);
    expect(out.measurements[0]).toMatchObject({ layout: LAYOUT, changes_since: ['rug added'] });
    expect(out.unmeasured_changes).toEqual(['rug added']);
    await restart();
    expect((await note({ action: 'load_measurements' })).loaded.map((l: ToolJson) => l.notebook_id)).toEqual([after]);
  });

  it('a magnitude-only measurement comes back', async () => {
    const id = await measured('magnitude');
    const stored = measurementStore.get(id)!;
    measurementStore.store({ ...stored, frequency_response: { ...stored.frequency_response, phase_degrees: [] } });
    await note({ action: 'save_measurement', measurement_id: id });
    await restart();
    expect((await note({ action: 'load_measurements' })).loaded).toHaveLength(1);
  });

  it('the same measurement saved again is one measurement, stored once', async () => {
    const id = await measured('baseline');
    await note({ action: 'save_measurement', measurement_id: id });
    await note({ action: 'save_measurement', measurement_id: id, room_dimensions: LAYOUT });
    expect((await note({ action: 'open' })).measurements).toHaveLength(1);
    expect(fs.readdirSync(path.join(dir, 'studio', 'measurements'))).toHaveLength(1);
  });
});

describe('verdicts', () => {
  it("are the server's own result, failed attempts included", async () => {
    const pre = await measured('before', 12);
    const post = await measured('after', 14);
    const out = await note({
      action: 'record_verdict',
      validation: { action: 'validate_adjustment', pre_measurement_id: pre, measurement_id: post, target_frequency_hz: 88, target_category: 'null' }
    });
    expect(out.entry).toMatchObject({ type: 'verdict', outcome: 'worsened' });
    expect(out.validation.summary).toBe(out.entry.summary);
    await restart();
    const { timeline } = await note({ action: 'open' });
    expect(timeline).toEqual([expect.objectContaining({ type: 'verdict', outcome: 'worsened', action: 'validate_adjustment' })]);
  });

  it('nothing is recorded from a validation that failed, or from advice', async () => {
    const id = await measured('a');
    const missing = await tryNote({ action: 'record_verdict', validation: { action: 'validate_adjustment', pre_measurement_id: 'none', measurement_id: id, target_frequency_hz: 88, target_category: 'null' } });
    expect(missing.isError).toBe(true);
    const advice = await tryNote({ action: 'record_verdict', validation: { action: 'get_recommendation', measurement_id: id } });
    expect(advice.json.error_type).toBe('validation_error');
    expect((await note({ action: 'open' })).entries_total).toBe(0);
  });
});

describe('damage', () => {
  it('a broken or newer line is counted and left, and does not swallow the next entry', async () => {
    await note({ action: 'log', entry: 'note', text: 'first' });
    const log = path.join(dir, 'studio', 'log.jsonl');
    fs.appendFileSync(log, `${JSON.stringify({ v: 2, id: 'x', at: 'later', type: 'hologram' })}\n{"v":1,"id":"cut sh`);
    await note({ action: 'log', entry: 'note', text: 'second' });
    const out = await note({ action: 'open' });
    expect(out.timeline.map((e: ToolJson) => e.text)).toEqual(['first', 'second']);
    expect(out.unreadable_lines).toBe(2);
    expect(fs.readFileSync(log, 'utf8')).toContain('hologram');
    expect((await note({ action: 'load_measurements' })).unreadable_lines).toBe(2);
  });

  it('a measurement that was edited or truncated is not loaded, and nothing else from that call is', async () => {
    const good = (await note({ action: 'save_measurement', measurement_id: await measured('good') })).saved.notebook_id;
    const bad = (await note({ action: 'save_measurement', measurement_id: await measured('bad', 5) })).saved.notebook_id;
    const file = (id: string): string => path.join(dir, 'studio', 'measurements', `${id}.json.gz`);
    fs.copyFileSync(file(good), file(bad));
    await restart();
    expect((await tryNote({ action: 'load_measurements', notebook_ids: [good, bad] })).json.error_type).toBe('damaged_measurement');
    expect(measurementStore.count).toBe(0);
    fs.writeFileSync(file(bad), 'not gzip');
    expect((await tryNote({ action: 'load_measurements', notebook_ids: [bad] })).json.error_type).toBe('damaged_measurement');
    expect((await tryNote({ action: 'load_measurements', notebook_ids: ['../../etc/passwd'] })).json.error_type).toBe('not_in_notebook');
  });

  it('files are readable by the owner only', async () => {
    await note({ action: 'save_measurement', measurement_id: await measured('a') });
    const mode = (p: string): number => fs.statSync(p).mode & 0o077;
    expect(mode(path.join(dir, 'studio'))).toBe(0);
    expect(mode(path.join(dir, 'studio', 'log.jsonl'))).toBe(0);
  });
});
