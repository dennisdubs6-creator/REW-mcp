/**
 * Room geometry: first-order reflections in a rectangular room
 *
 * The one implementation of "what the speaker and listener positions predict".
 * The speaker is mirrored in each of the six boundaries (image sources), giving
 * each reflection's extra path over the direct sound, its delay and the point
 * on the surface where it reflects. Everything here is a prediction from a
 * rigid, empty rectangular room with first-order reflections only
 * (docs/analysis-rules.md, "Room geometry"); nothing is measured.
 *
 * All inputs and outputs are metres (`Point3M`: x from the left wall across the
 * width, y from the front wall along the length, z from the floor).
 */

import type { Point3M, RoomDimensions, RoomSurface } from '../types/index.js';
import { GEOMETRY_PATH_UNCERTAINTY_M, SPEED_OF_SOUND_M_S } from './rules.js';

export interface PredictedReflection {
  surface: RoomSurface;
  /** The speaker mirrored in the surface. */
  image_source: Point3M;
  direct_path_m: number;
  reflected_path_m: number;
  /** Reflected path minus direct path (Δ). */
  path_difference_m: number;
  /** Arrival after the direct sound, Δ / c. */
  delay_ms: number;
  /** Where the reflection meets the surface. */
  reflection_point: Point3M;
}

export interface PredictedNull {
  /** First cancellation, c / (2Δ). */
  frequency_hz: number;
  /** c / (2(Δ ± GEOMETRY_PATH_UNCERTAINTY_M)); `high_hz` null when Δ is within the uncertainty (no upper bound). */
  range_hz: { low_hz: number; high_hz: number | null };
}

/** Each surface: the axis it is perpendicular to and where it lies on that axis. */
function surfaces(dimensions: RoomDimensions): Array<{ surface: RoomSurface; axis: keyof Point3M; at: number }> {
  return [
    { surface: 'front_wall', axis: 'y', at: 0 },
    { surface: 'rear_wall', axis: 'y', at: dimensions.length },
    { surface: 'left_wall', axis: 'x', at: 0 },
    { surface: 'right_wall', axis: 'x', at: dimensions.width },
    { surface: 'floor', axis: 'z', at: 0 },
    { surface: 'ceiling', axis: 'z', at: dimensions.height }
  ];
}

export function distance(a: Point3M, b: Point3M): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/**
 * The six first-order reflections of `source` heard at `listener`, in the
 * order front, rear, left, right, floor, ceiling.
 */
export function firstOrderReflections(source: Point3M, listener: Point3M, dimensions: RoomDimensions): PredictedReflection[] {
  const direct = distance(source, listener);
  return surfaces(dimensions).map(({ surface, axis, at }) => {
    const image: Point3M = { ...source, [axis]: 2 * at - source[axis] };
    const reflected = distance(image, listener);
    // The image-to-listener line crosses the surface plane at parameter t
    const t = (at - image[axis]) / (listener[axis] - image[axis]);
    const reflectionPoint: Point3M = {
      x: image.x + t * (listener.x - image.x),
      y: image.y + t * (listener.y - image.y),
      z: image.z + t * (listener.z - image.z)
    };
    reflectionPoint[axis] = at;
    const pathDifference = reflected - direct;
    return {
      surface,
      image_source: image,
      direct_path_m: direct,
      reflected_path_m: reflected,
      path_difference_m: pathDifference,
      delay_ms: (pathDifference / SPEED_OF_SOUND_M_S) * 1000,
      reflection_point: reflectionPoint
    };
  });
}

/** The first boundary null a reflection predicts, with its range from the position uncertainty. */
export function predictedBoundaryNull(reflection: PredictedReflection): PredictedNull {
  const delta = reflection.path_difference_m;
  const upper = delta - GEOMETRY_PATH_UNCERTAINTY_M;
  return {
    frequency_hz: SPEED_OF_SOUND_M_S / (2 * delta),
    range_hz: {
      low_hz: SPEED_OF_SOUND_M_S / (2 * (delta + GEOMETRY_PATH_UNCERTAINTY_M)),
      high_hz: upper > 0 ? SPEED_OF_SOUND_M_S / (2 * upper) : null
    }
  };
}

/**
 * The deepest null a reflection can cut, dB (positive): where it arrives in
 * opposite phase at the amplitude its longer path leaves it (1/r spreading off
 * a rigid surface), -20·log10(1 − direct / reflected path).
 */
export function deepestBoundaryNullDb(reflection: PredictedReflection): number {
  return -20 * Math.log10(1 - reflection.direct_path_m / reflection.reflected_path_m);
}

/** "front wall" */
export function surfaceName(surface: RoomSurface): string {
  return surface.replace('_', ' ');
}
