/**
 * Synthetic room scans with known truth: flat rectangles meshed into small
 * triangles with measurement noise, turned and shifted as a phone would leave
 * them, in each file format a scanning app exports.
 */

import { createSeededRandom } from './prng.js';

type P = [number, number, number];

/** A rectangle in the room's frame (from left, from front, from floor), metres: a corner and two edges. */
export interface ScanRectangle { corner: P; u: P; w: P }

export interface ScanFixtureSpec {
  rectangles: ScanRectangle[];
  /** Points to carry into the scan's coordinates. */
  points: Record<string, P>;
  /** How the phone's axes are turned about the vertical, degrees. */
  yawDeg?: number;
  shift?: P;
  noiseM?: number;
  upAxis?: 'y' | 'z';
  /** The scan's metres per true metre. */
  scale?: number;
  /** Write triangles the other way round. */
  flipped?: boolean;
}

export interface ScanFixture {
  vertices: P[];
  triangles: P[];
  /** `points`, in the scan's coordinates. */
  points: Record<string, P>;
}

const CELL_M = 0.08;
const plus = (a: P, b: P, s = 1): P => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const times = (a: P, b: P): P => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The inside of a box room, as six rectangles. */
export function boxRoom(width: number, length: number, height: number): ScanRectangle[] {
  const x: P = [width, 0, 0], y: P = [0, length, 0], z: P = [0, 0, height];
  return [
    { corner: [0, 0, 0], u: x, w: y }, { corner: [0, 0, height], u: x, w: y },
    { corner: [0, 0, 0], u: x, w: z }, { corner: [0, length, 0], u: x, w: z },
    { corner: [0, 0, 0], u: y, w: z }, { corner: [width, 0, 0], u: y, w: z }
  ];
}

/** Mesh the rectangles; each faces `towards` (a point in the room, listener by default). */
export function buildRoomScan(spec: ScanFixtureSpec, towards: P = spec.points.listener): ScanFixture {
  const random = createSeededRandom(7);
  const { yawDeg = 17, shift = [1.3, -0.4, 2.1], noiseM = 0.004, upAxis = 'y', scale = 1, flipped = false } = spec;
  const c = Math.cos((yawDeg * Math.PI) / 180), s = Math.sin((yawDeg * Math.PI) / 180);
  // Right, rear and up make a left-handed frame, so forward is minus y
  const toScan = ([x, y, z]: P): P => {
    const right = x * c + y * s, forward = x * s - y * c;
    const v: P = upAxis === 'z' ? [right, forward, z] : [right, z, -forward];
    return [v[0] * scale + shift[0], v[1] * scale + shift[1], v[2] * scale + shift[2]];
  };
  const vertices: P[] = [];
  const triangles: P[] = [];
  for (const { corner, u, w } of spec.rectangles) {
    const nu = Math.max(1, Math.round(Math.hypot(...u) / CELL_M)), nw = Math.max(1, Math.round(Math.hypot(...w) / CELL_M));
    const normal = times(u, w);
    const length = Math.hypot(...normal);
    const first = vertices.length;
    for (let j = 0; j <= nw; j++) for (let i = 0; i <= nu; i++) {
      vertices.push(toScan(plus(plus(plus(corner, u, i / nu), w, j / nw), normal, (noiseM * random.gaussian()) / length)));
    }
    // Counter-clockwise seen from `towards`; the room frame is left-handed
    const facing = normal.reduce((sum, n, k) => sum + n * (towards[k] - corner[k]), 0) > 0;
    for (let j = 0; j < nw; j++) for (let i = 0; i < nu; i++) {
      const a = first + j * (nu + 1) + i, b = a + 1, d = a + nu + 1, e = d + 1;
      const quad: P[] = [[a, b, e], [a, e, d]];
      for (const t of quad) triangles.push(facing === flipped ? t : [t[0], t[2], t[1]]);
    }
  }
  return { vertices, triangles, points: Object.fromEntries(Object.entries(spec.points).map(([k, p]) => [k, toScan(p)])) };
}

export function objFile({ vertices, triangles }: ScanFixture): Buffer {
  return Buffer.from([...vertices.map(v => `v ${v.join(' ')}`), ...triangles.map(t => `f ${t.map(i => `${i + 1}//${i + 1}`).join(' ')}`)].join('\n'));
}

export function plyFile({ vertices, triangles }: ScanFixture, format: 'ascii' | 'binary_little_endian' | 'binary_big_endian'): Buffer {
  const header = `ply\nformat ${format} 1.0\nelement vertex ${vertices.length}\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\n` +
    `element face ${triangles.length}\nproperty list uchar int vertex_indices\nend_header\n`;
  if (format === 'ascii') return Buffer.from(header + vertices.map(v => `${v.join(' ')} 200 180 160\n`).join('') + triangles.map(t => `3 ${t.join(' ')}\n`).join(''));
  const little = format === 'binary_little_endian';
  const body = Buffer.alloc(vertices.length * 15 + triangles.length * 13);
  let at = 0;
  for (const v of vertices) {
    for (const x of v) at = little ? body.writeFloatLE(x, at) : body.writeFloatBE(x, at);
    for (const x of [200, 180, 160]) at = body.writeUInt8(x, at);
  }
  for (const t of triangles) {
    at = body.writeUInt8(3, at);
    for (const i of t) at = little ? body.writeInt32LE(i, at) : body.writeInt32BE(i, at);
  }
  return Buffer.concat([Buffer.from(header), body]);
}

/** A GLB whose mesh hangs under a moved node, as apps write it. */
export function glbFile({ vertices, triangles }: ScanFixture): Buffer {
  const offset: P = [0.5, -0.25, 1];
  const positions = Buffer.from(Float32Array.from(vertices.flatMap(v => plus(v, offset, -1))).buffer);
  const indices = Buffer.from(Uint32Array.from(triangles.flat()).buffer);
  let json = JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ children: [1], translation: offset }, { mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: vertices.length, type: 'VEC3' }, { bufferView: 1, componentType: 5125, count: triangles.length * 3, type: 'SCALAR' }],
    bufferViews: [{ buffer: 0, byteLength: positions.length }, { buffer: 0, byteOffset: positions.length, byteLength: indices.length }],
    buffers: [{ byteLength: positions.length + indices.length }]
  });
  while (json.length % 4 !== 0) json += ' ';
  const chunk = (type: number, data: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(data.length, 0);
    head.writeUInt32LE(type, 4);
    return Buffer.concat([head, data]);
  };
  const body = Buffer.concat([chunk(0x4e4f534a, Buffer.from(json)), chunk(0x004e4942, Buffer.concat([positions, indices]))]);
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(body.length + 12, 8);
  return Buffer.concat([head, body]);
}
