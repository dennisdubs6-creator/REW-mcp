/**
 * Flat surfaces in a room scan: where the floor, the ceiling, each wall, angled
 * panel and desk top is, how large it is and which way it faces.
 *
 * The mesh is sampled evenly by area; planes are found by seeded RANSAC on the
 * samples and their normals, fitted by least squares, and each plane is split
 * into connected pieces. The same file always gives the same surfaces.
 * Everything here is in the scan's own coordinates, metres.
 */

import { ScanError, type ScanMesh } from './mesh-file.js';

export type Vec3 = [number, number, number];

/** A flat piece of the room. */
export interface FlatSurface {
  /** Unit normal, towards the side the scanner saw it from. */
  normal: Vec3;
  /** Corners of the rectangle that holds it, in order around it. */
  corners: [Vec3, Vec3, Vec3, Vec3];
  centre: Vec3;
  area_m2: number;
}

/** Points spread evenly over the mesh, each with the direction its triangle faces. */
export interface ScanSamples {
  points: Vec3[];
  normals: Vec3[];
  colors?: Vec3[];
  area_per_sample_m2: number;
}

const SAMPLE_COUNT = 60_000;
/** A sample this close to a plane, and facing within the angle, belongs to it. */
const PLANE_DISTANCE_M = 0.04;
const PLANE_COS = Math.cos((25 * Math.PI) / 180);
/** Smaller pieces are not reported: they reflect little below a few kHz. */
export const MIN_SURFACE_AREA_M2 = 0.3;
const MAX_PLANES = 60;
const HYPOTHESES = 200;
const SCORING_SAMPLES = 3000;
/** Pieces further apart than this are separate surfaces. */
const CELL_M = 0.1;

export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const unit = (a: Vec3): Vec3 => scale(a, 1 / (Math.hypot(...a) || 1));

/** Seeded uniform numbers in [0, 1) (mulberry32), so a scan always gives the same result. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Spread samples over the mesh in proportion to area. */
export function sampleMesh(mesh: ScanMesh): ScanSamples {
  const { positions, triangles, colors } = mesh;
  const vertex = (v: number): Vec3 => [positions[3 * v], positions[3 * v + 1], positions[3 * v + 2]];
  const facing: Vec3[] = [];
  let total = 0;
  for (let t = 0; t < triangles.length; t += 3) {
    const a = vertex(triangles[t]);
    const n = cross(sub(vertex(triangles[t + 1]), a), sub(vertex(triangles[t + 2]), a));
    facing.push(n);
    total += Math.hypot(...n) / 2;
  }
  if (!(total > 1)) {
    throw new ScanError(`The scan covers only ${total.toFixed(2)} m² of surface`, 'Scan the whole room, and export it in metres');
  }
  const step = total / SAMPLE_COUNT;
  const random = seeded(1);
  const samples: ScanSamples = { points: [], normals: [], ...(colors && { colors: [] }), area_per_sample_m2: step };
  let due = step * random();
  let covered = 0;
  for (let i = 0; i < facing.length; i++) {
    const length = Math.hypot(...facing[i]);
    covered += length / 2;
    for (; due < covered; due += step) {
      const [va, vb, vc] = [triangles[3 * i], triangles[3 * i + 1], triangles[3 * i + 2]];
      const [a, b, c] = [vertex(va), vertex(vb), vertex(vc)];
      let u = random(), v = random();
      if (u + v > 1) [u, v] = [1 - u, 1 - v];
      samples.points.push(add(a, add(scale(sub(b, a), u), scale(sub(c, a), v))));
      samples.normals.push(scale(facing[i], 1 / length));
      if (colors) samples.colors?.push([colors[3 * va], colors[3 * va + 1], colors[3 * va + 2]]);
    }
  }
  return samples;
}

/**
 * The direction that is up. Phones keep gravity along one axis of the file, Y
 * (ARKit, OBJ, GLB) or Z (many PLY exports). Around the true axis every surface
 * is level or upright, and walls turned with the room face any direction.
 */
export function detectUp(samples: ScanSamples, fileName: string): 'y' | 'z' {
  const fit = (axis: number): number =>
    samples.normals.filter(n => Math.abs(n[axis]) > 0.97 || Math.abs(n[axis]) < 0.2).length / samples.normals.length;
  const difference = fit(1) - fit(2);
  if (Math.abs(difference) > 0.05) return difference > 0 ? 'y' : 'z';
  return fileName.toLowerCase().endsWith('.ply') ? 'z' : 'y';
}

/** The plane through the points with the least squared distance: centroid and unit normal (smallest eigenvector, Jacobi). */
function fitPlane(points: Vec3[]): { centre: Vec3; normal: Vec3 } {
  const centre: Vec3 = [0, 0, 0];
  for (const p of points) for (let k = 0; k < 3; k++) centre[k] += p[k] / points.length;
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of points) {
    const d = sub(p, centre);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) m[i][j] += d[i] * d[j];
  }
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 12; sweep++) {
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(m[p][q]) < 1e-15) continue;
      const theta = (m[q][q] - m[p][p]) / (2 * m[p][q]);
      const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) [m[k][p], m[k][q]] = [c * m[k][p] - s * m[k][q], s * m[k][p] + c * m[k][q]];
      for (let k = 0; k < 3; k++) [m[p][k], m[q][k]] = [c * m[p][k] - s * m[q][k], s * m[p][k] + c * m[q][k]];
      for (let k = 0; k < 3; k++) [v[k][p], v[k][q]] = [c * v[k][p] - s * v[k][q], s * v[k][p] + c * v[k][q]];
    }
  }
  const smallest = [0, 1, 2].reduce((a, b) => (m[b][b] < m[a][a] ? b : a));
  return { centre, normal: unit([v[0][smallest], v[1][smallest], v[2][smallest]]) };
}

/** Sample numbers grouped into connected pieces on a CELL_M grid in the plane (u, w). */
function connectedPieces(members: number[], points: Vec3[], u: Vec3, w: Vec3): number[][] {
  const cells = new Map<string, number[]>();
  for (const i of members) {
    const key = `${Math.floor(dot(points[i], u) / CELL_M)},${Math.floor(dot(points[i], w) / CELL_M)}`;
    const cell = cells.get(key);
    if (cell) cell.push(i);
    else cells.set(key, [i]);
  }
  const pieces: number[][] = [];
  const seen = new Set<string>();
  for (const start of cells.keys()) {
    if (seen.has(start)) continue;
    seen.add(start);
    const queue = [start];
    const piece: number[] = [];
    while (queue.length > 0) {
      const key = queue.pop()!;
      for (const i of cells.get(key)!) piece.push(i);
      const [x, y] = key.split(',').map(Number);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const near = `${x + dx},${y + dy}`;
        if (!seen.has(near) && cells.has(near)) {
          seen.add(near);
          queue.push(near);
        }
      }
    }
    pieces.push(piece);
  }
  return pieces;
}

const quantile = (sorted: number[], q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

/** The rectangle in the plane holding all but the outermost 1% of the piece each way. */
function rectangle(piece: Vec3[], centre: Vec3, u: Vec3, w: Vec3): FlatSurface['corners'] {
  const along = (axis: Vec3): [number, number] => {
    const d = piece.map(p => dot(sub(p, centre), axis)).sort((a, b) => a - b);
    return [quantile(d, 0.01), quantile(d, 0.99)];
  };
  const [u0, u1] = along(u), [w0, w1] = along(w);
  const at = (a: number, b: number): Vec3 => add(centre, add(scale(u, a), scale(w, b)));
  return [at(u0, w0), at(u1, w0), at(u1, w1), at(u0, w1)];
}

/** The flat surfaces of the scan, largest first, and the horizontal direction its walls run along. */
export function findSurfaces(samples: ScanSamples, up: Vec3): { surfaces: FlatSurface[]; heading: Vec3 } {
  const { points, normals, area_per_sample_m2: perSample } = samples;
  const random = seeded(2);
  let remaining = points.map((_, i) => i);
  const found: Array<{ own: Vec3[]; centre: Vec3; normal: Vec3; area_m2: number }> = [];
  const minimum = MIN_SURFACE_AREA_M2 / perSample;

  for (let round = 0; round < MAX_PLANES && remaining.length > minimum; round++) {
    const scoring = Array.from({ length: Math.min(SCORING_SAMPLES, remaining.length) }, () => remaining[Math.floor(random() * remaining.length)]);
    const belongs = (i: number, centre: Vec3, normal: Vec3): boolean =>
      Math.abs(dot(sub(points[i], centre), normal)) <= PLANE_DISTANCE_M && Math.abs(dot(normals[i], normal)) >= PLANE_COS;
    let best: { seed: number; count: number } | undefined;
    for (let h = 0; h < HYPOTHESES; h++) {
      const seed = remaining[Math.floor(random() * remaining.length)];
      const count = scoring.filter(i => belongs(i, points[seed], normals[seed])).length;
      if (!best || count > best.count) best = { seed, count };
    }
    let centre = points[best!.seed], normal = normals[best!.seed];
    let members: number[] = [];
    for (let pass = 0; pass < 3; pass++) {
      members = remaining.filter(i => belongs(i, centre, normal));
      if (members.length < 3) break;
      ({ centre, normal } = fitPlane(members.map(i => points[i])));
    }
    if (members.length < minimum) {
      // Not a surface worth reporting; drop it so the next round looks elsewhere
      const drop = new Set([best!.seed, ...members]);
      remaining = remaining.filter(i => !drop.has(i));
      continue;
    }
    const facing = members.reduce((sum, i) => sum + dot(normals[i], normal), 0);
    if (facing < 0) normal = scale(normal, -1);

    const u = acrossSlope(normal, up) ?? arbitraryHorizontal(up);
    const used = new Set(members);
    for (const piece of connectedPieces(members, points, u, cross(normal, u))) {
      if (piece.length < minimum) continue;
      const own = piece.map(i => points[i]);
      const fit = fitPlane(own);
      const n = dot(fit.normal, normal) < 0 ? scale(fit.normal, -1) : fit.normal;
      found.push({ own, centre: fit.centre, normal: n, area_m2: piece.length * perSample });
    }
    remaining = remaining.filter(i => !used.has(i));
  }

  const heading = wallHeading(found, up);
  const surfaces = found.map(({ own, centre, normal, area_m2 }): FlatSurface => {
    const along = acrossSlope(normal, up) ?? heading;
    const u = unit(sub(along, scale(normal, dot(along, normal))));
    return { normal, corners: rectangle(own, centre, u, cross(normal, u)), centre, area_m2 };
  });
  return { surfaces: surfaces.sort((a, b) => b.area_m2 - a.area_m2), heading };
}

/** The horizontal direction in a plane that is not level. */
function acrossSlope(normal: Vec3, up: Vec3): Vec3 | undefined {
  return Math.abs(dot(normal, up)) > 0.94 ? undefined : unit(cross(up, normal));
}

function arbitraryHorizontal(up: Vec3): Vec3 {
  return unit(cross(up, Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1]));
}

/**
 * The horizontal direction the room's walls run along: the most common wall
 * direction by area (walls at right angles count together), refined over the
 * walls within 5° of it, so angled panels do not turn the room.
 */
function wallHeading(surfaces: Array<{ normal: Vec3; area_m2: number }>, up: Vec3): Vec3 {
  const e1 = arbitraryHorizontal(up), e2 = cross(up, e1);
  const walls = surfaces
    .filter(s => Math.abs(dot(s.normal, up)) < 0.2)
    .map(s => ({ angle: Math.atan2(dot(s.normal, e2), dot(s.normal, e1)), area: s.area_m2 }));
  const quarter = Math.PI / 2;
  const apart = (a: number, b: number): number => {
    const d = (((a - b) % quarter) + quarter) % quarter;
    return d > quarter / 2 ? d - quarter : d;
  };
  const near = (5 * Math.PI) / 180;
  const support = (angle: number): number => walls.reduce((sum, x) => sum + (Math.abs(apart(x.angle, angle)) <= near ? x.area : 0), 0);
  const peak = walls.reduce<{ angle: number; area: number }>((best, x) => (support(x.angle) > support(best.angle) ? x : best), walls[0] ?? { angle: 0, area: 0 }).angle;
  const inside = walls.filter(x => Math.abs(apart(x.angle, peak)) <= near);
  const weight = inside.reduce((sum, x) => sum + x.area, 0);
  const angle = weight > 0 ? peak + inside.reduce((sum, x) => sum + x.area * apart(x.angle, peak), 0) / weight : 0;
  return add(scale(e1, Math.cos(angle)), scale(e2, Math.sin(angle)));
}
