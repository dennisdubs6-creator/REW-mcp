/**
 * The committed output schemas are the ones the result types generate.
 * `npm run schemas` rewrites the files instead of comparing.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GENERATED_SCHEMAS_DIR, renderOutputSchemaFiles } from '../test-support/output-schema-generator.js';

const repoRoot = path.resolve(import.meta.dirname, '../..');

/** Every file under the generated directory, repo-relative with forward slashes. */
function filesInGeneratedDir(): string[] {
  const dir = path.join(repoRoot, GENERATED_SCHEMAS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(repoRoot, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
}

describe('output schemas', () => {
  it('match the result types they are generated from', () => {
    const expected = renderOutputSchemaFiles(repoRoot);
    const leftovers = (): string[] => filesInGeneratedDir().filter((file) => !expected.has(file));
    if (process.env.UPDATE_OUTPUT_SCHEMAS === '1') {
      for (const file of leftovers().filter((f) => f.endsWith('.generated.ts'))) rmSync(path.join(repoRoot, file));
      for (const [file, text] of expected) {
        mkdirSync(path.dirname(path.join(repoRoot, file)), { recursive: true });
        writeFileSync(path.join(repoRoot, file), text);
      }
    }
    for (const [file, text] of expected) {
      const full = path.join(repoRoot, file);
      expect(existsSync(full), `${file} is missing: run npm run schemas`).toBe(true);
      expect(readFileSync(full, 'utf8'), `${file} is stale: run npm run schemas`).toBe(text);
    }
    expect(leftovers(), 'files nothing generates: run npm run schemas').toEqual([]);
  }, 60_000);
});
