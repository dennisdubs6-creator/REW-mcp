/**
 * From a room scan and the points the user clicked to the layout the analysis
 * tools take: the room's box, where the speakers and the microphone are, and
 * every flat surface, in the room's own frame (from the left wall, from the
 * front wall, from the floor; see `Point3M`).
 *
 * Front is the direction from the microphone to the speakers, turned to the
 * nearest wall. Each side of the box is the outermost of the large walls facing
 * in that can be seen from the microphone or a speaker, so the next room through
 * a door is not taken for it. A window niche and a wall behind a panel look
 * alike, so what else a side could be is reported, and `move_side` settles it.
 */

import { createHash } from 'node:crypto';
import { crossesSurface } from '../analysis/room-geometry.js';
import type { PlaceableSpeakerId, Point3M, RoomDimensions, RoomPlane, RoomSurface } from '../types/index.js';
import { POSITION_MIN_BOUNDARY_CLEARANCE_M } from '../analysis/rules.js';
import { parseScan, ScanError } from './mesh-file.js';
import { add, cross, detectUp, dot, findSurfaces, sampleMesh, scale, sub, unit, type FlatSurface, type ScanSamples, type Vec3 } from './surfaces.js';

export interface RoomScan {
  /** First 12 characters of the file's hash: the clicked points belong to this scan. */
  scan_id: string;
  up_axis: 'y' | 'z';
  up: Vec3;
  heading: Vec3;
  samples: ScanSamples;
  surfaces: FlatSurface[];
}

export function readRoomScan(fileName: string, data: Buffer, upAxis?: 'y' | 'z'): RoomScan {
  const samples = sampleMesh(parseScan(fileName, data));
  const up_axis = upAxis ?? detectUp(samples, fileName);
  const up: Vec3 = up_axis === 'y' ? [0, 1, 0] : [0, 0, 1];

  // A scan is seen from inside, so its floor faces up; some apps write triangles the other way round
  const heights = samples.points.map(p => dot(p, up)).sort((a, b) => a - b);
  const low = heights[Math.floor(0.15 * heights.length)];
  const floorFacing = samples.normals.reduce((sum, n, i) => sum + (dot(samples.points[i], up) <= low && Math.abs(dot(n, up)) > 0.8 ? dot(n, up) : 0), 0);
  if (floorFacing < 0) samples.normals = samples.normals.map(n => scale(n, -1));

  return { scan_id: createHash('sha256').update(data).digest('hex').slice(0, 12), up_axis, up, samples, ...findSurfaces(samples, up) };
}

/** Width and height of a surface's rectangle, metres. */
export function surfaceSize(s: FlatSurface): [number, number] {
  return [Math.hypot(...sub(s.corners[1], s.corners[0])), Math.hypot(...sub(s.corners[3], s.corners[0]))];
}

export interface PlaceOptions {
  points: { listener: Vec3; speakers: Partial<Record<PlaceableSpeakerId, Vec3>> };
  /** A measured dimension: the whole scan is scaled to it. */
  known?: { dimension: keyof RoomDimensions; metres: number };
  /** How far outward (negative: inward) a side lies from where the scan puts it, metres. */
  move_side?: Partial<Record<RoomSurface, number>>;
}

export interface PlacedRoom {
  dimensions: RoomDimensions;
  listener: Point3M;
  speakers: Partial<Record<PlaceableSpeakerId, Point3M>>;
  surfaces: RoomPlane[];
  /** Where each side of the box came from. */
  sides: Record<RoomSurface, 'surface' | 'scan_extent'>;
  /** Scanned size of the known dimension, and the factor applied. */
  scaled?: { scanned_m: number; factor: number };
  notes: string[];
}

const SIDES: Array<{ side: RoomSurface; axis: 0 | 1 | 2; inward: 1 | -1 }> = [
  { side: 'left_wall', axis: 0, inward: 1 }, { side: 'right_wall', axis: 0, inward: -1 },
  { side: 'front_wall', axis: 1, inward: 1 }, { side: 'rear_wall', axis: 1, inward: -1 },
  { side: 'floor', axis: 2, inward: 1 }, { side: 'ceiling', axis: 2, inward: -1 }
];
const DIMENSION_AXIS: Record<keyof RoomDimensions, 0 | 1 | 2> = { width: 0, length: 1, height: 2 };
/** A surface facing within this angle of a side's direction may be that side. */
const SIDE_COS = Math.cos((15 * Math.PI) / 180);
/** A rectangle less full than this may be a wall with a large opening, or a scan with gaps: it hides nothing behind it. */
const SOLID_COVERAGE = 0.6;
/** Share of a wall's rectangle that must be in view from the microphone or a speaker. */
const VISIBLE_SHARE = 0.25;
/** A side must be this large, and this share of the largest candidate for that side. */
const SIDE_MIN_AREA_M2 = 0.5;
const SIDE_MIN_SHARE = 0.5;
/** Walls this large further out, or as large as a side must be further in, are reported: a window niche, or a wall with panels in front. */
const ALTERNATIVE_MIN_SHARE = 0.2;
const ALTERNATIVE_MIN_OFFSET_M = 0.08;
/** A surface this close to a side of the box, and facing as it does, is that side. */
const ON_SIDE_M = 0.1;
const ON_SIDE_COS = Math.cos((5 * Math.PI) / 180);
/** A known dimension further than this from the scanned one is more likely a different wall, or not metres. */
const KNOWN_MAX_FACTOR = 2;
const MAX_SURFACES = 60;

interface Framed extends FlatSurface { plane: RoomPlane }

const point = (v: Vec3): Point3M => ({ x: v[0], y: v[1], z: v[2] });

function framed(s: FlatSurface, frame: (v: Vec3) => Vec3): Framed {
  const corners = s.corners.map(frame) as FlatSurface['corners'];
  const [w, h] = surfaceSize(s);
  const solid = s.area_m2 >= SOLID_COVERAGE * w * h;
  return {
    normal: frame(s.normal),
    corners,
    centre: frame(s.centre),
    area_m2: s.area_m2,
    plane: { id: '', corners: corners.map(point) as RoomPlane['corners'], ...(!solid && { partial: true }) }
  };
}

/** Whether enough of `s` can be seen from any of `eyes` past the other surfaces. */
function visible(s: Framed, eyes: Vec3[], all: Framed[]): boolean {
  const [a, b, , d] = s.corners;
  const spots = [0.1, 0.3, 0.5, 0.7, 0.9].flatMap(u => [0.1, 0.3, 0.5, 0.7, 0.9].map(w => add(a, add(scale(sub(b, a), u), scale(sub(d, a), w)))));
  const seen = spots.filter(spot => eyes.some(eye => !all.some(o => o !== s && crossesSurface(point(eye), point(spot), o.plane)))).length;
  return seen >= VISIBLE_SHARE * spots.length;
}

export function placeRoom(scan: RoomScan, options: PlaceOptions): PlacedRoom {
  const { up, heading } = scan;
  const { listener, speakers } = options.points;
  const placed = Object.entries(speakers) as Array<[PlaceableSpeakerId, Vec3]>;
  const notes: string[] = [];

  // Front: towards the main speakers (any placed speaker, without them), turned to the nearest wall
  const main = placed.filter(([id]) => ['L', 'R', 'C'].includes(id));
  const aim = (main.length > 0 ? main : placed).reduce<Vec3>((sum, [, p]) => add(sum, sub(p, listener)), [0, 0, 0]);
  const towards = unit(sub(aim, scale(up, dot(aim, up))));
  const across = cross(up, heading);
  const front = [heading, across, scale(heading, -1), scale(across, -1)].reduce((a, b) => (dot(b, towards) > dot(a, towards) ? b : a));
  if (dot(front, towards) < Math.cos((30 * Math.PI) / 180)) {
    notes.push('The speakers are not straight ahead of the microphone along any wall, so which wall is the front is uncertain: check it.');
  }
  const right = cross(front, up);
  const frame = (v: Vec3): Vec3 => [dot(v, right), -dot(v, front), dot(v, up)];

  const all = scan.surfaces.map(s => framed(s, frame));
  const ear = frame(listener);
  const eyes = [ear, ...placed.map(([, p]) => frame(p))];
  const extents = ([0, 1, 2] as const).map(axis => {
    const sorted = scan.samples.points.map(p => frame(p)[axis]).sort((a, b) => a - b);
    return [sorted[Math.floor(0.005 * sorted.length)], sorted[Math.floor(0.995 * sorted.length)]];
  });

  const at = {} as Record<RoomSurface, number>;
  const sides = {} as Record<RoomSurface, 'surface' | 'scan_extent'>;
  // In the scan's metres, until it is scaled
  const alternatives: Array<{ side: RoomSurface; others: Array<{ area: number; out: number }> }> = [];
  for (const { side, axis, inward } of SIDES) {
    const candidates = all.filter(s =>
      s.normal[axis] * inward >= SIDE_COS && s.area_m2 >= SIDE_MIN_AREA_M2 &&
      (ear[axis] - s.centre[axis]) * inward > 0 && visible(s, eyes, all));
    const largest = Math.max(0, ...candidates.map(s => s.area_m2));
    const eligible = candidates.filter(s => s.area_m2 >= SIDE_MIN_SHARE * largest);
    if (eligible.length > 0) {
      const place = eligible.reduce((a, b) => ((b.centre[axis] - a.centre[axis]) * inward < 0 ? b : a)).centre[axis];
      at[side] = place;
      sides[side] = 'surface';
      // Desks and beds face up and lie further in; they are not the floor
      if (axis !== 2 && options.move_side?.[side] === undefined) {
        const others = candidates
          .map(s => ({ area: s.area_m2, out: (place - s.centre[axis]) * inward }))
          .filter(o => Math.abs(o.out) >= ALTERNATIVE_MIN_OFFSET_M && o.area >= (o.out > 0 ? ALTERNATIVE_MIN_SHARE : SIDE_MIN_SHARE) * largest);
        if (others.length > 0) alternatives.push({ side, others });
      }
    } else {
      at[side] = extents[axis][inward === 1 ? 0 : 1];
      sides[side] = 'scan_extent';
      notes.push(`No ${side.replace('_', ' ')} was found in the scan; its place is the edge of what was scanned. Scan that side again, or give move_side or a known dimension.`);
    }
  }

  let factor = 1;
  let scaled: PlacedRoom['scaled'];
  if (options.known) {
    const axis = DIMENSION_AXIS[options.known.dimension];
    const [low, high] = SIDES.filter(s => s.axis === axis);
    const scanned = at[high.side] - at[low.side];
    // The moves are true metres: what the scan shows is the rest of the known dimension
    factor = (options.known.metres - (options.move_side?.[low.side] ?? 0) - (options.move_side?.[high.side] ?? 0)) / scanned;
    if (!(factor <= KNOWN_MAX_FACTOR && factor >= 1 / KNOWN_MAX_FACTOR)) {
      throw new ScanError(
        `The known ${options.known.dimension} is ${options.known.metres} m and the scan has ${scanned.toFixed(2)} m`,
        'Check which dimension it is (length runs from the wall behind the speakers to the rear wall) and that it is in metres'
      );
    }
    scaled = { scanned_m: round(scanned), factor: round(factor, 4) };
    if (Math.abs(factor - 1) > 0.03) {
      notes.push(`The scan was scaled by ${factor.toFixed(3)} to the known ${options.known.dimension}. A LiDAR scan is rarely this far out: check that the number is for the wall the scan found, or give move_side.`);
    }
  }
  for (const { side, inward } of SIDES) at[side] -= (inward * (options.move_side?.[side] ?? 0)) / factor;
  for (const { side, others } of alternatives) {
    const named = others.map(o => `one of ${(o.area * factor ** 2).toFixed(1)} m² ${Math.abs(o.out * factor).toFixed(2)} m further ${o.out > 0 ? 'out' : 'in'} (move_side ${(o.out * factor).toFixed(2)})`);
    notes.push(`The scan has other surfaces the ${side.replace('_', ' ')} could be: ${named.join(', ')}. Ask the user if the room's size looks wrong.`);
  }
  const origin: Vec3 = [at.left_wall, at.front_wall, at.floor];
  const size: Vec3 = [at.right_wall - at.left_wall, at.rear_wall - at.front_wall, at.ceiling - at.floor];
  const toRoom = (v: Vec3): Point3M => point(sub(v, origin).map(c => round(c * factor)) as Vec3);
  const dimensions: RoomDimensions = { width: round(size[0] * factor), length: round(size[1] * factor), height: round(size[2] * factor) };

  const limits: Array<[keyof Point3M, number]> = [['x', dimensions.width], ['y', dimensions.length], ['z', dimensions.height]];
  const inside = (name: string, p: Point3M): Point3M => {
    const moved = { ...p };
    for (const [axis, extent] of limits) {
      const held = Math.min(extent - POSITION_MIN_BOUNDARY_CLEARANCE_M, Math.max(POSITION_MIN_BOUNDARY_CLEARANCE_M, p[axis]));
      if (Math.abs(held - p[axis]) > 0.2) {
        throw new ScanError(`${name} is outside the room the scan shows (${axis === 'x' ? 'from_left' : axis === 'y' ? 'from_front' : 'from_floor'} ${p[axis].toFixed(2)} m)`,
          'Click it again on the page. If a panel hides the real wall, give move_side');
      }
      moved[axis] = round(held);
    }
    return moved;
  };
  const listenerAt = inside('The microphone', toRoom(ear));
  const speakersAt: PlacedRoom['speakers'] = {};
  for (const [id, p] of placed) speakersAt[id] = inside(`Speaker ${id}`, toRoom(frame(p)));

  return {
    dimensions, listener: listenerAt, speakers: speakersAt, sides, notes,
    ...(scaled && { scaled }),
    surfaces: named(all, at, toRoom, dimensions)
  };
}

/** The surfaces inside the room, named: a side's name when they lie on it, or how they stand. */
function named(all: Framed[], at: Record<RoomSurface, number>, toRoom: (v: Vec3) => Point3M, size: RoomDimensions): RoomPlane[] {
  const used = new Map<string, number>();
  const unique = (name: string): string => {
    const n = (used.get(name) ?? 0) + 1;
    used.set(name, n);
    return n === 1 && SIDES.some(s => s.side === name) ? name : `${name}_${n}`;
  };
  const planes: RoomPlane[] = [];
  for (const s of all) {
    if (planes.length >= MAX_SURFACES) break;
    const c = toRoom(s.centre);
    const margin = 0.2;
    if (c.x < -margin || c.x > size.width + margin || c.y < -margin || c.y > size.length + margin || c.z < -margin || c.z > size.height + margin) continue;
    const side = SIDES.find(({ side, axis, inward }) => s.normal[axis] * inward >= ON_SIDE_COS && Math.abs(s.centre[axis] - at[side]) <= ON_SIDE_M)?.side;
    const upright = Math.abs(s.normal[2]);
    planes.push({
      ...s.plane,
      id: unique(side ?? (upright < 0.2 ? 'upright_surface' : upright > 0.94 ? 'level_surface' : 'sloped_surface')),
      corners: s.corners.map(v => {
        const { x, y, z } = toRoom(v);
        return { x: round(x, 2), y: round(y, 2), z: round(z, 2) };
      }) as RoomPlane['corners']
    });
  }
  return planes;
}

export function round(value: number, digits = 3): number {
  return Number(value.toFixed(digits));
}
