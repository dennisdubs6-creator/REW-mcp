/**
 * Tiny JSON-file persistence for the in-memory stores.
 * Writes are atomic (temp file + rename) so a crash never leaves a half-written file.
 * Logs go to stderr only: stdout is the MCP stdio transport.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Loads a JSON array. Missing file → []. Unreadable file is moved aside (never overwritten) → []. */
export function loadJsonArray<T>(file: string): T[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  try {
    const data: unknown = JSON.parse(text);
    if (!Array.isArray(data)) throw new Error("expected a JSON array");
    return data as T[];
  } catch (err) {
    const aside = `${file}.corrupt-${Date.now()}`;
    renameSync(file, aside);
    console.error(`dubs-rew-mcp: could not parse ${file} (${(err as Error).message}); moved it to ${aside} and started empty.`);
    return [];
  }
}

/** Writes JSON atomically. Failures are logged, not thrown: the in-memory store stays valid. */
export function writeJsonAtomic(file: string, data: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, JSON.stringify(data));
    renameSync(tmp, file);
  } catch (err) {
    console.error(`dubs-rew-mcp: could not save ${file}: ${(err as Error).message}`);
  }
}

/** Highest N among IDs shaped like `${prefix}N`, so auto IDs continue after a restart. */
export function maxCounter(ids: Iterable<string>, prefix: string): number {
  let max = 0;
  for (const id of ids) {
    if (!id.startsWith(prefix)) continue;
    const n = Number(id.slice(prefix.length));
    if (Number.isInteger(n) && n > max) max = n;
  }
  return max;
}
