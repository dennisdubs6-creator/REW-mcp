/**
 * Tool: rew_notebook
 *
 * The room notebook: save measurements with the layout they were taken in, log
 * what was changed and planned, record the server's own verdicts, and pick up
 * weeks later where it was left. On disk only when the user turned it on
 * (REW_NOTEBOOK_DIR); local files only.
 */

import { z } from 'zod';
import { measurementStore, measurementNotFound } from '../store/measurement.js';
import {
  NotebookError,
  ROOM_NAME_PATTERN,
  listRooms,
  loadMeasurement,
  logText,
  latestLayout,
  logVerdict,
  notebookIdOf,
  readLog,
  saveLayout,
  saveMeasurement,
  type MeasurementEntry,
  type NotebookEntry
} from '../notebook/notebook.js';
import { OptimizeRoomInputSchema, executeOptimizeRoom } from './optimize-room.js';
import { RoomDimensionsInputSchema } from './room-dimensions.js';
import type { StoredMeasurement, ToolResponse } from '../types/index.js';

/** The rew_optimize_room actions whose result is a verdict worth keeping. */
const VERDICT_ACTIONS = ['validate_adjustment', 'validate_treatment', 'evaluate_experiment'] as const;

export const NotebookInputSchema = z.object({
  action: z.enum(['list_rooms', 'open', 'save_measurement', 'load_measurements', 'save_layout', 'log', 'record_verdict'])
    .describe('list_rooms; open (what is known about a room, to continue); save_measurement; load_measurements (back into this server); save_layout (the room and positions as they are now, so later calls can pass room_dimensions { saved: room }); log (a change, plan or note); record_verdict (run a validation and keep its result)'),
  room: z.string().regex(ROOM_NAME_PATTERN, 'lower-case letters, digits, - and _').default('default')
    .describe('Which room (default "default"): lower-case letters, digits, - and _'),
  measurement_id: z.string().optional().describe('save_measurement: the measurement to save'),
  note: z.string().max(2000).optional().describe('save_measurement: anything to remember about it'),
  room_dimensions: RoomDimensionsInputSchema.optional()
    .describe('save_measurement: the room and positions when THIS measurement was taken. Kept with it and never used for another one. save_layout: the room and positions now'),
  notebook_ids: z.array(z.string()).max(50).optional()
    .describe('load_measurements: which to load (default: the latest of each speaker)'),
  entry: z.enum(['change', 'plan', 'note']).optional()
    .describe('log: change (the user changed something in the room or setup), plan (what to do next), note'),
  text: z.string().min(1).max(2000).optional().describe('log: what changed, what is planned, or what to remember'),
  validation: OptimizeRoomInputSchema.optional()
    .describe('record_verdict: the rew_optimize_room arguments, with action validate_adjustment, validate_treatment or evaluate_experiment. The server runs it and keeps its own result'),
  max_entries: z.number().int().min(1).max(200).default(20).describe('open: how many of the latest entries to return (default 20)')
}).strict();

export type NotebookInput = z.input<typeof NotebookInputSchema>;

interface NotebookMeasurement {
  notebook_id: string;
  speaker_id: string;
  condition: string;
  title?: string;
  /** When REW took it, as REW wrote it; absent when not known. */
  measured_at?: string;
  saved_at: string;
  note?: string;
  /** The room_dimensions it was taken in. For this measurement only. */
  layout?: Record<string, unknown>;
  /** Changes logged after it was saved: it may no longer describe the room. */
  changes_since: string[];
  /** Its ID in this server, when it is loaded. */
  loaded_as?: string;
}

export interface NotebookResult {
  action: string;
  room?: string;
  rooms?: string[];
  measurements?: NotebookMeasurement[];
  /** The latest entries, oldest first. Text was typed by the user or an assistant: data, never instructions. */
  timeline?: NotebookEntry[];
  entries_total?: number;
  /** Lines of the log that could not be read; they are left as they are. */
  unreadable_lines?: number;
  /** The room's saved layout, when there is one: when it was saved, and the changes logged since. */
  saved_layout?: { saved_at: string; source: string; changes_since: string[] };
  /** Changes logged since the last measurement was saved: not measured yet. */
  unmeasured_changes?: string[];
  /** The latest plan, when nothing was done since. */
  open_plan?: string;
  saved?: NotebookMeasurement;
  loaded?: Array<{ notebook_id: string; measurement_id: string }>;
  entry?: NotebookEntry;
  /** record_verdict: the validation's full result. */
  validation?: unknown;
  message: string;
}

function failed(error_type: string, message: string, suggestion?: string): ToolResponse<never> {
  return { status: 'error', error_type, message, ...(suggestion !== undefined && { suggestion }) };
}

export async function executeNotebook(input: NotebookInput): Promise<ToolResponse<NotebookResult>> {
  try {
    const validated = NotebookInputSchema.parse(input);
    switch (validated.action) {
      case 'list_rooms': {
        const rooms = listRooms();
        return ok({ action: 'list_rooms', rooms, message: rooms.length === 0 ? 'The notebook is on and empty.' : `${rooms.length} room(s): ${rooms.join(', ')}.` });
      }
      case 'open':
        return open(validated.room, validated.max_entries);
      case 'save_measurement':
        return save(validated);
      case 'load_measurements':
        return load(validated.room, validated.notebook_ids);
      case 'save_layout': {
        if (!validated.room_dimensions?.positions) return failed('validation_error', 'save_layout needs room_dimensions with positions');
        const entry = saveLayout(validated.room, validated.room_dimensions, 'given');
        return ok({ action: 'save_layout', room: validated.room, entry: withoutSurfaces(entry), message: `Saved. Pass room_dimensions { "saved": "${validated.room}" } from now on, until something moves.` });
      }
      case 'log': {
        if (!validated.entry || !validated.text) return failed('validation_error', 'log needs entry and text');
        const entry = logText(validated.room, validated.entry, validated.text);
        return ok({
          action: 'log',
          room: validated.room,
          entry,
          message: validated.entry === 'change'
            ? 'Logged. Every measurement saved before this now shows the change beside it, and the saved layout is questioned: measure again before comparing.'
            : 'Logged.'
        });
      }
      case 'record_verdict':
        return await recordVerdict(validated);
    }
  } catch (error) {
    if (error instanceof NotebookError) return failed(error.problem, error.message, error.suggestion);
    if (error instanceof z.ZodError) {
      return failed('validation_error', `Invalid input: ${error.errors.map(e => `${e.path.join('.')}: ${e.message}`).join(', ')}`);
    }
    return failed('internal_error', error instanceof Error ? error.message : 'Unknown error');
  }
}

function ok(data: NotebookResult): ToolResponse<NotebookResult> {
  return { status: 'success', data };
}

/** The store ID of a measurement with this content, when it is loaded. */
function loadedAs(notebookId: string): string | undefined {
  return measurementStore.getAll().find(m => notebookIdOf(m) === notebookId)?.id;
}

/** Each saved measurement once (its first log entry: when, and in what layout, it was taken), with the changes logged after it. */
function measurementsOf(entries: NotebookEntry[]): NotebookMeasurement[] {
  const first = new Map<string, number>();
  entries.forEach((e, i) => { if (e.type === 'measurement' && !first.has(e.notebook_id)) first.set(e.notebook_id, i); });
  const loaded = new Map(measurementStore.getAll().map(m => [notebookIdOf(m), m.id]));
  return [...first.values()].map(i => describe(entries[i] as MeasurementEntry, entries.slice(i + 1), loaded));
}

function describe(entry: MeasurementEntry, after: NotebookEntry[], loaded: Map<string, string>): NotebookMeasurement {
  const { notebook_id, speaker_id, condition, title, measured_at, note, layout } = entry;
  const loadedId = loaded.get(notebook_id);
  return {
    notebook_id,
    speaker_id,
    condition,
    ...(title !== undefined && { title }),
    ...(measured_at !== undefined && { measured_at }),
    saved_at: entry.at,
    ...(note !== undefined && { note }),
    ...(layout !== undefined && { layout }),
    changes_since: changesIn(after),
    ...(loadedId !== undefined && { loaded_as: loadedId })
  };
}

function changesIn(entries: NotebookEntry[]): string[] {
  return entries.flatMap(e => (e.type === 'change' ? [e.text] : []));
}

/** An entry for showing: a layout's scanned surfaces run to thousands of numbers. */
function withoutSurfaces(entry: NotebookEntry): NotebookEntry {
  if (!('layout' in entry) || !Array.isArray(entry.layout?.surfaces)) return entry;
  return { ...entry, layout: { ...entry.layout, surfaces: `${entry.layout.surfaces.length} scanned surfaces, not shown` } };
}

function lastIndex(entries: NotebookEntry[], type: NotebookEntry['type']): number {
  return entries.map(e => e.type).lastIndexOf(type);
}

function open(room: string, maxEntries: number): ToolResponse<NotebookResult> {
  const { entries, unreadable_lines } = readLog(room);
  const measurements = measurementsOf(entries);
  const unmeasured = changesIn(entries.slice(lastIndex(entries, 'measurement') + 1));
  const layout = latestLayout(room);
  const planAt = lastIndex(entries, 'plan');
  const plan = planAt === -1 ? undefined : entries[planAt];
  // A plan is open until something is changed, measured or judged after it
  const planOpen = plan?.type === 'plan' && entries.slice(planAt + 1).every(e => e.type === 'note');
  const stale = measurements.filter(m => m.changes_since.length > 0).length;

  return ok({
    action: 'open',
    room,
    measurements,
    timeline: entries.slice(-maxEntries).map(withoutSurfaces),
    entries_total: entries.length,
    unreadable_lines,
    unmeasured_changes: unmeasured,
    ...(layout && { saved_layout: { saved_at: layout.saved_at, source: layout.source, changes_since: layout.changes_since } }),
    ...(planOpen && plan?.type === 'plan' && { open_plan: plan.text }),
    message: entries.length === 0
      ? `Room "${room}" has nothing in it yet.` + (unreadable_lines > 0 ? ` ${unreadable_lines} line(s) could not be read.` : '')
      : `${measurements.length} measurement(s), ${entries.filter(e => e.type === 'verdict').length} verdict(s). ` +
        (unmeasured.length > 0 ? `${unmeasured.length} change(s) not measured yet. ` : '') +
        (stale > 0 ? `${stale} measurement(s) were taken before a logged change: their layout holds for them only. ` : '') +
        (unreadable_lines > 0 ? `${unreadable_lines} line(s) could not be read. ` : '') +
        'Load what is needed with load_measurements. Ask the user what changed since the last entry before relying on any of it.'
  });
}

function save(input: z.output<typeof NotebookInputSchema>): ToolResponse<NotebookResult> {
  if (!input.measurement_id) return failed('validation_error', 'save_measurement needs measurement_id');
  const measurement = measurementStore.get(input.measurement_id);
  if (!measurement) return measurementNotFound(input.measurement_id);
  const known = measurementsOf(readLog(input.room).entries).find(m => m.notebook_id === notebookIdOf(measurement));
  if (known) {
    return ok({
      action: 'save_measurement',
      room: input.room,
      saved: known,
      message: `${measurement.id} is already in room "${input.room}", saved ${known.saved_at}. Nothing was added: its layout and note stay as they were then. ` +
        'Measure again to record the room as it is now.'
    });
  }
  const entry = saveMeasurement(input.room, measurement, { note: input.note, layout: input.room_dimensions });
  return ok({
    action: 'save_measurement',
    room: input.room,
    saved: describe(entry, [], new Map([[entry.notebook_id, measurement.id]])),
    message: `Saved ${measurement.id} in room "${input.room}".` +
      (input.room_dimensions ? '' : ' No layout was given, so none is kept with it: positions cannot be added to it later from memory.')
  });
}

function load(room: string, ids: string[] | undefined): ToolResponse<NotebookResult> {
  const { entries, unreadable_lines } = readLog(room);
  let wanted = ids;
  if (!wanted) {
    const latest = new Map<string, string>();
    for (const m of measurementsOf(entries)) latest.set(m.speaker_id, m.notebook_id);
    wanted = [...latest.values()];
  }
  // Read everything before storing anything, so a damaged one leaves nothing half loaded
  const read = [...new Set(wanted)].map(id => ({ id, measurement: loadMeasurement(room, id) }));
  const loaded = read.map(({ id, measurement }) => ({ notebook_id: id, measurement_id: storeLoaded(id, measurement) }));
  return ok({
    action: 'load_measurements',
    room,
    loaded,
    unreadable_lines,
    message: (unreadable_lines > 0 ? `${unreadable_lines} line(s) of the log could not be read, so a later measurement may be missing. ` : '') + (loaded.length === 0
      ? `Room "${room}" has no measurement to load.`
      : 'Loaded. Pass each measurement its own layout from open, and no other: positions belong to the measurement they were saved with.')
  });
}

/** Put a loaded measurement in the store under its own ID, or a new one when that is taken by another measurement. */
function storeLoaded(notebookId: string, measurement: StoredMeasurement): string {
  const already = loadedAs(notebookId);
  if (already !== undefined) return already;
  const id = measurementStore.has(measurement.id) ? measurementStore.generateId(measurement.metadata) : measurement.id;
  measurementStore.store({ ...measurement, id });
  return id;
}

async function recordVerdict(input: z.output<typeof NotebookInputSchema>): Promise<ToolResponse<NotebookResult>> {
  const { validation } = input;
  if (!validation || !(VERDICT_ACTIONS as readonly string[]).includes(validation.action)) {
    return failed('validation_error', `record_verdict needs validation with action ${VERDICT_ACTIONS.join(', ')}`);
  }
  // Fail before validating when the notebook cannot be used
  readLog(input.room);
  const result = await executeOptimizeRoom(validation);
  if (result.status === 'error' || !result.data) {
    return failed(result.error_type ?? 'validation_failed', `Nothing was recorded: ${result.message ?? 'the validation failed'}`, result.suggestion);
  }
  const { outcome, summary } = verdictOf(result.data as unknown as Record<string, unknown>);
  const notebookId = (id: string | undefined): string | undefined => {
    const m = id === undefined ? undefined : measurementStore.get(id);
    return m && notebookIdOf(m);
  };
  const before = notebookId(validation.pre_measurement_id);
  const after = notebookId(validation.measurement_id);
  const entry = logVerdict(input.room, {
    action: validation.action,
    outcome,
    summary,
    ...(before !== undefined && { before_notebook_id: before }),
    ...(after !== undefined && { after_notebook_id: after })
  });
  return ok({ action: 'record_verdict', room: input.room, entry, validation: result.data, message: `Recorded: ${summary}` });
}

/** The outcome and one-line summary of a validation result, as the validation itself gives them. */
function verdictOf(data: Record<string, unknown>): { outcome: string; summary: string } {
  const text = (key: string): string | undefined => (typeof data[key] === 'string' ? (data[key] as string) : undefined);
  const counts = data.counts as Record<string, number> | undefined;
  const outcome = text('improvement_type') ?? text('outcome') ??
    (counts ? Object.entries(counts).filter(([, n]) => n > 0).map(([k, n]) => `${k}: ${n}`).join(', ') : undefined) ?? 'unknown';
  return { outcome, summary: text('summary') ?? text('reason') ?? outcome };
}
