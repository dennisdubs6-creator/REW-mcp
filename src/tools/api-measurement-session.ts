/**
 * Tool: rew_api_measurement_session
 *
 * Guided measurement workflow with session state: one slot each for left,
 * right, sub and combined, measured in any order and as often as needed.
 * Sessions persist across tool calls and can be resumed.
 *
 * With a REW Pro licence `measure` runs the sweep. Without one REW refuses,
 * the session remembers which measurements REW held at that moment, and
 * `adopt` takes the sweep the user then runs by hand.
 */

import { z } from 'zod';
import { getActiveApiClient } from './api-connect.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { ToolResponse } from '../types/index.js';
import { tuiEventBus } from '../events/index.js';
import { manualMeasureGuidance } from './measure-fallback.js';
import { measurementIdentities } from './api-measure-workflow.js';
import {
  createSession,
  getSession,
  updateSession,
  listActiveSessions,
  endSession,
  type SessionState,
  type SessionMeasurement,
  type SessionChannel,
} from '../session/index.js';
import {
  SESSION_CHANNELS,
  currentMeasurements,
  missingChannels,
  sequenceStep,
  getNextStep,
  getStepGuidance,
  type SequenceStep,
} from '../session/index.js';

// Input schema
export const ApiMeasurementSessionInputSchema = z.object({
  action: z.enum(['start_session', 'measure', 'adopt', 'get_status', 'stop_session'])
    .describe('Session action: start_session (create new), measure (trigger a sweep for a channel), adopt (take a sweep the user ran in REW as that channel\'s measurement), get_status (check progress), stop_session (end)'),

  session_id: z.string().uuid().optional()
    .describe('Session UUID (required for measure/adopt/get_status/stop_session, omit for start_session)'),

  channel: z.enum(['left', 'right', 'sub', 'combined']).optional()
    .describe('Channel to measure or adopt (required for measure and adopt). Any order; a channel can be measured again. combined is mains and sub playing together.'),

  measurement_uuid: z.string().optional()
    .describe('adopt only: REW UUID of the measurement to adopt. Omit to adopt the one measurement that appeared in REW since measure was called for this channel.'),

  notes: z.string().optional()
    .describe('User description for session (optional for start_session)')
});

export type ApiMeasurementSessionInput = z.infer<typeof ApiMeasurementSessionInputSchema>;

export interface ApiMeasurementSessionResult {
  action: string;
  session_id?: string;
  sequence_step?: SequenceStep;
  next_step?: string | null;
  message: string;
  guidance?: string;
  /** History, oldest first */
  measurements?: SessionMeasurement[];
  /** The latest measurement of each channel */
  current_measurements?: Partial<Record<SessionChannel, SessionMeasurement>>;
  /** Channels a complete session still needs */
  missing_channels?: SessionChannel[];
  /** Channels waiting for a sweep the user runs in REW, to be taken with adopt */
  awaiting_manual_sweep?: SessionChannel[];
  session?: SessionState;
  active_sessions?: SessionState[];
}

/**
 * Where a session stands, in the fields every action reports.
 */
function progress(session: SessionState): Pick<ApiMeasurementSessionResult,
  'sequence_step' | 'next_step' | 'guidance' | 'measurements' | 'current_measurements' | 'missing_channels' | 'awaiting_manual_sweep'> {
  return {
    sequence_step: session.sequence_step,
    next_step: getNextStep(session.measurements),
    guidance: getStepGuidance(session),
    measurements: session.measurements,
    current_measurements: currentMeasurements(session.measurements),
    missing_channels: missingChannels(session.measurements),
    awaiting_manual_sweep: Object.keys(session.pending_manual ?? {}) as SessionChannel[]
  };
}

/**
 * Mark a channel as waiting for a sweep the user runs by hand.
 *
 * The first baseline for a channel is kept: asking again after the user has
 * swept must not swallow that sweep into a new baseline.
 */
function awaitManualSweep(sessionId: string, channel: SessionChannel, baseline: string[]): SessionState {
  const pending = getSession(sessionId).pending_manual ?? {};
  return updateSession(sessionId, {
    pending_manual: { ...pending, [channel]: pending[channel] ?? baseline }
  });
}

/**
 * Record a measurement as the channel's current one and report the session.
 */
function recordMeasurement(
  sessionId: string,
  action: 'measure' | 'adopt',
  measurement: SessionMeasurement
): ToolResponse<ApiMeasurementSessionResult> {
  // The latest state, not what the caller read before talking to REW: another
  // call may have recorded a channel in between
  const session = getSession(sessionId);
  const previousStep = session.sequence_step;
  const measurements = [...session.measurements, measurement];
  const pending = { ...session.pending_manual };
  delete pending[measurement.channel];

  const updated = updateSession(session.session_id, {
    sequence_step: sequenceStep(measurements),
    measurements,
    pending_manual: pending
  });
  const report = progress(updated);

  tuiEventBus.emit('workflow:step_changed', {
    session_id: updated.session_id,
    previous_step: previousStep,
    current_step: updated.sequence_step,
    next_step: report.next_step as SequenceStep | null,
    guidance: report.guidance ?? '',
    measured_channels: SESSION_CHANNELS.filter(channel => report.current_measurements?.[channel]),
    measurement_just_completed: measurement,
  });

  return {
    status: 'success',
    data: {
      action,
      session_id: updated.session_id,
      message: action === 'measure'
        ? `Measurement complete: ${measurement.name}`
        : `Adopted ${measurement.name} as the ${measurement.channel} measurement`,
      ...report
    }
  };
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
        const session = createSession(validated.notes);
        const guidance = getStepGuidance(session);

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
            suggestion: 'Provide channel: left, right, sub, or combined'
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

        // Generate measurement name: {short_session_id}_{channel}
        const shortSessionId = session.session_id.slice(0, 8);
        const measurementName = `${shortSessionId}_${validated.channel}`;

        // Label the sweep in REW. Only a label: a REW without a Pro licence
        // refuses even this (HTTP 401), and that must not stop the session
        // from reaching the manual-sweep path below.
        await client.setMeasureNotes(measurementName);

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

        // What REW holds now: the new sweep is the UUID that is not in here
        const baseline = (await measurementIdentities(client)).map(m => m.uuid);

        // Trigger measurement
        const measureResult = await client.executeMeasureCommand('Measure');

        // Without a Pro licence REW rejects API-triggered measurements (HTTP 401).
        // Not a failure: the user sweeps by hand and adopt takes the result.
        if (measureResult.proLicenseRequired) {
          const waiting = awaitManualSweep(session.session_id, validated.channel, baseline);

          return {
            status: 'success',
            data: {
              action: 'measure',
              session_id: session.session_id,
              message: manualMeasureGuidance(undefined, 'session_adopt'),
              ...progress(waiting)
            }
          };
        }

        // Handle other errors
        if (!measureResult.success) {
          return {
            status: 'error',
            error_type: 'api_error',
            message: measureResult.message || 'Measurement failed',
            suggestion: 'Check REW signal generator and input levels'
          };
        }

        const created = (await measurementIdentities(client)).filter(m => !baseline.includes(m.uuid));

        if (created.length !== 1) {
          // Keep the baseline, so adopt can still pick the sweep up
          awaitManualSweep(session.session_id, validated.channel, baseline);

          return {
            status: 'error',
            error_type: 'measurement_not_verified',
            message: created.length === 0
              ? 'REW accepted the sweep, but no new measurement appeared'
              : `REW accepted the sweep, but ${created.length} new measurements appeared`,
            suggestion: created.length === 0
              ? 'Check REW for an error dialog. Once the measurement is there, call adopt for this channel.'
              : 'Call adopt for this channel with the measurement_uuid of the right one (see rew_api_list_measurements).'
          };
        }

        return recordMeasurement(session.session_id, 'measure', {
          uuid: created[0].uuid,
          name: measurementName,
          channel: validated.channel,
          timestamp: Date.now(),
          source: 'sweep'
        });
      }

      case 'adopt': {
        if (!validated.session_id) {
          return {
            status: 'error',
            error_type: 'validation_error',
            message: 'session_id required for adopt action',
            suggestion: 'Provide session_id from start_session response'
          };
        }

        if (!validated.channel) {
          return {
            status: 'error',
            error_type: 'validation_error',
            message: 'channel required for adopt action',
            suggestion: 'Provide channel: left, right, sub, or combined'
          };
        }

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

        const client = getActiveApiClient();
        if (!client) {
          return {
            status: 'error',
            error_type: 'connection_error',
            message: 'Not connected to REW API. Use rew_api_connect first.',
            suggestion: 'Call rew_api_connect to establish connection'
          };
        }

        const inRew = await measurementIdentities(client);
        let adopted: { uuid: string; name?: string } | undefined;

        if (validated.measurement_uuid) {
          adopted = inRew.find(m => m.uuid === validated.measurement_uuid);
          if (!adopted) {
            return {
              status: 'error',
              error_type: 'measurement_not_found',
              message: `REW has no measurement with UUID ${validated.measurement_uuid}`,
              suggestion: 'Use rew_api_list_measurements to see the UUIDs REW holds'
            };
          }
        } else {
          const latest = getSession(session.session_id);
          const baseline = latest.pending_manual?.[validated.channel];
          if (!baseline) {
            return {
              status: 'error',
              error_type: 'validation_error',
              message: `Nothing is waiting to be adopted for ${validated.channel}`,
              suggestion: 'Call measure for this channel first (it records what REW already holds), or pass measurement_uuid to adopt a specific measurement'
            };
          }

          // New since measure was called, and not already another channel's
          const taken = latest.measurements.map(m => m.uuid);
          const candidates = inRew.filter(m => !baseline.includes(m.uuid) && !taken.includes(m.uuid));

          if (candidates.length === 0) {
            return {
              status: 'error',
              error_type: 'no_new_measurement',
              message: `No new measurement has appeared in REW since measure was called for ${validated.channel}`,
              suggestion: 'Run one sweep in REW, wait for it to finish, then call adopt again'
            };
          }

          if (candidates.length > 1) {
            return {
              status: 'error',
              error_type: 'ambiguous_measurement',
              message: `${candidates.length} new measurements have appeared in REW: ` +
                candidates.map(m => `${m.name ?? 'unnamed'} (${m.uuid})`).join(', '),
              suggestion: `Ask which one is the ${validated.channel} sweep and call adopt with its measurement_uuid`
            };
          }

          adopted = candidates[0];
        }

        // One sweep is one channel. Checked on the latest state, after talking to REW.
        const current = currentMeasurements(getSession(session.session_id).measurements);
        const holder = SESSION_CHANNELS.find(channel => current[channel]?.uuid === adopted.uuid);

        if (holder === validated.channel) {
          const unchanged = getSession(session.session_id);
          return {
            status: 'success',
            data: {
              action: 'adopt',
              session_id: unchanged.session_id,
              message: `${adopted.uuid} is already the ${holder} measurement`,
              ...progress(unchanged)
            }
          };
        }

        if (holder) {
          return {
            status: 'error',
            error_type: 'measurement_already_assigned',
            message: `Measurement ${adopted.uuid} is already the ${holder} measurement of this session`,
            suggestion: `Adopt a different measurement for ${validated.channel}, or re-measure ${holder} first if it was assigned by mistake`
          };
        }

        return recordMeasurement(session.session_id, 'adopt', {
          uuid: adopted.uuid,
          name: adopted.name ?? `${session.session_id.slice(0, 8)}_${validated.channel}`,
          channel: validated.channel,
          timestamp: Date.now(),
          source: 'adopted'
        });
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

          return {
            status: 'success',
            data: {
              action: 'get_status',
              session_id: validated.session_id,
              message: `Session status: ${session.sequence_step}`,
              ...progress(session),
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
          suggestion: 'Use one of: start_session, measure, adopt, get_status, stop_session'
        };
    }

  } catch (error) {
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
