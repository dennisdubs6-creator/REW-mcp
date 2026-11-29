/**
 * Ticket cf-02: ids and host cannot redirect a request.
 *
 * - An id that reaches a REW URL path is a REW UUID or a positive integer
 *   index (groups: UUID only; SPL meters: a positive integer). Anything else
 *   is a validation error and no request is sent.
 * - `rew_api_connect` takes only loopback hosts unless REW_ALLOW_REMOTE_HOST=1.
 * - The WebSocket bridge refuses a handshake that carries an Origin header.
 *
 * HTTP is mocked with MSW, which records every request; nothing here opens a
 * connection to a real REW. The `../` cases are never sent anywhere.
 */

import { describe, it, expect, beforeAll, afterEach, afterAll } from 'vitest';
import { createServer } from 'node:net';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import WebSocket from 'ws';
import { startRewServer, type RewTestServer } from './test-support/index.js';
import { REWApiClient, rewPathId } from './api/rew-client.js';
import { REWApiError } from './api/rew-api-error.js';
import { startBridge, stopBridge } from './bridge/ws-bridge.js';

const BASE = 'http://127.0.0.1:4735';
const MEASUREMENT_UUID = '11111111-2222-4333-8444-555555555555';
const GROUP_UUID = '66666666-7777-4888-9999-000000000000';

/** Ids that must never reach a path. */
const BAD_IDS = [
  '../measurements',
  '..',
  '.',
  '',
  '%2e%2e',
  `${MEASUREMENT_UUID}/../..`,
  `${MEASUREMENT_UUID}?x=1`,
  `${MEASUREMENT_UUID}#x`,
  'measurements',
  '0',
  '-1',
  '01',
  '1.5',
  ' 1',
  '//evil.example.com',
  'http://evil.example.com/'
];

const server = setupServer();
/** Every request MSW saw, as `METHOD url`. */
const sent: string[] = [];
server.events.on('request:start', ({ request }) => {
  sent.push(`${request.method} ${request.url}`);
});

/** Exact-URL matcher; a RegExp because MSW's string patterns cannot hold `[::1]`. */
function at(base: string, path: string): RegExp {
  return new RegExp(`^${(base + path).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
}

function connectHandlers(base = BASE) {
  return [
    http.get(at(base, '/doc.json'), () =>
      HttpResponse.json({ info: { version: '0.9.9', title: 'REW REST API' }, paths: {} })
    ),
    http.get(at(base, '/measurements'), () => HttpResponse.json({})),
    http.get(at(base, '/version'), () => HttpResponse.json({ message: '5.40 Beta 153 API 0.9.9' })),
    http.get(at(base, '/application/blocking'), () => new HttpResponse(null, { status: 200 }))
  ];
}

/** Answers any mutating or id path with 200, so a request that slips through is visible. */
const catchAll = [
  http.all(`${BASE}/*`, () => HttpResponse.json({}))
];

let rew: RewTestServer | undefined;

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(async () => {
  server.resetHandlers();
  sent.length = 0;
  delete process.env.REW_ALLOW_REMOTE_HOST;
  await rew?.close();
  rew = undefined;
});
afterAll(() => server.close());

/** Start the MCP server, connect to the mocked REW and forget the connect requests. */
async function connected(): Promise<RewTestServer> {
  server.use(...connectHandlers(), ...catchAll);
  rew = await startRewServer();
  const out = await rew.callOk('rew_api_connect', {});
  expect(out.status).toBe('connected');
  sent.length = 0;
  return rew;
}

describe('ids in tool inputs', () => {
  it('group_id "../measurements" is a validation error and sends no request (it would be DELETE /measurements)', async () => {
    const r = await connected();
    const out = await r.call('rew_api_groups', { action: 'delete', group_id: '../measurements' });

    expect(out.isError).toBe(true);
    expect(out.json.error_type).toBe('validation_error');
    expect(String(out.json.message)).toMatch(/Group id must be a REW group UUID/);
    expect(sent).toEqual([]);
  });

  it.each(BAD_IDS)('rejects group_id %j for every group action without a request', async (bad) => {
    const r = await connected();
    for (const action of ['get', 'update', 'delete', 'list_measurements', 'add_measurement', 'remove_measurement']) {
      const out = await r.call('rew_api_groups', {
        action,
        group_id: bad,
        measurement_uuid: MEASUREMENT_UUID,
        data: { name: 'x' }
      });
      expect(out.json.error_type, `${action} ${bad}`).toBe('validation_error');
    }
    expect(sent).toEqual([]);
  });

  it('a group is addressed by UUID only, as REW documents', async () => {
    const r = await connected();
    const out = await r.call('rew_api_groups', { action: 'get', group_id: '3' });
    expect(out.json.error_type).toBe('validation_error');
    expect(sent).toEqual([]);
  });

  it.each(BAD_IDS)('rejects measurement_uuid %j in every measurement tool without a request', async (bad) => {
    const r = await connected();
    const calls: Array<[string, Record<string, unknown>]> = [
      ['rew_api_get_measurement', { measurement_uuid: bad }],
      ['rew_api_measurement_commands', { action: 'execute', measurement_uuid: bad, command: 'Smooth' }],
      ['rew_api_measurement_eq', { action: 'set_filters', measurement_uuid: bad, filters: [] }],
      ['rew_api_measurement_eq', { action: 'match_target', measurement_uuid: bad }],
      ['rew_api_groups', { action: 'remove_measurement', group_id: GROUP_UUID, measurement_uuid: bad }]
    ];
    for (const [tool, args] of calls) {
      const out = await r.call(tool, args);
      expect(out.isError, `${tool} ${JSON.stringify(args)}`).toBe(true);
      expect(out.json.error_type, `${tool} ${JSON.stringify(args)}`).toBe('validation_error');
      expect(String(out.json.message)).toMatch(/Measurement id must be a REW measurement UUID .* or a positive integer index/);
    }
    expect(sent).toEqual([]);
  });

  it('a valid UUID and a valid index reach the expected paths', async () => {
    const r = await connected();
    await r.call('rew_api_groups', { action: 'remove_measurement', group_id: GROUP_UUID, measurement_uuid: MEASUREMENT_UUID });
    await r.call('rew_api_measurement_commands', { action: 'list_commands', measurement_uuid: '3' });

    expect(sent).toContain(`DELETE ${BASE}/groups/${GROUP_UUID}/measurements/${MEASUREMENT_UUID}`);
    expect(sent).toContain(`GET ${BASE}/measurements/3/commands`);
    expect(sent.every(s => s.startsWith(`GET ${BASE}/`) || s.startsWith(`DELETE ${BASE}/`))).toBe(true);
  });

  it('upper-case UUIDs are accepted', async () => {
    const r = await connected();
    await r.call('rew_api_groups', { action: 'get', group_id: GROUP_UUID.toUpperCase() });
    expect(sent).toEqual([`GET ${BASE}/groups/${GROUP_UUID.toUpperCase()}`]);
  });
});

describe('the client validates every id it puts in a path, whoever calls it', () => {
  async function expectRejected(promise: Promise<unknown>): Promise<void> {
    await expect(promise).rejects.toBeInstanceOf(REWApiError);
    await expect(promise).rejects.toMatchObject({ code: 'INVALID_ID' });
  }

  it.each(BAD_IDS)('client methods reject %j before sending', async (bad) => {
    server.use(...catchAll);
    const client = new REWApiClient();
    await expectRejected(client.deleteGroup(bad));
    await expectRejected(client.getGroup(bad));
    await expectRejected(client.updateGroup(bad, {}));
    await expectRejected(client.addMeasurementToGroup(bad, MEASUREMENT_UUID));
    await expectRejected(client.removeMeasurementFromGroup(GROUP_UUID, bad));
    await expectRejected(client.getMeasurement(bad));
    await expectRejected(client.getFrequencyResponse(bad));
    await expectRejected(client.getImpulseResponse(bad));
    await expectRejected(client.getWaterfallData(bad));
    await expectRejected(client.getRT60(bad));
    await expectRejected(client.executeMeasurementCommand(bad, 'Smooth'));
    await expectRejected(client.setMeasurementFilters(bad, []));
    await expectRejected(client.setIRWindows(bad, {}));
    await expectRejected(client.matchTarget(bad));
    await expectRejected(client.getMeasurementGroups(bad));
    expect(sent).toEqual([]);
  });

  it.each([0, -1, 1.5, Number.NaN])('SPL meter id %s is rejected before sending', async (bad) => {
    server.use(...catchAll);
    const client = new REWApiClient();
    await expectRejected(client.getSPLMeterLevels(bad));
    await expectRejected(client.executeSPLMeterCommand(bad, 'Start'));
    await expectRejected(client.setSPLMeterConfig(bad, {}));
    expect(sent).toEqual([]);
  });

  it('rewPathId names the rule and returns the id encoded', () => {
    expect(rewPathId('measurement', MEASUREMENT_UUID)).toBe(encodeURIComponent(MEASUREMENT_UUID));
    expect(rewPathId('measurement', '12')).toBe('12');
    expect(rewPathId('spl-meter', 2)).toBe('2');
    expect(() => rewPathId('group', '../measurements')).toThrow(/Invalid group id "\.\.\/measurements".*No request was sent/);
  });
});

describe('rew_api_connect host', () => {
  it.each([
    ['127.0.0.1', 'http://127.0.0.1:4735'],
    ['localhost', 'http://localhost:4735'],
    ['::1', 'http://[::1]:4735']
  ])('accepts %s', async (host, base) => {
    server.use(...connectHandlers(base));
    rew = await startRewServer();
    const out = await rew.callOk('rew_api_connect', { host });
    expect(out.status).toBe('connected');
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every(s => s.includes(`${base}/`))).toBe(true);
  });

  it.each(['rew.example.test', '192.168.1.20', '0.0.0.0', '127.0.0.1@evil.example.com', '127.0.0.1/x', ''])(
    'rejects %j, naming REW_ALLOW_REMOTE_HOST=1, and sends nothing',
    async (host) => {
      rew = await startRewServer();
      const out = await rew.call('rew_api_connect', { host });
      expect(out.isError).toBe(true);
      expect(out.json.error_type).toBe('validation_error');
      expect(String(out.json.message)).toContain('REW_ALLOW_REMOTE_HOST=1');
      expect(sent).toEqual([]);
    }
  );

  it('accepts another host when REW_ALLOW_REMOTE_HOST=1 is set when the tool runs', async () => {
    server.use(...connectHandlers('http://rew.example.test:4735'));
    rew = await startRewServer();
    process.env.REW_ALLOW_REMOTE_HOST = '1';
    const out = await rew.callOk('rew_api_connect', { host: 'rew.example.test' });
    expect(out.status).toBe('connected');
    expect(sent.every(s => s.includes('http://rew.example.test:4735/'))).toBe(true);
  });

  it('with the override, a host that is not a hostname or IP is still refused', async () => {
    rew = await startRewServer();
    process.env.REW_ALLOW_REMOTE_HOST = '1';
    for (const host of ['127.0.0.1@evil.example.com', 'rew.example.test/path', 'a b']) {
      const out = await rew.call('rew_api_connect', { host });
      expect(out.json.error_type, host).toBe('validation_error');
    }
    expect(sent).toEqual([]);
  });

  it('the client itself refuses a remote host without the override', () => {
    expect(() => new REWApiClient({ host: 'rew.example.test' })).toThrow(/REW_ALLOW_REMOTE_HOST=1/);
  });
});

describe('WebSocket bridge Origin rule', () => {
  async function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
      const probe = createServer();
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', () => {
        const address = probe.address();
        const port = typeof address === 'object' && address ? address.port : 0;
        probe.close(() => resolve(port));
      });
    });
  }

  /** Resolve with 'open' or the HTTP status the handshake was refused with. */
  function handshake(url: string, headers?: Record<string, string>): Promise<'open' | number> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, headers ? { headers } : undefined);
      ws.on('open', () => {
        ws.close();
        resolve('open');
      });
      ws.on('unexpected-response', (_req, res) => {
        resolve(res.statusCode ?? 0);
        ws.terminate();
      });
      ws.on('error', (error) => {
        if (!/Unexpected server response/.test(error.message)) reject(error);
      });
    });
  }

  // MSW would intercept the WebSocket handshake; the bridge test uses a real local socket.
  beforeAll(() => server.close());
  afterAll(() => server.listen({ onUnhandledRequest: 'error' }));
  afterEach(async () => {
    await stopBridge();
  });

  it('refuses a browser Origin and still accepts the TUI client, which sends none', async ({ skip }) => {
    const port = await freePort();
    try {
      await startBridge({ port, heartbeatIntervalMs: 60_000 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') skip();
      throw error;
    }
    const url = `ws://127.0.0.1:${port}`;

    expect(await handshake(url, { Origin: 'https://evil.example.com' })).toBe(403);
    expect(await handshake(url, { Origin: 'http://localhost:3000' })).toBe(403);
    expect(await handshake(url, { Origin: 'null' })).toBe(403);
    // The TUI (src/tui/hooks/use-websocket.ts) opens `new WebSocket(url)` with no options.
    expect(await handshake(url)).toBe('open');
  });
});
