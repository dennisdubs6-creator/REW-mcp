/**
 * Ticket fr-06: install. `doctor` reads only and says what to do, `init`
 * changes only what it was asked to, and the demo room is always called what
 * it is.
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { doctor, runChecks } from '../../cli/doctor.js';
import { claudeDesktopConfigPath, entryFile, init, nodeCommand, writeConfig } from '../../cli/init.js';
import { runCommand } from '../../cli/index.js';
import { buildFrequencyResponse, nullAt, startRewServer, type RewTestServer, type ToolJson } from '../../test-support/index.js';

const REW = 'http://127.0.0.1:4735';
const requests: string[] = [];
const mockRew = setupServer();
beforeAll(() => {
  mockRew.listen({ onUnhandledRequest: 'error' });
  mockRew.events.on('request:start', ({ request }) => { requests.push(request.method); });
});
afterEach(() => { mockRew.resetHandlers(); requests.length = 0; });
afterAll(() => mockRew.close());

function runningRew(calFile: string): void {
  mockRew.use(
    http.get(`${REW}/doc.json`, () => HttpResponse.json({ swagger: '2.0', info: { version: '0.9.9' }, paths: {} })),
    http.get(`${REW}/version`, () => HttpResponse.json({ message: '5.40 Beta 153 API 0.9.9' })),
    http.get(`${REW}/measurements`, () => HttpResponse.json({})),
    http.get(`${REW}/application/blocking`, () => HttpResponse.json(false)),
    http.get(`${REW}/audio/driver`, () => HttpResponse.json({ driver: 'Java' })),
    http.get(`${REW}/audio/java/input-device`, () => HttpResponse.json({ device: 'UMIK-1' })),
    http.get(`${REW}/audio/input-cal`, () => HttpResponse.json({ calDataAllInputs: { calFilePath: calFile } }))
  );
}

describe('doctor', () => {
  it('reads REW and nothing else, and reports what is there', async () => {
    runningRew('/cal/7012345.txt');
    const lines: string[] = [];
    expect(await doctor(l => lines.push(l))).toBe(0);
    const text = lines.join('\n');
    expect(text).toMatch(/REW 5\.40 Beta 153 answers/);
    expect(text).toMatch(/UMIK-1/);
    expect(text).toMatch(/ok .*calibration file/);
    expect(text).not.toContain('7012345');
    expect(new Set(requests)).toEqual(new Set(['GET']));
  });

  it('warns about a missing calibration file without failing', async () => {
    runningRew('No cal file');
    const check = (await runChecks()).find(c => /calibration/.test(c.what));
    expect(check).toMatchObject({ status: 'warn', fix: expect.stringMatching(/Cal files/) });
    expect(await doctor(() => undefined)).toBe(0);
  });

  it('fails with what to do when REW does not answer', async () => {
    mockRew.use(http.get(`${REW}/*`, () => HttpResponse.error()));
    const lines: string[] = [];
    expect(await doctor(l => lines.push(l))).toBe(1);
    expect(lines.join('\n')).toMatch(/FAIL REW does not answer[\s\S]*Preferences → API[\s\S]*rew_demo_room/);
  });
});

describe('init', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rew-init-'));
    file = path.join(dir, 'nested', 'claude_desktop_config.json');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (text: string): void => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const read = (): ToolJson => JSON.parse(fs.readFileSync(file, 'utf8'));
  const write = (...extra: string[]): { code: number; text: string } => {
    const lines: string[] = [];
    const code = init(['--write', '--config', file, ...extra], l => lines.push(l));
    return { code, text: lines.join('\n') };
  };

  it('prints and changes nothing without --write', () => {
    const lines: string[] = [];
    expect(init(['--config', file], l => lines.push(l))).toBe(0);
    expect(lines.join('\n')).toContain('claude mcp add rew-mcp');
    expect(fs.existsSync(file)).toBe(false);
  });

  it('adds the server beside what is there, with a backup', () => {
    put(JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x' } } }));
    expect(write().code).toBe(0);
    expect(read()).toEqual({ theme: 'dark', mcpServers: { other: { command: 'x' }, 'rew-mcp': { command: nodeCommand(), args: [entryFile()] } } });
    const backups = fs.readdirSync(path.dirname(file)).filter(f => f.includes('before-rew-mcp'));
    expect(backups).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(path.dirname(file), backups[0]), 'utf8')).mcpServers).toEqual({ other: { command: 'x' } });
    // Again: already there, nothing written
    expect(write().text).toMatch(/already has this server/);
    expect(fs.readdirSync(path.dirname(file)).filter(f => f !== path.basename(file))).toEqual(backups);
  });

  it('makes a new file where there is none', () => {
    expect(write().code).toBe(0);
    expect(read().mcpServers['rew-mcp'].args).toEqual([entryFile()]);
  });

  it('leaves a different rew-mcp alone unless told, and then keeps its other settings', () => {
    put(JSON.stringify({ mcpServers: { 'rew-mcp': { command: 'npx', args: ['rew-mcp'], env: { REW_MAX_LEVEL_DBFS: '-20' } } } }));
    expect(write().text).toMatch(/--replace/);
    expect(read().mcpServers['rew-mcp'].command).toBe('npx');
    write('--replace');
    expect(read().mcpServers['rew-mcp']).toEqual({ command: nodeCommand(), args: [entryFile()], env: { REW_MAX_LEVEL_DBFS: '-20' } });
  });

  it('never takes an option for a file name', () => {
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      for (const args of [['--config', '--write'], ['--write', '--config', '--replace'], ['--write', '--config'], ['--write', '--config', file, '--config', file], ['--wrte']]) {
        expect(init(args, () => undefined)).toBe(1);
      }
      expect(fs.readdirSync(dir)).toEqual([]);
    } finally {
      process.chdir(cwd);
    }
  });

  it('writes through a link, and refuses one that leads nowhere', () => {
    const real = path.join(dir, 'real.json');
    fs.writeFileSync(real, '{}');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.symlinkSync(real, file);
    expect(write().code).toBe(0);
    expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
    expect(JSON.parse(fs.readFileSync(real, 'utf8')).mcpServers).toHaveProperty('rew-mcp');
    fs.rmSync(real);
    expect(write().code).toBe(1);
    expect(fs.existsSync(real)).toBe(false);
  });

  it('never overwrites a file it cannot read', () => {
    for (const text of ['{ "mcpServers": ', '[]', '{"mcpServers": 3}']) {
      put(text);
      expect(write().code).toBe(1);
      expect(fs.readFileSync(file, 'utf8')).toBe(text);
    }
    expect(() => writeConfig(file, { command: 'node', args: [] }, true)).toThrow(/not changed/);
  });

  it('names Node by the path the shell finds it at, when that is the same Node', () => {
    const real = path.join(dir, 'Cellar', 'node');
    fs.mkdirSync(path.dirname(real), { recursive: true });
    fs.writeFileSync(real, '');
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.symlinkSync(real, path.join(bin, 'node'));
    expect(nodeCommand(real, ['relative', bin].join(path.delimiter))).toBe(path.join(bin, 'node'));
    expect(nodeCommand(real, '/nowhere')).toBe(real);
  });

  it('knows no configuration file on Linux', () => {
    expect(claudeDesktopConfigPath('linux', {})).toBeUndefined();
    expect(claudeDesktopConfigPath('win32', { APPDATA: 'C:\\a' })).toContain('claude_desktop_config.json');
  });
});

describe('the command line', () => {
  it('starts the server only without a command', async () => {
    expect(await runCommand([])).toBeUndefined();
  });
});

describe('the demo room', () => {
  let rew: RewTestServer;
  beforeEach(async () => { rew = await startRewServer(); });
  afterEach(async () => rew.close());
  const codes = (out: ToolJson): string[] => out.confidence_limitations.map((l: ToolJson) => l.code);

  it('runs the whole loop with no REW, and every result says it is synthetic', async () => {
    const demo = await rew.callOk('rew_demo_room');
    const [left, right] = demo.measurements.map((m: ToolJson) => m.measurement_id);
    const { room_dimensions } = demo;
    const checkup = await rew.callOk('rew_checkup', { left_measurement_id: left, right_measurement_id: right, room_dimensions });
    expect(checkup.findings.length).toBeGreaterThan(3);
    const treated = (await rew.callOk('rew_demo_room', { treatment: 'treated' })).measurements[0].measurement_id;
    const proof = await rew.callOk('rew_optimize_room', { action: 'validate_treatment', pre_measurement_id: left, measurement_id: treated });
    expect(proof.counts.decay_shorter).toBeGreaterThan(3);
    expect(proof.counts.decay_longer).toBe(0);
    const others = [
      await rew.callOk('rew_analyze_room', { measurement_id: left, room_dimensions }),
      await rew.callOk('rew_analyze_room_modes', { measurement_id: left, room_dimensions }),
      await rew.callOk('rew_analyze_decay', { measurement_id: left }),
      await rew.callOk('rew_analyze_impulse', { measurement_id: left, room_dimensions }),
      await rew.callOk('rew_compare_measurements', { measurement_ids: [left, right], comparison_type: 'lr_symmetry' }),
      await rew.callOk('rew_compare_to_target', { measurement_id: left, target_type: 'flat' }),
      await rew.callOk('rew_optimize_room', { action: 'get_recommendation', measurement_id: left }),
      await rew.callOk('rew_optimize_room', { action: 'check_progress', measurement_id: left })
    ];
    expect(codes(checkup).filter(c => c === 'synthetic_demo')).toHaveLength(1);
    for (const out of [checkup, proof, ...others]) expect(codes(out)).toContain('synthetic_demo');
  });

  it('is named when only the other speaker of an experiment is synthetic', async () => {
    const real = await rew.ingest(buildFrequencyResponse({ features: [nullAt(100, 12, 4)] }));
    const { measurements, room_dimensions } = await rew.callOk('rew_demo_room');
    const out = await rew.callOk('rew_optimize_room', {
      action: 'propose_experiment', measurement_id: real, target_frequency_hz: 100, room_dimensions, other_speaker_measurement_id: measurements[1].measurement_id
    });
    expect(out.confidence_limitations.find((l: ToolJson) => l.code === 'synthetic_demo').detail).toContain(measurements[1].measurement_id);
  });

  it('shows the reflections its geometry has', async () => {
    const { measurements, room_dimensions } = await rew.callOk('rew_demo_room');
    const impulse = await rew.callOk('rew_analyze_impulse', { measurement_id: measurements[0].measurement_id, room_dimensions });
    const found = new Set(impulse.early_reflections.flatMap((r: ToolJson) => (r.surface_candidates ?? []).map((s: ToolJson) => s.surface)));
    for (const surface of ['floor', 'front_wall', 'left_wall', 'right_wall']) expect(found).toContain(surface);
  });

  it('is the same every time, changes when a speaker moves, and stays in the room', async () => {
    const a = await rew.callOk('rew_demo_room');
    const b = await rew.callOk('rew_demo_room');
    const compare = (x: string, y: string) => rew.callOk('rew_compare_measurements', { measurement_ids: [x, y], comparison_type: 'before_after', frequency_range_hz: [20, 200] });
    const [first, again] = [a.measurements[0].measurement_id, b.measurements[0].measurement_id];
    expect((await compare(first, again)).frequency_band_analysis.every((x: ToolJson) => x.range_delta_db === 0)).toBe(true);
    const moved = await rew.callOk('rew_demo_room', { speaker_positions: { L: { from_left: 1.3, from_front: 1.1, from_floor: 1.15 } } });
    expect(moved.room_dimensions.positions.speakers.L.from_front).toBe(1.1);
    expect((await compare(first, moved.measurements[0].measurement_id)).frequency_band_analysis.some((x: ToolJson) => x.range_delta_db !== 0)).toBe(true);
    expect((await rew.call('rew_demo_room', { speaker_positions: { L: { from_left: 9, from_front: 1, from_floor: 1 } } })).isError).toBe(true);
  });

  it('an average of demo measurements is still called synthetic', async () => {
    const { measurements } = await rew.callOk('rew_demo_room');
    const avg = await rew.callOk('rew_average_measurements', { measurement_ids: measurements.map((m: ToolJson) => m.measurement_id) });
    const out = await rew.callOk('rew_analyze_room', { measurement_id: avg.averaged_measurement_id });
    expect(codes(out)).toContain('synthetic_demo');
  });
});
