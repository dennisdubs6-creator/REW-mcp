/**
 * Shared room inputs for rew_analyze_room and rew_optimize_room.
 */

import { z } from 'zod';
import { toMetres } from '../analysis/units.js';
import type { DiagnosisContext } from '../interpretation/peaks-nulls-interpret.js';

export const RoomDimensionsInputSchema = z.object({
  length: z.number().positive(),
  width: z.number().positive(),
  height: z.number().positive(),
  unit: z.enum(['m', 'ft'])
    .describe("Unit of length, width and height: 'm' (metres) or 'ft' (feet). Required - there is no default.")
});

export const SpeakerBoundaryDistancesInputSchema = z.object({
  wall_behind_speaker: z.number().positive().optional(),
  side_wall: z.number().positive().optional(),
  floor: z.number().positive().optional(),
  ceiling: z.number().positive().optional(),
  unit: z.enum(['m', 'ft'])
    .describe("Unit of the distances: 'm' (metres) or 'ft' (feet). Required - there is no default.")
});

/** Peaks and nulls are diagnosed in the range where the room, not the speaker, shapes the response. */
export const DIAGNOSIS_BAND = { min_frequency_hz: 20, max_frequency_hz: 300 };

/**
 * What the caller supplied about the room, in the form the diagnosis takes:
 * distances in metres, and the unit to word them in.
 */
export function diagnosisContext(input: {
  room_dimensions?: z.infer<typeof RoomDimensionsInputSchema>;
  speaker_boundary_distances?: z.infer<typeof SpeakerBoundaryDistancesInputSchema>;
}): DiagnosisContext {
  const context: DiagnosisContext = {
    unit: input.room_dimensions?.unit ?? input.speaker_boundary_distances?.unit
  };

  if (input.speaker_boundary_distances) {
    const { unit, ...distances } = input.speaker_boundary_distances;
    context.boundaryDistances = Object.fromEntries(
      Object.entries(distances).map(([name, value]) => [name, toMetres(value, unit)])
    );
  }

  return context;
}
