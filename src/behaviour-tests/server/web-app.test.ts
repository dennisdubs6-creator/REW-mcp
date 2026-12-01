/**
 * Ticket wa-01: the web app. A page on this computer that shows what the
 * server holds and runs a short list of tools, and that no other site can
 * drive from the user's browser.
 *
 * The requests here are real HTTP to the real server, with the real tools
 * behind it. REW is mocked with MSW, which fails on any request it does not
 * list, so the page's REW path is also shown to send REW nothing but GETs.
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { http as mock, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { encodeREWFloatArray } from '../../api/base64-decoder.js';
import { runCommand } from '../../cli/index.js';
import { web } from '../../cli/web.js';
import { NOTEBOOK_DIR_ENV } from '../../notebook/notebook.js';
import { measurementStore } from '../../store/measurement.js';
import {
  buildFrequencyResponse,
  buildImpulseResponse,
  nullAt,
  peakAt,
  startRewServer,
  type RewTestServer,
  type ToolJson
} from '../../test-support/index.js';
import { WEB_TOOLS } from '../../web/api.js';
import { MAX_BODY_BYTES, TOKEN_HEADER, WEB_PORT_ENV, startWebServer, webPortFromEnv, type WebServer } from '../../web/server.js';

const REW = 'http://127.0.0.1:4735';
const LEFT = '22222222-2222-4222-8222-222222222222';
const RIGHT = '33333333-3333-4333-8333-333333333333';

const impulse = buildImpulseResponse({ t60Seconds: 0.5, noiseFloorDb: -75, reflections: [{ delayMs: 3, levelDb: -5 }], seed: 4 }).samples;
const response = (seed: number) => buildFrequencyResponse({ features: [peakAt(46, 9, 4), nullAt(88, 12, 6)], noise: { stdDb: 1, seed } });
const inRew = [
  { uuid: LEFT, title: 'Left', fr: response(1) },
  { uuid: RIGHT, title: 'Right', fr: response(2) }
];
const rewMethods: string[] = [];

const mockRew = setupServer(
  mock.get(`${REW}/doc.json`, () => HttpResponse.json({ swagger: '2.0', info: { version: '0.9.9' }, paths: {} })),
  mock.get(`${REW}/version`, () => HttpResponse.json({ message: '5.40 Beta 153 API 0.9.9' })),
  mock.get(`${REW}/application/blocking`, () => HttpResponse.json(false)),
  mock.get(`${REW}/measurements`, () =>
    HttpResponse.json(Object.fromEntries(inRew.map((m, i) => [String(i + 1), { uuid: m.uuid, title: m.title }])))),
  mock.get(`${REW}/measurements/:id`, ({ params }) => {
    const m = inRew.find(x => x.uuid === params.id);
    return m ? HttpResponse.json({ uuid: m.uuid, title: m.title, sampleRate: 48000 }) : new HttpResponse(null, { status: 404 });
  }),
  mock.get(`${REW}/measurements/:id/frequency-response`, ({ params }) => {
    const { fr } = inRew.find(x => x.uuid === params.id)!;
    return HttpResponse.json({ startFreq: 20, ppo: 48, magnitude: encodeREWFloatArray(fr.spl_db), phase: encodeREWFloatArray(fr.phase_degrees) });
  }),
  mock.get(`${REW}/measurements/:id/impulse-response`, () =>
    HttpResponse.json({ data: encodeREWFloatArray(impulse), sampleRate: 48000, startTime: -1 }))
);

let clientDir: string;
let app: WebServer;
let mcp: RewTestServer;

beforeAll(() => {
  // Requests to the web app itself go through; anything else unlisted is an error
  mockRew.listen({
    onUnhandledRequest: (request, print) => {
      if (new URL(request.url).port !== '4735') return;
      print.error();
    }
  });
  mockRew.events.on('request:start', ({ request }) => {
    if (new URL(request.url).port === '4735') rewMethods.push(request.method);
  });
  clientDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rew-web-client-'));
  fs.writeFileSync(path.join(clientDir, 'main.js'), 'export const page = true;\n');
  fs.writeFileSync(path.join(clientDir, 'secret.txt'), 'not a script');
});
afterAll(() => {
  mockRew.close();
  fs.rmSync(clientDir, { recursive: true, force: true });
});
beforeEach(async () => {
  rewMethods.length = 0;
  // Clears the store and the sessions the tools share
  mcp = await startRewServer();
  app = await startWebServer({ port: 0, clientDir });
});
afterEach(async () => {
  mockRew.resetHandlers();
  await app.close();
  await mcp.close();
});

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  json: ToolJson;
}

/** One request as a browser on this computer would send it; `headers` replace the defaults. */
function ask(pathname: string, options: { method?: string; headers?: Record<string, string>; body?: string | Buffer; server?: WebServer } = {}): Promise<Answer> {
  const server = options.server ?? app;
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: '127.0.0.1', port: server.port, path: pathname, method: options.method ?? 'GET', headers: { host: `127.0.0.1:${server.port}`, ...options.headers } },
      response => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: ToolJson;
          try {
            json = JSON.parse(text);
          } catch {
            json = undefined;
          }
          resolve({ status: response.statusCode ?? 0, headers: response.headers, text, json });
        });
      }
    );
    request.on('error', reject);
    request.end(options.body);
  });
}

/** A request from the page itself: it carries the page's token. */
function api(pathname: string, server: WebServer = app): Promise<Answer> {
  return ask(pathname, { headers: { [TOKEN_HEADER]: server.token }, server });
}

/** A tool call from the page; the outcome the page gets. */
async function tool(name: string, args: Record<string, unknown> = {}, server: WebServer = app): Promise<ToolJson> {
  const answer = await ask(`/api/tools/${name}`, {
    method: 'POST',
    headers: { [TOKEN_HEADER]: server.token, 'content-type': 'application/json' },
    body: JSON.stringify(args),
    server
  });
  expect(answer.status).toBe(200);
  return answer.json;
}

describe('the page', () => {
  it('is served with its token, its scripts and a policy that loads nothing from elsewhere', async () => {
    const page = await ask('/');
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toMatch(/^text\/html/);
    expect(page.text).toContain(`<meta name="rew-web-token" content="${app.token}">`);
    expect(page.text).toContain('<script type="module" src="/assets/main.js">');
    // Nothing inline and nothing from another origin: no URL but its own paths and one data: icon
    expect(page.text).not.toMatch(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/);
    const policy = page.headers['content-security-policy'];
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'self'");
    expect(policy).toContain("connect-src 'self'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain('unsafe');
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.headers['x-content-type-options']).toBe('nosniff');

    const styles = await ask('/assets/styles.css');
    expect(styles.status).toBe(200);
    expect(styles.headers['content-type']).toMatch(/^text\/css/);

    const script = await ask('/assets/main.js');
    expect(script.status).toBe(200);
    expect(script.headers['content-type']).toMatch(/^text\/javascript/);
    expect(script.text).toContain('export const page');
  });

  it('serves only its own scripts', async () => {
    expect((await ask('/assets/secret.txt')).status).toBe(404);
    expect((await ask('/assets/..%2Fserver.js')).status).toBe(404);
    expect((await ask('/assets/../../package.json')).status).toBe(404);
    expect((await ask('/assets/missing.js')).status).toBe(404);
    expect((await ask('/elsewhere')).status).toBe(404);
    expect((await ask('/%E0%A4%A')).status).toBe(400);
  });

  it('gets a new token from each server, so a page left open after a restart is told to reload', async () => {
    const restarted = await startWebServer({ port: 0, clientDir });
    try {
      expect(restarted.token).not.toBe(app.token);
      const stale = await ask('/api/state', { headers: { [TOKEN_HEADER]: app.token }, server: restarted });
      expect(stale.status).toBe(403);
      expect(stale.json).toMatchObject({ status: 'error', error_type: 'stale_page', suggestion: expect.stringMatching(/Reload/) });
    } finally {
      await restarted.close();
    }
  });
});

describe('no other site can drive it from the browser', () => {
  it('answers only under its own name, which stops DNS rebinding', async () => {
    for (const host of ['evil.example', `evil.example:${app.port}`, `127.0.0.1:${app.port + 1}`, '127.0.0.1']) {
      const answer = await ask('/', { headers: { host } });
      expect(answer.status, host).toBe(403);
      expect(answer.text).not.toContain(app.token);
    }
    expect((await ask('/', { headers: { host: `localhost:${app.port}` } })).status).toBe(200);
  });

  it('refuses the API without the page token', async () => {
    expect((await ask('/api/state')).status).toBe(403);
    expect((await ask('/api/state', { headers: { [TOKEN_HEADER]: 'x'.repeat(app.token.length) } })).status).toBe(403);
    const refused = await ask('/api/tools/rew_demo_room', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(refused.status).toBe(403);
    expect(measurementStore.count).toBe(0);
  });

  it('refuses a request another site made, even with the token', async () => {
    const headers = { [TOKEN_HEADER]: app.token, 'content-type': 'application/json' };
    const foreign = await ask('/api/tools/rew_demo_room', { method: 'POST', headers: { ...headers, origin: 'https://evil.example' }, body: '{}' });
    expect(foreign.status).toBe(403);
    expect(foreign.json).toMatchObject({ status: 'error', error_type: 'cross_origin' });
    const crossSite = await ask('/api/state', { headers: { ...headers, 'sec-fetch-site': 'cross-site' } });
    expect(crossSite.status).toBe(403);
    expect(measurementStore.count).toBe(0);

    // The page's own requests carry its origin and are let through
    const own = await ask('/api/state', { headers: { ...headers, origin: `http://127.0.0.1:${app.port}`, 'sec-fetch-site': 'same-origin' } });
    expect(own.status).toBe(200);
  });

  it('takes a tool call only as JSON, which a cross-site form cannot send', async () => {
    const token = { [TOKEN_HEADER]: app.token };
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'application/json-patch+json', '']) {
      const form = await ask('/api/tools/rew_demo_room', { method: 'POST', headers: { ...token, 'content-type': type }, body: '{}' });
      expect(form.status, type).toBe(415);
    }
    const withCharset = await ask('/api/tools/rew_demo_room', { method: 'POST', headers: { ...token, 'content-type': 'Application/JSON; charset=utf-8' }, body: '{}' });
    expect(withCharset.status).toBe(200);
    measurementStore.clear();
    const notJson = await ask('/api/tools/rew_demo_room', { method: 'POST', headers: { ...token, 'content-type': 'application/json' }, body: '{' });
    expect(notJson.status).toBe(400);
    const notObject = await ask('/api/tools/rew_demo_room', { method: 'POST', headers: { ...token, 'content-type': 'application/json' }, body: '[]' });
    expect(notObject.status).toBe(400);
    expect((await ask('/api/state', { method: 'DELETE', headers: token })).status).toBe(405);
    expect(measurementStore.count).toBe(0);
  });

  it('refuses a body larger than the limit and says what to do', async () => {
    const answer = await ask('/api/tools/rew_ingest_measurement', {
      method: 'POST',
      headers: { [TOKEN_HEADER]: app.token, 'content-type': 'application/json' },
      body: Buffer.alloc(MAX_BODY_BYTES + 1, 0x20)
    });
    expect(answer.status).toBe(413);
    expect(answer.json).toMatchObject({ status: 'error', error_type: 'too_large', suggestion: expect.any(String) });
  });
});

describe('what the page can ask', () => {
  it('runs only the tools its controls use; none plays sound or writes', async () => {
    expect([...WEB_TOOLS].sort()).toEqual([
      'rew_api_connect',
      'rew_api_get_measurement',
      'rew_api_list_measurements',
      'rew_checkup',
      'rew_demo_room',
      'rew_ingest_measurement',
      'rew_optimize_room'
    ]);
    // A tool that plays sound, one that writes to disk and one that does not exist
    for (const name of ['rew_api_generator', 'rew_notebook', 'rew_room_scan', 'no_such_tool']) {
      const outcome = await tool(name, { action: 'start' });
      expect(outcome, name).toMatchObject({ status: 'error', error_type: 'tool_not_available' });
    }
    // Of rew_optimize_room, only the action the page has a control for
    for (const action of ['get_recommendation', 'propose_experiment', 'validate_treatment', 'check_progress', undefined]) {
      const outcome = await tool('rew_optimize_room', { action, measurement_id: 'x', pre_measurement_id: 'y' });
      expect(outcome, String(action)).toMatchObject({ status: 'error', error_type: 'tool_not_available', message: expect.stringMatching(/validate_adjustment only/) });
    }
    expect(rewMethods).toEqual([]);
  });

  it('goes from the demo room to a checkup and the check of a change', async () => {
    const empty = (await api('/api/state')).json;
    expect(empty).toMatchObject({ status: 'success', data: { server: { name: 'rew-mcp', with_mcp_server: false }, rew: { connected: false }, measurements: [] } });

    const demo = await tool('rew_demo_room');
    expect(demo.status).toBe('success');
    const [left, right] = demo.data.measurements.map((m: ToolJson) => m.measurement_id);
    const treated = await tool('rew_demo_room', { treatment: 'treated' });
    const leftTreated = treated.data.measurements[0].measurement_id;

    const state = (await api('/api/state')).json.data;
    expect(state.measurements).toHaveLength(4);
    expect(state.measurements[0]).toMatchObject({ id: left, speaker_id: 'L', synthetic: true, has_frequency_response: true, has_impulse_response: true });
    expect(state.measurements[0]).not.toHaveProperty('rew_uuid');

    const checkup = await tool('rew_checkup', { left_measurement_id: left, right_measurement_id: right, room_dimensions: demo.data.room_dimensions });
    expect(checkup.status).toBe('success');
    // The same result the assistant gets through the MCP server
    const viaMcp = await mcp.callOk('rew_checkup', { left_measurement_id: left, right_measurement_id: right, room_dimensions: demo.data.room_dimensions });
    expect(checkup.data).toEqual(viaMcp);
    expect(checkup.data.human_judgment_required).toBe(true);
    expect(checkup.data.confidence_limitations.map((l: ToolJson) => l.code)).toContain('synthetic_demo');

    const peak = checkup.data.findings.find((f: ToolJson) => f.kind === 'peak' && f.speakers.includes('L'));
    const verdict = await tool('rew_optimize_room', {
      action: 'validate_adjustment',
      pre_measurement_id: left,
      measurement_id: leftTreated,
      target_frequency_hz: peak.frequency_hz,
      target_category: 'peak'
    });
    expect(verdict).toMatchObject({ status: 'success', data: { improvement_type: 'improved', human_judgment_required: true } });
  });

  it("gives a tool's own error as the answer", async () => {
    const outcome = await tool('rew_checkup', { left_measurement_id: 'nothing_here' });
    expect(outcome).toMatchObject({ status: 'error', error_type: 'measurement_not_found', message: expect.stringMatching(/nothing_here/), suggestion: expect.any(String) });
    const room = await tool('rew_checkup', { left_measurement_id: 'x', room_dimensions: { length: 5, width: 4, height: 1, unit: 'm' } });
    expect(room).toMatchObject({ status: 'error', error_type: 'validation_error', message: expect.stringMatching(/plausible room height/) });
  });

  it('loads a REW text export and names it as the export does', async () => {
    const fixture = buildFrequencyResponse({ features: [peakAt(50, 10, 4)], name: 'Left <b>after</b>' });
    const loaded = await tool('rew_ingest_measurement', { file_contents: fixture.text, metadata: { speaker_id: 'L', condition: 'left_after' } });
    expect(loaded).toMatchObject({ status: 'success', data: { measurement_id: 'l_left_after' } });
    const [measurement] = (await api('/api/state')).json.data.measurements;
    // As text: the page puts names in text nodes, never in markup
    expect(measurement).toMatchObject({ id: 'l_left_after', name: 'Left <b>after</b>', synthetic: false, has_impulse_response: false });

    const refused = await tool('rew_ingest_measurement', { file_contents: 'not an export', metadata: { speaker_id: 'L', condition: 'x' } });
    expect(refused).toMatchObject({ status: 'error', error_type: 'parse_error' });
  });

  it('gives the curve to draw, as measured or smoothed, and never changes the measurement', async () => {
    const fixture = buildFrequencyResponse({ features: [nullAt(100, 20, 30)] });
    const id = await mcp.ingest(fixture);
    const response = measurementStore.get(id)!.frequency_response;
    const stored = JSON.stringify(response);

    const measured = (await api(`/api/measurements/${id}/curve`)).json;
    expect(measured.status).toBe('success');
    expect(measured.data).toMatchObject({ measurement_id: id, smoothing: 'none', measured_points: response.frequencies_hz.length });
    // As measured: every point, as it is
    expect(measured.data.frequencies_hz).toEqual(response.frequencies_hz.map(f => Number(f.toFixed(3))));
    expect(measured.data.spl_db).toEqual(response.spl_db.map(db => Number(db.toFixed(2))));
    const depth = (curve: ToolJson): number => Math.max(...curve.spl_db) - Math.min(...curve.spl_db);
    expect(depth(measured.data)).toBeGreaterThan(12);

    const smoothed = (await api(`/api/measurements/${id}/curve?smoothing=${encodeURIComponent('1/3')}`)).json;
    expect(smoothed.data.smoothing).toBe('1/3');
    // A narrow null is mostly smoothed away on the drawing
    expect(depth(smoothed.data)).toBeLessThan(depth(measured.data) / 2);
    expect(JSON.stringify(measurementStore.get(id)!.frequency_response)).toBe(stored);

    const unknown = await api('/api/measurements/nothing_here/curve');
    expect(unknown.status).toBe(404);
    expect(unknown.json).toMatchObject({ status: 'error', error_type: 'measurement_not_found' });
    expect((await api(`/api/measurements/${id}/curve?smoothing=1%2F2`)).status).toBe(400);
    expect((await api('/api/nothing')).status).toBe(404);
  });
});

describe('REW from the page', () => {
  it('connects, lists and loads, sending REW nothing but GETs', async () => {
    expect(await tool('rew_api_list_measurements')).toMatchObject({ status: 'error', error_type: 'not_connected' });

    const connected = await tool('rew_api_connect');
    expect(connected).toMatchObject({ status: 'success', data: { rew_version: expect.stringContaining('5.40'), measurements_available: 2 } });
    expect((await api('/api/state')).json.data.rew).toEqual({ connected: true });

    const list = await tool('rew_api_list_measurements');
    expect(list.data.measurements.map((m: ToolJson) => [m.uuid, m.name])).toEqual([[LEFT, 'Left'], [RIGHT, 'Right']]);

    const loaded = await tool('rew_api_get_measurement', { measurement_uuid: LEFT, metadata: { speaker_id: 'L', condition: 'left' } });
    expect(loaded).toMatchObject({ status: 'success', data: { measurement_id: 'l_left' } });
    const [measurement] = (await api('/api/state')).json.data.measurements;
    expect(measurement).toMatchObject({ id: 'l_left', name: 'Left', rew_uuid: LEFT, has_impulse_response: true, synthetic: false });

    expect(new Set(rewMethods)).toEqual(new Set(['GET']));
  });
});

describe('beside the MCP server', () => {
  it('shows what the assistant loaded, and says the two are shared', async () => {
    const shared = await startWebServer({ port: 0, clientDir, withMcpServer: true });
    try {
      const id = await mcp.ingest(buildFrequencyResponse({ features: [peakAt(60, 8, 5)] }));
      const state = (await api('/api/state', shared)).json.data;
      expect(state.server.with_mcp_server).toBe(true);
      expect(state.measurements.map((m: ToolJson) => m.id)).toEqual([id]);

      // And the other way: what the page loads, the assistant can use
      const demo = await tool('rew_demo_room', {}, shared);
      const checkup = await mcp.callOk('rew_checkup', { left_measurement_id: demo.data.measurements[0].measurement_id });
      expect(checkup.findings_total).toBeGreaterThan(0);
    } finally {
      await shared.close();
    }
  });
});

describe('layouts saved in the room notebook', () => {
  const before = process.env[NOTEBOOK_DIR_ENV];
  afterEach(() => {
    if (before === undefined) delete process.env[NOTEBOOK_DIR_ENV];
    else process.env[NOTEBOOK_DIR_ENV] = before;
  });

  it('says the notebook is off when it is, and reads nothing', async () => {
    delete process.env[NOTEBOOK_DIR_ENV];
    expect((await api('/api/layouts')).json).toEqual({ status: 'success', data: { notebook: 'off', layouts: [] } });
  });

  it('lists each room’s saved layout with the changes logged since', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rew-web-notebook-'));
    process.env[NOTEBOOK_DIR_ENV] = dir;
    try {
      const room = {
        length: 5, width: 4, height: 2.5, unit: 'm',
        positions: { listener: { from_left: 2, from_front: 3, from_floor: 1.2 }, speakers: { L: { from_left: 1.2, from_front: 0.8, from_floor: 1.2 } } }
      };
      await mcp.callOk('rew_notebook', { action: 'save_layout', room: 'studio', room_dimensions: room });
      await mcp.callOk('rew_notebook', { action: 'log', room: 'studio', entry: 'change', text: 'moved the desk' });
      await mcp.callOk('rew_notebook', { action: 'log', room: 'empty', entry: 'note', text: 'no layout here' });

      const { data } = (await api('/api/layouts')).json;
      expect(data.notebook).toBe('on');
      expect(data.layouts).toHaveLength(1);
      expect(data.layouts[0]).toMatchObject({ room: 'studio', source: 'given', changes_since: ['moved the desk'], layout: room });

      // The page sends the layout by name; the server refuses it until the user says nothing moved
      const id = await mcp.ingest(buildFrequencyResponse({ features: [nullAt(88, 12, 6)] }));
      const refused = await tool('rew_checkup', { left_measurement_id: id, room_dimensions: { saved: 'studio' } });
      expect(refused).toMatchObject({ status: 'error', message: expect.stringMatching(/moved the desk/) });
      const used = await tool('rew_checkup', { left_measurement_id: id, room_dimensions: { saved: 'studio', unmoved: true } });
      expect(used.status).toBe('success');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('says so when the notebook cannot be used', async () => {
    process.env[NOTEBOOK_DIR_ENV] = 'relative/path';
    expect((await api('/api/layouts')).json.data).toMatchObject({ notebook: 'unusable', problem: expect.stringMatching(/absolute/), layouts: [] });
  });
});

describe('rew-mcp web', () => {
  it('starts on this computer only, says where, and stops when told to', async () => {
    const lines: string[] = [];
    const opened: string[] = [];
    let stop: () => void = () => undefined;
    const until = new Promise<void>(resolve => { stop = resolve; });
    const running = web(['--port', '0'], { print: l => lines.push(l), open: url => opened.push(url), until });
    await expect.poll(() => opened.length).toBe(1);
    expect(opened[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(lines.join('\n')).toContain(opened[0]);
    const port = Number(new URL(opened[0]).port);
    const page = await ask('/', { server: { port } as WebServer });
    expect(page.status).toBe(200);
    stop();
    expect(await running).toBe(0);
    await expect(ask('/', { server: { port } as WebServer })).rejects.toThrow();
  });

  it('does not open a browser with --no-open', async () => {
    const opened: string[] = [];
    expect(await web(['--port=0', '--no-open'], { print: () => undefined, open: url => opened.push(url), until: Promise.resolve() })).toBe(0);
    expect(opened).toEqual([]);
  });

  it('refuses a bad option or a port in use, and says what to do', async () => {
    const errors: string[] = [];
    const original = console.error;
    console.error = (...parts: unknown[]): void => { errors.push(parts.join(' ')); };
    try {
      expect(await web(['--port', 'eighty'], { until: Promise.resolve() })).toBe(1);
      expect(await web(['--loud'], { until: Promise.resolve() })).toBe(1);
      expect(await web(['--port', String(app.port), '--no-open'], { until: Promise.resolve() })).toBe(1);
    } finally {
      console.error = original;
    }
    expect(errors[0]).toMatch(/--port needs a port number/);
    expect(errors[1]).toMatch(/Unknown option: --loud/);
    expect(errors[2]).toMatch(new RegExp(`Port ${app.port} is in use.*--port`));
  });

  it('is listed in the help', async () => {
    const lines: string[] = [];
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string) => { lines.push(chunk); return true; }) as typeof process.stdout.write;
    try {
      expect(await runCommand(['help'])).toBe(0);
      expect(await runCommand(['web', '--help'])).toBe(0);
    } finally {
      process.stdout.write = write;
    }
    expect(lines.join('')).toMatch(/rew-mcp web\s+open the web app/);
    expect(lines.join('')).toMatch(/--no-open/);
  });

  it(`reads its port from ${WEB_PORT_ENV}, and beside the MCP server stays off without it`, () => {
    expect(webPortFromEnv({})).toBeUndefined();
    expect(webPortFromEnv({ [WEB_PORT_ENV]: '  ' })).toBeUndefined();
    expect(webPortFromEnv({ [WEB_PORT_ENV]: '52381' })).toBe(52381);
    for (const bad of ['80', '70000', 'web', '5238.1']) {
      expect(webPortFromEnv({ [WEB_PORT_ENV]: bad }), bad).toMatchObject({ problem: expect.stringContaining(WEB_PORT_ENV) });
    }
  });
});
