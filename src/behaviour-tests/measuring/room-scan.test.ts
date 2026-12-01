/**
 * Room scan ticket 01: a phone scan and three clicks in place of a tape
 * measure (.scratch/room-scan/spec.md).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { scannedReflections } from '../../analysis/room-geometry.js';
import type { RoomPlane } from '../../types/index.js';
import { buildImpulseResponse, startRewServer, type RewTestServer, type ToolJson } from '../../test-support/index.js';
import { boxRoom, buildRoomScan, glbFile, objFile, plyFile, type ScanFixture, type ScanFixtureSpec } from '../../test-support/room-scan.js';

const C = 343;

let rew: RewTestServer;
let dir: string;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rew-scan-'));
  process.env.REW_NOTEBOOK_DIR = path.join(dir, 'notebook');
  rew = await startRewServer();
});
afterEach(async () => {
  delete process.env.REW_NOTEBOOK_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
  await rew.close();
});

const L: [number, number, number] = [0.9, 0.8, 1.15];
const R: [number, number, number] = [2.1, 0.8, 1.15];
const MIC: [number, number, number] = [1.5, 2.0, 1.2];

/**
 * 3.0 wide, 4.0 long, 2.5 high. In its front half a control room's shell: a
 * front panel 0.2 m off the wall and two side panels that open towards the
 * rear, 0.45 m off the side walls in front and 0.25 m at their rear end.
 */
const PANEL_TILT_DEG = (Math.atan2(0.2, 1.6) * 180) / Math.PI;
const ROOM: ScanFixtureSpec = {
  rectangles: [
    ...boxRoom(3, 4, 2.5),
    { corner: [0.45, 0.2, 0], u: [2.1, 0, 0], w: [0, 0, 2.5] },
    { corner: [0.45, 0.2, 0], u: [-0.2, 1.6, 0], w: [0, 0, 2.5] },
    { corner: [2.55, 0.2, 0], u: [0.2, 1.6, 0], w: [0, 0, 2.5] }
  ],
  points: { L, R, listener: MIC }
};

const write = (name: string, data: Buffer): string => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, data);
  return file;
};
const scan = (args: Record<string, unknown>): Promise<ToolJson> => rew.callOk('rew_room_scan', args);
const tryScan = (args: Record<string, unknown>) => rew.call('rew_room_scan', args);

async function place(fixture: ScanFixture, file: string, more: Record<string, unknown> = {}): Promise<ToolJson> {
  const { scan_id, up_axis } = await scan({ action: 'import', file_path: file });
  const { listener, ...speakers } = fixture.points;
  return scan({ action: 'place', file_path: file, scan_id, up_axis, points: { listener, speakers }, ...more });
}

const tilt = (surface: ToolJson): number => {
  const [a, b] = surface.corners;
  return (Math.atan2(Math.abs(b.from_left - a.from_left), Math.abs(b.from_front - a.from_front)) * 180) / Math.PI;
};

describe('what a scan gives', () => {
  it.each(['y', 'z'] as const)('finds the box behind the panels, the panels and the positions (%s up, turned, noisy)', async upAxis => {
    const fixture = buildRoomScan({ ...ROOM, upAxis });
    const out = await place(fixture, write('room.obj', objFile(fixture)), { move_side: { front_wall: 0.2 } });
    expect(out.up_axis).toBe(upAxis);
    expect(out.dimensions_m.width).toBeCloseTo(3, 1);
    expect(out.dimensions_m.length).toBeCloseTo(4, 1);
    expect(out.dimensions_m.height).toBeCloseTo(2.5, 1);
    for (const [key, truth] of [['length', 4], ['width', 3], ['height', 2.5]] as const) expect(Math.abs(out.dimensions_m[key] - truth)).toBeLessThan(0.02);
    for (const [got, [x, y, z]] of [[out.positions_m.speakers.L, L], [out.positions_m.speakers.R, R], [out.positions_m.listener, MIC]]) {
      expect(Math.abs(got.from_left - x)).toBeLessThan(0.02);
      expect(Math.abs(got.from_front - y)).toBeLessThan(0.02);
      expect(Math.abs(got.from_floor - z)).toBeLessThan(0.02);
    }
    const panels = out.room_dimensions.surfaces.filter((s: ToolJson) => s.id.startsWith('upright_surface') && Math.abs(tilt(s) - PANEL_TILT_DEG) < 1);
    expect(panels).toHaveLength(2);
  });

  it('reads every format to the same room', async () => {
    const fixture = buildRoomScan(ROOM);
    const files = {
      'a.obj': objFile(fixture),
      'b.ply': plyFile(fixture, 'ascii'),
      'c.ply': plyFile(fixture, 'binary_little_endian'),
      'd.ply': plyFile(fixture, 'binary_big_endian'),
      'e.glb': glbFile(fixture)
    };
    for (const [name, data] of Object.entries(files)) {
      const out = await place(fixture, write(name, data), { move_side: { front_wall: 0.2 } });
      expect(out.up_axis, name).toBe('y');
      expect(Math.abs(out.dimensions_m.length - 4), name).toBeLessThan(0.02);
      expect(out.surfaces, name).toHaveLength(9);
    }
  });

  it('is the same when the app writes its triangles the other way round', async () => {
    const fixture = buildRoomScan({ ...ROOM, flipped: true, noiseM: 0 });
    const out = await place(fixture, write('room.obj', objFile(fixture)), { move_side: { front_wall: 0.2 } });
    expect(Math.abs(out.dimensions_m.width - 3)).toBeLessThan(0.02);
    expect(out.sides).toMatchObject({ left_wall: 'surface', rear_wall: 'surface', ceiling: 'surface' });
  });

  it('does not take the next room, seen through a door, for this one', async () => {
    const rectangles = [
      ...boxRoom(3, 4, 2.5).slice(0, 5),
      // The right wall with a 0.9 m door, and the far wall of the hall behind it
      { corner: [3, 0, 0], u: [0, 2.6, 0], w: [0, 0, 2.5] },
      { corner: [3, 3.5, 0], u: [0, 0.5, 0], w: [0, 0, 2.5] },
      { corner: [3, 2.6, 2], u: [0, 0.9, 0], w: [0, 0, 0.5] },
      { corner: [4.6, 1, 0], u: [0, 3, 0], w: [0, 0, 2.5] }
    ] as ScanFixtureSpec['rectangles'];
    const fixture = buildRoomScan({ ...ROOM, rectangles });
    const out = await place(fixture, write('room.obj', objFile(fixture)));
    expect(Math.abs(out.dimensions_m.width - 3)).toBeLessThan(0.02);
  });

  it('names the other wall a side could be, and takes it when told', async () => {
    // A window niche: 0.25 m deep, a third of the rear wall
    const rectangles = [
      ...boxRoom(3, 4, 2.5).filter((_, i) => i !== 3),
      { corner: [0, 4, 0], u: [1, 0, 0], w: [0, 0, 2.5] },
      { corner: [2, 4, 0], u: [1, 0, 0], w: [0, 0, 2.5] },
      { corner: [1, 4.25, 0], u: [1, 0, 0], w: [0, 0, 2.5] }
    ] as ScanFixtureSpec['rectangles'];
    const fixture = buildRoomScan({ ...ROOM, rectangles });
    const file = write('room.obj', objFile(fixture));
    const out = await place(fixture, file);
    expect(Math.abs(out.dimensions_m.length - 4.25)).toBeLessThan(0.02);
    expect(out.notes.join()).toMatch(/rear wall could be: .*0\.2[45] m further in \(move_side -0\.2[45]\)/);
    const moved = await place(fixture, file, { move_side: { rear_wall: -0.25 } });
    expect(Math.abs(moved.dimensions_m.length - 4)).toBeLessThan(0.02);
    expect(moved.notes.join()).not.toContain('rear wall');
  });

  it('scales a scan that is not in true metres to one known dimension, and says by how much', async () => {
    const fixture = buildRoomScan({ ...ROOM, scale: 1.06 });
    const out = await place(fixture, write('room.obj', objFile(fixture)), { move_side: { front_wall: 0.2 }, known: { dimension: 'width', metres: 3 } });
    expect(Math.abs(out.dimensions_m.length - 4)).toBeLessThan(0.02);
    expect(Math.abs(out.positions_m.listener.from_front - 2)).toBeLessThan(0.02);
    expect(out.scaled.factor).toBeCloseTo(1 / 1.06, 2);
    expect(out.notes.join()).toContain('rarely this far out');
  });

  it('takes move_side in true metres on the known dimension too', async () => {
    const fixture = buildRoomScan({ ...ROOM, scale: 0.7 });
    const out = await place(fixture, write('room.obj', objFile(fixture)), { move_side: { front_wall: 0.2 }, known: { dimension: 'length', metres: 4 } });
    expect(out.dimensions_m.length).toBeCloseTo(4, 2);
    expect(Math.abs(out.dimensions_m.width - 3)).toBeLessThan(0.02);
    expect(Math.abs(out.positions_m.speakers.L.from_front - 0.8)).toBeLessThan(0.02);
  });

  it('says which side it did not find instead of making one up', async () => {
    const fixture = buildRoomScan({ ...ROOM, rectangles: boxRoom(3, 4, 2.5).filter((_, i) => i !== 1) });
    const out = await place(fixture, write('room.obj', objFile(fixture)));
    expect(out.sides).toMatchObject({ ceiling: 'scan_extent', floor: 'surface' });
    expect(out.notes.join()).toContain('No ceiling was found');
  });

  it('writes a page that carries the scan and asks for nothing from a network', async () => {
    const file = write('room.obj', objFile(buildRoomScan(ROOM)));
    const out = await scan({ action: 'import', file_path: file });
    const html = fs.readFileSync(out.page_path, 'utf8');
    expect(html).toContain(out.scan_id);
    // The page's text names the axis it was drawn with, and place does not guess it again
    expect(html).toContain('"up":1');
    expect(fs.readFileSync((await scan({ action: 'import', file_path: file, up_axis: 'z' })).page_path, 'utf8')).toContain('"up":2');
    const missing = await tryScan({ action: 'place', file_path: file, scan_id: out.scan_id, points: { listener: MIC, speakers: { L } } });
    expect(missing.json.message).toContain('up_axis');
    expect(html).not.toMatch(/https?:/);
    fs.writeFileSync(out.page_path, 'my notes');
    expect((await tryScan({ action: 'import', file_path: file })).json.error_type).toBe('file_exists');
    expect(fs.readFileSync(out.page_path, 'utf8')).toBe('my notes');
  });

  it('refuses points from another scan, and files it cannot use', async () => {
    const fixture = buildRoomScan(ROOM);
    const good = write('room.obj', objFile(fixture));
    const { listener, ...speakers } = fixture.points;
    const points = { listener, speakers };
    expect((await tryScan({ action: 'place', file_path: good, scan_id: 'ffffffffffff', up_axis: 'y', points })).json.error_type).toBe('different_scan');
    const binary = plyFile(fixture, 'binary_little_endian');
    for (const [name, data] of [['cut.ply', binary.subarray(0, binary.length / 2)], ['room.usdz', Buffer.from('x')], ['points.obj', Buffer.from('v 0 0 0\nv 1 0 0\n')], ['bad.glb', Buffer.from('nothing of the kind here')]] as const) {
      const out = await tryScan({ action: 'import', file_path: write(name, Buffer.from(data)) });
      expect(out.json, name).toMatchObject({ status: 'error', error_type: 'scan_unusable' });
    }
    expect((await tryScan({ action: 'import', file_path: path.join(dir, 'none.obj') })).json.error_type).toBe('file_not_found');
  });
});

describe('reflections off what was scanned', () => {
  /** The speaker's image in the left panel, by hand: a line through (0.45, 0.2) along (-0.2, 1.6). */
  const panelDelayMs = (() => {
    const length = Math.hypot(0.2, 1.6);
    const n = [1.6 / length, 0.2 / length];
    const d = (L[0] - 0.45) * n[0] + (L[1] - 0.2) * n[1];
    const image = [L[0] - 2 * d * n[0], L[1] - 2 * d * n[1]];
    const direct = Math.hypot(L[0] - MIC[0], L[1] - MIC[1], L[2] - MIC[2]);
    return ((Math.hypot(image[0] - MIC[0], image[1] - MIC[1], L[2] - MIC[2]) - direct) / C) * 1000;
  })();

  it('names the angled panel a reflection comes from, where a box has the wall behind it', async () => {
    const fixture = buildRoomScan(ROOM);
    const { room_dimensions } = await place(fixture, write('room.obj', objFile(fixture)), { move_side: { front_wall: 0.2 } });
    const id = await rew.ingest(buildImpulseResponse({
      t60Seconds: 0.3, tailLevelDb: -60, noiseFloorDb: -90, durationSeconds: 0.5, speakerId: 'L', reflections: [{ delayMs: panelDelayMs, levelDb: -4 }]
    }));
    const out = await rew.callOk('rew_analyze_impulse', { measurement_id: id, room_dimensions });
    const [best] = out.early_reflections[0].surface_candidates;
    expect(best.surface).toMatch(/^upright_surface_/);
    expect(Math.abs(best.residual_ms)).toBeLessThan(0.06);
    expect(best.reflection_point.from_left).toBeGreaterThan(0.25);
    expect(best.reflection_point.from_left).toBeLessThan(0.45);
    expect(out.early_reflections[0].likely_source.reasoning).toContain('room scan');
    expect(out.confidence_limitations.find((l: ToolJson) => l.code === 'geometry_predicted').detail).toContain('room scan');
    const demo = await rew.callOk('rew_demo_room');
    const checkup = await rew.callOk('rew_checkup', { left_measurement_id: demo.measurements[0].measurement_id, room_dimensions });
    expect(checkup.confidence_limitations.filter((l: ToolJson) => l.code === 'geometry_predicted').map((l: ToolJson) => l.detail)).toEqual([expect.stringContaining('room scan')]);
    // The wall behind the panel is hidden by it
    expect(out.early_reflections[0].surface_candidates.map((c: ToolJson) => c.surface)).not.toContain('left_wall');

    const box = { ...room_dimensions, surfaces: undefined };
    const asBox = await rew.callOk('rew_analyze_impulse', { measurement_id: id, room_dimensions: JSON.parse(JSON.stringify(box)) });
    expect(asBox.early_reflections[0].surface_candidates).toEqual([]);
  });
});

describe('a speaker near a scanned wall', () => {
  const wall = (x: number, id: string): RoomPlane => ({
    id, corners: [{ x, y: 0, z: 0 }, { x, y: 4, z: 0 }, { x, y: 4, z: 2.5 }, { x, y: 0, z: 2.5 }]
  });
  it.each([[0.095, ['left_wall']], [0.07, []]])('keeps the reflection of one %d m away only when it can be told from the direct sound', (from, expected) => {
    const found = scannedReflections({ x: from, y: 2, z: 1.2 }, { x: from + 1, y: 2, z: 1.2 }, [wall(0, 'left_wall')]);
    expect(found.map(r => r.surface)).toEqual(expected);
  });
});

describe('a layout given once', () => {
  const GIVEN = {
    length: 5, width: 4, height: 2.5, unit: 'm',
    positions: { listener: { from_left: 2, from_front: 3, from_floor: 1.2 }, speakers: { L: { from_left: 1.2, from_front: 0.6, from_floor: 1.2 } } }
  };
  const measured = (): Promise<string> => rew.ingest(buildImpulseResponse({ t60Seconds: 0.3, durationSeconds: 0.5, speakerId: 'L', reflections: [{ delayMs: 3, levelDb: -4 }] }));

  it('is used by name after a restart, and gives what the numbers give', async () => {
    const fixture = buildRoomScan(ROOM);
    const file = write('room.obj', objFile(fixture));
    const placed = await place(fixture, file);
    const saved = await place(fixture, file, { save_as: 'studio' });
    expect(saved.room_dimensions).toEqual({ saved: 'studio' });
    await rew.close();
    rew = await startRewServer();
    const id = await measured();
    const byName = await rew.callOk('rew_analyze_impulse', { measurement_id: id, room_dimensions: { saved: 'studio' } });
    const byNumbers = await rew.callOk('rew_analyze_impulse', { measurement_id: id, room_dimensions: placed.room_dimensions });
    expect(byName).toEqual(byNumbers);
    expect(byName.room_positions_used.speaker_id).toBe('L');
  });

  it('can be typed once instead of scanned', async () => {
    await rew.callOk('rew_notebook', { action: 'save_layout', room: 'studio', room_dimensions: GIVEN });
    const out = await rew.callOk('rew_analyze_impulse', { measurement_id: await measured(), room_dimensions: { saved: 'studio' } });
    expect(out.room_positions_used.speaker).toEqual(GIVEN.positions.speakers.L);
    const open = await rew.callOk('rew_notebook', { action: 'open', room: 'studio' });
    expect(open.saved_layout).toMatchObject({ source: 'given', changes_since: [] });
  });

  it('is questioned once a change is logged after it, until the user says nothing moved or it is saved again', async () => {
    await rew.callOk('rew_notebook', { action: 'save_layout', room: 'studio', room_dimensions: GIVEN });
    await rew.callOk('rew_notebook', { action: 'log', room: 'studio', entry: 'change', text: 'moved L back 10 cm' });
    const id = await measured();
    const refused = await rew.call('rew_analyze_impulse', { measurement_id: id, room_dimensions: { saved: 'studio' } });
    expect(refused.json).toMatchObject({ error_type: 'validation_error', message: expect.stringContaining('moved L back 10 cm') });
    await rew.callOk('rew_analyze_impulse', { measurement_id: id, room_dimensions: { saved: 'studio', unmoved: true } });
    await rew.callOk('rew_notebook', { action: 'save_layout', room: 'studio', room_dimensions: GIVEN });
    await rew.callOk('rew_analyze_impulse', { measurement_id: id, room_dimensions: { saved: 'studio' } });
  });

  it('is never guessed: an unknown room, the notebook off and a mix of both are refused', async () => {
    const id = await measured();
    const ask = async (room_dimensions: unknown): Promise<string> => (await rew.call('rew_analyze_impulse', { measurement_id: id, room_dimensions })).json.message;
    expect(await ask({ saved: 'elsewhere' })).toContain('no layout is saved for room "elsewhere"');
    expect(await ask({ saved: 'studio', length: 5 })).toContain('nothing else');
    delete process.env.REW_NOTEBOOK_DIR;
    expect(await ask({ saved: 'studio' })).toContain('REW_NOTEBOOK_DIR');
  });

  it('is advertised beside the numbers on every tool that takes the room', async () => {
    const { tools } = await rew.client.listTools();
    for (const name of ['rew_checkup', 'rew_analyze_room', 'rew_analyze_room_modes', 'rew_analyze_impulse', 'rew_optimize_room']) {
      const room = (tools.find(t => t.name === name)?.inputSchema.properties as ToolJson).room_dimensions;
      expect(room.anyOf, name).toHaveLength(2);
      expect(room.anyOf[0].required).toContain('unit');
      expect(room.anyOf[1].required).toEqual(['saved']);
    }
    // Every reference in every advertised schema leads somewhere
    for (const { name, inputSchema } of tools) {
      for (const [, pointer] of JSON.stringify(inputSchema).matchAll(/"\$ref":"#\/([^"]*)"/g)) {
        expect(pointer.split('/').reduce<ToolJson>((at, key) => at?.[key], inputSchema), `${name} #/${pointer}`).toBeDefined();
      }
    }
  });
});
