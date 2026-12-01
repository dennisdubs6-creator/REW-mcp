/**
 * Reading a room scan's mesh: PLY (ASCII or binary), OBJ and GLB, the formats
 * phone scanning apps export. Coordinates are taken as metres, as the file
 * gives them. A file is refused rather than half read.
 */

/** A triangle mesh in the file's own coordinates. */
export interface ScanMesh {
  /** x, y, z per vertex. */
  positions: Float64Array;
  /** Three vertex numbers per triangle. */
  triangles: Uint32Array;
  /** r, g, b (0-255) per vertex, when the file has them. */
  colors?: Uint8Array;
}

export class ScanError extends Error {
  constructor(message: string, readonly suggestion: string) {
    super(message);
    this.name = 'ScanError';
  }
}

const EXPORT_AGAIN = 'Export the scan again as a mesh, in PLY, OBJ or GLB format';

function unreadable(format: string, why: string): ScanError {
  return new ScanError(`This ${format} file could not be read: ${why}`, EXPORT_AGAIN);
}

/** Read a scan file by its extension. */
export function parseScan(fileName: string, data: Buffer): ScanMesh {
  const extension = fileName.toLowerCase().split('.').pop() ?? '';
  let mesh: ScanMesh;
  try {
    switch (extension) {
      case 'ply': mesh = parsePly(data); break;
      case 'obj': mesh = parseObj(data.toString('utf8')); break;
      case 'glb': mesh = parseGlb(data); break;
      default:
        throw new ScanError(`A .${extension} file is not a mesh this server reads`, EXPORT_AGAIN);
    }
  } catch (error) {
    // Reading past the end of a file that was cut short
    if (error instanceof RangeError) throw unreadable(extension.toUpperCase(), 'it is cut short or damaged');
    throw error;
  }
  const vertexCount = mesh.positions.length / 3;
  if (mesh.triangles.length === 0) {
    throw new ScanError('This file has no triangles: it is a point cloud, or empty', 'Export the mesh, not the point cloud');
  }
  if (mesh.triangles.some(v => v >= vertexCount)) throw unreadable(extension.toUpperCase(), 'a triangle names a vertex it does not have');
  if (mesh.positions.some(v => !Number.isFinite(v))) throw unreadable(extension.toUpperCase(), 'a vertex position is not a number');
  return mesh;
}

function parseObj(text: string): ScanMesh {
  const positions: number[] = [];
  const colors: number[] = [];
  const triangles: number[] = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('v ')) {
      const n = line.trim().split(/\s+/).slice(1).map(Number);
      if (n.length < 3) throw unreadable('OBJ', 'a vertex has no position');
      positions.push(n[0], n[1], n[2]);
      if (n.length >= 6) colors.push(...n.slice(n.length - 3).map(c => Math.round(c * 255)));
    } else if (line.startsWith('f ')) {
      const face = line.trim().split(/\s+/).slice(1).map(corner => {
        const index = parseInt(corner, 10);
        return index < 0 ? positions.length / 3 + index : index - 1;
      });
      if (face.some(v => !(v >= 0))) throw unreadable('OBJ', 'a face is not a list of vertex numbers');
      for (let i = 2; i < face.length; i++) triangles.push(face[0], face[i - 1], face[i]);
    }
  }
  return {
    positions: Float64Array.from(positions),
    triangles: Uint32Array.from(triangles),
    ...(colors.length === positions.length && { colors: Uint8Array.from(colors) })
  };
}

type Scalar = 'int8' | 'uint8' | 'int16' | 'uint16' | 'int32' | 'uint32' | 'float32' | 'float64';
const PLY_TYPES: Record<string, Scalar> = {
  char: 'int8', uchar: 'uint8', short: 'int16', ushort: 'uint16', int: 'int32', uint: 'uint32', float: 'float32', double: 'float64',
  int8: 'int8', uint8: 'uint8', int16: 'int16', uint16: 'uint16', int32: 'int32', uint32: 'uint32', float32: 'float32', float64: 'float64'
};
const SIZE: Record<Scalar, number> = { int8: 1, uint8: 1, int16: 2, uint16: 2, int32: 4, uint32: 4, float32: 4, float64: 8 };

interface PlyElement { name: string; count: number; properties: Array<{ name: string; type: Scalar; countType?: Scalar }> }

function parsePly(data: Buffer): ScanMesh {
  const marker = data.indexOf('end_header');
  if (marker < 0 || !data.subarray(0, 3).equals(Buffer.from('ply'))) throw unreadable('PLY', 'it has no PLY header');
  const headerEnd = data.indexOf(0x0a, marker);
  if (headerEnd < 0) throw unreadable('PLY', 'it is cut short or damaged');
  let body = headerEnd + 1;
  let format = '';
  const elements: PlyElement[] = [];
  for (const line of data.subarray(0, marker).toString('latin1').split(/\r?\n/)) {
    const w = line.trim().split(/\s+/);
    const type = (name: string): Scalar => {
      const known = PLY_TYPES[name];
      if (!known) throw unreadable('PLY', `unknown type ${name}`);
      return known;
    };
    if (w[0] === 'format') format = w[1];
    else if (w[0] === 'element') elements.push({ name: w[1], count: Number(w[2]), properties: [] });
    else if (w[0] === 'property' && w[1] === 'list') elements.at(-1)?.properties.push({ name: w[4], type: type(w[3]), countType: type(w[2]) });
    else if (w[0] === 'property') elements.at(-1)?.properties.push({ name: w[2], type: type(w[1]) });
  }

  // One value after another, whatever the encoding
  let next: (type: Scalar) => number;
  if (format === 'ascii') {
    const words = data.subarray(body).toString('latin1').split(/\s+/).filter(w => w !== '');
    let at = 0;
    next = (): number => {
      if (at >= words.length) throw new RangeError('end of file');
      return Number(words[at++]);
    };
  } else if (format === 'binary_little_endian' || format === 'binary_big_endian') {
    const little = format === 'binary_little_endian';
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    next = (type): number => {
      const at = body;
      body += SIZE[type];
      return readScalar(view, at, type, little);
    };
  } else {
    throw unreadable('PLY', `unknown format ${format}`);
  }

  const positions: number[] = [];
  const colors: number[] = [];
  const triangles: number[] = [];
  for (const element of elements) {
    for (let i = 0; i < element.count; i++) {
      const values: Record<string, number> = {};
      let list: number[] = [];
      for (const p of element.properties) {
        if (p.countType === undefined) {
          values[p.name] = next(p.type);
          continue;
        }
        const items: number[] = [];
        for (let n = next(p.countType); n > 0; n--) items.push(next(p.type));
        if (p.name.startsWith('vertex_ind')) list = items;
      }
      if (element.name === 'vertex') {
        positions.push(values.x, values.y, values.z);
        if (values.red !== undefined) colors.push(values.red, values.green, values.blue);
      } else if (element.name === 'face') {
        for (let k = 2; k < list.length; k++) triangles.push(list[0], list[k - 1], list[k]);
      }
    }
  }
  return {
    positions: Float64Array.from(positions),
    triangles: Uint32Array.from(triangles),
    ...(colors.length === positions.length && { colors: Uint8Array.from(colors) })
  };
}

function readScalar(view: DataView, at: number, type: Scalar, little: boolean): number {
  switch (type) {
    case 'int8': return view.getInt8(at);
    case 'uint8': return view.getUint8(at);
    case 'int16': return view.getInt16(at, little);
    case 'uint16': return view.getUint16(at, little);
    case 'int32': return view.getInt32(at, little);
    case 'uint32': return view.getUint32(at, little);
    case 'float32': return view.getFloat32(at, little);
    case 'float64': return view.getFloat64(at, little);
  }
}

/** The parts of a glTF document this reads. */
interface Gltf {
  extensionsRequired?: string[];
  scene?: number;
  scenes?: Array<{ nodes?: number[] }>;
  nodes?: Array<{ mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }>;
  meshes?: Array<{ primitives: Array<{ attributes: Record<string, number>; indices?: number; mode?: number }> }>;
  accessors?: Array<{ bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string; normalized?: boolean; sparse?: unknown }>;
  bufferViews?: Array<{ byteOffset?: number; byteStride?: number }>;
}

const GLTF_TYPES: Record<number, Scalar> = { 5120: 'int8', 5121: 'uint8', 5122: 'int16', 5123: 'uint16', 5125: 'uint32', 5126: 'float32' };
const GLTF_WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
/** Column-major 4 x 4, as glTF writes it. */
type Matrix = number[];
const IDENTITY: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function multiply(a: Matrix, b: Matrix): Matrix {
  return Array.from({ length: 16 }, (_, i) => {
    const row = i % 4, column = Math.floor(i / 4);
    return [0, 1, 2, 3].reduce((sum, k) => sum + a[k * 4 + row] * b[column * 4 + k], 0);
  });
}

function nodeMatrix(node: NonNullable<Gltf['nodes']>[number]): Matrix {
  if (node.matrix) return node.matrix;
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1
  ];
}

function parseGlb(data: Buffer): ScanMesh {
  if (data.length < 20 || data.readUInt32LE(0) !== 0x46546c67) throw unreadable('GLB', 'it has no GLB header');
  const jsonLength = data.readUInt32LE(12);
  let gltf: Gltf;
  try {
    gltf = JSON.parse(data.subarray(20, 20 + jsonLength).toString('utf8')) as Gltf;
  } catch {
    throw unreadable('GLB', 'its JSON part is damaged');
  }
  // Unlit materials and the like change only how it looks
  const geometry = (gltf.extensionsRequired ?? []).filter(e => /draco|meshopt|quantization|instancing/i.test(e));
  if (geometry.length > 0) throw unreadable('GLB', `its geometry is compressed (${geometry.join(', ')})`);
  const binary = data.subarray(20 + jsonLength + 8);
  const view = new DataView(binary.buffer, binary.byteOffset, binary.byteLength);

  const read = (index: number): { values: number[]; width: number; type: Scalar } => {
    const accessor = gltf.accessors?.[index];
    const buffer = accessor?.bufferView === undefined ? undefined : gltf.bufferViews?.[accessor.bufferView];
    const type = accessor && GLTF_TYPES[accessor.componentType];
    const width = accessor && GLTF_WIDTH[accessor.type];
    if (!accessor || !buffer || !type || !width || accessor.sparse !== undefined) throw unreadable('GLB', 'it stores its geometry in a way this server does not read');
    const stride = buffer.byteStride ?? width * SIZE[type];
    const start = (buffer.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    const values: number[] = [];
    for (let i = 0; i < accessor.count; i++) {
      for (let k = 0; k < width; k++) values.push(readScalar(view, start + i * stride + k * SIZE[type], type, true));
    }
    return { values, width, type };
  };

  const positions: number[] = [];
  const triangles: number[] = [];
  const visit = (nodeIndex: number, parent: Matrix, depth: number): void => {
    const node = gltf.nodes?.[nodeIndex];
    if (!node || depth > 100) throw unreadable('GLB', 'its scene is damaged');
    const m = multiply(parent, nodeMatrix(node));
    for (const primitive of (node.mesh === undefined ? undefined : gltf.meshes?.[node.mesh])?.primitives ?? []) {
      if ((primitive.mode ?? 4) !== 4) continue;
      const first = positions.length / 3;
      const { values, width, type } = read(primitive.attributes.POSITION);
      if (width !== 3 || type !== 'float32') throw unreadable('GLB', 'its vertex positions are not plain numbers');
      for (let i = 0; i < values.length; i += 3) {
        const [x, y, z] = [values[i], values[i + 1], values[i + 2]];
        positions.push(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]);
      }
      const indices = primitive.indices === undefined ? values.slice(0, values.length / 3).map((_, i) => i) : read(primitive.indices).values;
      for (const index of indices) triangles.push(first + index);
    }
    for (const child of node.children ?? []) visit(child, m, depth + 1);
  };
  for (const root of gltf.scenes?.[gltf.scene ?? 0]?.nodes ?? []) visit(root, IDENTITY, 0);
  return { positions: Float64Array.from(positions), triangles: Uint32Array.from(triangles) };
}
