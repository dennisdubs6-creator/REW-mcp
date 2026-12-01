/**
 * Length units
 *
 * Every calculation in this codebase works in metres. Feet exist only at the
 * edges: in what a caller passes in and in the prose a caller reads back.
 */

import type { RoomDimensions } from '../types/index.js';

export type LengthUnit = 'm' | 'ft';

export const SPEED_OF_SOUND_M_S = 343; // m/s at 20°C

const METRES_PER_FOOT = 0.3048;

export function toMetres(value: number, unit: LengthUnit): number {
  return unit === 'ft' ? value * METRES_PER_FOOT : value;
}

/**
 * Convert caller-supplied room dimensions to the metres the analysis expects.
 */
export function roomDimensionsInMetres(
  dimensions: { length: number; width: number; height: number; unit: LengthUnit }
): RoomDimensions {
  return {
    length: toMetres(dimensions.length, dimensions.unit),
    width: toMetres(dimensions.width, dimensions.unit),
    height: toMetres(dimensions.height, dimensions.unit)
  };
}

/**
 * Format a distance held in metres for prose.
 *
 * Uses the caller's unit when one is known. When the caller never stated a
 * unit, both are shown so the number cannot be read in the wrong one.
 */
export function formatDistance(metres: number, unit?: LengthUnit): string {
  const m = `${metres.toFixed(2)} m`;
  const ft = `${(metres / METRES_PER_FOOT).toFixed(1)} ft`;

  if (unit === 'm') return m;
  if (unit === 'ft') return ft;
  return `${m} (${ft})`;
}
