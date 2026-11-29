/**
 * Room-mode shapes at the speaker and listener positions
 *
 * The one implementation of "how strongly a position couples to a mode". In a
 * rigid rectangular room the pressure shape of mode (n_w, n_l, n_h) is
 * `cos(n_w·π·x/W) · cos(n_l·π·y/L) · cos(n_h·π·z/H)`, between -1 and 1: 0 on a
 * node, ±1 on an antinode. A real room's walls are neither rigid nor exactly
 * rectangular, so this is a prediction, not a measurement
 * (docs/analysis-rules.md, "Mode shapes at the given positions").
 *
 * Positions are metres (`Point3M`: x from the left wall across the width, y
 * from the front wall along the length, z from the floor).
 */

import type { ModeNodePosition, ModeShapeAtPositions, Point3M, RoomDimensions, TheoreticalMode } from '../types/index.js';
import { MODE_COUPLING_THRESHOLD } from './rules.js';

/** A mode's index along each dimension. */
export interface ModeIndices {
  length: number;
  width: number;
  height: number;
}

/** Speaker and listener positions, metres. */
export interface ModePositions {
  source: Point3M;
  listener: Point3M;
}

const AXIS_BY_NAME: Record<string, keyof ModeIndices> = { Length: 'length', Width: 'width', Height: 'height' };

/**
 * The indices of an axial or tangential mode from its `dimension` name and
 * `order` encoding (`calculateTheoreticalModes`): axial "Width" order 2 is
 * (0, 2, 0); tangential "Length-Width" order 12 is length 1, width 2.
 * Undefined for an oblique mode or an unknown name.
 */
export function modeIndices(mode: Pick<TheoreticalMode, 'mode_type' | 'dimension' | 'order'>): ModeIndices | undefined {
  const indices: ModeIndices = { length: 0, width: 0, height: 0 };
  if (mode.mode_type === 'axial') {
    const axis = AXIS_BY_NAME[mode.dimension];
    if (!axis) return undefined;
    indices[axis] = mode.order;
    return indices;
  }
  if (mode.mode_type === 'tangential') {
    const [first, second] = mode.dimension.split('-').map(name => AXIS_BY_NAME[name]);
    if (!first || !second) return undefined;
    indices[first] = Math.floor(mode.order / 10);
    indices[second] = mode.order % 10;
    return indices;
  }
  return undefined;
}

/** Pressure shape of a mode at a point of a rigid rectangular room, -1 to 1. */
export function modeShapeAt(indices: ModeIndices, point: Point3M, dimensions: RoomDimensions): number {
  return (
    Math.cos((indices.width * Math.PI * point.x) / dimensions.width) *
    Math.cos((indices.length * Math.PI * point.y) / dimensions.length) *
    Math.cos((indices.height * Math.PI * point.z) / dimensions.height)
  );
}

/**
 * A mode's shape at the speaker and at the listener, and which of them sits
 * near its node (|shape| below `MODE_COUPLING_THRESHOLD`). Undefined for a
 * mode whose indices are not known.
 */
export function modeShapeAtPositions(
  mode: Pick<TheoreticalMode, 'mode_type' | 'dimension' | 'order'>,
  dimensions: RoomDimensions,
  positions: ModePositions
): ModeShapeAtPositions | undefined {
  const indices = modeIndices(mode);
  if (!indices) return undefined;
  const atSpeaker = modeShapeAt(indices, positions.source, dimensions);
  const atListener = modeShapeAt(indices, positions.listener, dimensions);
  const nodeAt: ModeNodePosition[] = [];
  if (Math.abs(atSpeaker) < MODE_COUPLING_THRESHOLD) nodeAt.push('speaker');
  if (Math.abs(atListener) < MODE_COUPLING_THRESHOLD) nodeAt.push('listener');
  return { at_speaker: atSpeaker, at_listener: atListener, node_at: nodeAt };
}

/**
 * Whether a mode is a candidate cause of a feature at the given positions: for
 * a peak both the speaker and the listener couple to it (neither near its
 * node); for a null the speaker or the listener sits near its node.
 */
export function isPositionedModeCandidate(kind: 'peak' | 'null', shape: ModeShapeAtPositions): boolean {
  return kind === 'peak' ? shape.node_at.length === 0 : shape.node_at.length > 0;
}

/** "the listener", "the speaker and the listener" */
export function describeNodePositions(nodeAt: ModeNodePosition[]): string {
  return nodeAt.map(p => `the ${p}`).join(' and ');
}

/** "shape 0.71 at the speaker, 0.00 at the listener" */
export function describeShape(shape: ModeShapeAtPositions): string {
  const value = (v: number): string => (Math.abs(v) < 0.005 ? '0.00' : v.toFixed(2));
  return `shape ${value(shape.at_speaker)} at the speaker, ${value(shape.at_listener)} at the listener`;
}
