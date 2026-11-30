/**
 * The shared room-dimensions tool input.
 *
 * Every tool that takes room dimensions takes this one input,
 * `{ length, width, height, unit: 'm' | 'ft', positions? }`. The unit is
 * required (there is no default, so metres are never read as feet), each
 * dimension must lie in a plausible room size (`ROOM_DIMENSION_LIMITS_M`), and
 * the tool converts it to metres once, with `roomDimensionsInMetres`, before
 * any analysis.
 *
 * `positions` (optional) places the listener and the speakers in the room, in
 * the same unit, from the floor at the front-left corner: `from_left` across
 * the width, `from_front` along the length (front to rear), `from_floor` up.
 * `roomPositionsInMetres` converts them, and `resolvePlacement` picks the
 * measured speaker's position for an analysis.
 *
 * Instead of all that, `{ saved: "<room>" }` names the layout saved last in the
 * room notebook (by `rew_room_scan` or `rew_notebook`), so it is given once. It
 * is refused when a change was logged after it, unless the caller says nothing
 * moved. `surfaces` are the flat surfaces of a room scan, at any angle.
 */

import { z, type ZodTypeDef } from 'zod';
import { zodToJsonSchema, type JsonSchema7Type } from 'zod-to-json-schema';
import {
  LISTENER_MIN_SPEAKER_DISTANCE_M,
  METRES_PER_FOOT,
  POSITION_MIN_BOUNDARY_CLEARANCE_M,
  ROOM_DIMENSION_LIMITS_M
} from '../analysis/rules.js';
import { distance } from '../analysis/room-geometry.js';
import { NotebookError, ROOM_NAME_PATTERN, latestLayout } from '../notebook/notebook.js';
import type {
  PlaceableSpeakerId,
  Point3M,
  RoomDimensions,
  RoomPlane,
  RoomPositions,
  SpeakerId,
  SpeakerPlacement
} from '../types/index.js';
import type { ConfidenceLimitation } from '../types/guardrails.js';
import type { RoomPositionsEvidence } from '../interpretation/guardrails.js';

export type RoomDimensionUnit = 'm' | 'ft';

const AXES = ['length', 'width', 'height'] as const;

/** Speaker ids that can be placed (`Combined` has no single position). */
export const PLACEABLE_SPEAKER_IDS = ['L', 'R', 'C', 'Sub', 'LFE', 'SL', 'SR', 'RL', 'RR'] as const satisfies readonly PlaceableSpeakerId[];

/** Each position key, the room dimension it runs along, and its internal axis. */
const POSITION_KEYS = [
  { key: 'from_left', along: 'width', axis: 'x', description: 'Distance from the left wall (as the seated listener faces the front), across the width' },
  { key: 'from_front', along: 'length', axis: 'y', description: 'Distance from the front wall (behind the main speakers), along the length' },
  { key: 'from_floor', along: 'height', axis: 'z', description: 'Height above the floor' }
] as const;

type PositionKey = (typeof POSITION_KEYS)[number]['key'];

function toMetres(value: number, unit: RoomDimensionUnit): number {
  return unit === 'ft' ? value * METRES_PER_FOOT : value;
}

function withinLimits(axis: (typeof AXES)[number], metres: number): boolean {
  const [min, max] = ROOM_DIMENSION_LIMITS_M[axis];
  return metres >= min && metres <= max;
}

function feet(metres: number): string {
  return (metres / METRES_PER_FOOT).toFixed(1);
}

/** "4 ft (1.22 m)" or "4 m" */
function received(value: number, unit: RoomDimensionUnit): string {
  return unit === 'ft' ? `${value} ft (${toMetres(value, unit).toFixed(2)} m)` : `${value} m`;
}

/** Why `value` (in `unit`) is not a plausible room `axis`, with a hint when the other unit would fit. */
function implausibleMessage(axis: (typeof AXES)[number], value: number, unit: RoomDimensionUnit): string {
  const [min, max] = ROOM_DIMENSION_LIMITS_M[axis];
  const other: RoomDimensionUnit = unit === 'm' ? 'ft' : 'm';
  const hint = withinLimits(axis, toMetres(value, other))
    ? ` If the value is in ${other === 'm' ? 'metres' : 'feet'}, pass unit '${other}'.`
    : '';
  return `${received(value, unit)} is outside the plausible room ${axis} of ${min}-${max} m (${feet(min)}-${feet(max)} ft).${hint}`;
}

const dimension = (axis: (typeof AXES)[number]): z.ZodNumber =>
  z.number({ invalid_type_error: `${axis} must be a number`, required_error: `${axis} is required` })
    .finite()
    .describe(`Room ${axis} in \`unit\` (plausible: ${ROOM_DIMENSION_LIMITS_M[axis][0]}-${ROOM_DIMENSION_LIMITS_M[axis][1]} m)`);

const coordinate = (key: PositionKey, description: string): z.ZodNumber =>
  z.number({ invalid_type_error: `${key} must be a number`, required_error: `${key} is required` })
    .finite()
    .describe(`${description}, in the room's \`unit\``);

/** A point in the room. */
export const PositionSchema = z.object(
  Object.fromEntries(POSITION_KEYS.map(p => [p.key, coordinate(p.key, p.description)])) as Record<PositionKey, z.ZodNumber>
).strict();

type PositionInput = z.infer<typeof PositionSchema>;

const SpeakersSchema = z.object(
  Object.fromEntries(PLACEABLE_SPEAKER_IDS.map(id => [id, PositionSchema.optional()])) as Record<PlaceableSpeakerId, z.ZodOptional<typeof PositionSchema>>
).strict()
  .refine(speakers => Object.values(speakers).some(p => p !== undefined), 'give the position of at least one speaker')
  .describe("Each speaker's acoustic centre (the woofer, for low frequencies), keyed by speaker id. Combined has no single position.");

const PositionsSchema = z.object({
  listener: PositionSchema.describe('The microphone capsule at ear height, where the measurement was taken'),
  speakers: SpeakersSchema
}).strict().describe(
  "Optional speaker and listener positions, in the room's unit, measured from the floor at the front-left corner " +
  "(front: the wall behind the main speakers; left: as the seated listener faces the front). With them, nulls are " +
  'checked against the boundary nulls the positions predict. Positions describe the layout when the measurement was taken.'
);

/** Room dimension in metres along which each position key runs. */
function extentM(dims: { length: number; width: number; height: number; unit: RoomDimensionUnit }, along: (typeof AXES)[number]): number {
  return toMetres(dims[along], dims.unit);
}

/** Problems with one position: outside the room or too close to a boundary, with a swap hint. */
function positionIssues(
  position: PositionInput,
  dims: { length: number; width: number; height: number; unit: RoomDimensionUnit }
): Array<{ key: PositionKey; message: string }> {
  const issues: Array<{ key: PositionKey; message: string }> = [];
  const clearance = POSITION_MIN_BOUNDARY_CLEARANCE_M;
  const fits = (value: number, along: (typeof AXES)[number]): boolean => {
    const m = toMetres(value, dims.unit);
    return m >= clearance && m <= extentM(dims, along) - clearance;
  };

  for (const { key, along } of POSITION_KEYS) {
    const value = position[key];
    if (fits(value, along)) continue;
    const extent = extentM(dims, along);
    let message =
      `${received(value, dims.unit)} is outside the room or closer than ${clearance} m to a boundary: ${key} must be ` +
      `${clearance}-${(extent - clearance).toFixed(2)} m (the room ${along} is ${extent.toFixed(2)} m).`;
    const swapWith = key === 'from_left' ? 'from_front' : key === 'from_front' ? 'from_left' : undefined;
    if (swapWith) {
      const otherAlong = along === 'width' ? 'length' : 'width';
      if (fits(value, otherAlong) && fits(position[swapWith], along)) {
        message += ` Did you swap from_left and from_front? from_left runs across the width, from_front along the length (front to rear).`;
      }
    }
    issues.push({ key, message });
  }
  return issues;
}

/** A point (metres) in the input's unit and position keys, for echoing back to the user. */
export function pointInUnit(point: Point3M, unit: RoomDimensionUnit): PositionInput {
  const from = (m: number): number => (unit === 'ft' ? m / METRES_PER_FOOT : m);
  return { from_left: from(point.x), from_front: from(point.y), from_floor: from(point.z) };
}

/** A position input in metres. */
export function positionInMetres(position: PositionInput, unit: RoomDimensionUnit): Point3M {
  return {
    x: toMetres(position.from_left, unit),
    y: toMetres(position.from_front, unit),
    z: toMetres(position.from_floor, unit)
  };
}

const SurfacesSchema = z.array(z.object({
  id: z.string().min(1).max(64),
  corners: z.tuple([PositionSchema, PositionSchema, PositionSchema, PositionSchema]),
  partial: z.boolean().optional()
}).strict()).max(100).describe(
  'Flat surfaces from rew_room_scan, as it returned them: reflections are matched to these instead of to the six walls of a box'
);

const ExplicitRoomSchema = z.object({
  length: dimension('length'),
  width: dimension('width'),
  height: dimension('height'),
  unit: z.enum(['m', 'ft'], {
    required_error: "unit is required: 'm' or 'ft'",
    invalid_type_error: "unit must be 'm' or 'ft'"
  }).describe("Unit of length, width and height (and of positions): 'm' (metres) or 'ft' (feet). Required, no default."),
  positions: PositionsSchema.optional(),
  surfaces: SurfacesSchema.optional()
}).strict().superRefine((dims, ctx) => {
  let plausible = true;
  for (const axis of AXES) {
    if (!withinLimits(axis, toMetres(dims[axis], dims.unit))) {
      plausible = false;
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [axis], message: implausibleMessage(axis, dims[axis], dims.unit) });
    }
  }
  if (!dims.positions || !plausible) return;

  const { listener, speakers } = dims.positions;
  for (const issue of positionIssues(listener, dims)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['positions', 'listener', issue.key], message: issue.message });
  }
  const listenerM = positionInMetres(listener, dims.unit);
  for (const id of PLACEABLE_SPEAKER_IDS) {
    const speaker = speakers[id];
    if (!speaker) continue;
    for (const issue of positionIssues(speaker, dims)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['positions', 'speakers', id, issue.key], message: issue.message });
    }
    const apart = distance(listenerM, positionInMetres(speaker, dims.unit));
    if (apart < LISTENER_MIN_SPEAKER_DISTANCE_M) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['positions', 'listener'],
        message: `the listener is ${apart.toFixed(2)} m from speaker ${id}; it must be at least ${LISTENER_MIN_SPEAKER_DISTANCE_M} m away.`
      });
    }
  }
}).describe(
  'Room dimensions with an explicit unit, e.g. { "length": 5, "width": 4, "height": 2.5, "unit": "m" } or ' +
  '{ "length": 16.4, "width": 13.1, "height": 8.2, "unit": "ft" }. length runs front to rear (from the wall behind ' +
  'the main speakers), width left to right. Plausible room sizes only: length and width ' +
  `${ROOM_DIMENSION_LIMITS_M.length[0]}-${ROOM_DIMENSION_LIMITS_M.length[1]} m, height ` +
  `${ROOM_DIMENSION_LIMITS_M.height[0]}-${ROOM_DIMENSION_LIMITS_M.height[1]} m (or the same in feet). Optional ` +
  'positions: { listener: { from_left, from_front, from_floor }, speakers: { L: { ... }, R: { ... } } }. Or ' +
  '{ "saved": "<room>" } for the layout saved last in the notebook: prefer it to asking the user for measurements again.'
);

const SavedRoomSchema = z.object({
  saved: z.string().regex(ROOM_NAME_PATTERN, 'lower-case letters, digits, - and _')
    .describe('Room name: use the layout saved last for it (rew_room_scan place with save_as, or rew_notebook save_layout)'),
  unmoved: z.literal(true).optional()
    .describe('The user said that no change logged since the layout was saved moved a speaker, the listening position or a surface')
}).strict();

/** The stored layout for `{ saved }`, or the input as it is. */
function resolveSaved(input: unknown, ctx: z.RefinementCtx): unknown {
  if (typeof input !== 'object' || input === null || !('saved' in input)) return input;
  const problem = (message: string): never => {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message, fatal: true });
    return z.NEVER;
  };
  const asked = SavedRoomSchema.safeParse(input);
  if (!asked.success) return problem(`a saved layout is { saved, unmoved? } and nothing else: ${asked.error.issues.map(i => i.message).join(', ')}`);
  const { saved, unmoved } = asked.data;
  try {
    const found = latestLayout(saved);
    if (!found) return problem(`no layout is saved for room "${saved}". Save one with rew_room_scan (place, save_as) or rew_notebook (save_layout)`);
    if (found.changes_since.length > 0 && !unmoved) {
      return problem(`the layout of "${saved}" was saved ${found.saved_at}, before: ${found.changes_since.map(c => `"${c}"`).join('; ')}. Ask the user whether ` +
        'that moved a speaker, the listening position or a surface. If not, add unmoved: true. If so, place and save it again');
    }
    return found.layout;
  } catch (error) {
    if (error instanceof NotebookError) return problem(`${error.message} ${error.suggestion}`);
    throw error;
  }
}

export const RoomDimensionsInputSchema = z.preprocess(resolveSaved, ExplicitRoomSchema);

/** The room_dimensions input as advertised: a saved layout, or the numbers. Zod shows only what the preprocessing leads to. */
export function advertiseSavedRoom(jsonSchema: JsonSchema7Type | undefined, def: ZodTypeDef): JsonSchema7Type | undefined {
  if (def !== RoomDimensionsInputSchema._def || !jsonSchema) return jsonSchema;
  const { description, ...explicit } = jsonSchema as JsonSchema7Type & { description?: string };
  return { ...(description !== undefined && { description }), anyOf: [explicit, zodToJsonSchema(SavedRoomSchema, { $refStrategy: 'none' })] } as JsonSchema7Type;
}

export type RoomDimensionsInput = z.infer<typeof RoomDimensionsInputSchema>;

/** The validated input in metres, for the analysis modules (which all take metres). */
export function roomDimensionsInMetres(input: RoomDimensionsInput): RoomDimensions;
export function roomDimensionsInMetres(input: RoomDimensionsInput | undefined): RoomDimensions | undefined;
export function roomDimensionsInMetres(input: RoomDimensionsInput | undefined): RoomDimensions | undefined {
  if (!input) return undefined;
  return {
    length: toMetres(input.length, input.unit),
    width: toMetres(input.width, input.unit),
    height: toMetres(input.height, input.unit)
  };
}

/** The validated positions in metres, when given. */
export function roomPositionsInMetres(input: RoomDimensionsInput | undefined): RoomPositions | undefined {
  if (!input?.positions) return undefined;
  const speakers: RoomPositions['speakers'] = {};
  for (const id of PLACEABLE_SPEAKER_IDS) {
    const position = input.positions.speakers[id];
    if (position) speakers[id] = positionInMetres(position, input.unit);
  }
  return { listener: positionInMetres(input.positions.listener, input.unit), speakers };
}

/** The room scan's surfaces in metres, when given. */
export function roomSurfacesInMetres(input: RoomDimensionsInput | undefined): RoomPlane[] | undefined {
  return input?.surfaces?.map(s => ({
    id: s.id,
    corners: s.corners.map(c => positionInMetres(c, input.unit)) as RoomPlane['corners'],
    ...(s.partial && { partial: true })
  }));
}

/** The positions an analysis used, echoed as given (in the input's unit) so a wrong number can be spotted. */
export interface RoomPositionsUsed {
  speaker_id: PlaceableSpeakerId;
  speaker: PositionInput;
  listener: PositionInput;
  unit: RoomDimensionUnit;
}

/**
 * Whether the room positions apply to a measurement of `speakerId`:
 * - `used`: its placement (metres) and the echo of the positions;
 * - `not_given`: no positions were given;
 * - `not_used`: positions were given, but not for this speaker (or the
 *   measurement is `Combined`), with the limitation that says so.
 */
export type PlacementResolution =
  | { status: 'used'; placement: SpeakerPlacement; positions_used: RoomPositionsUsed }
  | { status: 'not_given' }
  | { status: 'not_used'; speaker_id: SpeakerId; limitation: ConfidenceLimitation };

/** The placement as guardrail evidence (`AdviceEvidence.roomPositions`). */
export function positionsEvidence(placement: PlacementResolution): RoomPositionsEvidence {
  if (placement.status === 'not_used' && placement.speaker_id === 'Combined') return 'combined';
  return placement.status;
}

export function resolvePlacement(input: RoomDimensionsInput | undefined, speakerId: SpeakerId): PlacementResolution {
  const positions = input?.positions;
  if (!input || !positions) return { status: 'not_given' };

  const notUsed = (reason: string): PlacementResolution => ({
    status: 'not_used',
    speaker_id: speakerId,
    limitation: {
      code: 'not_analysed',
      detail: `Room positions were given but not used: ${reason}. Causes are graded as without positions.`
    }
  });
  if (speakerId === 'Combined') {
    return notUsed('the measurement is Combined (several speakers), which has no single speaker position');
  }
  const speaker = positions.speakers[speakerId];
  if (!speaker) return notUsed(`no position was given for speaker ${speakerId}, the measured speaker`);

  return {
    status: 'used',
    placement: {
      speaker_id: speakerId,
      source: positionInMetres(speaker, input.unit),
      listener: positionInMetres(positions.listener, input.unit)
    },
    positions_used: { speaker_id: speakerId, speaker, listener: positions.listener, unit: input.unit }
  };
}
