/**
 * In-memory MCP harness for tests at the tool seam.
 *
 * Starts the real server (tools, resources and prompts, with the capabilities
 * `src/index.ts` declares) behind an `InMemoryTransport`, connects a client,
 * and offers short helpers to ingest fixtures and call tools with parsed JSON.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { registerTools } from '../tools/index.js';
import { registerResources } from '../resources/index.js';
import { registerPrompts } from '../prompts/index.js';
import { measurementStore } from '../store/measurement.js';
import { clearAllSessions } from '../session/index.js';
import type { IngestMetadata, MeasurementFixture } from './types.js';

/**
 * Parsed JSON from a tool result. Deliberately loose so assertions on tool
 * output read naturally (`result.detected_peaks[0].frequency_hz`).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ToolJson = any;

/** A tool call result: the MCP `isError` flag and the parsed JSON text content. */
export interface ToolCallOutcome {
  isError: boolean;
  json: ToolJson;
}

/** A running server plus client. */
export interface RewTestServer {
  /** The connected MCP client, for anything the helpers below don't cover. */
  client: Client;
  /** Call a tool and return `isError` plus parsed JSON, whatever the outcome. */
  call(name: string, args?: Record<string, unknown>): Promise<ToolCallOutcome>;
  /** Call a tool and return its parsed JSON; throws if the tool reports an error. */
  callOk(name: string, args?: Record<string, unknown>): Promise<ToolJson>;
  /** Ingest a fixture (or raw export text) and return its `measurement_id`; throws on error. */
  ingest(measurement: MeasurementFixture | string, metadata?: Partial<IngestMetadata>): Promise<string>;
  /** Ingest every fixture in a record (e.g. a before/after pair or speaker set); returns ids by key. */
  ingestAll<K extends string>(
    fixtures: Partial<Record<K, MeasurementFixture>>
  ): Promise<Record<K, string>>;
  /** Close client and server. */
  close(): Promise<void>;
}

/**
 * Arguments for `rew_ingest_measurement`. Metadata comes from the fixture's
 * labels (raw text defaults to speaker `L`, condition `fixture`), with
 * `metadata` overriding individual fields.
 */
export function ingestArguments(
  measurement: MeasurementFixture | string,
  metadata: Partial<IngestMetadata> = {}
): { file_contents: string; metadata: IngestMetadata } {
  const base: IngestMetadata =
    typeof measurement === 'string'
      ? { speaker_id: 'L', condition: 'fixture' }
      : measurement.metadata;
  return {
    file_contents: typeof measurement === 'string' ? measurement : measurement.text,
    metadata: { ...base, ...metadata }
  };
}

function parseOutcome(name: string, response: Awaited<ReturnType<Client['callTool']>>): ToolCallOutcome {
  const content = response.content as Array<{ type: string; text?: string }> | undefined;
  const text = content?.[0]?.type === 'text' ? content[0].text : undefined;
  if (text === undefined) {
    throw new Error(`Tool ${name} returned no text content`);
  }
  return { isError: response.isError === true, json: JSON.parse(text) };
}

/**
 * Start a fresh server and in-memory client. Clears the module-level
 * measurement store and sessions first, so each test starts empty (servers
 * started in the same test file share that store).
 *
 * @example
 * const rew = await startRewServer();
 * const id = await rew.ingest(buildFrequencyResponse({ features: [peakAt(50, 10, 2)] }));
 * const modes = await rew.callOk('rew_analyze_room_modes', { measurement_id: id });
 * await rew.close();
 */
export async function startRewServer(): Promise<RewTestServer> {
  measurementStore.clear();
  clearAllSessions();

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new Server(
    { name: 'rew-mcp', version: '1.0.0' },
    {
      capabilities: {
        tools: { listChanged: true },
        prompts: { listChanged: true },
        resources: { subscribe: true, listChanged: true },
        logging: {}
      }
    }
  );
  registerTools(server);
  registerResources(server);
  registerPrompts(server);
  await server.connect(serverTransport);

  const client = new Client({ name: 'rew-mcp-test-client', version: '1.0.0' }, {});
  await client.connect(clientTransport);

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolCallOutcome> =>
    parseOutcome(name, await client.callTool({ name, arguments: args }));

  const callOk = async (name: string, args: Record<string, unknown> = {}): Promise<ToolJson> => {
    const outcome = await call(name, args);
    if (outcome.isError) {
      throw new Error(`Tool ${name} returned an error: ${JSON.stringify(outcome.json)}`);
    }
    return outcome.json;
  };

  const ingest = async (
    measurement: MeasurementFixture | string,
    metadata?: Partial<IngestMetadata>
  ): Promise<string> => {
    const result = await callOk('rew_ingest_measurement', ingestArguments(measurement, metadata));
    return result.measurement_id as string;
  };

  const ingestAll = async <K extends string>(
    fixtures: Partial<Record<K, MeasurementFixture>>
  ): Promise<Record<K, string>> => {
    const ids: Partial<Record<K, string>> = {};
    for (const key of Object.keys(fixtures) as K[]) {
      const fixture = fixtures[key];
      if (fixture) ids[key] = await ingest(fixture);
    }
    return ids as Record<K, string>;
  };

  const close = async (): Promise<void> => {
    await client.close();
    await server.close();
  };

  return { client, call, callOk, ingest, ingestAll, close };
}
