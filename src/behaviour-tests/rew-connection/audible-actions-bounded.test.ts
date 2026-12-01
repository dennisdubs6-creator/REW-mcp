/**
 * Ticket cf-17: audible actions are announced, bounded and confirmable.
 *
 * Every tool that plays sound through REW refuses a level above the server's
 * cap (−12 dBFS unless REW_MAX_LEVEL_DBFS raises it), reads back the level REW
 * will use before it plays, and states the level, output and duration in its
 * result. Every registered tool carries MCP annotations, and none annotated
 * read-only can send REW a POST, PUT or DELETE.
 *
 * HTTP is mocked with MSW: a small fake REW holds the levels and records every
 * request. Nothing here opens a connection to a real REW.
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { startRewServer, type RewTestServer } from '../../test-support/index.js';

const BASE = 'http://127.0.0.1:4735';
const HERE = join(dirname(fileURLToPath(import.meta.url)), '../..');

interface Sent {
  method: string;
  path: string;
  body: unknown;
}

/** The fake REW's state; each test starts from {@link freshRew}. */
interface FakeRew {
  measureLevel: { value?: unknown; unit?: unknown } | 'error';
  generatorLevel: { value?: unknown; unit?: unknown } | 'error';
  /** Status REW answers to `PUT /spl-meter/{id}/configuration`. */
  splConfigStatus: number;
  measurements: Record<string, { title: string; uuid: string }>;
  sent: Sent[];
}

function freshRew(): FakeRew {
  return {
    measureLevel: { value: -12, unit: 'dBFS' },
    generatorLevel: { value: -20, unit: 'dBFS' },
    splConfigStatus: 200,
    measurements: {},
    sent: []
  };
}

let rewState: FakeRew = freshRew();

const GETS: Record<string, () => unknown> = {
  '/doc.json': () => ({ swagger: '2.0', info: { version: '0.9.9', title: 'REW REST API' }, paths: {} }),
  '/version': () => ({ message: '5.40 Beta 153 API 0.9.9' }),
  '/measurements': () => rewState.measurements,
  '/application/blocking': () => false,
  '/audio/driver': () => ({ driver: 'Java' }),
  '/audio/java/output-device': () => ({ device: 'Test Interface' }),
  '/audio/java/output-channel': () => ({ channel: 'R' }),
  '/audio/samplerate': () => ({ value: 48000, unit: 'Hz' }),
  '/measure/sweep/configuration': () => ({ startFrequency: 0, endFrequency: 20000, length: '256k' }),
  '/generator/signal': () => ({ signal: 'pinknoise' }),
  '/spl-meter/1/levels': () => ({ spl: 75, leq: 75, sel: 80, splWeighting: 'C' })
};

/** A sweep adds a measurement, as REW does in blocking mode. */
function addMeasurement(): void {
  const n = Object.keys(rewState.measurements).length + 1;
  rewState.measurements[String(n)] = { title: `Sweep ${n}`, uuid: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}` };
}

const server = setupServer(
  http.all(`${BASE}/*`, async ({ request }) => {
    const path = new URL(request.url).pathname;
    const method = request.method;
    const text = method === 'GET' ? '' : await request.text();
    let body: unknown = text;
    try { body = text ? JSON.parse(text) : undefined; } catch { /* plain text body */ }
    rewState.sent.push({ method, path, body });

    if (method === 'GET') {
      if (path === '/measure/level' || path === '/generator/level') {
        const level = path === '/measure/level' ? rewState.measureLevel : rewState.generatorLevel;
        return level === 'error'
          ? HttpResponse.json({ message: 'Audio not ready' }, { status: 500 })
          : HttpResponse.json(level);
      }
      const answer = GETS[path];
      return answer ? HttpResponse.json(answer() as Record<string, unknown>) : new HttpResponse(null, { status: 404 });
    }
    if (method === 'POST' && path === '/measure/level') {
      rewState.measureLevel = body as FakeRew['measureLevel'];
    }
    if (method === 'POST' && path === '/generator/level') {
      rewState.generatorLevel = body as FakeRew['generatorLevel'];
    }
    if (method === 'PUT' && path === '/spl-meter/1/configuration' && rewState.splConfigStatus !== 200) {
      return HttpResponse.json({ message: 'Meter busy' }, { status: rewState.splConfigStatus });
    }
    if (method === 'POST' && path === '/measure/command') {
      addMeasurement();
      return HttpResponse.json({ message: 'Measurement complete' }, { status: 200 });
    }
    return HttpResponse.json({ message: 'OK' }, { status: 200 });
  })
);

/** Requests that start sound: a sweep, Check levels or generator Play. */
function played(): Sent[] {
  return rewState.sent.filter(s =>
    (s.method === 'POST' && s.path === '/measure/command' && (s.body as { command?: string })?.command !== 'Cancel') ||
    (s.method === 'POST' && s.path === '/generator/command' && (s.body as { command?: string })?.command === 'Play')
  );
}

function mutations(): Sent[] {
  return rewState.sent.filter(s => s.method !== 'GET');
}

let rew: RewTestServer;

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
beforeEach(async () => {
  rewState = freshRew();
  rew = await startRewServer();
  await rew.callOk('rew_api_connect', {});
  rewState.sent = [];
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  await rew.close();
});
afterAll(() => server.close());

async function startSession(): Promise<string> {
  const started = await rew.callOk('rew_api_measurement_session', { action: 'start_session' });
  rewState.sent = [];
  return started.session_id as string;
}

describe('no tool input can set a sweep or generator level above the cap', () => {
  const inputs: Array<[string, string, Record<string, unknown>]> = [
    ['rew_api_measure configure', 'rew_api_measure', { action: 'configure', config: { level_db: -6 } }],
    ['rew_api_measure sweep', 'rew_api_measure', { action: 'sweep', config: { level_db: -6 } }],
    ['rew_api_generator set_level', 'rew_api_generator', { action: 'set_level', level_db: -6 }],
    ['rew_api_measure_workflow measure', 'rew_api_measure_workflow', { action: 'measure', measurement: { level_dbfs: -6 } }],
    ['rew_api_measure_workflow measure_sequence', 'rew_api_measure_workflow', { action: 'measure_sequence', measurement: { level_dbfs: -6 } }],
    ['rew_api_measure_workflow check_levels', 'rew_api_measure_workflow', { action: 'check_levels', measurement: { level_dbfs: -6 } }]
  ];

  it.each(inputs)('%s refuses -6 dBFS, names the cap and the variable, and sends REW nothing', async (_label, tool, args) => {
    const out = await rew.call(tool, args);
    expect(out.isError).toBe(true);
    expect(out.json.error_type).toBe('level_cap');
    expect(out.json.message).toContain('-12 dBFS');
    expect(out.json.message).toContain('REW_MAX_LEVEL_DBFS');
    expect(mutations()).toEqual([]);
  });

  it('accepts a level at the cap', async () => {
    const out = await rew.callOk('rew_api_generator', { action: 'set_level', level_db: -12 });
    expect(out.success).toBe(true);
    expect(rewState.generatorLevel).toEqual({ value: -12, unit: 'dBFS' });
  });

  it('REW_MAX_LEVEL_DBFS, read when the tool runs, raises the cap', async () => {
    vi.stubEnv('REW_MAX_LEVEL_DBFS', '-6');
    const out = await rew.callOk('rew_api_measure', { action: 'sweep', config: { level_db: -6 } });
    expect(out.success).toBe(true);
    expect(out.playback.level_dbfs).toBe(-6);
    expect(out.playback.cap_dbfs).toBe(-6);
    expect(played()).toHaveLength(1);
  });

  it('a cap variable that is not a number refuses before anything plays', async () => {
    vi.stubEnv('REW_MAX_LEVEL_DBFS', 'loud');
    const out = await rew.call('rew_api_measure', { action: 'sweep' });
    expect(out.isError).toBe(true);
    expect(out.json.error_type).toBe('configuration_error');
    expect(out.json.message).toContain('REW_MAX_LEVEL_DBFS');
    expect(played()).toEqual([]);
  });

  it('a cap variable above 0 dBFS is refused', async () => {
    vi.stubEnv('REW_MAX_LEVEL_DBFS', '6');
    const out = await rew.call('rew_api_generator', { action: 'start' });
    expect(out.isError).toBe(true);
    expect(out.json.error_type).toBe('configuration_error');
    expect(played()).toEqual([]);
  });

  it('calibrate_level never asks REW for more than the cap, and says the target needs more', async () => {
    vi.useFakeTimers();
    // The meter reads 50 dB SPL: reaching 75 would need -20 + 25 = +5 dBFS
    GETS['/spl-meter/1/levels'] = () => ({ spl: 50, leq: 50, sel: 55, splWeighting: 'C' });
    try {
      const pending = rew.callOk('rew_api_measure_workflow', { action: 'calibrate_level', measurement: { target_spl_db: 75 } });
      await vi.advanceTimersByTimeAsync(1500);
      const out = await pending;
      const levelsSent = rewState.sent
        .filter(s => s.method === 'POST' && s.path === '/generator/level')
        .map(s => (s.body as { value: number }).value);
      expect(Math.max(...levelsSent)).toBe(-12);
      expect(out.levels.recommendation).toContain("above this server's cap of -12 dBFS");
      expect(rewState.sent.at(-1)).toMatchObject({ path: '/generator/command', body: { command: 'Stop' } });
    } finally {
      GETS['/spl-meter/1/levels'] = () => ({ spl: 75, leq: 75, sel: 80, splWeighting: 'C' });
    }
  });

  it('SPL calibration refuses when the cap is below its -20 dBFS pink noise', async () => {
    vi.stubEnv('REW_MAX_LEVEL_DBFS', '-30');
    const out = await rew.call('rew_api_calibrate_spl', { action: 'start' });
    expect(out.isError).toBe(true);
    expect(out.json.message).toContain('-30 dBFS');
    expect(mutations()).toEqual([]);
  });
});

describe('before any sound starts, the level REW will use is read back and checked', () => {
  type Play = [string, string, Record<string, unknown>, 'measureLevel' | 'generatorLevel'];
  const plays: Play[] = [
    ['rew_api_measure sweep', 'rew_api_measure', { action: 'sweep' }, 'measureLevel'],
    ['rew_api_measure spl', 'rew_api_measure', { action: 'spl' }, 'measureLevel'],
    ['rew_api_generator start', 'rew_api_generator', { action: 'start' }, 'generatorLevel'],
    ['rew_api_measure_workflow measure', 'rew_api_measure_workflow', { action: 'measure' }, 'measureLevel'],
    ['rew_api_measure_workflow measure_sequence', 'rew_api_measure_workflow', { action: 'measure_sequence', sequence: { measurements: [{ name: 'A' }] } }, 'measureLevel'],
    ['rew_api_measurement_session measure', 'rew_api_measurement_session', { action: 'measure', channel: 'left' }, 'measureLevel']
  ];

  async function run(tool: string, args: Record<string, unknown>) {
    const withSession = tool === 'rew_api_measurement_session'
      ? { ...args, session_id: await startSession() }
      : args;
    return rew.call(tool, withSession);
  }

  it.each(plays)('%s refuses a level set in REW by hand above the cap', async (_label, tool, args, which) => {
    rewState[which] = { value: -3, unit: 'dBFS' };
    const out = await run(tool, args);
    expect(out.isError).toBe(true);
    expect(out.json.message).toContain('-3 dBFS');
    expect(out.json.message).toContain('-12 dBFS');
    expect(out.json.message).toContain('REW_MAX_LEVEL_DBFS');
    expect(played()).toEqual([]);
  });

  it.each(plays)('%s refuses when REW\'s level cannot be read', async (_label, tool, args, which) => {
    rewState[which] = 'error';
    const out = await run(tool, args);
    expect(out.isError).toBe(true);
    expect(out.json.message).toMatch(/could not read REW's (measurement|generator) level/);
    expect(played()).toEqual([]);
  });

  it.each(plays)('%s refuses a level REW reports in another unit', async (_label, tool, args, which) => {
    rewState[which] = { value: -40, unit: 'dBu' };
    const out = await run(tool, args);
    expect(out.isError).toBe(true);
    expect(out.json.message).toContain('not dBFS');
    expect(played()).toEqual([]);
  });

  it.each(plays)('%s refuses a level with no value', async (_label, tool, args, which) => {
    rewState[which] = { unit: 'dBFS' };
    const out = await run(tool, args);
    expect(out.isError).toBe(true);
    expect(out.json.message).toContain('as a number');
    expect(played()).toEqual([]);
  });

  it('workflow check_levels refuses when REW\'s measurement level reads back above the cap', async () => {
    // REW ignored the level it was sent
    server.use(http.post(`${BASE}/measure/level`, () => HttpResponse.json({ message: 'OK' })));
    rewState.measureLevel = { value: -3, unit: 'dBFS' };
    const out = await rew.call('rew_api_measure_workflow', { action: 'check_levels' });
    expect(out.isError).toBe(true);
    expect(played()).toEqual([]);
  });
});

describe('each audible result states the level, output and duration used', () => {
  it('a sweep states its level, REW\'s output and the sweep length in seconds', async () => {
    const out = await rew.callOk('rew_api_measure', { action: 'sweep' });
    expect(out.playback).toEqual({
      level_dbfs: -12,
      cap_dbfs: -12,
      output: 'Java driver, device "Test Interface", channel R',
      duration: 'one sweep of 256k samples, about 5.5 s at 48000 Hz'
    });
    expect(out.message).toContain('-12 dBFS');
  });

  it('spl says it plays a sweep, because it sends the same command', async () => {
    const out = await rew.callOk('rew_api_measure', { action: 'spl' });
    expect(played().map(s => s.body)).toEqual([{ command: 'SPL', parameters: [] }]);
    expect(out.message).toMatch(/^Sweep measurement/);
    expect(out.playback.duration).toContain('one sweep');
  });

  it('the generator states that it plays until stopped', async () => {
    const out = await rew.callOk('rew_api_generator', { action: 'start' });
    expect(out.playback).toMatchObject({ level_dbfs: -20, output: expect.stringContaining('Test Interface') });
    expect(out.playback.duration).toContain('until stopped');
  });

  it('SPL calibration, the workflow and the session state theirs', async () => {
    vi.useFakeTimers();
    const pending = rew.callOk('rew_api_calibrate_spl', { action: 'start' });
    await vi.advanceTimersByTimeAsync(3500);
    const calibration = await pending;
    expect(calibration.playback).toMatchObject({ level_dbfs: -20, duration: expect.stringContaining('until stopped') });
    vi.useRealTimers();

    const measured = await rew.callOk('rew_api_measure_workflow', { action: 'measure' });
    expect(measured.playback).toMatchObject({ level_dbfs: -12, duration: expect.stringContaining('256k') });

    const session = await rew.callOk('rew_api_measurement_session', { action: 'measure', channel: 'left', session_id: await startSession() });
    expect(session.playback).toMatchObject({ level_dbfs: -12, output: expect.stringContaining('channel R') });
  });
});

describe('the generator is stopped on every failure path', () => {
  it('SPL calibration stops the pink noise when REW refuses the meter configuration', async () => {
    vi.useFakeTimers();
    rewState.splConfigStatus = 500;
    const pending = rew.call('rew_api_calibrate_spl', { action: 'start' });
    await vi.advanceTimersByTimeAsync(3500);
    const out = await pending;
    expect(out.isError).toBe(true);
    const commands = rewState.sent
      .filter(s => s.path === '/generator/command')
      .map(s => (s.body as { command: string }).command);
    expect(commands).toEqual(['Play', 'Stop']);
  });

  it('workflow check_levels stops the generator when Check levels is refused', async () => {
    server.use(http.post(`${BASE}/measure/command`, () => HttpResponse.json({ message: 'no' }, { status: 500 })));
    const out = await rew.call('rew_api_measure_workflow', { action: 'check_levels' });
    expect(out.isError).toBe(true);
    expect(rewState.sent.filter(s => s.path === '/generator/command').map(s => s.body)).toEqual([{ command: 'Stop', parameters: [] }]);
  });
});

// ---------------------------------------------------------------------------
// Annotations
// ---------------------------------------------------------------------------

const AUDIBLE = [
  'rew_api_measure',
  'rew_api_generator',
  'rew_api_calibrate_spl',
  'rew_api_measure_workflow',
  'rew_api_measurement_session'
];

/** HTTP methods each REWApiClient method can send, directly or through another method. */
function clientMethodVerbs(): Map<string, Set<string>> {
  const source = readFileSync(join(HERE, 'api/rew-client.ts'), 'utf8');
  const starts = [...source.matchAll(/^ {2}(?:async )?(\w+)\s*(?:<[^>]*>)?\(/gm)];
  const direct = new Map<string, Set<string>>();
  const calls = new Map<string, Set<string>>();
  starts.forEach((m, i) => {
    const body = source.slice(m.index, starts[i + 1]?.index ?? source.length);
    const name = m[1];
    direct.set(name, new Set([...body.matchAll(/this\.request\(\s*'(GET|POST|PUT|DELETE)'/g)].map(v => v[1])));
    calls.set(name, new Set([...body.matchAll(/this\.(\w+)\(/g)].map(v => v[1]).filter(n => n !== name)));
  });
  const resolved = new Map<string, Set<string>>();
  const resolve = (name: string, seen: Set<string>): Set<string> => {
    const done = resolved.get(name);
    if (done) return done;
    const verbs = new Set(direct.get(name) ?? []);
    for (const callee of calls.get(name) ?? []) {
      if (!direct.has(callee) || seen.has(callee)) continue;
      for (const v of resolve(callee, new Set([...seen, callee]))) verbs.add(v);
    }
    resolved.set(name, verbs);
    return verbs;
  };
  for (const name of direct.keys()) resolve(name, new Set([name]));
  return resolved;
}

/** The source file of each registered tool, from src/tools/index.ts. */
function toolFiles(): Map<string, string> {
  const index = readFileSync(join(HERE, 'tools/index.ts'), 'utf8');
  const fileOf = new Map<string, string>();
  for (const m of index.matchAll(/import \{([^}]+)\} from '\.\/([\w-]+)\.js';/g)) {
    for (const name of m[1].split(',').map(n => n.trim())) fileOf.set(name, `${m[2]}.ts`);
  }
  const files = new Map<string, string>();
  for (const m of index.matchAll(/^\s+(rew_\w+): (\w+),?$/gm)) {
    const file = fileOf.get(m[2]);
    if (file) files.set(m[1], file);
  }
  return files;
}

/** A tool file and the src/tools modules it imports, recursively. */
function sourcesOf(file: string, seen = new Set<string>()): string {
  if (seen.has(file)) return '';
  seen.add(file);
  const text = readFileSync(join(HERE, 'tools', file), 'utf8');
  const local = [...text.matchAll(/from '\.\/([\w-]+)\.js'/g)].map(m => `${m[1]}.ts`);
  return text + local.map(f => sourcesOf(f, seen)).join('\n');
}

describe('every tool carries annotations that match what it does', () => {
  it('every registered tool has a title and the four hints', async () => {
    const { tools } = await rew.client.listTools();
    expect(tools.length).toBeGreaterThan(20);
    for (const tool of tools) {
      expect(tool.annotations, tool.name).toBeDefined();
      expect(tool.annotations?.title, tool.name).toBe(tool.title);
      expect(typeof tool.annotations?.readOnlyHint, tool.name).toBe('boolean');
      expect(typeof tool.annotations?.openWorldHint, tool.name).toBe('boolean');
      if (!tool.annotations?.readOnlyHint) {
        expect(typeof tool.annotations?.destructiveHint, tool.name).toBe('boolean');
        expect(typeof tool.annotations?.idempotentHint, tool.name).toBe('boolean');
      }
    }
  });

  it('no tool annotated read-only can send REW a POST, PUT or DELETE', async () => {
    const { tools } = await rew.client.listTools();
    const verbs = clientMethodVerbs();
    const mutating = new Set([...verbs].filter(([, v]) => v.has('POST') || v.has('PUT') || v.has('DELETE')).map(([n]) => n));
    expect(mutating.has('setMeasureLevel')).toBe(true);
    expect(mutating.has('deleteGroup')).toBe(true);
    const files = toolFiles();
    const readOnly = tools.filter(t => t.annotations?.readOnlyHint === true);
    expect(readOnly.length).toBeGreaterThan(5);
    for (const tool of readOnly) {
      const file = files.get(tool.name);
      expect(file, `${tool.name} has a source file`).toBeDefined();
      const called = [...sourcesOf(file!).matchAll(/\.(\w+)\(/g)].map(m => m[1]);
      expect(called.filter(name => mutating.has(name)), tool.name).toEqual([]);
    }
  });

  it('the tools that play sound say so, and are neither read-only nor idempotent', async () => {
    const { tools } = await rew.client.listTools();
    const byName = new Map(tools.map(t => [t.name, t]));
    for (const name of AUDIBLE) {
      const tool = byName.get(name)!;
      expect(tool.annotations, name).toMatchObject({ readOnlyHint: false, idempotentHint: false, openWorldHint: true });
      expect(tool.description, name).toContain('Plays sound');
      expect(tool.description, name).toContain('REW_MAX_LEVEL_DBFS');
    }
    expect(tools.filter(t => t.annotations?.openWorldHint).map(t => t.name).sort()).toEqual([...AUDIBLE].sort());
  });

  it('the group delete is destructive; analysis tools are read-only', async () => {
    const { tools } = await rew.client.listTools();
    const byName = new Map(tools.map(t => [t.name, t]));
    expect(byName.get('rew_api_groups')?.annotations?.destructiveHint).toBe(true);
    for (const name of ['rew_analyze_room', 'rew_analyze_room_modes', 'rew_compare_measurements', 'rew_api_list_measurements']) {
      expect(byName.get(name)?.annotations?.readOnlyHint, name).toBe(true);
    }
  });
});
