import { describe, expect, it } from 'vitest';
import { parseScan } from './mesh-file.js';

const header = (format: string, elements: string): string => `ply\nformat ${format} 1.0\n${elements}end_header`;
const VERTICES = 'element vertex 3\nproperty uchar x\nproperty uchar y\nproperty uchar z\n';

describe('parseScan on a PLY cut off at end_header', () => {
  it.each(['ascii', 'binary_little_endian', 'binary_big_endian'])('refuses %s as cut short', format => {
    const file = Buffer.from(header(format, `${VERTICES}element face 1\nproperty list uchar uchar vertex_indices\n`));
    expect(() => parseScan('room.ply', file)).toThrow('This PLY file could not be read: it is cut short or damaged');
  });

  it('never reads the header bytes as a mesh', () => {
    // Long enough that the header's own characters fill the vertices and one face
    const elements = `element vertex 200\nproperty uchar x\nproperty uchar y\nproperty uchar z\n`
      + 'element face 1\nproperty list uchar uchar vertex_indices\n'
      + `comment ${'x'.repeat(700)}\n`;
    const file = Buffer.from(header('binary_little_endian', elements));
    expect(() => parseScan('room.ply', file)).toThrow('it is cut short or damaged');
  });
});
