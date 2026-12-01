/**
 * The server-side cap on the level of any signal a tool plays through REW.
 *
 * No tool input can set a sweep or generator level above the cap, and no tool
 * starts sound until it has read back the level REW will use and found it in
 * dBFS and at or below the cap. The cap is −12 dBFS unless the server's
 * environment sets {@link MAX_LEVEL_ENV}; it is read on every call, so a
 * change takes effect without a restart. A check that cannot read its input
 * refuses: an unreadable level, a level in another unit, or a cap variable
 * that is not a number all stop the tool before it plays.
 */

import type { ToolResponse } from '../types/index.js';

/** The environment variable that sets the cap, in dBFS. */
export const MAX_LEVEL_ENV = 'REW_MAX_LEVEL_DBFS';

/** The cap when {@link MAX_LEVEL_ENV} is not set. */
export const DEFAULT_MAX_LEVEL_DBFS = -12;

/** Why a tool refused to play or to set a level. */
export type LevelCapProblem =
  | 'level_above_cap'
  | 'level_unreadable'
  | 'level_not_dbfs'
  | 'cap_invalid';

/** Thrown when a level would exceed the cap or cannot be checked against it. */
export class LevelCapError extends Error {
  constructor(message: string, readonly problem: LevelCapProblem) {
    super(message);
    this.name = 'LevelCapError';
  }
}

const RAISE_HINT =
  `The cap is raised only by setting ${MAX_LEVEL_ENV} in the MCP server's environment ` +
  `(for example ${MAX_LEVEL_ENV}=-6) and is never above 0 dBFS.`;

/**
 * The cap in dBFS, read from the environment now. Throws a
 * {@link LevelCapError} when {@link MAX_LEVEL_ENV} is set to anything other
 * than a number at or below 0.
 */
export function levelCapDbfs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[MAX_LEVEL_ENV];
  if (raw === undefined) return DEFAULT_MAX_LEVEL_DBFS;
  const trimmed = raw.trim();
  const value = trimmed === '' ? Number.NaN : Number(trimmed);
  if (!Number.isFinite(value) || value > 0) {
    throw new LevelCapError(
      `${MAX_LEVEL_ENV} is "${raw}", which is not a level in dBFS at or below 0. ` +
      'Nothing was played. Set it to a number such as -12, or unset it for the default of ' +
      `${DEFAULT_MAX_LEVEL_DBFS} dBFS.`,
      'cap_invalid'
    );
  }
  return value;
}

/**
 * Refuse a requested level above the cap, before anything is sent to REW.
 * `what` names the level, e.g. "measurement sweep level".
 */
export function assertLevelWithinCap(levelDbfs: number, what: string): void {
  const cap = levelCapDbfs();
  if (levelDbfs > cap) {
    throw new LevelCapError(
      `Refused: a ${what} of ${levelDbfs} dBFS is above this server's cap of ${cap} dBFS. ` +
      `Nothing was changed or played. ${RAISE_HINT}`,
      'level_above_cap'
    );
  }
}

/** Where REW reads a level: the measurement level (sweeps) or the generator level. */
export type RewLevelSource = 'measurement' | 'generator';

/**
 * Read the level REW will play at and refuse unless it is a number, in dBFS,
 * at or below the cap. Returns the level. A read that throws, a missing value
 * or a unit other than dBFS refuses: REW's dBu, dBV and V levels depend on the
 * output calibration, so they cannot be compared with a dBFS cap.
 */
export async function verifyRewLevel(
  source: RewLevelSource,
  read: () => Promise<unknown>
): Promise<number> {
  const name = source === 'measurement' ? 'measurement level' : 'generator level';
  const where = source === 'measurement'
    ? 'the Measure dialog in REW, or pass a level to this tool'
    : 'the Generator in REW, or set it with rew_api_generator set_level';
  let reported: unknown;
  try {
    reported = await read();
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new LevelCapError(
      `Refused: could not read REW's ${name} to check it against the cap (${why}). Nothing was played.`,
      'level_unreadable'
    );
  }
  const record = (reported ?? {}) as { value?: unknown; level?: unknown; unit?: unknown };
  const value = typeof record.value === 'number' ? record.value : record.level;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new LevelCapError(
      `Refused: REW did not report its ${name} as a number, so it cannot be checked against the cap. ` +
      'Nothing was played.',
      'level_unreadable'
    );
  }
  if (record.unit !== 'dBFS') {
    throw new LevelCapError(
      `Refused: REW's ${name} is ${value} ${typeof record.unit === 'string' ? record.unit : '(no unit)'}, not dBFS, ` +
      `so it cannot be checked against the cap. Nothing was played. Set it in dBFS in ${where}.`,
      'level_not_dbfs'
    );
  }
  const cap = levelCapDbfs();
  if (value > cap) {
    throw new LevelCapError(
      `Refused: REW's ${name} is ${value} dBFS, above this server's cap of ${cap} dBFS. ` +
      `Nothing was played. Lower it in ${where}. ${RAISE_HINT}`,
      'level_above_cap'
    );
  }
  return value;
}

/** The error a tool returns for a {@link LevelCapError}. */
export function levelCapErrorResponse(error: LevelCapError): ToolResponse<never> {
  return {
    status: 'error',
    error_type: error.problem === 'cap_invalid' ? 'configuration_error' : 'level_cap',
    message: error.message,
    suggestion: error.problem === 'cap_invalid'
      ? `Fix ${MAX_LEVEL_ENV} in the server's environment and restart the client if it caches it`
      : `Use a level at or below the cap; ${MAX_LEVEL_ENV} raises it`
  };
}

/** What an audible action played: reported in its result. */
export interface Playback {
  /** The level REW reported, in dBFS, after it was checked against the cap. */
  level_dbfs: number;
  /** The cap in force when it played. */
  cap_dbfs: number;
  /** REW's output as REW reports it (driver, device, channel), or why it is unknown. */
  output: string;
  /** How long the sound lasts, or what stops it. */
  duration: string;
}

/** What to say of a sweep REW did not answer for in time (HTTP 408). */
export const SWEEP_MAY_BE_PLAYING = 'REW did not answer in time and may still be playing its sweep: check REW before measuring again.';

/** The client reads {@link describeOutput} uses; every one is optional. */
export interface OutputReaders {
  getAudioDriver?(): Promise<string>;
  getJavaOutputDevice?(): Promise<string | null>;
  getJavaOutputChannel?(): Promise<string>;
}

async function readOr<T>(read: (() => Promise<T>) | undefined): Promise<T | undefined> {
  if (!read) return undefined;
  try {
    return await read();
  } catch {
    return undefined;
  }
}

/**
 * REW's output as REW reports it, for the result. Best effort: what cannot be
 * read is left out, and nothing here gates playback.
 */
export async function describeOutput(client: OutputReaders): Promise<string> {
  const driver = await readOr(client.getAudioDriver?.bind(client));
  if (driver !== undefined && driver !== '' && driver !== 'Java') {
    return `${driver} driver (output not read; check it in REW's Preferences)`;
  }
  const device = await readOr(client.getJavaOutputDevice?.bind(client));
  const channel = await readOr(client.getJavaOutputChannel?.bind(client));
  const parts: string[] = [];
  if (typeof device === 'string' && device !== '') parts.push(`device "${device}"`);
  if (typeof channel === 'string' && channel !== '') parts.push(`channel ${channel}`);
  if (parts.length === 0) return 'unknown: REW did not report its output device or channel';
  return `${driver ? `${driver} driver, ` : ''}${parts.join(', ')}`;
}

/** REW's sweep length strings: k is 1024 samples, M is 1024 × 1024. */
export function sweepSamples(length: unknown): number | undefined {
  if (typeof length !== 'string') return undefined;
  const match = /^(\d+)\s*([kKmM])$/.exec(length.trim());
  if (!match) return undefined;
  const multiplier = match[2].toLowerCase() === 'k' ? 1024 : 1024 * 1024;
  return Number(match[1]) * multiplier;
}

/** The sweep readers {@link describeSweepDuration} uses; both optional. */
export interface SweepReaders {
  getSweepConfig?(): Promise<unknown>;
  getSampleRate?(): Promise<number>;
}

/**
 * How long one sweep plays, from REW's sweep length and sample rate, e.g.
 * "one sweep of 256k samples, about 5.9 s at 44100 Hz".
 */
export async function describeSweepDuration(client: SweepReaders): Promise<string> {
  const config = await readOr(client.getSweepConfig?.bind(client)) as { length?: unknown } | undefined;
  const rate = await readOr(client.getSampleRate?.bind(client));
  const samples = sweepSamples(config?.length);
  if (samples === undefined) return 'one sweep (REW did not report its length)';
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
    return `one sweep of ${String(config?.length)} samples (REW did not report its sample rate)`;
  }
  return `one sweep of ${String(config?.length)} samples, about ${(samples / rate).toFixed(1)} s at ${rate} Hz`;
}
