/**
 * Tool: rew_room_scan
 *
 * A phone scan of the room in place of a tape measure. `import` reads the
 * scan, finds its flat surfaces and writes a page to click the speakers and the
 * microphone on; `place` turns those clicks into the room_dimensions every
 * analysis tool takes, and can save it so it is given once.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import { NotebookError, ROOM_NAME_PATTERN, notebookRoot, saveLayout } from '../notebook/notebook.js';
import { ScanError } from '../room-scan/mesh-file.js';
import { PAGE_MARKER, placePage } from '../room-scan/place-page.js';
import { placeRoom, readRoomScan, round, surfaceSize, type PlacedRoom, type RoomScan } from '../room-scan/scan-room.js';
import { dot, type Vec3 } from '../room-scan/surfaces.js';
import type { ToolResponse } from '../types/index.js';
import { PLACEABLE_SPEAKER_IDS, RoomDimensionsInputSchema, pointInUnit, type RoomDimensionsInput } from './room-dimensions.js';

/** Larger than a phone's scan of one room. */
const MAX_FILE_BYTES = 300 * 1024 * 1024;

const ScanPointSchema = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const outward = (): z.ZodOptional<z.ZodNumber> => z.number().min(-3).max(3).optional();

export const RoomScanInputSchema = z.object({
  action: z.enum(['import', 'place']).describe('import (read the scan and write the page to click on); place (the points clicked, into room_dimensions)'),
  file_path: z.string().refine(p => path.isAbsolute(p), 'must be an absolute path')
    .describe('The scan on this computer: a mesh in PLY, OBJ or GLB format, in metres, from any phone scanning app'),
  up_axis: z.enum(['y', 'z']).optional().describe('Which axis of the file is up. import: found from the scan; give it when the page shows the room on its side. place: from the text the page made, like scan_id'),
  scan_id: z.string().optional().describe('place: scan_id from the text the page made'),
  points: z.object({
    listener: ScanPointSchema,
    speakers: z.object(Object.fromEntries(PLACEABLE_SPEAKER_IDS.map(id => [id, ScanPointSchema.optional()])) as Record<(typeof PLACEABLE_SPEAKER_IDS)[number], z.ZodOptional<typeof ScanPointSchema>>).strict()
      .refine(s => Object.values(s).some(p => p !== undefined), 'give at least one speaker')
  }).strict().optional().describe('place: points exactly as in the text the page made, in the scan\'s own coordinates. Never written by hand'),
  known: z.object({ dimension: z.enum(['length', 'width', 'height']), metres: z.number().positive() }).strict().optional()
    .describe('place: one inside dimension the user already knows. The whole scan is scaled to it. Needed for a scan without LiDAR, a check for one with'),
  move_side: z.object({ front_wall: outward(), rear_wall: outward(), left_wall: outward(), right_wall: outward(), floor: outward(), ceiling: outward() }).strict().optional()
    .describe('place: move a side of the box this many metres outward (negative: inward) from where the scan puts it: to the wall behind a panel, or to one of the others the notes name'),
  save_as: z.string().regex(ROOM_NAME_PATTERN, 'lower-case letters, digits, - and _').optional()
    .describe('place: save the layout in the notebook under this room name, so later calls pass room_dimensions { saved: "<name>" }')
}).strict();

export type RoomScanInput = z.input<typeof RoomScanInputSchema>;

interface ScannedSurface {
  id: string;
  size_m: [number, number];
  /** Centre, from the left wall, the front wall and the floor. */
  centre: { from_left: number; from_front: number; from_floor: number };
  /** Only part of the rectangle was seen: an opening, or a gap in the scan. */
  partial?: boolean;
}

export interface RoomScanResult {
  action: string;
  scan_id: string;
  up_axis: 'y' | 'z';
  /** import: the page to open and click on. */
  page_path?: string;
  /** import: flat surfaces found, largest first, before the room has a front. */
  surfaces_found?: Array<{ stands: 'level' | 'upright' | 'sloped'; area_m2: number; size_m: [number, number] }>;
  /** place: pass this to the analysis tools. The numbers, or the saved layout's name. */
  room_dimensions?: RoomDimensionsInput | { saved: string };
  /** place: the room's inside size, metres. */
  dimensions_m?: { length: number; width: number; height: number };
  /** place: the microphone and the speakers, metres. */
  positions_m?: RoomDimensionsInput['positions'];
  /** place: each surface and where it is. */
  surfaces?: ScannedSurface[];
  /** place: whether each side of the box is a wall the scan found, or only where the scan ends. */
  sides?: PlacedRoom['sides'];
  scaled?: { scanned_m: number; factor: number };
  saved_as?: string;
  notes: string[];
  message: string;
}

function failed(error_type: string, message: string, suggestion?: string): ToolResponse<never> {
  return { status: 'error', error_type, message, ...(suggestion !== undefined && { suggestion }) };
}

export async function executeRoomScan(input: RoomScanInput): Promise<ToolResponse<RoomScanResult>> {
  try {
    const validated = RoomScanInputSchema.parse(input);
    // Say that nothing can be saved before reading a large file
    if (validated.save_as !== undefined) notebookRoot();
    const { file_path } = validated;
    if (!fs.existsSync(file_path) || !fs.statSync(file_path).isFile()) return failed('file_not_found', `There is no file ${file_path}`);
    if (fs.statSync(file_path).size > MAX_FILE_BYTES) return failed('scan_unusable', 'The scan file is over 300 MB', 'Export it at a lower level of detail');
    const scan = readRoomScan(path.basename(file_path), fs.readFileSync(file_path), validated.up_axis);
    return validated.action === 'import' ? importScan(scan, file_path) : place(scan, validated);
  } catch (error) {
    if (error instanceof ScanError) return failed('scan_unusable', error.message, error.suggestion);
    if (error instanceof NotebookError) return failed(error.problem, error.message, error.suggestion);
    if (error instanceof z.ZodError) {
      return failed('validation_error', `Invalid input: ${error.errors.map(e => `${e.path.join('.')}: ${e.message}`).join(', ')}`);
    }
    return failed('internal_error', error instanceof Error ? error.message : 'Unknown error');
  }
}

function importScan(scan: RoomScan, file: string): ToolResponse<RoomScanResult> {
  const page = `${file}.place.html`;
  if (fs.existsSync(page) && !fs.readFileSync(page, 'utf8').includes(PAGE_MARKER)) {
    return failed('file_exists', `${page} exists and is not a page this server wrote`, 'Move or rename it');
  }
  fs.writeFileSync(page, placePage(scan), { mode: 0o600 });
  const upright = (n: Vec3): number => Math.abs(dot(n, scan.up));
  return {
    status: 'success',
    data: {
      action: 'import',
      scan_id: scan.scan_id,
      up_axis: scan.up_axis,
      page_path: page,
      surfaces_found: scan.surfaces.map(s => ({
        stands: upright(s.normal) > 0.94 ? 'level' : upright(s.normal) < 0.2 ? 'upright' : 'sloped',
        area_m2: round(s.area_m2, 2),
        size_m: surfaceSize(s).map(v => round(v, 2)) as [number, number]
      })),
      notes: [],
      message: `${scan.surfaces.length} flat surfaces found. Ask the user to open ${page} in a browser, click the left speaker, the right speaker and the ` +
        'microphone, and paste the text it makes here. Then call place with that text\'s scan_id, up_axis and points.'
    }
  };
}

function place(scan: RoomScan, input: z.output<typeof RoomScanInputSchema>): ToolResponse<RoomScanResult> {
  if (!input.points || !input.scan_id || !input.up_axis) return failed('validation_error', 'place needs scan_id, up_axis and points, from the text the page made');
  if (input.scan_id !== scan.scan_id) {
    return failed('different_scan', `The points were clicked on scan ${input.scan_id} and this file is scan ${scan.scan_id}`, 'Run import on this file and click the points again');
  }
  const placed = placeRoom(scan, { points: input.points, known: input.known, move_side: input.move_side });
  const at = (p: Parameters<typeof pointInUnit>[0]): ReturnType<typeof pointInUnit> => pointInUnit(p, 'm');
  // The analysis tools' own checks, before anything is saved
  const room = RoomDimensionsInputSchema.safeParse({
    ...placed.dimensions,
    unit: 'm',
    positions: { listener: at(placed.listener), speakers: Object.fromEntries(Object.entries(placed.speakers).map(([id, p]) => [id, at(p)])) },
    ...(placed.surfaces.length > 0 && { surfaces: placed.surfaces.map(s => ({ ...s, corners: s.corners.map(at) })) })
  });
  if (!room.success) {
    return failed('scan_unusable', `The scan gives a room the analysis cannot use: ${room.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      'Check the points and the scan\'s unit (metres); a known dimension sets its scale');
  }
  if (input.save_as !== undefined) saveLayout(input.save_as, room.data, 'room_scan');
  const { length, width, height } = placed.dimensions;
  return {
    status: 'success',
    data: {
      action: 'place',
      scan_id: scan.scan_id,
      up_axis: scan.up_axis,
      room_dimensions: input.save_as !== undefined ? { saved: input.save_as } : room.data,
      dimensions_m: placed.dimensions,
      positions_m: room.data.positions,
      surfaces: placed.surfaces.map(s => {
        const [a, b, c, d] = s.corners;
        const middle = { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2, z: (a.z + c.z) / 2 };
        const edge = (p: typeof a, q: typeof a): number => round(Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z), 2);
        return {
          id: s.id,
          size_m: [edge(a, b), edge(a, d)],
          centre: { from_left: round(middle.x, 2), from_front: round(middle.y, 2), from_floor: round(middle.z, 2) },
          ...(s.partial && { partial: true })
        };
      }),
      sides: placed.sides,
      ...(placed.scaled && { scaled: placed.scaled }),
      ...(input.save_as !== undefined && { saved_as: input.save_as }),
      notes: placed.notes,
      message: `The room is ${length.toFixed(2)} m long, ${width.toFixed(2)} m wide and ${height.toFixed(2)} m high, with ${placed.surfaces.length} surfaces. ` +
        'Tell the user these and the notes, so a wrong one is noticed. ' +
        (input.save_as !== undefined
          ? `Saved: pass room_dimensions { "saved": "${input.save_as}" } from now on, until something moves.`
          : 'Pass room_dimensions as it is to the analysis tools; save_as keeps it for later calls.')
    }
  };
}
