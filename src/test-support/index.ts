/**
 * Test support: ground-truth measurement fixtures and the in-memory MCP harness.
 *
 * Test-only. Excluded from the build (`tsconfig.json`) so it is never shipped;
 * type-checked and linted through `src/test-support/tsconfig.json`.
 *
 * @example
 * import { buildFrequencyResponse, nullAt, startRewServer } from '../test-support/index.js';
 *
 * const rew = await startRewServer();
 * const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(84, 15, 8)] }));
 * const result = await rew.callOk('rew_analyze_room_modes', { measurement_id: id });
 */

export { buildFrequencyResponse, peakAt, nullAt, logFrequencyGrid } from './frequency-response.js';
export { buildImpulseResponse, formatJavaDouble, formatJavaFloat } from './impulse-response.js';
export { buildBeforeAfter, buildSpeakerSet, combineSpecs } from './measurement-sets.js';
export type { BeforeAfterPair, SpeakerSet, SpeakerSetOptions } from './measurement-sets.js';
export { startRewServer, ingestArguments } from './mcp-harness.js';
export type { RewTestServer, ToolCallOutcome, ToolJson } from './mcp-harness.js';
export { createSeededRandom } from './prng.js';
export type { SeededRandom } from './prng.js';
export type * from './types.js';
