/**
 * Tool: rew_api_measurement_session
 *
 * Guided L/R/Sub (or L/R, or one speaker) measurement workflow with session state.
 * Sessions persist across tool calls and can be resumed.
 * REW Pro license required for automated measurements.
 */

import { z } from 'zod';
import { getActiveApiClient } from './api-connect.js';
import { REWApiError } from '../api/rew-api-error.js';
import { SWEEP_MEASURE_COMMAND } from '../api/schemas.js';
import type { ToolResponse } from '../types/index.js';
import { tuiEventBus } from '../events/index.js';
import { compareSweepsInRew } from './api-capture.js';
import {
  LevelCapError,
  describeOutput,
  describeSweepDuration,
  levelCapDbfs,
  levelCapErrorResponse,
  verifyRewLevel,
  SWEEP_MAY_BE_PLAYING,
  type Playback
} from './level-cap.js';
import {
  createSession,
  getSession,
  recordMeasurement,
  listActiveSessions,
  endSession,
  type SessionState,
  type SessionMeasurement,
} from '../session/index.js';
import {
  validateTransition,
  getNextStep,
  getStepGuidance,
  channelToStep,
  PROFILE_CHANNELS,
  type SequenceStep,
} from '../session/index.js';

// Input schema
export const ApiMeasurementSessionInputSchema = z.object({
  action: z.enum(['start_session', 'measure', 'get_status', 'stop_session'])
    .describe('Session action: start_session (create new), measure (trigger measurement), get_status (check progress), stop_session (end)'),

  session_id: z.string().uuid().optional()
    .describe('Session UUID (required for measure/get_status/stop_session, omit for start_session)'),

  channel: z.enum(['left', 'right', 'sub', 'mono']).optional()
    .describe('Channel to measure (required for measure action). One already measured is measured again and replaced'),

  profile: z.enum(['stereo_sub', 'stereo', 'mono']).optional()
    .describe('start_session: which channels the session measures. stereo_sub (default): left, right, sub. stereo: left, right. mono: one speaker'),

  notes: z.string().optional()
    .describe('User description for session (optional for start_session)'),

  accept_similar: z.boolean().optional()
    .describe('measure: record it although it is nearly identical to the other main channel, when the user insists it is a different speaker')
});

export type ApiMeasurementSessionInput = z.infer<typeof ApiMeasurementSessionInputSchema>;

export interface ApiMeasurementSessionResult {
  action: string;
  session_id?: string;
  sequence_step?: SequenceStep;
  next_step?: string | null;
  message: string;
  guidance?: string;
  measurements?: SessionMeasurement[];
  session?: SessionState;
  active_sessions?: SessionState[];
  /** What measure played: level, output and duration. */
  playback?: Playback;
}

/**
 * What to do next. No request here sets REW's output, so before every sweep the
 * user has to: without it each channel would be the same speaker again.
 */
function guidanceFor(session: SessionState): string {
  const guidance = getStepGuidance(session.sequence_step, session.profile);
  const next = getNextStep(session.sequence_step, session.profile);
  if (next === null || next === 'complete') return guidance;
  return `${guidance} Before that, ask the user to switch REW's output to that speaker, or to route only it in their interface or ` +
    "monitor controller: the sweep plays on the output selected in REW, and this tool does not switch REW's output.";
}

/**
 * Execute API measurement session tool
 */
export async function executeApiMeasurementSession(
  input: ApiMeasurementSessionInput
): Promise<ToolResponse<ApiMeasurementSessionResult>> {
  try {
    const validated = ApiMeasurementSessionInputSchema.parse(input);

    switch (validated.action) {
      case 'start_session': {
        // Reject if session_id provided (must omit for new session)
        if (validated.session_id) {
          return {
            status: 'error',
            error_type: 'validation_error',
            message: 'Cannot provide session_id when starting a new session',
            suggestion: 'Omit session_id parameter for start_session action'
          };
        }

        // Create new session
        const session = createSession(validated.notes, validated.profile);
        const guidance = guidanceFor(session);

        tuiEventBus.emit('workflow:session_started', {
          session_id: session.session_id,
          created_at: session.created_at,
          target_spl: session.target_spl,
          notes: session.notes,
        });

        return {
          status: 'success',
          data: {
            action: 'start_session',
            session_id: session.session_id,
            sequence_step: session.sequence_step,
            message: `Session created: ${session.session_id}`,
            guidance,
            measurements: []
          }
        };
      }

      case 'measure': {
        // Require session_id and channel
        if (!validated.session_id) {
          return {
            status: 'error',
            error_type: 'validation_error',
            message: 'session_id required for measure action',
            suggestion: 'Provide session_id from start_session response'
          };
        }

        if (!validated.channel) {
          return {
            status: 'error',
            error_type: 'validation_error',
            message: 'channel required for measure action',
            suggestion: 'Provide channel: left, right, or sub (mono in a mono session)'
          };
        }

        // Get session (throws if not found)
        let session: SessionState;
        try {
          session = getSession(validated.session_id);
        } catch (error) {
          return {
            status: 'error',
            error_type: 'session_error',
            message: error instanceof Error ? error.message : 'Session not found',
            suggestion: 'Use get_status action to list active sessions'
          };
        }

        // Check REW connection
        const client = getActiveApiClient();
        if (!client) {
          return {
            status: 'error',
            error_type: 'connection_error',
            message: 'Not connected to REW API. Use rew_api_connect first.',
            suggestion: 'Call rew_api_connect to establish connection'
          };
        }

        // A channel of this session, next in order or measured before (a retry)
        if (!PROFILE_CHANNELS[session.profile].includes(validated.channel)) {
          return {
            status: 'error',
            error_type: 'sequence_error',
            message: `This session (profile ${session.profile}) does not measure ${validated.channel}`,
            suggestion: `Its channels: ${PROFILE_CHANNELS[session.profile].join(', ')}. Start another session for a different set`
          };
        }
        const isRetry = session.measurements.some(m => m.channel === validated.channel);
        try {
          if (!isRetry) validateTransition(session.sequence_step, channelToStep(validated.channel), session.profile);
        } catch (error) {
          return {
            status: 'error',
            error_type: 'sequence_error',
            message: error instanceof Error ? error.message : 'Invalid sequence transition',
            suggestion: `Current step: ${session.sequence_step}. Expected: ${getNextStep(session.sequence_step, session.profile)}`
          };
        }

        // Capture pre-transition step for event emission
        const previousStep = session.sequence_step;

        // Generate measurement name: {short_session_id}_{channel}
        const shortSessionId = session.session_id.slice(0, 8);
        const measurementName = `${shortSessionId}_${validated.channel}`;

        // Configure measurement notes
        const notesSet = await client.setMeasureNotes(measurementName);
        if (!notesSet) {
          return {
            status: 'error',
            error_type: 'api_error',
            message: 'Failed to set measurement notes',
            suggestion: 'Check REW application state'
          };
        }

        // Enable blocking mode for synchronous measurement
        const blockingSet = await client.setBlockingMode(true);
        if (!blockingSet) {
          return {
            status: 'error',
            error_type: 'api_error',
            message: 'Failed to set blocking mode',
            suggestion: 'Check REW application state'
          };
        }

        // What REW already holds, so the new measurement can be told from it
        const knownUuids = new Set((await client.listMeasurements()).map(m => m.uuid));

        // Read back the level REW will sweep at and refuse above the cap
        const playback: Playback = {
          level_dbfs: await verifyRewLevel('measurement', () => client.getMeasureLevel()),
          cap_dbfs: levelCapDbfs(),
          output: await describeOutput(client),
          duration: await describeSweepDuration(client)
        };

        // Trigger measurement
        const measureResult = await client.executeMeasureCommand(SWEEP_MEASURE_COMMAND);

        // REW answers 401 or 403 when the Pro licence is missing
        if (!measureResult.success && (measureResult.pro_license_required || measureResult.status === 401 || measureResult.status === 403)) {
          return {
            status: 'error',
            error_type: 'license_error',
            message: `REW Pro license required for automated measurements (HTTP ${measureResult.status})${measureResult.message ? `. REW said: "${measureResult.message}"` : ''}`,
            suggestion: 'Upgrade to REW Pro: https://www.roomeqwizard.com/wizardpurchase.html'
          };
        }

        // Handle other errors
        if (measureResult.status === 408) {
          return {
            status: 'error',
            error_type: 'api_error',
            message: `${SWEEP_MAY_BE_PLAYING} Asked for ${playback.level_dbfs} dBFS on ${playback.output}, ${playback.duration}.`,
            suggestion: 'Look at REW: wait for its sweep to end, or cancel it, before measuring again'
          };
        }
        if (!measureResult.success) {
          return {
            status: 'error',
            error_type: 'api_error',
            message: measureResult.message || 'Measurement failed',
            suggestion: 'Check REW signal generator and input levels'
          };
        }

        // Exactly one new measurement is the sweep; the step does not advance on anything else
        const added = (await client.listMeasurements()).filter(m => !knownUuids.has(m.uuid));
        if (added.length !== 1) {
          return {
            status: 'error',
            error_type: added.length === 0 ? 'no_new_measurement' : 'ambiguous_measurement',
            message: added.length === 0
              ? `REW accepted the sweep but no new measurement appeared, so nothing was recorded for the ${validated.channel} channel and the session did not advance.`
              : `${added.length} new measurements appeared in REW (${added.map(m => `"${m.name}" ${m.uuid}`).join(', ')}), so which one is the ${validated.channel} channel is not known. Nothing was recorded and the session did not advance.`,
            suggestion: added.length === 0
              ? 'Check REW for a message (no signal, clipping, cancelled), then measure this channel again'
              : 'Do not measure in REW while the session measures; measure this channel again',
            details: { new_measurements: added.map(m => ({ uuid: m.uuid, name: m.name })) }
          };
        }

        // A left and a right that are one speaker measured twice would read as excellent symmetry
        let notCompared = '';
        const otherMain = validated.channel === 'left' ? 'right' : validated.channel === 'right' ? 'left' : undefined;
        const other = session.measurements.find(m => m.channel === otherMain);
        if (other?.uuid && !validated.accept_similar) {
          const comparison = await compareSweepsInRew(client, added[0].uuid, other.uuid);
          if (comparison.status === 'same_speaker_suspected') {
            return {
              status: 'error',
              error_type: 'same_speaker_suspected',
              message: `"${added[0].name}" is nearly identical to the ${other.channel} measurement (their difference scatters by only ` +
                `${comparison.std_dev_db.toFixed(2)} dB; two speakers in a room differ by more), so the same speaker may have played twice. ` +
                'Nothing was recorded and the session did not advance.',
              suggestion: `Ask the user to switch REW's output so that only the ${validated.channel} speaker plays, then measure it again ` +
                `(or ${other.channel} again, if that was the wrong one); or measure with accept_similar: true if they are certain`,
              details: { new_measurement: { uuid: added[0].uuid, name: added[0].name }, compared_with: other.channel, difference_std_dev_db: comparison.std_dev_db, playback }
            };
          }
          if (comparison.status === 'not_compared') {
            notCompared = ` Not checked that left and right are different speakers: ${comparison.reason}.`;
          }
        }

        const newMeasurement: SessionMeasurement = {
          uuid: added[0].uuid,
          name: measurementName,
          channel: validated.channel,
          timestamp: Date.now()
        };
        const updated = recordMeasurement(validated.session_id, newMeasurement);
        const nextStep = getNextStep(updated.sequence_step, updated.profile);
        const guidance = guidanceFor(updated);

        tuiEventBus.emit('workflow:step_changed', {
          session_id: validated.session_id,
          previous_step: previousStep,
          current_step: updated.sequence_step,
          next_step: nextStep,
          guidance,
          measurement_just_completed: newMeasurement,
        });

        return {
          status: 'success',
          data: {
            action: 'measure',
            session_id: validated.session_id,
            sequence_step: updated.sequence_step,
            next_step: nextStep,
            message: `Measurement complete: ${measurementName} (${playback.level_dbfs} dBFS on ${playback.output}, ${playback.duration}).${notCompared}`,
            guidance,
            measurements: updated.measurements,
            playback
          }
        };
      }

      case 'get_status': {
        // If session_id provided: return full session + guidance
        if (validated.session_id) {
          let session: SessionState;
          try {
            session = getSession(validated.session_id);
          } catch (error) {
            return {
              status: 'error',
              error_type: 'session_error',
              message: error instanceof Error ? error.message : 'Session not found',
              suggestion: 'Use get_status without session_id to list all active sessions'
            };
          }

          const nextStep = getNextStep(session.sequence_step, session.profile);
          const guidance = guidanceFor(session);

          return {
            status: 'success',
            data: {
              action: 'get_status',
              session_id: validated.session_id,
              sequence_step: session.sequence_step,
              next_step: nextStep,
              message: `Session status: ${session.sequence_step}`,
              guidance,
              session
            }
          };
        }

        // No session_id: list all active sessions
        const activeSessions = listActiveSessions();

        return {
          status: 'success',
          data: {
            action: 'get_status',
            message: `Active sessions: ${activeSessions.length}`,
            active_sessions: activeSessions
          }
        };
      }

      case 'stop_session': {
        // Require session_id
        if (!validated.session_id) {
          return {
            status: 'error',
            error_type: 'validation_error',
            message: 'session_id required for stop_session action',
            suggestion: 'Provide session_id to stop'
          };
        }

        // Get session (throws if not found)
        let session: SessionState;
        try {
          session = getSession(validated.session_id);
        } catch (error) {
          return {
            status: 'error',
            error_type: 'session_error',
            message: error instanceof Error ? error.message : 'Session not found',
            suggestion: 'Use get_status action to list active sessions'
          };
        }

        // Emit session completed before deleting session data
        tuiEventBus.emit('workflow:session_completed', {
          session_id: session.session_id,
          sequence_step: session.sequence_step,
          measurements: session.measurements,
          next_step: null,
        });

        // End session
        endSession(validated.session_id);

        const measurementsTaken = session.measurements.length;

        return {
          status: 'success',
          data: {
            action: 'stop_session',
            message: `Session stopped: ${validated.session_id}. Measurements taken: ${measurementsTaken}`,
            measurements: session.measurements,
            sequence_step: session.sequence_step,
            next_step: null
          }
        };
      }

      default:
        return {
          status: 'error',
          error_type: 'validation_error',
          message: `Unknown action: ${validated.action}`,
          suggestion: 'Use one of: start_session, measure, get_status, stop_session'
        };
    }

  } catch (error) {
    if (error instanceof LevelCapError) {
      return levelCapErrorResponse(error);
    }

    if (error instanceof z.ZodError) {
      return {
        status: 'error',
        error_type: 'validation_error',
        message: `Invalid input: ${error.errors.map(e => e.message).join(', ')}`,
        suggestion: 'Check input parameters'
      };
    }

    if (error instanceof REWApiError) {
      tuiEventBus.emit('health:api_error', {
        code: error.code,
        httpStatus: error.httpStatus,
        message: error.message,
      });

      const suggestionMap: Record<string, string> = {
        'NOT_FOUND': 'Check REW application for errors',
        'CONNECTION_REFUSED': 'Ensure REW is running with API enabled. Check Preferences → API → Start',
        'TIMEOUT': 'REW took too long to respond. Check if REW is busy or frozen',
        'INTERNAL_ERROR': 'Check REW application for errors',
        'INVALID_RESPONSE': 'Check REW application for errors'
      };

      return {
        status: 'error',
        error_type: error.code.toLowerCase(),
        message: error.message,
        suggestion: suggestionMap[error.code] || 'Check REW application for errors'
      };
    }

    return {
      status: 'error',
      error_type: 'internal_error',
      message: error instanceof Error ? error.message : 'Unknown error occurred',
      suggestion: 'Check REW API connection'
    };
  }
}
