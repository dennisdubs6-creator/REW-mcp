/**
 * Ticket cf-03: every client call matches REW's API description.
 *
 * - Every `this.request(...)` in the client uses a method and path that REW
 *   API 0.9.9's `/doc.json` lists (src/api/rew-api-paths.ts, generated).
 * - The measurement tools send the bodies `/doc.json` gives and read its
 *   answers; a Pro-only refusal (401 or 403) says a Pro licence is needed;
 *   REW's error text reaches the tool's message.
 * - Actions whose endpoint REW 0.9.9 does not have are gone.
 *
 * HTTP is mocked with MSW; nothing here opens a connection to a real REW.
 * Response bodies are shaped like REW 0.9.9's, with made-up values.
 */

import { describe, it, expect, beforeAll, afterEach, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { startRewServer, type RewTestServer } from '../../test-support/index.js';
import { REW_API_PATHS, REW_API_DESCRIPTION_VERSION } from '../../api/rew-api-paths.js';
import { REWApiClient } from '../../api/rew-client.js';
import { SWEEP_MEASURE_COMMAND } from '../../api/schemas.js';

const BASE = 'http://127.0.0.1:4735';
const MEASUREMENT_UUID = '11111111-2222-4333-8444-555555555555';

/** Every `METHOD path` the client can send, read from its source. */
function clientCalls(): { calls: Array<{ method: string; path: string; line: number }>; unparsed: string[] } {
  const source = readFileSync(fileURLToPath(new URL('../../api/rew-client.ts', import.meta.url)), 'utf8');
  const calls: Array<{ method: string; path: string; line: number }> = [];
  const unparsed: string[] = [];
  const call = /this\.request\(\s*/g;
  let match: RegExpExecArray | null;
  while ((match = call.exec(source)) !== null) {
    const rest = source.slice(match.index + match[0].length);
    const line = source.slice(0, match.index).split('\n').length;
    const literal = /^'(GET|POST|PUT|DELETE)'\s*,\s*(?:'([^'`$]*)'|rewPath`([^`]*)`)\s*[,)]/.exec(rest);
    if (!literal) {
      unparsed.push(`line ${line}: ${rest.slice(0, 80)}`);
      continue;
    }
    const path = literal[2] ?? literal[3].replace(/\$\{[^}]*\}/g, '{id}');
    calls.push({ method: literal[1], path, line });
  }
  return { calls, unparsed };
}

describe('the client sends only what REW API 0.9.9 lists', () => {
  it('the list was generated from REW API 0.9.9', () => {
    expect(REW_API_DESCRIPTION_VERSION).toBe('0.9.9');
    expect(Object.keys(REW_API_PATHS).length).toBe(384);
  });

  it('every request call has a literal method and path the test can read', () => {
    const source = readFileSync(fileURLToPath(new URL('../../api/rew-client.ts', import.meta.url)), 'utf8');
    const { calls, unparsed } = clientCalls();
    expect(unparsed).toEqual([]);
    // No other way to reach request(): only `this.request(` and its definition.
    const mentions = source.match(/\brequest\(/g) ?? [];
    expect(mentions.length).toBe(calls.length + 1);
    expect(calls.length).toBeGreaterThan(100);
  });

  it('every method and path is in REW API 0.9.9\'s description', () => {
    const { calls } = clientCalls();
    const outside = calls
      .filter(c => !(c.method === 'GET' && c.path === '/doc.json'))
      .filter(c => !(REW_API_PATHS[c.path] ?? []).includes(c.method))
      .map(c => `${c.method} ${c.path} (rew-client.ts:${c.line})`);
    expect(outside).toEqual([]);
  });
});

const server = setupServer();
/** Every request MSW saw: method, path with query, and parsed JSON body. */
const sent: Array<{ method: string; path: string; body: unknown }> = [];
/** Requests no handler answered: the client takes the refusal as REW not answering, so a test could pass on it. */
const unhandled: string[] = [];
server.events.on('request:start', async ({ request }) => {
  const url = new URL(request.url);
  const text = await request.clone().text();
  let body: unknown;
  try { body = text ? JSON.parse(text) : undefined; } catch { body = text; }
  sent.push({ method: request.method, path: url.pathname + url.search, body });
});

function connectHandlers() {
  return [
    http.get(`${BASE}/doc.json`, () =>
      HttpResponse.json({ swagger: '2.0', info: { version: '0.9.9', title: 'REW REST API' }, paths: {} })
    ),
    http.get(`${BASE}/measurements`, () => HttpResponse.json({})),
    http.get(`${BASE}/version`, () => HttpResponse.json({ message: '5.40 Beta 153 API 0.9.9' })),
    http.get(`${BASE}/application/blocking`, () => HttpResponse.json(false))
  ];
}

const ok = () => HttpResponse.json({ message: 'OK' });

/** What a sweep reads first since ticket cf-17: the level (checked against the cap) and the output. */
function sweepReadHandlers() {
  return [
    http.get(`${BASE}/measure/level`, () => HttpResponse.json({ value: -12.0, unit: 'dBFS' })),
    http.get(`${BASE}/audio/driver`, () => HttpResponse.json({ driver: 'Java' })),
    http.get(`${BASE}/audio/java/output-device`, () => HttpResponse.json({ device: 'Test Interface' })),
    http.get(`${BASE}/audio/java/output-channel`, () => HttpResponse.json({ channel: 'L' })),
    http.get(`${BASE}/measure/sweep/configuration`, () => HttpResponse.json({ startFrequency: 0, endFrequency: 20000, length: '256k' })),
    http.get(`${BASE}/measure/sweep/repetitions`, () => HttpResponse.json(1)),
    http.get(`${BASE}/measure/start-delay`, () => HttpResponse.json(0)),
    http.get(`${BASE}/audio/samplerate`, () => HttpResponse.json({ value: 48000.0, unit: 'Hz' }))
  ];
}

let rew: RewTestServer | undefined;

beforeAll(() => server.listen({
  onUnhandledRequest(request, print) {
    unhandled.push(`${request.method} ${new URL(request.url).pathname}`);
    print.error();
  }
}));
afterEach(async () => {
  server.resetHandlers();
  sent.length = 0;
  await rew?.close();
  rew = undefined;
  expect(unhandled.splice(0)).toEqual([]);
});
afterAll(() => server.close());

/** Start the MCP server, connect to the mocked REW and forget the connect requests. */
async function connected(...handlers: Parameters<typeof server.use>): Promise<RewTestServer> {
  server.use(...handlers, ...connectHandlers());
  rew = await startRewServer();
  const out = await rew.callOk('rew_api_connect', {});
  expect(out.status).toBe('connected');
  sent.length = 0;
  return rew;
}

describe('a Pro-only command REW refuses says a Pro licence is needed', () => {
  it.each([
    [401, 'A Pro upgrade license is required for this action'],
    [403, ''],
    [401, '']
  ])('sweep refused with HTTP %s %j', async (status, text) => {
    const r = await connected(
      http.post(`${BASE}/measure/command`, () => new HttpResponse(text, { status, headers: { 'Content-Type': 'text/plain' } })),
      ...sweepReadHandlers()
    );
    const { isError, json: out } = await r.call('rew_api_measure', { action: 'sweep' });

    expect(isError).toBe(true);
    expect(out.error_type).toBe('license_error');
    expect(out.details.pro_license_required).toBe(true);
    expect(String(out.message)).toMatch(/Pro upgrade licence/);
    expect(String(out.message)).toContain(`HTTP ${status}`);
    if (text) expect(String(out.message)).toContain(text);
    expect(sent.filter(s => s.method !== 'GET')).toEqual([{ method: 'POST', path: '/measure/command', body: { command: 'SPL', parameters: [] } }]);
  });

  it('a sweep sends a command REW 0.9.9 lists in GET /measure/commands', () => {
    // The list REW 5.40 Beta 153 (API 0.9.9) returns. It has no "Measure".
    const listed = [
      'SPL', 'Filtered SPL', 'Impedance', 'Impedance open cal', 'Impedance short cal',
      'Impedance ref cal', 'Check levels', 'Cancel'
    ];
    expect(listed).toContain(SWEEP_MEASURE_COMMAND);
  });

  it.each([401, 403])('a session measurement refused with HTTP %s is a licence error', async (status) => {
    const r = await connected(
      http.post(`${BASE}/measure/notes`, ok),
      http.post(`${BASE}/application/blocking`, ok),
      http.post(`${BASE}/measure/command`, () => HttpResponse.json({ message: 'A Pro upgrade license is required for this action' }, { status })),
      ...sweepReadHandlers()
    );
    const started = await r.callOk('rew_api_measurement_session', { action: 'start_session' });
    const out = await r.call('rew_api_measurement_session', {
      action: 'measure', session_id: started.session_id, channel: 'left'
    });

    expect(out.isError).toBe(true);
    expect(out.json.error_type).toBe('license_error');
    expect(String(out.json.message)).toMatch(/Pro license required/);
  });

  it('any client call REW refuses with 403 is a PRO_LICENSE_REQUIRED error naming the licence', async () => {
    server.use(http.get(`${BASE}/spl-meter/2/levels`, () => HttpResponse.json({ message: 'Pro only' }, { status: 403 })));
    const client = new REWApiClient();
    await expect(client.getSPLMeterLevels(2)).rejects.toMatchObject({
      code: 'PRO_LICENSE_REQUIRED',
      httpStatus: 403,
      message: expect.stringMatching(/needs a REW Pro upgrade licence.*Pro only/)
    });
  });
});

describe('REW\'s error text for a 4xx reaches the tool\'s message', () => {
  it('a signal REW refuses names REW\'s reason and valid values', async () => {
    const r = await connected(
      http.post(`${BASE}/generator/signal`, () =>
        HttpResponse.json({ message: 'Unrecognised signal Pink noise', validValues: ['sine', 'pinknoise'] }, { status: 400 })
      )
    );
    const out = await r.call('rew_api_generator', { action: 'set_signal', signal: 'Pink noise' });

    expect(out.isError).toBe(true);
    expect(out.json.error_type).toBe('bad_request');
    expect(String(out.json.message)).toContain('HTTP 400');
    expect(String(out.json.message)).toContain('Unrecognised signal Pink noise');
    expect(String(out.json.message)).toContain('Valid values: sine, pinknoise');
  });

  it('a getter REW refuses carries REW\'s plain-text reason', async () => {
    const r = await connected(
      http.get(`${BASE}/measure/level`, () => new HttpResponse('Audio not ready', { status: 400, headers: { 'Content-Type': 'text/plain' } })),
      http.get(`${BASE}/measure/sweep/configuration`, () => HttpResponse.json({})),
      http.get(`${BASE}/measure/commands`, () => HttpResponse.json([]))
    );
    const out = await r.call('rew_api_measure', { action: 'status' });

    expect(out.isError).toBe(true);
    expect(String(out.json.message)).toContain('Audio not ready');
  });
});

describe('measurement tools send REW 0.9.9\'s bodies and read its answers', () => {
  it('generator: POST /generator/signal with a Signal body; status from /generator/status', async () => {
    const r = await connected(
      http.post(`${BASE}/generator/signal`, ok),
      http.get(`${BASE}/generator/status`, () =>
        HttpResponse.json({ enabled: true, playing: true, signal: 'pinknoise', level: -20.0, levelUnit: 'dBFS' })
      ),
      http.get(`${BASE}/generator/frequency`, () => HttpResponse.json({ value: 1000.0, unit: 'Hz' })),
      http.get(`${BASE}/generator/commands`, () => HttpResponse.json(['Play', 'Stop']))
    );
    await r.callOk('rew_api_generator', { action: 'set_signal', signal: 'pinknoise' });
    expect(sent).toEqual([{ method: 'POST', path: '/generator/signal', body: { signal: 'pinknoise' } }]);

    const status = await r.callOk('rew_api_generator', { action: 'status' });
    expect(status.generator_status).toEqual({
      enabled: true, playing: true, signal: 'pinknoise', level_db: -20, frequency_hz: 1000
    });
  });

  it('audio: status from /audio/status, driver, sample rate and devices unwrapped', async () => {
    const r = await connected(
      http.get(`${BASE}/audio/status`, () => HttpResponse.json({ enabled: true, ready: true })),
      http.get(`${BASE}/audio/driver`, () => HttpResponse.json({ driver: 'Java' })),
      http.get(`${BASE}/audio/samplerate`, () => HttpResponse.json({ value: 48000.0, unit: 'Hz' })),
      http.get(`${BASE}/audio/java/input-device`, () => HttpResponse.json({ device: 'Example Mic' })),
      http.get(`${BASE}/audio/java/output-device`, () => HttpResponse.json({ device: 'Example Out' })),
      http.get(`${BASE}/audio/input-cal`, () => HttpResponse.json({ currentInputSelection: 'All', calDataAllInputs: {} })),
      http.get(`${BASE}/audio/samplerates`, () => HttpResponse.json([{ value: 44100.0, unit: 'Hz' }, { value: 48000.0, unit: 'Hz' }])),
      http.get(`${BASE}/audio/java/input-devices`, () => HttpResponse.json(['Example Mic'])),
      http.get(`${BASE}/audio/java/output-devices`, () => HttpResponse.json(['Example Out']))
    );
    const status = await r.callOk('rew_api_audio', { action: 'status' });
    expect(status.audio_status).toMatchObject({
      enabled: true, ready: true, driver: 'Java', sample_rate: 48000,
      current_input: 'Example Mic', current_output: 'Example Out'
    });
    const devices = await r.callOk('rew_api_audio', { action: 'list_devices' });
    expect((devices.available_devices as Record<string, unknown>).sample_rates).toEqual([44100, 48000]);
  });

  it('measure: sweep settings use PUT with startFrequency, endFrequency and a length string', async () => {
    const r = await connected(
      http.post(`${BASE}/measure/level`, ok),
      http.put(`${BASE}/measure/sweep/configuration`, ok),
      http.put(`${BASE}/measure/naming`, ok),
      http.get(`${BASE}/measure/level`, () => HttpResponse.json({ value: -12.0, unit: 'dBFS' })),
      http.get(`${BASE}/measure/sweep/configuration`, () =>
        HttpResponse.json({ startFrequency: 10, endFrequency: 20000, length: '256k', fillSilenceWithDither: false })
      ),
      http.get(`${BASE}/measure/commands`, () => HttpResponse.json(['SPL', 'Cancel']))
    );
    await r.callOk('rew_api_measure', {
      action: 'configure',
      config: { level_db: -12, start_freq_hz: 10, end_freq_hz: 20000, sweep_length: '256k', name_prefix: 'Example' }
    });
    expect(sent).toEqual([
      { method: 'POST', path: '/measure/level', body: { value: -12, unit: 'dBFS' } },
      { method: 'PUT', path: '/measure/sweep/configuration', body: { startFrequency: 10, endFrequency: 20000, length: '256k' } },
      { method: 'PUT', path: '/measure/naming', body: { title: 'Example' } }
    ]);

    const status = await r.callOk('rew_api_measure', { action: 'status' });
    expect(status.current_config).toEqual({
      level_db: -12, level_unit: 'dBFS', sweep_start_hz: 10, sweep_end_hz: 20000, sweep_length: '256k'
    });
  });

  it('a sweep length in samples is a validation error', async () => {
    const r = await connected();
    const out = await r.call('rew_api_measure', { action: 'configure', config: { sweep_length: 262144 } });
    expect(out.json.error_type).toBe('validation_error');
    expect(sent).toEqual([]);
  });

  it.each([
    [true, 'playing', 'LOW'],
    [false, 'not_playing', 'NO_TEST_SIGNAL']
  ])('input levels: Start and Stop as REW lists them, with parameters; generator playing %s is read back', async (playing, testSignal, zone) => {
    const r = await connected(
      http.post(`${BASE}/input-levels/command`, ok),
      http.get(`${BASE}/input-levels/last-levels`, () =>
        HttpResponse.json({ unit: 'dBFS', rms: [-24.0, -25.0], peak: [-12.0, -13.0], timeSpanSeconds: 1.0 })
      ),
      http.get(`${BASE}/generator/status`, () =>
        HttpResponse.json({ enabled: true, playing, signal: 'pinknoise', level: -20.0, levelUnit: 'dBFS' })
      )
    );
    const levels = await r.callOk('rew_api_check_levels', {});
    expect(levels).toMatchObject({ test_signal: testSignal, zone });
    expect(sent).toContainEqual({ method: 'GET', path: '/generator/status', body: undefined });
    expect(sent.filter(s => s.method === 'POST')).toEqual([
      { method: 'POST', path: '/input-levels/command', body: { command: 'Start', parameters: [] } },
      { method: 'POST', path: '/input-levels/command', body: { command: 'Stop', parameters: [] } }
    ]);
    expect(sent).toContainEqual({ method: 'GET', path: '/input-levels/last-levels?unit=dBFS', body: undefined });
  });

  it('SPL meter: configure sends SPLMeterConfiguration fields with PUT; read maps SPLValues', async () => {
    const r = await connected(
      http.put(`${BASE}/spl-meter/1/configuration`, ok),
      http.get(`${BASE}/spl-meter/1/levels`, () => HttpResponse.json({
        meterNumber: 1, splWeighting: 'C', leqWeighting: 'C', selWeighting: 'C', filter: 'Slow',
        spl: 78.5, leq: 77.0, sel: 90.0, elapsedTime: 12.5
      }))
    );
    await r.callOk('rew_api_spl_meter', { action: 'configure', config: { mode: 'Leq', weighting: 'C', filter: 'Slow' } });
    expect(sent).toEqual([{
      method: 'PUT',
      path: '/spl-meter/1/configuration',
      body: {
        showSPL: false, showLeq: true, showSEL: false,
        splWeighting: 'C', leqWeighting: 'C', selWeighting: 'C', filter: 'Slow'
      }
    }]);

    const read = await r.callOk('rew_api_spl_meter', { action: 'read' });
    expect(read.levels).toEqual({ spl_db: 78.5, leq_db: 77, sel_db: 90, weighting: 'C', filter: 'Slow', elapsed_time_s: 12.5 });
  });

  it('SPL meter: "Impulse" is not a filter REW offers', async () => {
    const r = await connected();
    const out = await r.call('rew_api_spl_meter', { action: 'configure', config: { filter: 'Impulse' } });
    expect(out.json.error_type).toBe('validation_error');
  });
});

describe('call sites moved to the endpoint REW 0.9.9 offers', () => {
  it('match_target is the EQ command "Match target"; predicted_response reads eq/frequency-response', async () => {
    const r = await connected(
      http.post(`${BASE}/measurements/${MEASUREMENT_UUID}/eq/command`, () => HttpResponse.json({ message: 'Match target in progress' }, { status: 202 })),
      http.get(`${BASE}/measurements/${MEASUREMENT_UUID}/eq/frequency-response`, () =>
        HttpResponse.json({ startFreq: 20, ppo: 1, magnitude: 'QqAAAEKgAAA=', phase: 'AAAAAAAAAAA=' })
      )
    );
    const matched = await r.callOk('rew_api_measurement_eq', { action: 'match_target', measurement_uuid: MEASUREMENT_UUID });
    expect(matched.success).toBe(true);
    expect(String(matched.message)).toContain('Match target in progress');
    expect(sent).toEqual([{
      method: 'POST', path: `/measurements/${MEASUREMENT_UUID}/eq/command`, body: { command: 'Match target', parameters: [] }
    }]);

    const predicted = await r.callOk('rew_api_measurement_eq', { action: 'predicted_response', measurement_uuid: MEASUREMENT_UUID });
    expect((predicted.response_data as Record<string, unknown>).frequencies_hz).toEqual([20, 40]);
    expect((predicted.response_data as Record<string, unknown>).spl_db).toEqual([80, 80]);
  });

  it('file imports post a FilePath to /import/frequency-response and /import/impulse-response', async () => {
    const r = await connected(
      http.post(`${BASE}/import/frequency-response`, ok),
      http.post(`${BASE}/import/impulse-response`, () => HttpResponse.json({ message: 'Queued' }, { status: 202 }))
    );
    await r.callOk('rew_api_import', { action: 'frequency_response_file', file_path: '/tmp/example-fr.txt' });
    const ir = await r.callOk('rew_api_import', { action: 'impulse_response_file', file_path: '/tmp/example-ir.wav' });
    expect(String(ir.message)).toContain('Queued');
    expect(sent).toEqual([
      { method: 'POST', path: '/import/frequency-response', body: { path: '/tmp/example-fr.txt' } },
      { method: 'POST', path: '/import/impulse-response', body: { path: '/tmp/example-ir.wav' } }
    ]);
  });

  it('a sweep recording sets the stimulus, then imports the response', async () => {
    const r = await connected(
      http.post(`${BASE}/import/sweep-recordings/stimulus`, ok),
      http.post(`${BASE}/import/sweep-recordings/response`, ok)
    );
    const missing = await r.call('rew_api_import', { action: 'sweep_recording', file_path: '/tmp/example-rec.wav' });
    expect(missing.json.error_type).toBe('validation_error');
    expect(sent).toEqual([]);

    await r.callOk('rew_api_import', {
      action: 'sweep_recording', stimulus_path: '/tmp/example-stim.wav', file_path: '/tmp/example-rec.wav'
    });
    expect(sent).toEqual([
      { method: 'POST', path: '/import/sweep-recordings/stimulus', body: '/tmp/example-stim.wav' },
      { method: 'POST', path: '/import/sweep-recordings/response', body: { path: '/tmp/example-rec.wav' } }
    ]);
  });

  it('EQ defaults are read from and written to REW\'s four default endpoints', async () => {
    const r = await connected(
      http.get(`${BASE}/eq/default-equaliser`, () => HttpResponse.json({ manufacturer: 'Generic', model: 'Generic' })),
      http.get(`${BASE}/eq/default-target-settings`, () => HttpResponse.json({ shape: 'Full range speaker' })),
      http.get(`${BASE}/eq/default-target-level`, () => HttpResponse.json(75.0)),
      http.get(`${BASE}/eq/default-room-curve-settings`, () => HttpResponse.json({ addRoomCurve: false })),
      http.post(`${BASE}/eq/default-equaliser`, ok),
      http.post(`${BASE}/eq/default-target-level`, ok)
    );
    const got = await r.callOk('rew_api_eq', { action: 'get_defaults' });
    expect(got.defaults).toEqual({
      equaliser: { manufacturer: 'Generic', model: 'Generic' },
      target_settings: { shape: 'Full range speaker' },
      target_level: 75,
      room_curve_settings: { addRoomCurve: false }
    });
    sent.length = 0;

    await r.callOk('rew_api_eq', {
      action: 'set_defaults', defaults: { equaliser: { manufacturer: 'Generic', model: 'Extended' }, target_level: 72 }
    });
    expect(sent).toEqual([
      { method: 'POST', path: '/eq/default-equaliser', body: { manufacturer: 'Generic', model: 'Extended' } },
      { method: 'POST', path: '/eq/default-target-level', body: 72 }
    ]);
  });

  it('per-measurement command parameters are an object, as ProcessSingleMeasurement gives', async () => {
    const r = await connected(http.post(`${BASE}/measurements/${MEASUREMENT_UUID}/command`, ok));
    await r.callOk('rew_api_measurement_commands', {
      action: 'execute', measurement_uuid: MEASUREMENT_UUID, command: 'Smooth', parameters: { smoothing: '1/3' }
    });
    expect(sent).toEqual([{
      method: 'POST', path: `/measurements/${MEASUREMENT_UUID}/command`, body: { command: 'Smooth', parameters: { smoothing: '1/3' } }
    }]);
  });
});

describe('actions without an equivalent in REW 0.9.9 are gone', () => {
  it.each([
    ['rew_api_groups', { action: 'remove_measurement', group_id: '66666666-7777-4888-9999-000000000000', measurement_uuid: MEASUREMENT_UUID }],
    ['rew_api_spl_meter', { action: 'list_meters' }],
    ['rew_api_measurement_eq', { action: 'filter_response', measurement_uuid: MEASUREMENT_UUID }]
  ])('%s %j is a validation error and sends nothing', async (tool, args) => {
    const r = await connected();
    const out = await r.call(tool, args);
    expect(out.json.error_type).toBe('validation_error');
    expect(sent).toEqual([]);
  });

  it('no tool description or input schema names a removed action', async () => {
    rew = await startRewServer();
    const { tools } = await rew.client.listTools();
    const text = JSON.stringify(tools);
    for (const removed of ['remove_measurement', 'list_meters', 'filter_response', 'Impulse"']) {
      expect(text, removed).not.toContain(removed);
    }
  });
});
