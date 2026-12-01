/**
 * Ticket cf-04: opt-in live test against a running REW.
 *
 * Runs only with `REW_LIVE_TEST=1 npm run test:live`. `vitest.config.ts`
 * excludes `*.live.test.ts`, so `npm test` and CI never load this file, and
 * without `REW_LIVE_TEST=1` it skips before opening any connection.
 *
 * Read-only by construction: `globalThis.fetch` (the only HTTP route the REW
 * client uses) is wrapped before any tool runs. Unless `REW_ALLOW_AUDIO=1` is
 * also set, the wrapper refuses every method other than GET, and every origin
 * other than REW's, before the request leaves; each refusal fails the test.
 *
 * With `REW_ALLOW_AUDIO=1` as well, a second block plays pink noise through
 * the generator and runs one sweep through `rew_api_measure`, printing REW's
 * own text when it refuses, then deletes the measurement the sweep made and
 * restores every setting it changed.
 *
 * Output names measurements by index and count only; titles, notes and data
 * from the user's REW are compared, never printed.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startRewServer, type RewTestServer } from '../../test-support/mcp-harness.js';

const LIVE = process.env.REW_LIVE_TEST === '1';
const WRITES_PERMITTED = LIVE && process.env.REW_ALLOW_AUDIO === '1';
const PORT = Number(process.env.REW_LIVE_PORT ?? 4735);
const REW_ORIGIN = `http://127.0.0.1:${PORT}`;

function report(line: string): void {
  console.log(`[rew-live] ${line}`);
}

// ---------------------------------------------------------------------------
// HTTP guard
// ---------------------------------------------------------------------------

interface GuardedRequest {
  method: string;
  path: string;
}

const realFetch = globalThis.fetch;
/** Requests that went to REW. */
const sent: GuardedRequest[] = [];
/** Requests the guard stopped before they left. */
const refused: GuardedRequest[] = [];
/** Calls that reached the real `fetch`. */
let realFetchCalls = 0;
/** Opened only inside the audible block, and only when WRITES_PERMITTED. */
let writesOpen = false;

function describeRequest(input: RequestInfo | URL, init?: RequestInit): { method: string; url: URL } {
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return { method, url: new URL(href) };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * The only measurements a DELETE may name: ones the audible block's own sweep
 * added, by UUID. `DELETE /measurements` (and `/measurements/`) deletes every
 * measurement in REW without asking, so no other DELETE is ever sent.
 */
const deletableUuids = new Set<string>();

/** Whether `DELETE pathname` names one measurement this run added, and nothing else. */
function deleteAllowed(pathname: string): boolean {
  const match = /^\/measurements\/([^/]+)$/.exec(pathname);
  return match !== null && UUID.test(match[1]) && deletableUuids.has(match[1]);
}

async function guardedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const { method, url } = describeRequest(input, init);
  const request = { method, path: url.pathname };
  if (url.origin !== REW_ORIGIN) {
    refused.push(request);
    throw new Error(`rew-live guard: refused ${method} ${url.origin}${url.pathname}; only ${REW_ORIGIN} may be reached. Not sent.`);
  }
  if (method === 'DELETE' && !deleteAllowed(url.pathname)) {
    refused.push(request);
    throw new Error(`rew-live guard: refused DELETE ${url.pathname}; only a measurement this run added may be deleted. Not sent.`);
  }
  if (method !== 'GET' && !(WRITES_PERMITTED && writesOpen)) {
    refused.push(request);
    throw new Error(`rew-live guard: read-only mode refused ${method} ${url.pathname}. Not sent.`);
  }
  sent.push(request);
  realFetchCalls++;
  return realFetch(input, init);
}

if (LIVE) {
  globalThis.fetch = guardedFetch as typeof fetch;
  report(WRITES_PERMITTED
    ? 'REW_ALLOW_AUDIO=1: the audible block may play sound and add then delete one measurement.'
    : 'read-only mode: any request other than GET to REW fails the test before it is sent.');
} else {
  report('REW_LIVE_TEST is not set to 1: the live REW tests are skipped and no connection is opened.');
}

// ---------------------------------------------------------------------------
// Raw reads, for comparing what the tools report with what REW returns
// ---------------------------------------------------------------------------

async function rawGet(path: string): Promise<{ status: number; body: unknown }> {
  const response = await guardedFetch(`${REW_ORIGIN}${path}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000)
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON: keep the text
  }
  return { status: response.status, body };
}

/** The shape of a value with no user data: keys and types, string and array lengths. */
function shapeOf(value: unknown, depth = 2): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    return `array(${value.length})${value.length > 0 && depth > 0 ? ` of ${shapeOf(value[0], depth - 1)}` : ''}`;
  }
  if (typeof value === 'string') return `string(${value.length})`;
  if (typeof value !== 'object') return typeof value;
  const entries = Object.entries(value as Record<string, unknown>);
  if (depth <= 0) return `object(${entries.length} keys)`;
  // Keys that are measurement indexes are not user data; keep only the first few.
  const shown = entries.slice(0, 8).map(([k, v]) => `${k}: ${shapeOf(v, depth - 1)}`);
  return `{ ${shown.join(', ')}${entries.length > 8 ? `, … ${entries.length - 8} more` : ''} }`;
}

/** Report a disagreement between a tool and REW: endpoint and shape, no values. */
function finding(endpoint: string, what: string, body: unknown): void {
  report(`FINDING ${endpoint}: ${what}. REW returned ${shapeOf(body)}`);
}

function base64FloatCount(value: unknown): number | undefined {
  if (typeof value !== 'string') return Array.isArray(value) ? value.length : undefined;
  return Buffer.from(value, 'base64').length / 4;
}

function measurementUuids(body: unknown): string[] {
  const entries = Array.isArray(body)
    ? body.map((m, i) => [String(i + 1), m] as const)
    : Object.entries((body ?? {}) as Record<string, unknown>);
  return entries
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([, m]) => String((m as Record<string, unknown>)?.uuid ?? ''));
}

function titles(body: unknown): string[] {
  const entries = Array.isArray(body)
    ? body.map((m, i) => [String(i + 1), m] as const)
    : Object.entries((body ?? {}) as Record<string, unknown>);
  return entries
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([, m]) => String((m as Record<string, unknown>)?.title ?? (m as Record<string, unknown>)?.name ?? ''));
}

// ---------------------------------------------------------------------------
// Reachability (only when opted in)
// ---------------------------------------------------------------------------

let reachable = false;
let unreachableReason = '';
if (LIVE) {
  try {
    const probe = await rawGet('/version');
    reachable = probe.status === 200;
    if (!reachable) unreachableReason = `GET /version answered HTTP ${probe.status}`;
  } catch (error) {
    unreachableReason = error instanceof Error ? error.message : String(error);
  }
  if (!reachable) {
    report(`REW is not reachable at ${REW_ORIGIN} (${unreachableReason}); the live tests are skipped.`);
  }
}

describe.runIf(!LIVE)('live REW test', () => {
  it.skip('skipped: set REW_LIVE_TEST=1 and run `npm run test:live` with REW open and its API started', () => {});
});

describe.runIf(LIVE && !reachable)('live REW test', () => {
  it.skip(`skipped: REW is not reachable at ${REW_ORIGIN}; start REW and its API (Preferences → API → Start)`, () => {});
});

// ---------------------------------------------------------------------------
// The guard itself
// ---------------------------------------------------------------------------

describe.runIf(LIVE)('read-only guard', () => {
  it.skipIf(WRITES_PERMITTED)('refuses a POST, PUT or DELETE to REW before it reaches fetch', async () => {
    const callsBefore = realFetchCalls;
    const refusedBefore = refused.length;
    for (const method of ['POST', 'PUT', 'DELETE']) {
      await expect(guardedFetch(`${REW_ORIGIN}/measure/command`, { method })).rejects.toThrow(/rew-live guard: .*refused/);
    }
    expect(realFetchCalls).toBe(callsBefore);
    refused.splice(refusedBefore);
  });

  it('refuses DELETE /measurements, which would delete every measurement, in every mode', async () => {
    const callsBefore = realFetchCalls;
    const refusedBefore = refused.length;
    const existing = '11111111-2222-4333-8444-555555555555';
    for (const path of ['/measurements', '/measurements/', '/measurements/1', `/measurements/${existing}`, '/groups/x']) {
      expect(deleteAllowed(path), path).toBe(false);
      await expect(guardedFetch(`${REW_ORIGIN}${path}`, { method: 'DELETE' })).rejects.toThrow(/refused DELETE/);
    }
    expect(realFetchCalls).toBe(callsBefore);
    refused.splice(refusedBefore);
  });

  it('refuses any origin other than REW before it reaches fetch', async () => {
    const callsBefore = realFetchCalls;
    const refusedBefore = refused.length;
    await expect(guardedFetch('http://127.0.0.1:1/version')).rejects.toThrow(/only .* may be reached/);
    expect(realFetchCalls).toBe(callsBefore);
    refused.splice(refusedBefore);
  });
});

// ---------------------------------------------------------------------------
// Read-only checks
// ---------------------------------------------------------------------------

describe.runIf(LIVE && reachable)('live REW, read-only', () => {
  let rew: RewTestServer;
  let startUuids: string[] = [];
  let startList: unknown;

  beforeAll(async () => {
    rew = await startRewServer();
    const list = await rawGet('/measurements');
    startList = list.body;
    startUuids = measurementUuids(list.body);
    report(`start: ${startUuids.length} measurements; GET /measurements is ${Array.isArray(list.body) ? 'an array' : 'an object keyed by index'}`);
  });

  afterAll(async () => {
    await rew?.close();
  });

  it('connects with GET requests only, counts the measurements REW has and reads its version', async () => {
    const from = sent.length;
    const out = await rew.callOk('rew_api_connect', { port: PORT });
    const connectRequests = sent.slice(from).map(r => `${r.method} ${r.path}`);
    report(`rew_api_connect sent: ${connectRequests.join(', ')}`);
    expect(refused).toEqual([]);

    expect(out.status).toBe('connected');
    const version = await rawGet('/version');
    const message = String((version.body as Record<string, unknown>)?.message ?? '');
    report(`REW says: ${message}; tool reports rew_version ${out.rew_version}, api_version ${out.diagnostics?.api_version}, blocking_mode ${out.api_capabilities?.blocking_mode}`);
    expect.soft(out.rew_version, 'rew_version').toBeTruthy();
    expect.soft(message.startsWith(String(out.rew_version)), 'rew_version is the start of GET /version').toBe(true);
    if (out.measurements_available !== startUuids.length) {
      finding('GET /measurements', `connect counts ${out.measurements_available}, REW lists ${startUuids.length}`, startList);
    }
    expect.soft(out.measurements_available, 'measurements_available').toBe(startUuids.length);
  });

  it('lists the same measurements REW has, in index order, none named "Unknown"', async () => {
    const out = await rew.callOk('rew_api_list_measurements', {});
    report(`rew_api_list_measurements: ${out.measurement_count} measurements`);
    const toolUuids = out.measurements.map((m: { uuid: string }) => m.uuid);
    const toolNames: string[] = out.measurements.map((m: { name: string }) => m.name);
    const rawTitles = titles(startList);

    if (out.measurement_count !== startUuids.length) {
      finding('GET /measurements', `tool counts ${out.measurement_count}, REW lists ${startUuids.length}`, startList);
    }
    const unknown = toolNames.map((n, i) => (n === '' || /^unknown$/i.test(n) ? i + 1 : 0)).filter(Boolean);
    if (unknown.length > 0) finding('GET /measurements', `measurements at list positions ${unknown.join(', ')} are named "Unknown" or empty`, startList);
    const renamed = toolNames.map((n, i) => (n !== rawTitles[i] ? i + 1 : 0)).filter(Boolean);
    if (renamed.length > 0) finding('GET /measurements', `names at list positions ${renamed.join(', ')} differ from REW's titles`, startList);

    expect.soft(out.measurement_count).toBe(startUuids.length);
    expect.soft(toolUuids).toEqual(startUuids);
    expect.soft(unknown, 'positions named Unknown or empty').toEqual([]);
    expect.soft(renamed, 'positions whose name is not REW\'s title').toEqual([]);
  });

  it('reads one measurement\'s summary, frequency response and impulse response', async (ctx) => {
    if (startUuids.length === 0) {
      report('REW has no measurements loaded; the per-measurement reads are skipped.');
      ctx.skip();
    }
    const uuid = startUuids[0];
    report('reading measurement 1');

    const summary = await rawGet(`/measurements/${uuid}`);
    report(`GET /measurements/{id}: HTTP ${summary.status}, ${shapeOf(summary.body, 1)}`);
    const fr = await rawGet(`/measurements/${uuid}/frequency-response`);
    const frBody = fr.body as Record<string, unknown>;
    const rawFrPoints = base64FloatCount(frBody?.magnitude ?? frBody?.magnitudes);
    report(`GET /measurements/{id}/frequency-response: HTTP ${fr.status}, ${shapeOf(fr.body, 1)}; ${rawFrPoints} magnitude points`);
    const ir = await rawGet(`/measurements/${uuid}/impulse-response`);
    const irBody = ir.body as Record<string, unknown>;
    const rawIrSamples = base64FloatCount(irBody?.data ?? irBody?.samples);
    report(`GET /measurements/{id}/impulse-response: HTTP ${ir.status}, ${shapeOf(ir.body, 1)}; ${rawIrSamples} samples`);

    const outcome = await rew.call('rew_api_get_measurement', {
      measurement_uuid: uuid,
      include_ir: true,
      store_measurement: false
    });
    expect(refused).toEqual([]);
    if (outcome.isError) {
      report(`rew_api_get_measurement failed: ${outcome.json.error_type}: ${outcome.json.message}`);
    }
    expect(outcome.isError, 'rew_api_get_measurement reports an error').toBe(false);
    const out = outcome.json;
    report(`rew_api_get_measurement: ${out.summary.data_points} points, data_type ${out.summary.data_type}, has_impulse_data ${out.summary.has_impulse_data}, has_phase_data ${out.summary.has_phase_data}`);

    const rawTitle = (summary.body as Record<string, unknown>)?.title ?? (summary.body as Record<string, unknown>)?.name;
    if (out.measurement_name !== rawTitle) {
      finding('GET /measurements/{id}', `measurement_name ${/^unknown$/i.test(String(out.measurement_name)) ? 'is "Unknown"' : 'differs from REW\'s title'}`, summary.body);
    }
    if (out.summary.data_points !== rawFrPoints) {
      finding('GET /measurements/{id}/frequency-response', `tool reports ${out.summary.data_points} points, REW sent ${rawFrPoints}`, fr.body);
    }
    expect.soft(out.measurement_name, 'measurement_name').not.toMatch(/^unknown$/i);
    expect.soft(out.measurement_name, 'measurement_name is REW\'s title').toBe(rawTitle);
    expect.soft(out.summary.data_points, 'frequency response points').toBeGreaterThan(0);
    expect.soft(out.summary.data_points, 'points match REW').toBe(rawFrPoints);
    expect.soft(out.summary.has_impulse_data, 'impulse response read').toBe(ir.status === 200 && (rawIrSamples ?? 0) > 0);
  });

  it('reads the measure settings and REW\'s measure commands', async () => {
    const commands = await rawGet('/measure/commands');
    report(`GET /measure/commands: ${JSON.stringify(commands.body)}`);
    const outcome = await rew.call('rew_api_measure', { action: 'status' });
    expect(refused).toEqual([]);
    if (outcome.isError) report(`rew_api_measure status failed: ${outcome.json.error_type}: ${outcome.json.message}`);
    expect(outcome.isError, 'rew_api_measure status reports an error').toBe(false);
    const out = outcome.json;
    report(`rew_api_measure status: level ${out.current_config?.level_db} ${out.current_config?.level_unit}, sweep ${out.current_config?.sweep_start_hz}–${out.current_config?.sweep_end_hz} Hz, length ${out.current_config?.sweep_length}`);

    const level = await rawGet('/measure/level');
    const sweep = await rawGet('/measure/sweep/configuration');
    const rawLevel = (level.body as Record<string, unknown>)?.value;
    const sweepBody = sweep.body as Record<string, unknown>;
    if (out.current_config?.level_db !== rawLevel) finding('GET /measure/level', `tool reports ${out.current_config?.level_db}, REW ${String(rawLevel)}`, level.body);
    if (out.current_config?.sweep_start_hz !== sweepBody?.startFrequency || out.current_config?.sweep_end_hz !== sweepBody?.endFrequency || out.current_config?.sweep_length !== sweepBody?.length) {
      finding('GET /measure/sweep/configuration', 'tool disagrees with REW', sweep.body);
    }
    expect.soft(out.available_commands, 'available_commands is REW\'s list').toEqual(commands.body);
    expect.soft(out.current_config?.level_db, 'measure level').toBe(rawLevel);
    expect.soft(out.current_config?.sweep_start_hz, 'sweep start').toBe(sweepBody?.startFrequency);
    expect.soft(out.current_config?.sweep_end_hz, 'sweep end').toBe(sweepBody?.endFrequency);
    expect.soft(out.current_config?.sweep_length, 'sweep length').toBe(sweepBody?.length);
  });

  it('reads the generator settings', async () => {
    const outcome = await rew.call('rew_api_generator', { action: 'status' });
    expect(refused).toEqual([]);
    if (outcome.isError) report(`rew_api_generator status failed: ${outcome.json.error_type}: ${outcome.json.message}`);
    expect(outcome.isError, 'rew_api_generator status reports an error').toBe(false);
    const out = outcome.json;
    const status = await rawGet('/generator/status');
    report(`GET /generator/status: ${shapeOf(status.body, 1)}`);
    report(`rew_api_generator status: signal ${out.generator_status?.signal}, playing ${out.generator_status?.playing}, level ${out.generator_status?.level_db}, frequency ${out.generator_status?.frequency_hz}; commands ${JSON.stringify(out.available_commands)}`);
    const signals = await rew.call('rew_api_generator', { action: 'list_signals' });
    expect(signals.isError, 'rew_api_generator list_signals reports an error').toBe(false);
    report(`rew_api_generator list_signals: ${signals.json.available_signals?.length} signals`);
    expect.soft(out.generator_status?.playing, 'generator is idle').toBe(false);
    const rawSignal = (status.body as Record<string, unknown>)?.signal;
    if (rawSignal !== undefined && out.generator_status?.signal !== rawSignal) finding('GET /generator/status', 'signal differs', status.body);
    expect.soft(out.generator_status?.signal, 'signal').toBeTruthy();
  });

  it('reads the audio settings', async () => {
    const outcome = await rew.call('rew_api_audio', { action: 'status' });
    expect(refused).toEqual([]);
    if (outcome.isError) report(`rew_api_audio status failed: ${outcome.json.error_type}: ${outcome.json.message}`);
    expect(outcome.isError, 'rew_api_audio status reports an error').toBe(false);
    const out = outcome.json;
    const status = await rawGet('/audio/status');
    report(`GET /audio/status: ${shapeOf(status.body, 1)}`);
    // Device names are the user's hardware: report presence only.
    report(`rew_api_audio status: enabled ${out.audio_status?.enabled}, ready ${out.audio_status?.ready}, driver ${out.audio_status?.driver ? 'set' : 'none'}, sample_rate ${JSON.stringify(out.audio_status?.sample_rate)}, input ${out.audio_status?.current_input ? 'set' : 'none'}, output ${out.audio_status?.current_output ? 'set' : 'none'}`);
    const rawStatus = status.body as Record<string, unknown>;
    if (out.audio_status?.enabled !== rawStatus?.enabled || out.audio_status?.ready !== rawStatus?.ready) {
      finding('GET /audio/status', 'enabled/ready differ', status.body);
    }
    expect.soft(out.audio_status?.enabled, 'audio enabled').toBe(rawStatus?.enabled);
    expect.soft(out.audio_status?.ready, 'audio ready').toBe(rawStatus?.ready);
    const devices = await rew.call('rew_api_audio', { action: 'list_devices' });
    expect(refused).toEqual([]);
    if (devices.isError) report(`rew_api_audio list_devices failed: ${devices.json.error_type}: ${devices.json.message}`);
    else report(`rew_api_audio list_devices: ${devices.json.message}`);
  });

  it('leaves REW as it found it: same measurements, nothing but GET sent', async () => {
    const end = await rawGet('/measurements');
    const endUuids = measurementUuids(end.body);
    report(`end: ${endUuids.length} measurements; ${sent.length} requests sent, all ${[...new Set(sent.map(r => r.method))].join('/')}; ${refused.length} refused`);
    expect(endUuids).toEqual(startUuids);
    expect(refused).toEqual([]);
    expect(sent.every(r => r.method === 'GET')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Audible and mutating checks: REW_ALLOW_AUDIO=1 as well
// ---------------------------------------------------------------------------

async function waitFor<T>(read: () => Promise<T | undefined>, timeoutMs: number): Promise<T | undefined> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  return undefined;
}

describe.runIf(WRITES_PERMITTED && reachable)('live REW, audible (REW_ALLOW_AUDIO=1)', () => {
  let rew: RewTestServer;
  let startUuids: string[] = [];
  let generatorBefore: { signal?: string; level_db?: number };
  let measureBefore: { level_db?: number; sweep_start_hz?: number; sweep_end_hz?: number; sweep_length?: string };

  beforeAll(async () => {
    rew = await startRewServer();
    await rew.callOk('rew_api_connect', { port: PORT });
    startUuids = measurementUuids((await rawGet('/measurements')).body);
    generatorBefore = (await rew.callOk('rew_api_generator', { action: 'status' })).generator_status;
    measureBefore = (await rew.callOk('rew_api_measure', { action: 'status' })).current_config;
    report(`audible start: ${startUuids.length} measurements; generator signal ${generatorBefore.signal}, level ${generatorBefore.level_db}; measure level ${measureBefore.level_db}`);
    writesOpen = true;
  });

  afterAll(async () => {
    try {
      await rew?.call('rew_api_generator', { action: 'stop' });
    } finally {
      writesOpen = false;
      await rew?.close();
    }
  });

  it('plays pink noise at -40 dBFS for two seconds through the generator, then restores it', async () => {
    const steps: Array<[string, Record<string, unknown>]> = [
      ['set_level', { action: 'set_level', level_db: -40 }],
      ['set_signal', { action: 'set_signal', signal: 'pinknoise' }],
      ['start', { action: 'start' }]
    ];
    for (const [name, args] of steps) {
      const outcome = await rew.call('rew_api_generator', args);
      report(`rew_api_generator ${name}: ${outcome.isError ? `error ${outcome.json.message}` : `success ${outcome.json.success}: ${outcome.json.message}`}`);
      expect.soft(outcome.isError || outcome.json.success === false, `${name} refused`).toBe(false);
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
    const playing = await rew.callOk('rew_api_generator', { action: 'status' });
    report(`while playing: playing ${playing.generator_status?.playing}, signal ${playing.generator_status?.signal}`);
    expect.soft(playing.generator_status?.playing, 'generator reports playing').toBe(true);

    const stop = await rew.call('rew_api_generator', { action: 'stop' });
    report(`rew_api_generator stop: ${stop.isError ? `error ${stop.json.message}` : `success ${stop.json.success}: ${stop.json.message}`}`);
    expect.soft(stop.isError || stop.json.success === false, 'stop refused').toBe(false);

    if (generatorBefore.signal) await rew.call('rew_api_generator', { action: 'set_signal', signal: generatorBefore.signal });
    if (generatorBefore.level_db !== undefined) await rew.call('rew_api_generator', { action: 'set_level', level_db: generatorBefore.level_db });
    const after = (await rew.callOk('rew_api_generator', { action: 'status' })).generator_status;
    expect(after.playing).toBe(false);
    expect(after.signal).toBe(generatorBefore.signal);
    expect(after.level_db).toBe(generatorBefore.level_db);
  });

  it('runs one sweep at -30 dBFS through rew_api_measure, deletes the measurement it made and restores the settings', async () => {
    const outcome = await rew.call('rew_api_measure', { action: 'sweep', config: { level_db: -30 } });
    report(`rew_api_measure sweep: ${outcome.isError ? `error ${outcome.json.message}` : `success ${outcome.json.success}: ${outcome.json.message}${outcome.json.pro_license_required ? ' (Pro licence required)' : ''}`}`);

    let newUuids: string[] = [];
    if (!outcome.isError && outcome.json.success) {
      newUuids = (await waitFor(async () => {
        const now = measurementUuids((await rawGet('/measurements')).body);
        const added = now.filter(u => !startUuids.includes(u));
        return added.length > 0 ? added : undefined;
      }, 90_000)) ?? [];
      report(`sweep added ${newUuids.length} measurement(s)`);
    }

    // No tool deletes a measurement; REW lists DELETE /measurements/{id}.
    // Only a UUID that was not there at the start is deleted. An added entry
    // without a UUID is left in REW and reported: `DELETE /measurements/`
    // with an empty id would delete every measurement.
    for (const uuid of newUuids) {
      if (!UUID.test(uuid) || startUuids.includes(uuid)) {
        report('the sweep added a measurement without a usable UUID; it was not deleted, remove it in REW by hand');
        continue;
      }
      deletableUuids.add(uuid);
      const response = await guardedFetch(`${REW_ORIGIN}/measurements/${uuid}`, { method: 'DELETE' });
      report(`DELETE /measurements/{new}: HTTP ${response.status}`);
    }

    await rew.call('rew_api_measure', {
      action: 'configure',
      config: {
        level_db: measureBefore.level_db,
        start_freq_hz: measureBefore.sweep_start_hz,
        end_freq_hz: measureBefore.sweep_end_hz,
        sweep_length: measureBefore.sweep_length
      }
    });
    const after = (await rew.callOk('rew_api_measure', { action: 'status' })).current_config;
    expect(after).toEqual(measureBefore);
    expect(measurementUuids((await rawGet('/measurements')).body)).toEqual(startUuids);
    expect.soft(outcome.isError || outcome.json.success === false, 'sweep refused').toBe(false);
  });
});
