/**
 * The room as the page holds it: what was typed into the form, and the
 * `room_dimensions` a tool takes. No DOM, so it is tested directly.
 *
 * The page checks only that the form is complete. Whether the room is
 * plausible and the positions fit in it is the server's check, the same one
 * the assistant's calls get, and its message is shown as it is.
 */

import type { RoomInput, RoomPoint, SpeakerId } from './wire.js';

/** The points the form has a row for. */
export const ROOM_POINTS = ['listener', 'L', 'R', 'Sub'] as const;

export type RoomPointKey = (typeof ROOM_POINTS)[number];

export const ROOM_POINT_LABELS: Record<RoomPointKey, string> = {
  listener: 'Microphone',
  L: 'Left speaker',
  R: 'Right speaker',
  Sub: 'Subwoofer'
};

/** A row of the form: three numbers as typed, each possibly empty. */
export interface TypedPoint {
  from_left: string;
  from_front: string;
  from_floor: string;
}

/** The form as typed. Strings, so a half-typed number is kept as it is. */
export interface TypedRoom {
  unit: 'm' | 'ft';
  length: string;
  width: string;
  height: string;
  points: Record<RoomPointKey, TypedPoint>;
}

const EMPTY_POINT: TypedPoint = { from_left: '', from_front: '', from_floor: '' };

export function emptyRoom(): TypedRoom {
  return {
    unit: 'm',
    length: '',
    width: '',
    height: '',
    points: { listener: { ...EMPTY_POINT }, L: { ...EMPTY_POINT }, R: { ...EMPTY_POINT }, Sub: { ...EMPTY_POINT } }
  };
}

/** A typed number; undefined when the field is empty or not a number. */
export function typedNumber(text: string): number | undefined {
  const trimmed = text.trim().replace(',', '.');
  if (trimmed === '') return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : undefined;
}

function isEmpty(point: TypedPoint): boolean {
  return point.from_left.trim() === '' && point.from_front.trim() === '' && point.from_floor.trim() === '';
}

function typedPoint(point: TypedPoint): RoomPoint | undefined {
  const from_left = typedNumber(point.from_left);
  const from_front = typedNumber(point.from_front);
  const from_floor = typedNumber(point.from_floor);
  if (from_left === undefined || from_front === undefined || from_floor === undefined) return undefined;
  return { from_left, from_front, from_floor };
}

export type RoomReading =
  /** Nothing was typed: the tools run without a room. */
  | { status: 'empty' }
  | { status: 'ready'; room: RoomInput }
  /** Something was typed but it cannot be sent yet. */
  | { status: 'incomplete'; problems: string[] };

/** The `room_dimensions` the form holds, or what is still missing. */
export function readRoom(typed: TypedRoom): RoomReading {
  const sizeTyped = [typed.length, typed.width, typed.height].some(v => v.trim() !== '');
  const pointsTyped = ROOM_POINTS.filter(key => !isEmpty(typed.points[key]));
  if (!sizeTyped && pointsTyped.length === 0) return { status: 'empty' };

  const problems: string[] = [];
  const length = typedNumber(typed.length);
  const width = typedNumber(typed.width);
  const height = typedNumber(typed.height);
  if (length === undefined || width === undefined || height === undefined) {
    problems.push('Give the length, the width and the height of the room, as numbers.');
  }

  const points: Partial<Record<RoomPointKey, RoomPoint>> = {};
  for (const key of pointsTyped) {
    const point = typedPoint(typed.points[key]);
    if (point) points[key] = point;
    else problems.push(`${ROOM_POINT_LABELS[key]}: give all three distances, or leave all three empty.`);
  }
  const speakers = (['L', 'R', 'Sub'] as const).filter(key => points[key] !== undefined);
  if (pointsTyped.includes('listener') && pointsTyped.length === 1) {
    problems.push('Give the position of at least one speaker too, or leave the microphone empty.');
  }
  if (!pointsTyped.includes('listener') && pointsTyped.length > 0) {
    problems.push('Give the position of the microphone too: a speaker position is used only together with it.');
  }
  if (problems.length > 0 || length === undefined || width === undefined || height === undefined) {
    return { status: 'incomplete', problems };
  }

  const room: RoomInput = { length, width, height, unit: typed.unit };
  if (points.listener && speakers.length > 0) {
    const placed: Partial<Record<Exclude<SpeakerId, 'Combined'>, RoomPoint>> = {};
    for (const key of speakers) placed[key] = points[key];
    room.positions = { listener: points.listener, speakers: placed };
  }
  return { status: 'ready', room };
}

function text(value: number): string {
  return String(Number(value.toFixed(3)));
}

/** What the plan draws: the walls, and each point that is known. */
export interface PlanRoom {
  length: number;
  width: number;
  /** 0 when not known yet. */
  height: number;
  unit: 'm' | 'ft';
  points: Partial<Record<RoomPointKey, RoomPoint>>;
  surfaces?: RoomInput['surfaces'];
}

/** The plan of a complete room. */
export function planOf(room: RoomInput): PlanRoom {
  const points: PlanRoom['points'] = {};
  if (room.positions) {
    points.listener = room.positions.listener;
    for (const key of ['L', 'R', 'Sub'] as const) {
      const point = room.positions.speakers[key];
      if (point) points[key] = point;
    }
  }
  return { length: room.length, width: room.width, height: room.height, unit: room.unit, points, ...(room.surfaces && { surfaces: room.surfaces }) };
}

/**
 * The plan of a form that may still be incomplete: the walls as soon as the
 * length and the width are typed, and each point whose three distances are.
 * Undefined before that.
 */
export function planOfTyped(typed: TypedRoom): PlanRoom | undefined {
  const length = typedNumber(typed.length);
  const width = typedNumber(typed.width);
  if (length === undefined || width === undefined || length <= 0 || width <= 0) return undefined;
  const points: PlanRoom['points'] = {};
  for (const key of ROOM_POINTS) {
    const point = typedPoint(typed.points[key]);
    if (point) points[key] = point;
  }
  return { length, width, height: typedNumber(typed.height) ?? 0, unit: typed.unit, points };
}

/** "5.2 × 4.1 × 2.65 m, with positions". */
export function describeRoom(room: RoomInput): string {
  const size = `${text(room.length)} × ${text(room.width)} × ${text(room.height)} ${room.unit}`;
  const surfaces = room.surfaces?.length ? `, ${room.surfaces.length} scanned surfaces` : '';
  return `${size}${room.positions ? ', with positions' : ', no positions'}${surfaces}`;
}

/** Where a point is first put when it is placed on the plan and not typed: a usual stereo triangle. */
export function defaultPoint(key: RoomPointKey, room: { length: number; width: number; unit: 'm' | 'ft' }): RoomPoint {
  const height = room.unit === 'm' ? 1.2 : 4;
  const at: Record<RoomPointKey, [number, number, number]> = {
    listener: [0.5, 0.6, height],
    L: [0.3, 0.2, height],
    R: [0.7, 0.2, height],
    Sub: [0.5, 0.12, room.unit === 'm' ? 0.3 : 1]
  };
  const [x, y, z] = at[key];
  return { from_left: Number((x * room.width).toFixed(2)), from_front: Number((y * room.length).toFixed(2)), from_floor: z };
}

/** A dragged point kept inside the room, a little off the walls, on whole hundredths of the unit. */
export function clampToRoom(value: number, extent: number, unit: 'm' | 'ft'): number {
  const margin = unit === 'm' ? 0.05 : 0.17;
  return Number(Math.min(extent - margin, Math.max(margin, value)).toFixed(2));
}
