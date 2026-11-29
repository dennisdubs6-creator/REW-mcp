/**
 * The committed output schemas are the ones the result types generate.
 * `npm run schemas` rewrites the file instead of comparing.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  GENERATED_SCHEMAS_FILE,
  generateOutputSchemas,
  renderOutputSchemasModule
} from '../test-support/output-schema-generator.js';

const repoRoot = path.resolve(import.meta.dirname, '../..');

describe('output schemas', () => {
  it('match the result types they are generated from', () => {
    const expected = renderOutputSchemasModule(generateOutputSchemas(repoRoot));
    const file = path.join(repoRoot, GENERATED_SCHEMAS_FILE);
    if (process.env.UPDATE_OUTPUT_SCHEMAS === '1') {
      writeFileSync(file, expected);
    }
    expect(readFileSync(file, 'utf8'), `${GENERATED_SCHEMAS_FILE} is stale: run npm run schemas`).toBe(expected);
  }, 60_000);
});
