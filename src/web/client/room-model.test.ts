import { describe, it, expect } from 'vitest';
import { RoomDimensionsInputSchema } from '../../tools/room-dimensions.js';
import { clampToRoom, defaultPoint, describeRoom, emptyRoom, planOf, planOfTyped, readRoom, typedNumber, type TypedRoom } from './room-model.js';
import { conditionFrom, guessSpeaker } from './naming.js';

function typed(change: (room: TypedRoom) => void): TypedRoom {
  const room = emptyRoom();
  change(room);
  return room;
}

const point = (from_left: string, from_front: string, from_floor: string) => ({ from_left, from_front, from_floor });

describe('readRoom', () => {
  it('is empty until something is typed, so the tools run without a room', () => {
    expect(readRoom(emptyRoom())).toEqual({ status: 'empty' });
  });

  it('gives the size alone when no position is typed', () => {
    const reading = readRoom(typed(r => { r.length = '5.2'; r.width = ' 4,1 '; r.height = '2.65'; }));
    expect(reading).toEqual({ status: 'ready', room: { length: 5.2, width: 4.1, height: 2.65, unit: 'm' } });
  });

  it('gives positions the server accepts, in the unit chosen', () => {
    const reading = readRoom(typed(r => {
      r.unit = 'ft';
      r.length = '17'; r.width = '13.5'; r.height = '8.7';
      r.points.listener = point('6.5', '10', '3.8');
      r.points.L = point('4.3', '2.6', '3.8');
      r.points.Sub = point('6.5', '1.5', '1');
    }));
    expect(reading.status).toBe('ready');
    if (reading.status !== 'ready') return;
    expect(reading.room.positions).toEqual({
      listener: { from_left: 6.5, from_front: 10, from_floor: 3.8 },
      speakers: { L: { from_left: 4.3, from_front: 2.6, from_floor: 3.8 }, Sub: { from_left: 6.5, from_front: 1.5, from_floor: 1 } }
    });
    // What the page builds is what every tool's room input takes
    expect(RoomDimensionsInputSchema.safeParse(reading.room).success).toBe(true);
  });

  it('says what is missing instead of sending half a room', () => {
    const noSize = readRoom(typed(r => { r.length = '5'; }));
    expect(noSize).toMatchObject({ status: 'incomplete', problems: [expect.stringMatching(/length, the width and the height/)] });

    const halfPoint = readRoom(typed(r => { r.length = '5'; r.width = '4'; r.height = '2.5'; r.points.listener = point('2', '3', '1.2'); r.points.L = point('1', '', '1.2'); }));
    expect(halfPoint).toMatchObject({ status: 'incomplete', problems: [expect.stringMatching(/Left speaker: give all three/)] });

    const noSpeaker = readRoom(typed(r => { r.length = '5'; r.width = '4'; r.height = '2.5'; r.points.listener = point('2', '3', '1.2'); }));
    expect(noSpeaker).toMatchObject({ status: 'incomplete', problems: [expect.stringMatching(/at least one speaker/)] });

    const noMicrophone = readRoom(typed(r => { r.length = '5'; r.width = '4'; r.height = '2.5'; r.points.R = point('3', '0.8', '1.2'); }));
    expect(noMicrophone).toMatchObject({ status: 'incomplete', problems: [expect.stringMatching(/microphone too/)] });

    const notANumber = readRoom(typed(r => { r.length = 'five'; r.width = '4'; r.height = '2.5'; }));
    expect(notANumber.status).toBe('incomplete');
  });

  it('reads a typed number with a comma or a point, and nothing else as a number', () => {
    expect(['4,2', ' 4.2 ', '0', '', 'four', '1e999'].map(typedNumber)).toEqual([4.2, 4.2, 0, undefined, undefined, undefined]);
  });
});

describe('the plan', () => {
  it('shows the walls as soon as the size is typed, and each point once it is complete', () => {
    expect(planOfTyped(emptyRoom())).toBeUndefined();
    expect(planOfTyped(typed(r => { r.length = '5'; }))).toBeUndefined();
    const plan = planOfTyped(typed(r => { r.length = '5'; r.width = '4'; r.points.L = point('1', '0.8', '1.2'); r.points.R = point('3', '', ''); }));
    expect(plan).toEqual({ length: 5, width: 4, height: 0, unit: 'm', points: { L: { from_left: 1, from_front: 0.8, from_floor: 1.2 } } });
  });

  it('shows a room given whole, with the surfaces of a scan', () => {
    const corner = { from_left: 0, from_front: 0, from_floor: 0 };
    const plan = planOf({
      length: 5, width: 4, height: 2.5, unit: 'm',
      positions: { listener: { from_left: 2, from_front: 3, from_floor: 1.2 }, speakers: { R: { from_left: 3, from_front: 0.8, from_floor: 1.2 }, C: { from_left: 2, from_front: 0.5, from_floor: 1.2 } } },
      surfaces: [{ id: 'panel', corners: [corner, corner, corner, corner] }]
    });
    // The centre speaker has no row on the page: it is not drawn, and nothing is made up for it
    expect(Object.keys(plan.points).sort()).toEqual(['R', 'listener']);
    expect(plan.surfaces).toHaveLength(1);
    expect(planOf({ length: 5, width: 4, height: 2.5, unit: 'm' }).points).toEqual({});
  });

  it('places a point at a usual spot inside the room, to be dragged from there', () => {
    const room = { length: 5, width: 4, unit: 'm' as const };
    const placed = { listener: defaultPoint('listener', room), L: defaultPoint('L', room), R: defaultPoint('R', room), Sub: defaultPoint('Sub', room) };
    expect(placed.L).toEqual({ from_left: 1.2, from_front: 1, from_floor: 1.2 });
    expect(placed.R.from_left).toBeGreaterThan(placed.L.from_left);
    expect(placed.listener.from_front).toBeGreaterThan(placed.L.from_front);
    expect(RoomDimensionsInputSchema.safeParse({ ...room, height: 2.5, positions: { listener: placed.listener, speakers: { L: placed.L, R: placed.R, Sub: placed.Sub } } }).success).toBe(true);
  });

  it('keeps a dragged point inside the walls, on hundredths', () => {
    expect(clampToRoom(-1, 4, 'm')).toBe(0.05);
    expect(clampToRoom(9, 4, 'm')).toBe(3.95);
    expect(clampToRoom(1.23456, 4, 'm')).toBe(1.23);
    expect(clampToRoom(0, 13, 'ft')).toBe(0.17);
  });

  it('describes a room in a line', () => {
    expect(describeRoom({ length: 5.2, width: 4.1, height: 2.65, unit: 'm' })).toBe('5.2 × 4.1 × 2.65 m, no positions');
    const corner = { from_left: 0, from_front: 0, from_floor: 0 };
    expect(describeRoom({
      length: 17, width: 13.5, height: 8.7, unit: 'ft',
      positions: { listener: corner, speakers: { L: corner } },
      surfaces: [{ id: 'a', corners: [corner, corner, corner, corner] }, { id: 'b', corners: [corner, corner, corner, corner] }]
    })).toBe('17 × 13.5 × 8.7 ft, with positions, 2 scanned surfaces');
  });
});

describe('names', () => {
  it('reads the speaker from a name only when it clearly names one', () => {
    expect(['Left.txt', 'L after move', 'right 10cm', 'R', 'Sub alone', 'LFE'].map(guessSpeaker)).toEqual(['L', 'L', 'R', 'R', 'Sub', 'Sub']);
    // Nothing is guessed from a name that names none, or more than one
    expect(['Sweep 3', 'L+R', 'left and sub', 'Listening position', 'results.txt', ''].map(guessSpeaker)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
  });

  it('makes a condition the server accepts from any name', () => {
    expect(conditionFrom('Left after treatment.txt', 'imported')).toBe('left_after_treatment');
    expect(conditionFrom('  10 cm — från väggen (2).TXT', 'imported')).toBe('10_cm_fr_n_v_ggen_2');
    expect(conditionFrom('???', 'imported')).toBe('imported');
    expect(conditionFrom('x'.repeat(100), 'rew')).toHaveLength(40);
    for (const name of ['Left after treatment.txt', 'ö', 'a b']) expect(conditionFrom(name, 'rew')).toMatch(/^[a-zA-Z0-9_]+$/);
  });
});
