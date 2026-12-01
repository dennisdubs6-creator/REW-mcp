/**
 * Comparison findings, ticket 14: changelog, version and docs describe this fork
 * (.scratch/comparison-findings/issues/14-changelog-version-and-docs.md).
 *
 * The server declares the version in package.json (2.0.0), and the quick-stats
 * band figures, which hold a range (max − min SPL), are named for it.
 *
 * At the MCP tool seam.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildFrequencyResponse, peakAt, startRewServer, type RewTestServer } from '../../test-support/index.js';

const packageJson = JSON.parse(
  readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')
) as { version: string };

const RANGE_KEYS = ['range_20_200hz_db', 'range_200_2000hz_db', 'range_2000_20000hz_db'];
const OLD_KEYS = ['variance_20_200hz_db', 'variance_200_2000hz_db', 'variance_2000_20000hz_db'];

describe('cf ticket 14: version and range names', () => {
  let rew: RewTestServer;

  beforeAll(async () => {
    rew = await startRewServer();
  });

  afterAll(async () => {
    await rew.close();
  });

  it('declares version 2.0.0 in package.json and in initialize', () => {
    expect(packageJson.version).toBe('2.0.0');
    expect(rew.client.getServerVersion()?.version).toBe('2.0.0');
  });

  it('names the quick-stats band figures as ranges', async () => {
    const fixture = buildFrequencyResponse({ features: [peakAt(60, 10, 4)] });
    const result = await rew.callOk('rew_ingest_measurement', {
      file_contents: fixture.text,
      metadata: { speaker_id: 'L', condition: 'fixture' }
    });
    const stats = result.quick_stats as Record<string, number>;

    for (const key of RANGE_KEYS) expect(typeof stats[key]).toBe('number');
    for (const key of OLD_KEYS) expect(stats).not.toHaveProperty(key);
    // The 20-200 Hz band holds the 10 dB peak, so its range is at least the peak's height
    expect(stats.range_20_200hz_db).toBeGreaterThanOrEqual(9);
  });

  it('offers range keys, not variance keys, in the ingest outputSchema', async () => {
    const { tools } = await rew.client.listTools();
    const ingest = tools.find(t => t.name === 'rew_ingest_measurement');
    const schemaText = JSON.stringify(ingest?.outputSchema);
    for (const key of RANGE_KEYS) expect(schemaText).toContain(key);
    for (const key of OLD_KEYS) expect(schemaText).not.toContain(key);
  });
});
