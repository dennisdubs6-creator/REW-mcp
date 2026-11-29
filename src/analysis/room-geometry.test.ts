/**
 * First-order reflections in a rectangular room, against hand-computed geometry
 * (.scratch/3d-room/spec.md, "Testing Decisions").
 */

import { describe, expect, it } from 'vitest';
import { firstOrderReflections, predictedBoundaryNull } from './room-geometry.js';
import type { PredictedReflection } from './room-geometry.js';
import type { RoomSurface } from '../types/index.js';

function bySurface(reflections: PredictedReflection[], surface: RoomSurface): PredictedReflection {
  const found = reflections.find(r => r.surface === surface);
  if (!found) throw new Error(`no ${surface} reflection`);
  return found;
}

describe('firstOrderReflections', () => {
  // 6 x 4 x 3 m room (length x width x height); speaker and listener 2 m apart on one line
  const room = { length: 6, width: 4, height: 3 };
  const speaker = { x: 1, y: 1, z: 1.5 };
  const listener = { x: 1, y: 3, z: 1.5 };
  const reflections = firstOrderReflections(speaker, listener, room);

  it('predicts one reflection per surface', () => {
    expect(reflections.map(r => r.surface).sort()).toEqual(
      ['ceiling', 'floor', 'front_wall', 'left_wall', 'rear_wall', 'right_wall']
    );
  });

  it('front wall: 2 m direct, 4 m reflected path, 5.83 ms delay, reflecting at (1, 0, 1.5)', () => {
    const front = bySurface(reflections, 'front_wall');
    expect(front.direct_path_m).toBeCloseTo(2, 9);
    expect(front.reflected_path_m).toBeCloseTo(4, 9);
    expect(front.path_difference_m).toBeCloseTo(2, 9);
    expect(front.delay_ms).toBeCloseTo(5.831, 3);
    expect(front.image_source).toEqual({ x: 1, y: -1, z: 1.5 });
    expect(front.reflection_point.x).toBeCloseTo(1, 9);
    expect(front.reflection_point.y).toBe(0);
    expect(front.reflection_point.z).toBeCloseTo(1.5, 9);
  });

  it('left wall: reflects half-way between speaker and listener, on the wall', () => {
    const left = bySurface(reflections, 'left_wall');
    expect(left.reflected_path_m).toBeCloseTo(Math.hypot(2, 2), 9);
    expect(left.reflection_point).toEqual({ x: 0, y: 2, z: 1.5 });
  });

  it('floor and ceiling tie when speaker and listener are at half the room height', () => {
    expect(bySurface(reflections, 'floor').delay_ms).toBeCloseTo(bySurface(reflections, 'ceiling').delay_ms, 9);
  });

  it('every reflected path is at least as long as the direct path', () => {
    for (const r of reflections) expect(r.path_difference_m).toBeGreaterThanOrEqual(0);
  });

  it('a symmetric L/R layout gives mirrored predictions', () => {
    const seat = { x: 2, y: 3, z: 1.2 };
    const left = firstOrderReflections({ x: 1, y: 1, z: 1.2 }, seat, room);
    const right = firstOrderReflections({ x: 3, y: 1, z: 1.2 }, seat, room);
    const mirrored: Record<RoomSurface, RoomSurface> = {
      left_wall: 'right_wall', right_wall: 'left_wall',
      front_wall: 'front_wall', rear_wall: 'rear_wall', floor: 'floor', ceiling: 'ceiling'
    };
    for (const l of left) {
      const r = bySurface(right, mirrored[l.surface]);
      expect(r.delay_ms).toBeCloseTo(l.delay_ms, 9);
      expect(r.reflection_point.x).toBeCloseTo(room.width - l.reflection_point.x, 9);
      expect(r.reflection_point.y).toBeCloseTo(l.reflection_point.y, 9);
    }
  });
});

describe('predictedBoundaryNull', () => {
  it('a speaker 0.857 m from the front wall, listener on axis: path difference 1.714 m, null at 100 Hz', () => {
    const room = { length: 5, width: 4, height: 2.5 };
    const front = bySurface(
      firstOrderReflections({ x: 1, y: 0.857, z: 1.2 }, { x: 1, y: 3.857, z: 1.2 }, room),
      'front_wall'
    );
    const predicted = predictedBoundaryNull(front);

    expect(front.path_difference_m).toBeCloseTo(1.714, 9);
    expect(predicted.frequency_hz).toBeCloseTo(100.06, 2);
    // c / (2 (1.714 ± 0.2))
    expect(predicted.range_hz.low_hz).toBeCloseTo(343 / (2 * 1.914), 6);
    expect(predicted.range_hz.high_hz).toBeCloseTo(343 / (2 * 1.514), 6);
  });

  it('has no upper bound when the path difference is within the uncertainty', () => {
    const near = bySurface(
      firstOrderReflections({ x: 1, y: 0.06, z: 1.2 }, { x: 1, y: 3, z: 1.2 }, { length: 5, width: 4, height: 2.5 }),
      'front_wall'
    );
    expect(predictedBoundaryNull(near).range_hz.high_hz).toBeNull();
  });
});
