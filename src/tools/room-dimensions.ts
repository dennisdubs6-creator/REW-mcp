/**
 * Shared `room_dimensions` input for rew_analyze_room and rew_optimize_room.
 */

import { z } from 'zod';

export const RoomDimensionsInputSchema = z.object({
  length: z.number().positive(),
  width: z.number().positive(),
  height: z.number().positive(),
  unit: z.enum(['m', 'ft'])
    .describe("Unit of length, width and height: 'm' (metres) or 'ft' (feet). Required - there is no default.")
});
