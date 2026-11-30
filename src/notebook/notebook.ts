/**
 * Room notebook: what was measured, changed and found, kept on disk.
 *
 * Opt-in. Nothing is read or written unless {@link NOTEBOOK_DIR_ENV} names a
 * directory. Each room is a folder with an append-only log (`log.jsonl`, one
 * JSON entry per line) and its measurements (`measurements/<sha256>.json.gz`,
 * named by their content). Nothing is ever rewritten or deleted.
 *
 * A layout (room size and positions) belongs to the measurement it was saved
 * with. It is never carried over to another measurement, and a change logged
 * after the measurement is reported beside it. A room's own saved layout is
 * another thing: the room as it is now, used only when a call asks for it by
 * name, and questioned as soon as a change is logged after it.
 */

import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { z } from 'zod';
import type { StoredMeasurement } from '../types/index.js';

/** The environment variable that names the notebook directory, an absolute path. */
export const NOTEBOOK_DIR_ENV = 'REW_NOTEBOOK_DIR';

/** The log format this server writes. Entries of a newer one are counted, not guessed at. */
const LOG_VERSION = 1;

export const ROOM_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const NOTEBOOK_ID_PATTERN = /^[0-9a-f]{64}$/;

export class NotebookError extends Error {
  constructor(message: string, readonly problem: 'notebook_disabled' | 'notebook_unusable' | 'not_in_notebook' | 'damaged_measurement', readonly suggestion: string) {
    super(message);
    this.name = 'NotebookError';
  }
}

const base = { v: z.literal(LOG_VERSION), id: z.string(), at: z.string() };

const EntrySchema = z.discriminatedUnion('type', [
  z.object({
    ...base,
    type: z.literal('measurement'),
    notebook_id: z.string().regex(NOTEBOOK_ID_PATTERN),
    speaker_id: z.string(),
    condition: z.string(),
    title: z.string().optional(),
    measured_at: z.string().optional(),
    note: z.string().optional(),
    /** The room_dimensions argument as given, with positions: valid for this measurement only. */
    layout: z.record(z.unknown()).optional()
  }),
  z.object({ ...base, type: z.enum(['change', 'plan', 'note']), text: z.string() }),
  z.object({
    ...base,
    type: z.literal('layout'),
    /** The room_dimensions argument with positions, as it is now: until a change is logged. */
    layout: z.record(z.unknown()),
    /** Where the numbers came from. */
    source: z.enum(['room_scan', 'given'])
  }),
  z.object({
    ...base,
    type: z.literal('verdict'),
    /** The rew_optimize_room action that gave it; computed by the server, not typed in. */
    action: z.string(),
    outcome: z.string(),
    summary: z.string(),
    before_notebook_id: z.string().optional(),
    after_notebook_id: z.string().optional()
  })
]);

export type NotebookEntry = z.infer<typeof EntrySchema>;
export type MeasurementEntry = Extract<NotebookEntry, { type: 'measurement' }>;
export type VerdictEntry = Extract<NotebookEntry, { type: 'verdict' }>;

const numbers = z.array(z.number());

/** What a stored measurement must hold for the analysis tools to read it. */
const StoredMeasurementSchema = z.object({
  id: z.string().min(1),
  metadata: z.object({
    speaker_id: z.enum(['L', 'R', 'C', 'Sub', 'Combined', 'LFE', 'SL', 'SR', 'RL', 'RR']),
    condition: z.string()
  }).passthrough(),
  timestamp: z.string(),
  frequency_response: z.object({ frequencies_hz: numbers, spl_db: numbers, phase_degrees: numbers }).passthrough()
    .refine(fr => fr.spl_db.length === fr.frequencies_hz.length &&
      // A magnitude-only response has no phase at all
      [0, fr.frequencies_hz.length].includes(fr.phase_degrees.length), 'array lengths differ'),
  impulse_response: z.object({
    samples: numbers,
    sample_rate_hz: z.number().positive(),
    peak_index: z.number().int().nonnegative(),
    start_time_s: z.number(),
    duration_s: z.number()
  }).passthrough().optional(),
  quick_stats: z.record(z.number()),
  data_quality: z.object({ confidence: z.enum(['high', 'medium', 'low', 'uncertain']), warnings: z.array(z.unknown()) }).passthrough(),
  parsed_file_metadata: z.record(z.unknown())
}).passthrough();

/** The notebook directory, or why there is none. */
export function notebookRoot(): string {
  const dir = process.env[NOTEBOOK_DIR_ENV]?.trim();
  // A desktop bundle whose folder was left empty may pass its placeholder through
  if (!dir || dir.startsWith('${')) {
    throw new NotebookError(
      'The room notebook is off: the server writes nothing to disk unless told where.',
      'notebook_disabled',
      `Set ${NOTEBOOK_DIR_ENV} to an absolute path in the MCP server's environment and restart the server`
    );
  }
  if (!path.isAbsolute(dir)) {
    throw new NotebookError(`${NOTEBOOK_DIR_ENV} is not an absolute path: ${dir}`, 'notebook_unusable', 'Set it to an absolute path, for example /Users/me/rew-notebook');
  }
  return dir;
}

function roomDir(room: string): string {
  if (!ROOM_NAME_PATTERN.test(room)) throw new NotebookError(`Not a room name: ${room}`, 'notebook_unusable', 'Use lower-case letters, digits, - and _');
  return path.join(notebookRoot(), room);
}

/** Run a file operation, reporting what the system said instead of throwing it raw. */
function onDisk<T>(what: string, operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (error instanceof NotebookError) throw error;
    throw new NotebookError(`${what}: ${error instanceof Error ? error.message : String(error)}`, 'notebook_unusable', `Check that ${NOTEBOOK_DIR_ENV} names a directory the server may write to`);
  }
}

export function listRooms(): string[] {
  const root = notebookRoot();
  if (!fs.existsSync(root)) return [];
  return onDisk('The notebook could not be read', () =>
    fs.readdirSync(root, { withFileTypes: true })
      .filter(d => d.isDirectory() && ROOM_NAME_PATTERN.test(d.name) && fs.existsSync(path.join(root, d.name, 'log.jsonl')))
      .map(d => d.name)
      .sort());
}

type NewEntry = NotebookEntry extends infer E ? (E extends NotebookEntry ? Omit<E, 'v' | 'id' | 'at'> : never) : never;

function append(room: string, entry: NewEntry): NotebookEntry {
  const full = { v: LOG_VERSION, id: randomUUID(), at: new Date().toISOString(), ...entry } as NotebookEntry;
  const dir = roomDir(room);
  onDisk('The notebook could not be written', () => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, 'log.jsonl');
    // A line cut short by a crash must not swallow this one
    const fd = fs.openSync(file, 'a+', 0o600);
    try {
      const { size } = fs.fstatSync(fd);
      const last = Buffer.alloc(1);
      const cut = size > 0 && fs.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
      fs.writeSync(fd, `${cut ? '\n' : ''}${JSON.stringify(full)}\n`);
    } finally {
      fs.closeSync(fd);
    }
  });
  return full;
}

/** A room's entries, oldest first, and how many lines could not be read (damaged, or written by a newer server). */
export function readLog(room: string): { entries: NotebookEntry[]; unreadable_lines: number } {
  const file = path.join(roomDir(room), 'log.jsonl');
  if (!fs.existsSync(file)) return { entries: [], unreadable_lines: 0 };
  const lines = onDisk('The notebook could not be read', () => fs.readFileSync(file, 'utf8')).split('\n').filter(l => l.trim() !== '');
  const entries: NotebookEntry[] = [];
  let unreadable = 0;
  for (const line of lines) {
    try {
      const parsed = EntrySchema.safeParse(JSON.parse(line));
      if (parsed.success) entries.push(parsed.data);
      else unreadable++;
    } catch {
      unreadable++;
    }
  }
  return { entries, unreadable_lines: unreadable };
}

export function logText(room: string, type: 'change' | 'plan' | 'note', text: string): NotebookEntry {
  return append(room, { type, text });
}

export function saveLayout(room: string, layout: Record<string, unknown>, source: 'room_scan' | 'given'): NotebookEntry {
  return append(room, { type: 'layout', layout, source });
}

/** The layout saved last for a room, with the changes logged after it: it may no longer describe the room. */
export function latestLayout(room: string): { layout: Record<string, unknown>; source: 'room_scan' | 'given'; saved_at: string; changes_since: string[] } | undefined {
  const { entries } = readLog(room);
  const index = entries.map(e => e.type).lastIndexOf('layout');
  const entry = entries[index];
  if (entry?.type !== 'layout') return undefined;
  return {
    layout: entry.layout,
    source: entry.source,
    saved_at: entry.at,
    changes_since: entries.slice(index + 1).flatMap(e => (e.type === 'change' ? [e.text] : []))
  };
}

export function logVerdict(room: string, verdict: Omit<VerdictEntry, 'v' | 'id' | 'at' | 'type'>): VerdictEntry {
  return append(room, { type: 'verdict', ...verdict }) as VerdictEntry;
}

/**
 * The notebook ID a measurement has, or would have: the hash of its content,
 * without its place in this server's store (its ID and when it was fetched).
 */
export function notebookIdOf(measurement: StoredMeasurement): string {
  const content = JSON.stringify(measurement, (key, value: unknown) =>
    (key === '' ? { ...(value as StoredMeasurement), id: undefined, timestamp: undefined } : value));
  return createHash('sha256').update(content).digest('hex');
}

/** Save a measurement and log it with its layout. Its data are stored once, however often it is logged. */
export function saveMeasurement(
  room: string,
  measurement: StoredMeasurement,
  details: { note?: string; layout?: Record<string, unknown> }
): MeasurementEntry {
  const notebookId = notebookIdOf(measurement);
  const dir = path.join(roomDir(room), 'measurements');
  onDisk('The measurement could not be saved', () => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `${notebookId}.json.gz`);
    if (fs.existsSync(file)) return;
    // Written aside and renamed, so a crash leaves no half-written measurement under its final name
    const partial = `${file}.${randomUUID()}.partial`;
    fs.writeFileSync(partial, gzipSync(JSON.stringify(measurement)), { mode: 0o600 });
    fs.renameSync(partial, file);
  });
  return append(room, {
    type: 'measurement',
    notebook_id: notebookId,
    speaker_id: measurement.metadata.speaker_id,
    condition: measurement.metadata.condition,
    ...(measurement.rew_record?.title !== undefined && { title: measurement.rew_record.title }),
    ...(measurement.rew_record?.measured_at !== undefined && { measured_at: measurement.rew_record.measured_at }),
    ...(details.note !== undefined && { note: details.note }),
    ...(details.layout !== undefined && { layout: details.layout })
  }) as MeasurementEntry;
}

/** Read a saved measurement back, refusing one whose content no longer matches its name. */
export function loadMeasurement(room: string, notebookId: string): StoredMeasurement {
  const file = path.join(roomDir(room), 'measurements', `${notebookId}.json.gz`);
  if (!NOTEBOOK_ID_PATTERN.test(notebookId) || !fs.existsSync(file)) {
    throw new NotebookError(`No measurement ${notebookId} in room ${room}`, 'not_in_notebook', 'Use a notebook_id that open lists');
  }
  const damaged = (): NotebookError =>
    new NotebookError(`Measurement ${notebookId} in room ${room} is damaged or was edited, so it was not loaded`, 'damaged_measurement', 'Measure again, or restore the file from a backup');
  const compressed = onDisk('The measurement could not be read', () => fs.readFileSync(file));
  let parsed: unknown;
  try {
    parsed = JSON.parse(gunzipSync(compressed).toString('utf8'));
  } catch {
    throw damaged();
  }
  const checked = StoredMeasurementSchema.safeParse(parsed);
  if (!checked.success) throw damaged();
  // The object as written, not zod's copy: the hash is over its keys in order
  const measurement = parsed as StoredMeasurement;
  if (notebookIdOf(measurement) !== notebookId) throw damaged();
  return measurement;
}
