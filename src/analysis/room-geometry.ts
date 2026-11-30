/**
 * Room geometry: first-order reflections in a rectangular room
 *
 * The one implementation of "what the speaker and listener positions predict".
 * The speaker is mirrored in each of the six boundaries (image sources), giving
 * each reflection's extra path over the direct sound, its delay and the point
 * on the surface where it reflects. Everything here is a prediction from a
 * rigid, empty rectangular room with first-order reflections only
 * (docs/analysis-rules.md, "Room geometry"); nothing is measured. With a room
 * scan, `scannedReflections` uses its surfaces instead of the six boundaries.
 *
 * All inputs and outputs are metres (`Point3M`: x from the left wall across the
 * width, y from the front wall along the length, z from the floor).
 */

import type { Point3M, RoomDimensions, RoomPlane, RoomSurface } from '../types/index.js';
import { FULL_RANGE_BLANKING_MS } from './reflections.js';
import { GEOMETRY_PATH_UNCERTAINTY_M, SPEED_OF_SOUND_M_S } from './rules.js';

export interface PredictedReflection<Surface extends string = RoomSurface> {
  surface: Surface;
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

/** How far outside a scanned surface's rectangle a reflection point may fall, for the click and scan errors. */
const SURFACE_MARGIN_M = 0.1;
/** How far past its rectangle a surface hides what is behind it: a scan trims edges, and leaves seams where surfaces meet. */
const SEAM_M = 0.05;
/** A surface this close to either end of a sight line is what that end is on, and does not hide it. */
const SIGHT_LINE_END_M = 0.1;

const minus = (a: Point3M, b: Point3M): Point3M => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: Point3M, b: Point3M): number => a.x * b.x + a.y * b.y + a.z * b.z;
const along = (a: Point3M, d: Point3M, t: number): Point3M => ({ x: a.x + t * d.x, y: a.y + t * d.y, z: a.z + t * d.z });

/** A rectangle's corner, edges, and unit normal. */
function plane(surface: RoomPlane): { corner: Point3M; u: Point3M; w: Point3M; normal: Point3M } {
  const [corner, next, , last] = surface.corners;
  const u = minus(next, corner), w = minus(last, corner);
  const n = { x: u.y * w.z - u.z * w.y, y: u.z * w.x - u.x * w.z, z: u.x * w.y - u.y * w.x };
  const length = Math.hypot(n.x, n.y, n.z) || 1;
  return { corner, u, w, normal: { x: n.x / length, y: n.y / length, z: n.z / length } };
}

/** Whether a point in the rectangle's plane lies on it, `margin` metres outside included. */
function onRectangle(p: Point3M, { corner, u, w }: ReturnType<typeof plane>, margin: number): boolean {
  const d = minus(p, corner);
  return [u, w].every(edge => {
    const length = Math.sqrt(dot(edge, edge));
    const at = dot(d, edge) / length;
    return at >= -margin && at <= length + margin;
  });
}

/** Whether the line from `a` to `b` passes through a scanned surface, away from both ends. A partial one hides nothing. */
export function crossesSurface(a: Point3M, b: Point3M, surface: RoomPlane): boolean {
  if (surface.partial) return false;
  const p = plane(surface);
  const direction = minus(b, a);
  const rate = dot(direction, p.normal);
  if (Math.abs(rate) < 1e-9) return false;
  const t = dot(minus(p.corner, a), p.normal) / rate;
  const length = Math.sqrt(dot(direction, direction));
  if (t * length < SIGHT_LINE_END_M || (1 - t) * length < SIGHT_LINE_END_M) return false;
  return onRectangle(along(a, direction, t), p, SEAM_M);
}

/**
 * The first-order reflections of `source` heard at `listener` off scanned
 * surfaces, which may stand at any angle: one for each surface that both are in
 * front of, whose rectangle holds the reflection point, and that no other
 * surface hides.
 */
export function scannedReflections(source: Point3M, listener: Point3M, surfaces: RoomPlane[]): PredictedReflection<string>[] {
  const direct = distance(source, listener);
  return surfaces.flatMap(surface => {
    const p = plane(surface);
    const fromSource = dot(minus(source, p.corner), p.normal);
    const fromListener = dot(minus(listener, p.corner), p.normal);
    if (fromSource * fromListener <= 0) return [];
    const image = along(source, p.normal, -2 * fromSource);
    const point = along(image, minus(listener, image), fromSource / (fromSource + fromListener));
    if (!onRectangle(point, p, SURFACE_MARGIN_M)) return [];
    if (surfaces.some(o => o !== surface && (crossesSurface(source, point, o) || crossesSurface(point, listener, o)))) return [];
    const reflected = distance(image, listener);
    const delayMs = ((reflected - direct) / SPEED_OF_SOUND_M_S) * 1000;
    // Cannot be told from the direct sound: the speaker's own front, or the wall it is built into
    if (delayMs < FULL_RANGE_BLANKING_MS) return [];
    return [{
      surface: surface.id,
      image_source: image,
      direct_path_m: direct,
      reflected_path_m: reflected,
      path_difference_m: reflected - direct,
      delay_ms: delayMs,
      reflection_point: point
    }];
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
export function surfaceName(surface: string): string {
  return surface.replaceAll('_', ' ');
}
