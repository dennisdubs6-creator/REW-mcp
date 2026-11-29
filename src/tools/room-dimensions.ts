/**
 * The shared room-dimensions tool input.
 *
 * Every tool that takes room dimensions takes this one input,
 * `{ length, width, height, unit: 'm' | 'ft' }`. The unit is required (there
 * is no default, so metres are never read as feet), each dimension must lie in
 * a plausible room size (`ROOM_DIMENSION_LIMITS_M`), and the tool converts it
 * to metres once, with `roomDimensionsInMetres`, before any analysis.
 */

import { z } from 'zod';
import { METRES_PER_FOOT, ROOM_DIMENSION_LIMITS_M } from '../analysis/rules.js';
import type { RoomDimensions } from '../types/index.js';

export type RoomDimensionUnit = 'm' | 'ft';

const AXES = ['length', 'width', 'height'] as const;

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

/** Why `value` (in `unit`) is not a plausible room `axis`, with a hint when the other unit would fit. */
function implausibleMessage(axis: (typeof AXES)[number], value: number, unit: RoomDimensionUnit): string {
  const [min, max] = ROOM_DIMENSION_LIMITS_M[axis];
  const metres = toMetres(value, unit);
  const received = unit === 'ft' ? `${value} ft (${metres.toFixed(2)} m)` : `${value} m`;
  const other: RoomDimensionUnit = unit === 'm' ? 'ft' : 'm';
  const hint = withinLimits(axis, toMetres(value, other))
    ? ` If the value is in ${other === 'm' ? 'metres' : 'feet'}, pass unit '${other}'.`
    : '';
  return `${received} is outside the plausible room ${axis} of ${min}-${max} m (${feet(min)}-${feet(max)} ft).${hint}`;
}

const dimension = (axis: (typeof AXES)[number]): z.ZodNumber =>
  z.number({ invalid_type_error: `${axis} must be a number`, required_error: `${axis} is required` })
    .finite()
    .describe(`Room ${axis} in \`unit\` (plausible: ${ROOM_DIMENSION_LIMITS_M[axis][0]}-${ROOM_DIMENSION_LIMITS_M[axis][1]} m)`);

export const RoomDimensionsInputSchema = z.object({
  length: dimension('length'),
  width: dimension('width'),
  height: dimension('height'),
  unit: z.enum(['m', 'ft'], {
    required_error: "unit is required: 'm' or 'ft'",
    invalid_type_error: "unit must be 'm' or 'ft'"
  }).describe("Unit of length, width and height: 'm' (metres) or 'ft' (feet). Required, no default.")
}).strict().superRefine((dims, ctx) => {
  for (const axis of AXES) {
    if (!withinLimits(axis, toMetres(dims[axis], dims.unit))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [axis], message: implausibleMessage(axis, dims[axis], dims.unit) });
    }
  }
}).describe(
  'Room dimensions with an explicit unit, e.g. { "length": 5, "width": 4, "height": 2.5, "unit": "m" } or ' +
  '{ "length": 16.4, "width": 13.1, "height": 8.2, "unit": "ft" }. Plausible room sizes only: length and width ' +
  `${ROOM_DIMENSION_LIMITS_M.length[0]}-${ROOM_DIMENSION_LIMITS_M.length[1]} m, height ` +
  `${ROOM_DIMENSION_LIMITS_M.height[0]}-${ROOM_DIMENSION_LIMITS_M.height[1]} m (or the same in feet).`
);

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
