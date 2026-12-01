/**
 * Ticket cf-18: structured tool results and honest capabilities.
 *
 * - Each analysis tool declares an `outputSchema` (generated from its result
 *   type) and returns `structuredContent` that validates against it, beside
 *   the same result as JSON text.
 * - The test harness lists the tools first, so the SDK client validates every
 *   structured result in the suite; a result that does not match fails the call.
 * - An unknown tool is a JSON-RPC error; a failed connect or sweep is
 *   `isError: true`. The server declares only what it implements, and each
 *   tool's description names every action its schema accepts.
 *
 * HTTP is mocked with MSW; nothing here opens a connection to a real REW.
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  ErrorCode,
  LATEST_PROTOCOL_VERSION,
  ListToolsRequestSchema,
  McpError,
  type CallToolResult,
  type Tool
} from '@modelcontextprotocol/sdk/types.js';
import { createServer } from '../../server.js';
import {
  buildBeforeAfter,
  buildFrequencyResponse,
  buildImpulseResponse,
  nullAt,
  peakAt,
  roomDimensionsArgument,
  ROOM_LAYOUT_5x4x2_5,
  startRewServer,
  type RewTestServer
} from '../../test-support/index.js';
import { OUTPUT_TYPE_SOURCES } from '../../test-support/output-schema-generator.js';

const BASE = 'http://127.0.0.1:4735';
const ANALYSIS_TOOLS = OUTPUT_TYPE_SOURCES.map(s => s.tool);

const mswServer = setupServer();
beforeAll(() => mswServer.listen({ onUnhandledRequest: 'error' }));
afterAll(() => mswServer.close());

let rew: RewTestServer;
beforeEach(async () => { rew = await startRewServer(); });
afterEach(async () => {
  mswServer.resetHandlers();
  await rew.close();
});

async function listTools(): Promise<Map<string, Tool>> {
  const { tools } = await rew.client.listTools();
  return new Map(tools.map(t => [t.name, t]));
}

/** Call a tool and return the raw MCP result. */
async function raw(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  return (await rew.client.callTool({ name, arguments: args })) as CallToolResult;
}

/** One real call per analysis tool, from fixtures. */
async function oneResultPerTool(): Promise<Record<string, CallToolResult>> {
  const pair = buildBeforeAfter({}, { features: [nullAt(80, 15, 5), peakAt(45, 9, 4)] }, { features: [nullAt(80, 6, 5), peakAt(45, 9, 4)] });
  const ids = await rew.ingestAll({ before: pair.before, after: pair.after });
  const right = await rew.ingest(buildFrequencyResponse({ features: [peakAt(45, 6, 4)], speakerId: 'R' }));
  const ir = await rew.ingest(buildImpulseResponse({ t60Seconds: 0.4, reflections: [{ delayMs: 3, levelDb: -6 }] }));
  const room_dimensions = roomDimensionsArgument(ROOM_LAYOUT_5x4x2_5);

  const results: Record<string, CallToolResult> = {};
  results.rew_ingest_measurement = await raw('rew_ingest_measurement', {
    file_contents: pair.before.text,
    metadata: pair.before.metadata
  });
  results.rew_compare_measurements = await raw('rew_compare_measurements', {
    measurement_ids: [ids.before, ids.after],
    comparison_type: 'before_after',
    chart: true
  });
  results.rew_analyze_room_modes = await raw('rew_analyze_room_modes', { measurement_id: ids.before, room_dimensions });
  results.rew_analyze_decay = await raw('rew_analyze_decay', { measurement_id: ir });
  results.rew_analyze_impulse = await raw('rew_analyze_impulse', { measurement_id: ir });
  results.rew_interpret_with_glm_context = await raw('rew_interpret_with_glm_context', {
    pre_measurement_id: ids.before,
    measurement_id: ids.after
  });
  results.rew_average_measurements = await raw('rew_average_measurements', { measurement_ids: [ids.before, ids.after] });
  results.rew_analyze_room = await raw('rew_analyze_room', {
    measurement_id: ids.before,
    left_measurement_id: ids.before,
    right_measurement_id: right,
    room_dimensions,
    chart: true
  });
  results.rew_compare_to_target = await raw('rew_compare_to_target', { measurement_id: ids.before, target_type: 'flat' });
  results.rew_optimize_room = await raw('rew_optimize_room', {
    action: 'validate_adjustment',
    pre_measurement_id: ids.before,
    measurement_id: ids.after,
    target_frequency_hz: 80,
    target_category: 'sbir'
  });
  results.rew_checkup = await raw('rew_checkup', { left_measurement_id: ids.before, right_measurement_id: right, room_dimensions });
  return results;
}

function textOf(result: CallToolResult): string {
  const block = result.content[0];
  if (block?.type !== 'text') throw new Error('the first content block is not text');
  return block.text;
}

describe('analysis tools return structured content with a declared schema', () => {
  it('each analysis tool declares an object outputSchema; the live REW tools declare none', async () => {
    const tools = await listTools();
    expect(ANALYSIS_TOOLS).toHaveLength(11);
    for (const name of ANALYSIS_TOOLS) {
      expect(tools.get(name)?.outputSchema?.type, name).toBe('object');
    }
    const live = [...tools.keys()].filter(n => n.startsWith('rew_api_'));
    expect(live.length).toBeGreaterThan(15);
    for (const name of live) expect(tools.get(name)?.outputSchema, name).toBeUndefined();
  });

  it('one real result per tool validates against its schema, under draft-07 and 2020-12', async () => {
    const tools = await listTools();
    const results = await oneResultPerTool();
    expect(Object.keys(results).sort()).toEqual([...ANALYSIS_TOOLS].sort());
    for (const [name, result] of Object.entries(results)) {
      expect(result.isError, `${name}: ${textOf(result)}`).toBe(false);
      const schema = tools.get(name)!.outputSchema!;
      for (const ajv of [new Ajv({ strict: false, allErrors: true }), new Ajv2020({ strict: false, allErrors: true })]) {
        const validate = ajv.compile(schema);
        expect(validate(result.structuredContent), `${name}: ${ajv.errorsText(validate.errors)}`).toBe(true);
      }
    }
  });

  it('the JSON text is the structured content serialised, so text-only clients see the same result', async () => {
    const results = await oneResultPerTool();
    for (const [name, result] of Object.entries(results)) {
      expect(result.structuredContent, name).toBeDefined();
      expect(textOf(result), name).toBe(JSON.stringify(result.structuredContent));
    }
    // A chart is still linked after the text
    expect(results.rew_analyze_room.content[1]).toMatchObject({ type: 'resource_link', uri: expect.stringMatching(/^chart:\/\//) });
  });

  it('a schema rejects a result of the wrong shape', async () => {
    const tools = await listTools();
    const { rew_analyze_room: result } = await oneResultPerTool();
    const validate = new Ajv({ strict: false }).compile(tools.get('rew_analyze_room')!.outputSchema!);
    const content = result.structuredContent as Record<string, unknown>;
    expect(validate({ ...content, overall_severity: 'catastrophic' })).toBe(false);
    expect(validate({ ...content, detected_issues: 'none' })).toBe(false);
    const { overall_summary: _dropped, ...withoutSummary } = content;
    expect(validate(withoutSummary)).toBe(false);
  });

  it("a client that has listed the tools fails a call whose structured content does not match the schema, as the suite's harness does", async () => {
    const server = createServer();
    // The same tools, but ingest claims a field its results never carry
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [{
        name: 'rew_ingest_measurement',
        inputSchema: { type: 'object' as const },
        outputSchema: { type: 'object' as const, properties: { never_present: { type: 'string' } }, required: ['never_present'] }
      }]
    }));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: 'strict-client', version: '1.0.0' }, {});
    await client.connect(clientTransport);
    await client.listTools();
    const fixture = buildFrequencyResponse({ features: [] });
    await expect(client.callTool({
      name: 'rew_ingest_measurement',
      arguments: { file_contents: fixture.text, metadata: fixture.metadata }
    })).rejects.toThrow(/does not match the tool's output schema/);
    await client.close();
    await server.close();
  });
});

describe('errors use the right channel', () => {
  it('an unknown tool is a JSON-RPC error, not a tool result', async () => {
    const call = rew.client.callTool({ name: 'rew_no_such_tool', arguments: {} });
    await expect(call).rejects.toBeInstanceOf(McpError);
    await expect(call).rejects.toMatchObject({ code: ErrorCode.InvalidParams, message: expect.stringContaining('Unknown tool: rew_no_such_tool') });
  });

  it('an analysis tool error is isError: true with one text block and no structured content', async () => {
    const result = await raw('rew_analyze_room_modes', { measurement_id: 'no-such-measurement' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(result.content).toHaveLength(1);
    expect(JSON.parse(textOf(result))).toMatchObject({ status: 'error', error_type: expect.any(String), message: expect.any(String) });
  });

  it('a failed connect is isError: true, with the diagnostics', async () => {
    mswServer.use(http.get(`${BASE}/doc.json`, () => HttpResponse.error()), http.get(`${BASE}/*`, () => HttpResponse.error()));
    const out = await rew.call('rew_api_connect', {});
    expect(out.isError).toBe(true);
    expect(out.json).toMatchObject({
      status: 'error',
      error_type: 'connection_error',
      details: { diagnostics: { server_responding: false, tested_url: BASE } }
    });
  });

  it('a failed sweep is isError: true, with what REW said', async () => {
    mswServer.use(
      http.get(`${BASE}/doc.json`, () => HttpResponse.json({ swagger: '2.0', info: { version: '0.9.9' }, paths: {} })),
      http.get(`${BASE}/measurements`, () => HttpResponse.json({})),
      http.get(`${BASE}/version`, () => HttpResponse.json({ message: '5.40 Beta 153 API 0.9.9' })),
      http.get(`${BASE}/application/blocking`, () => HttpResponse.json(false)),
      http.get(`${BASE}/measure/level`, () => HttpResponse.json({ value: -12.0, unit: 'dBFS' })),
      http.get(`${BASE}/audio/driver`, () => HttpResponse.json({ driver: 'Java' })),
      http.get(`${BASE}/audio/java/output-device`, () => HttpResponse.json({ device: 'Test Interface' })),
      http.get(`${BASE}/audio/java/output-channel`, () => HttpResponse.json({ channel: 'L' })),
      http.get(`${BASE}/measure/sweep/configuration`, () => HttpResponse.json({ startFrequency: 0, endFrequency: 20000, length: '256k' })),
      http.get(`${BASE}/measure/sweep/repetitions`, () => HttpResponse.json(1)),
      http.get(`${BASE}/measure/start-delay`, () => HttpResponse.json(0)),
      http.get(`${BASE}/audio/samplerate`, () => HttpResponse.json({ value: 48000.0, unit: 'Hz' })),
      http.post(`${BASE}/measure/command`, () => HttpResponse.json({ message: 'Input device not available' }, { status: 500 }))
    );
    expect((await rew.call('rew_api_connect', {})).isError).toBe(false);
    const out = await rew.call('rew_api_measure', { action: 'sweep' });
    expect(out.isError).toBe(true);
    expect(out.json).toMatchObject({ status: 'error', error_type: 'action_failed', details: { action: 'sweep', success: false } });
    expect(out.json.message).toContain('Input device not available');
  });
});

describe('the server declares only what it implements', () => {
  it('tools, prompts and resources, with no listChanged, subscribe or logging', () => {
    expect(rew.client.getServerCapabilities()).toEqual({ tools: {}, prompts: {}, resources: {} });
  });

  it('src/index.ts runs the same server the tests do', () => {
    const index = readFileSync(fileURLToPath(new URL('../../index.ts', import.meta.url)), 'utf8');
    expect(index).toContain('createServer()');
    expect(index).not.toMatch(/new Server\(|capabilities:/);
  });
});

describe('tool descriptions', () => {
  it('name every action their input schema accepts', async () => {
    const tools = await listTools();
    let withActions = 0;
    for (const tool of tools.values()) {
      const action = (tool.inputSchema.properties as Record<string, { enum?: string[] }> | undefined)?.action;
      if (!action) continue;
      expect(action.enum, `${tool.name} action is an enum`).toBeDefined();
      withActions++;
      const missing = action.enum!.filter(a => !new RegExp(`\\b${a}\\b`).test(tool.description ?? ''));
      expect(missing, tool.name).toEqual([]);
    }
    expect(withActions).toBeGreaterThan(10);
  });
});

describe('docs', () => {
  it('cite the MCP revision the installed SDK implements', () => {
    const architecture = readFileSync(fileURLToPath(new URL('../../../docs/architecture.md', import.meta.url)), 'utf8');
    expect(architecture).toContain(`MCP ${LATEST_PROTOCOL_VERSION}`);
    const sdk = JSON.parse(readFileSync(fileURLToPath(new URL('../../../node_modules/@modelcontextprotocol/sdk/package.json', import.meta.url)), 'utf8')) as { version: string };
    expect(architecture).toContain(`@modelcontextprotocol/sdk\` ${sdk.version}`);
  });
});
