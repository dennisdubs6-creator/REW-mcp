/**
 * Tool: rew_demo_room
 *
 * Loads a computed room to try every analysis on without REW or a microphone.
 * The speakers can be moved and the room treated, so the whole loop (measure,
 * check, change one thing, validate) can be tried. Nothing here is a
 * measurement, and every result says so.
 */

import { z } from 'zod';
import { measurementStore } from '../store/measurement.js';
import { DEMO_LISTENER, DEMO_ROOM, DEMO_SPEAKERS, demoMeasurement, type DemoPosition, type DemoSpeaker, type DemoTreatment } from '../demo/demo-room.js';
import type { ToolResponse } from '../types/index.js';

/** A position inside the demo room, metres. */
const DemoPositionSchema = z.object({
  from_left: z.number().min(0.15).max(DEMO_ROOM.width - 0.15),
  from_front: z.number().min(0.15).max(DEMO_LISTENER.from_front - 0.5),
  from_floor: z.number().min(0.3).max(DEMO_ROOM.height - 0.3)
}).strict();

export const DemoRoomInputSchema = z.object({
  speaker_positions: z.object({ L: DemoPositionSchema.optional(), R: DemoPositionSchema.optional() }).strict().optional()
    .describe('Move a speaker, metres from the floor at the front-left corner (default: the positions in the result). The listener stays'),
  treatment: z.enum(['none', 'treated']).default('none')
    .describe('none, or treated: more absorption on every surface')
}).strict();

export type DemoRoomInput = z.input<typeof DemoRoomInputSchema>;

export interface DemoRoomResult {
  synthetic: true;
  message: string;
  measurements: Array<{ measurement_id: string; speaker_id: DemoSpeaker }>;
  treatment: DemoTreatment;
  /** Pass this as room_dimensions: the positions these were computed for. */
  room_dimensions: {
    length: number;
    width: number;
    height: number;
    unit: 'm';
    positions: { listener: DemoPosition; speakers: Record<DemoSpeaker, DemoPosition> };
  };
  next_steps: string;
}

export async function executeDemoRoom(input: DemoRoomInput): Promise<ToolResponse<DemoRoomResult>> {
  const parsed = DemoRoomInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: 'error',
      error_type: 'validation_error',
      message: `Invalid input: ${parsed.error.errors.map(e => `${e.path.join('.')}: ${e.message}`).join(', ')}`
    };
  }
  const { treatment, speaker_positions } = parsed.data;
  const speakers: Record<DemoSpeaker, DemoPosition> = {
    L: speaker_positions?.L ?? DEMO_SPEAKERS.L,
    R: speaker_positions?.R ?? DEMO_SPEAKERS.R
  };
  const measurements = (['L', 'R'] as const).map(speaker_id => {
    const id = measurementStore.generateId({ speaker_id, condition: 'demo' });
    measurementStore.store(demoMeasurement(id, speaker_id, speakers[speaker_id], treatment));
    return { measurement_id: id, speaker_id };
  });
  return {
    status: 'success',
    data: {
      synthetic: true,
      message: 'Loaded a computed demo room. It is not a measurement and says nothing about any real room: tell the user so.',
      measurements,
      treatment,
      room_dimensions: { ...DEMO_ROOM, unit: 'm', positions: { listener: DEMO_LISTENER, speakers } },
      next_steps:
        'Call rew_checkup with left_measurement_id, right_measurement_id and room_dimensions. To try a change, call this again with a moved ' +
        'speaker or treatment: treated, and compare with rew_optimize_room (evaluate_experiment, validate_adjustment or validate_treatment).'
    }
  };
}
