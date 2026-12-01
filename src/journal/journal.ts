/**
 * Optimisation journal
 *
 * Remembers what was recommended, what the user then changed, and what the
 * re-measurement showed. Record and replay only: earlier attempts are shown
 * next to an issue, never used to hide or change advice.
 *
 * Entries live in memory, and also in one JSON file when REW_MCP_DATA_DIR is
 * set, which is what makes them readable after a restart.
 */

import { randomUUID } from 'crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { join } from 'path';

export const DEFAULT_SETUP = 'default';

/**
 * A measurement as the journal remembers it: enough to find it again, and to
 * tell whether what is found is still the same measurement.
 */
export interface JournalMeasurementRef {
  /** Store ID, which is the REW UUID for a measurement an analysis tool fetched from REW */
  id: string;
  /** The measurement's UUID in REW: stable across restarts */
  rew_uuid?: string;
  /**
   * When the measurement was stored. A store ID alone does not identify an
   * imported measurement: after a restart the same ID is handed out again, to
   * a different one.
   */
  stored_at?: string;
  name?: string;
}

/**
 * Whether two references are to the same measurement.
 */
export function sameMeasurement(a: JournalMeasurementRef, b: JournalMeasurementRef): boolean {
  if (a.rew_uuid || b.rew_uuid) return a.rew_uuid === b.rew_uuid;
  return a.id === b.id && a.stored_at !== undefined && a.stored_at === b.stored_at;
}

export interface JournalIssue {
  category: string;
  /** 0 for an issue that has no frequency (L/R symmetry, sub integration) */
  frequency_hz: number;
  severity: string;
  description: string;
}

export interface JournalOutcome {
  recorded_at: string;
  /** What the user changed, in their words */
  change_made?: string;
  before: JournalMeasurementRef;
  after: JournalMeasurementRef;
  improvement_type: string;
  pre_value_db: number;
  post_value_db: number;
  summary: string;
}

export interface JournalEntry {
  id: string;
  /** The room setup this belongs to; attempts are only compared within one */
  setup: string;
  /** Which speaker the measurement is of, when the caller said */
  channel?: string;
  created_at: string;
  measurement: JournalMeasurementRef;
  issue: JournalIssue;
  /** The recommendation as the tool returned it, with everything it said */
  recommendation: Record<string, unknown>;
  outcome?: JournalOutcome;
}

interface JournalFile {
  version: 1;
  entries: JournalEntry[];
}

let entries: JournalEntry[] | undefined;

function journalPath(): string | undefined {
  const dir = process.env.REW_MCP_DATA_DIR;
  return dir ? join(dir, 'journal.json') : undefined;
}

/**
 * Whether entries outlive this process, and where.
 */
export function journalStatus(): { persisted: boolean; path?: string } {
  const path = journalPath();
  return path ? { persisted: true, path } : { persisted: false };
}

function load(): JournalEntry[] {
  if (entries) return entries;

  const path = journalPath();
  if (!path || !existsSync(path)) {
    entries = [];
    return entries;
  }

  // A file that cannot be read is left alone: starting empty would overwrite it
  let file: JournalFile;
  try {
    file = JSON.parse(readFileSync(path, 'utf8')) as JournalFile;
  } catch (error) {
    throw new Error(
      `Journal file ${path} could not be read (${error instanceof Error ? error.message : 'unknown error'}). Fix or move it; nothing was written.`,
      { cause: error }
    );
  }
  if (!Array.isArray(file.entries)) {
    throw new Error(`Journal file ${path} has no entries list. Fix or move it; nothing was written.`);
  }

  entries = file.entries;
  return entries;
}

/**
 * Make a new list of entries the journal. It is written first, and only held
 * in memory once that has worked: a failed write leaves the journal as it was,
 * in memory and on disk.
 */
function commit(next: JournalEntry[]): void {
  const path = journalPath();

  if (path) {
    mkdirSync(process.env.REW_MCP_DATA_DIR!, { recursive: true });
    const file: JournalFile = { version: 1, entries: next };

    // Written beside the journal and moved into place, so a crash cannot leave half a file
    const temporary = `${path}.tmp`;
    writeFileSync(temporary, JSON.stringify(file, null, 2));
    renameSync(temporary, path);
  }

  entries = next;
}

/** Peaks and nulls each form one family; a null stays the same issue whether or not it is called SBIR. */
function family(category: string): string {
  if (category === 'peak' || category === 'room_modes') return 'peak';
  if (category === 'null' || category === 'sbir' || category === 'sbir_candidate') return 'null';
  return category;
}

/**
 * Whether two issues are the same problem: same family and, where there is a
 * frequency, within a third of an octave (the band validation compares in, so
 * an issue that moved is still recognised).
 */
export function sameIssue(a: Pick<JournalIssue, 'category' | 'frequency_hz'>, b: Pick<JournalIssue, 'category' | 'frequency_hz'>): boolean {
  if (family(a.category) !== family(b.category)) return false;
  if (a.frequency_hz <= 0 || b.frequency_hz <= 0) return a.frequency_hz === b.frequency_hz;
  return Math.abs(Math.log2(a.frequency_hz / b.frequency_hz)) <= 1 / 3;
}

function sameScope(entry: JournalEntry, setup: string, channel: string | undefined): boolean {
  return entry.setup === setup && entry.channel === channel;
}

/**
 * The entry for a recommendation: the open one for the same issue on the same
 * measurement if there is one (asking twice is one recommendation), otherwise
 * a new one.
 */
export function openRecommendation(input: Omit<JournalEntry, 'id' | 'created_at' | 'outcome'>): JournalEntry {
  const all = load();

  const open = all.find(entry =>
    !entry.outcome &&
    sameScope(entry, input.setup, input.channel) &&
    sameMeasurement(entry.measurement, input.measurement) &&
    sameIssue(entry.issue, input.issue));

  if (open) {
    // Keep the wording current: a second call may carry new evidence (boundary distances, say)
    const updated: JournalEntry = { ...open, issue: input.issue, recommendation: input.recommendation };
    commit(all.map(entry => entry === open ? updated : entry));
    return updated;
  }

  const entry: JournalEntry = {
    ...input,
    id: `rec_${randomUUID().slice(0, 8)}`,
    created_at: new Date().toISOString()
  };
  commit([...all, entry]);
  return entry;
}

/**
 * Earlier recommendations for the same issue in the same setup that have an
 * outcome, oldest first.
 */
export function earlierAttempts(setup: string, channel: string | undefined, issue: JournalIssue): JournalEntry[] {
  return load().filter(entry =>
    entry.outcome !== undefined &&
    sameScope(entry, setup, channel) &&
    sameIssue(entry.issue, issue));
}

export function getEntry(id: string): JournalEntry | undefined {
  return load().find(entry => entry.id === id);
}

/**
 * Attach what happened to a recommendation.
 *
 * A recommendation holds one result. Recording the same attempt again (the
 * same before and after measurements) changes nothing, and a different attempt
 * does not replace the one on record: it needs a recommendation of its own.
 */
export function recordOutcome(
  id: string,
  outcome: Omit<JournalOutcome, 'recorded_at'>
): { entry: JournalEntry; recorded: 'new' | 'already' } | { entry: JournalEntry; recorded: 'conflict' } | undefined {
  const all = load();
  const entry = all.find(candidate => candidate.id === id);
  if (!entry) return undefined;

  if (entry.outcome) {
    const sameAttempt =
      sameMeasurement(entry.outcome.before, outcome.before) &&
      sameMeasurement(entry.outcome.after, outcome.after);
    return { entry, recorded: sameAttempt ? 'already' : 'conflict' };
  }

  const updated: JournalEntry = { ...entry, outcome: { ...outcome, recorded_at: new Date().toISOString() } };
  commit(all.map(candidate => candidate === entry ? updated : candidate));
  return { entry: updated, recorded: 'new' };
}

export function listEntries(setup: string): JournalEntry[] {
  return load().filter(entry => entry.setup === setup);
}

export function listSetups(): string[] {
  return [...new Set(load().map(entry => entry.setup))];
}

/**
 * Forget what is held in memory, so the next read comes from the file again
 * (or from nothing when there is none). For tests and for simulating a restart.
 */
export function reloadJournal(): void {
  entries = undefined;
}
