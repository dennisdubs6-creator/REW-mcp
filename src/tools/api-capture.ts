/**
 * Tool: rew_api_capture
 *
 * Guided manual capture: the user presses Measure in REW, this tool finds the
 * measurement that appeared, the user says which speaker played, and it is
 * fetched into the server under that speaker. It reads REW only (GET), so it
 * works without a REW Pro licence, and it plays nothing.
 *
 * A measurement is recorded only when exactly one thing is true about it: it
 * was not in REW before, and the user said what played. Nothing is guessed
 * from its place in REW's list.
 */

import { z } from 'zod';
import { getActiveApiClient } from './api-connect.js';
import { executeApiGetMeasurement } from './api-get-measurement.js';
import { REW_UUID_PATTERN } from '../api/schemas.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { MeasurementInfo, REWApiClient } from '../api/rew-client.js';
import { measurementStore } from '../store/measurement.js';
import { responseDifferenceStdDev, SAME_SPEAKER_STD_DEV_DB } from '../analysis/capture-check.js';
import { tuiEventBus } from '../events/index.js';
import {
  PROFILE_CHANNELS,
  createSession,
  getNextStep,
  getSession,
  getStepGuidance,
  nextChannel,
  recordMeasurement,
  updateSession,
  type PendingCapture,
  type SessionChannel,
  type SessionState
} from '../session/index.js';
import type { DataQuality, FrequencyResponseData, SpeakerId, ToolResponse } from '../types/index.js';

/** How often REW's measurement list is read while waiting, ms. */
const POLL_INTERVAL_MS = 1000;

export const ApiCaptureInputSchema = z.object({
  action: z.enum(['arm', 'wait', 'confirm', 'cancel'])
    .describe('arm (note what REW holds, before the user presses Measure), wait (look for the new measurement), confirm (record it under the speaker the user says played), cancel (stop waiting)'),
  session_id: z.string().uuid().optional()
    .describe('Session UUID. arm without one starts a session; every other action needs it'),
  profile: z.enum(['stereo_sub', 'stereo', 'mono']).optional()
    .describe('arm without session_id: which channels the new session measures. stereo_sub (default): left, right, sub. stereo: left, right. mono: one speaker'),
  channel: z.enum(['left', 'right', 'sub', 'mono']).optional()
    .describe('arm: the channel to ask for (default: the next one not measured). One already measured is measured again and replaced'),
  wait_seconds: z.number().min(0).max(50).default(20)
    .describe('wait: how long to look before answering that nothing new has appeared (0 to 50; default 20). Call wait again to go on'),
  measurement_uuid: z.string().regex(REW_UUID_PATTERN).optional()
    .describe('confirm: the UUID that wait reported'),
  speaker_played: z.enum(['left', 'right', 'sub', 'mono', 'unsure', 'both']).optional()
    .describe('confirm: which speaker the user heard, as the user says it; never inferred. unsure and both record nothing'),
  condition: z.string().regex(/^[a-zA-Z0-9_]+$/).default('baseline')
    .describe('confirm: label for what was measured, e.g. baseline or after_traps'),
  accept_similar: z.boolean().default(false)
    .describe('confirm: record it although it is nearly identical to another channel, when the user insists it is a different speaker')
}).strict();

export type ApiCaptureInput = z.input<typeof ApiCaptureInputSchema>;

interface CaptureCandidate {
  uuid: string;
  name: string;
}

export interface ApiCaptureResult {
  action: 'arm' | 'wait' | 'confirm' | 'cancel';
  session_id: string;
  /**
   * armed: press Measure now; waiting: nothing new yet; candidate: exactly one
   * new measurement; ambiguous: several; not_recorded: the user was not sure;
   * recorded; cancelled.
   */
  state: 'armed' | 'waiting' | 'candidate' | 'ambiguous' | 'not_recorded' | 'recorded' | 'cancelled';
  /** The channel being waited for, while one is. */
  channel?: SessionChannel;
  /** The measurements REW holds now and did not when armed. */
  candidates?: CaptureCandidate[];
  recorded?: {
    channel: SessionChannel;
    measurement_id: string;
    measurement_uuid: string;
    name: string;
    has_impulse_data: boolean;
    data_quality: DataQuality;
    notes?: string;
  };
  measured_channels: SessionChannel[];
  next_channel: SessionChannel | null;
  /** What to tell or ask the user now. */
  message: string;
}

const SPEAKER_IDS: Record<SessionChannel, SpeakerId> = { left: 'L', right: 'R', sub: 'Sub', mono: 'C' };

const CHANNEL_LABELS: Record<SessionChannel, string> = {
  left: 'the left speaker only',
  right: 'the right speaker only',
  sub: 'the subwoofer only',
  mono: 'the speaker'
};

function fail(error_type: string, message: string, suggestion: string, details?: unknown): ToolResponse<never> {
  return { status: 'error', error_type, message, suggestion, ...(details !== undefined && { details }) };
}

function resultFor(
  session: SessionState,
  fields: Pick<ApiCaptureResult, 'action' | 'state' | 'message'> & Partial<ApiCaptureResult>
): ToolResponse<ApiCaptureResult> {
  const measured = session.measurements.map(m => m.channel);
  return {
    status: 'success',
    data: {
      session_id: session.session_id,
      ...(session.pending_capture && { channel: session.pending_capture.channel }),
      measured_channels: measured,
      next_channel: nextChannel(session.profile, measured),
      ...fields
    }
  };
}

/** The measurements in REW now that were not there when the session was armed. */
async function newMeasurements(client: REWApiClient, session: SessionState): Promise<CaptureCandidate[]> {
  const known = new Set(session.pending_capture?.known_uuids ?? []);
  return (await client.listMeasurements())
    .filter((m: MeasurementInfo) => !known.has(m.uuid))
    .map(m => ({ uuid: m.uuid, name: m.name }));
}

export async function executeApiCapture(input: ApiCaptureInput): Promise<ToolResponse<ApiCaptureResult>> {
  try {
    const validated = ApiCaptureInputSchema.parse(input);

    if (validated.action !== 'arm' && !validated.session_id) {
      return fail('validation_error', `session_id is required for ${validated.action}`, 'Use the session_id that arm returned');
    }
    let session: SessionState | undefined;
    if (validated.session_id) {
      try {
        session = getSession(validated.session_id);
      } catch (error) {
        return fail('session_error', error instanceof Error ? error.message : 'Session not found', 'Call arm without session_id to start a session');
      }
    }

    if (validated.action === 'cancel') {
      const updated = updateSession(session!.session_id, { pending_capture: undefined });
      return resultFor(updated, { action: 'cancel', state: 'cancelled', message: 'No longer waiting for a measurement. What was recorded is kept.' });
    }

    const client = getActiveApiClient();
    if (!client) {
      return fail('connection_error', 'Not connected to REW API. Use rew_api_connect first.', 'Call rew_api_connect to establish connection');
    }

    switch (validated.action) {
      case 'arm':
        return await arm(client, session, validated);
      case 'wait':
        return await wait(client, session!, validated.wait_seconds);
      default:
        return await confirm(client, session!, validated);
    }
  } catch (error) {
    if (error instanceof z.ZodError) {
      return fail('validation_error', `Invalid input: ${error.errors.map(e => `${e.path.join('.')}: ${e.message}`).join(', ')}`, 'Check input parameters');
    }
    if (error instanceof REWApiError) {
      return fail(error.code.toLowerCase(), error.message, 'Check that REW is running with its API enabled, then call wait again');
    }
    return fail('internal_error', error instanceof Error ? error.message : 'Unknown error occurred', 'Check the REW API connection');
  }
}

async function arm(
  client: REWApiClient,
  existing: SessionState | undefined,
  input: z.output<typeof ApiCaptureInputSchema>
): Promise<ToolResponse<ApiCaptureResult>> {
  const profile = existing?.profile ?? input.profile ?? 'stereo_sub';
  if (existing && input.profile && input.profile !== existing.profile) {
    return fail('validation_error', `This session's profile is ${existing.profile}`, 'Leave profile out, or arm without session_id to start another session');
  }
  const channels = PROFILE_CHANNELS[profile];
  const channel = input.channel ?? nextChannel(profile, existing?.measurements.map(m => m.channel) ?? []);
  if (channel === null) {
    return fail('sequence_complete', 'Every channel of this session is measured', 'Pass channel to measure one again, or go on to rew_checkup with this session_id');
  }
  if (!channels.includes(channel)) {
    return fail('sequence_error', `This session (profile ${profile}) does not measure ${channel}`, `Its channels: ${channels.join(', ')}`);
  }

  // Read REW before creating anything, so a failed read leaves no empty session behind
  const known = (await client.listMeasurements()).map(m => m.uuid);
  const session = existing ?? createSession(undefined, profile);
  if (!existing) {
    tuiEventBus.emit('workflow:session_started', { session_id: session.session_id, created_at: session.created_at });
  }
  const updated = updateSession(session.session_id, {
    pending_capture: { channel, known_uuids: known, armed_at: Date.now() }
  });
  return resultFor(updated, {
    action: 'arm',
    state: 'armed',
    message:
      `Ask the user to route ${CHANNEL_LABELS[channel]} in their interface or monitor controller, keep the microphone at the ` +
      'listening position, and press Measure in REW, then Start (REW plays the sweep; this server plays nothing). Then call wait. ' +
      'Tell them to turn the volume down first if they are unsure of the level.'
  });
}

async function wait(client: REWApiClient, session: SessionState, seconds: number): Promise<ToolResponse<ApiCaptureResult>> {
  const pending = session.pending_capture;
  if (!pending) return fail('not_armed', 'This session is not waiting for a measurement', 'Call arm first');

  const rejected = new Set(pending.rejected_uuids ?? []);
  const look = async (): Promise<CaptureCandidate[]> => (await newMeasurements(client, session)).filter(c => !rejected.has(c.uuid));
  const deadline = Date.now() + seconds * 1000;
  let candidates = await look();
  while (candidates.length === 0 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, Math.min(POLL_INTERVAL_MS, Math.max(0, deadline - Date.now()))));
    candidates = await look();
  }

  if (candidates.length === 0) {
    return resultFor(session, {
      action: 'wait',
      state: 'waiting',
      message: 'No new measurement in REW yet. Ask the user whether the sweep has finished, then call wait again.'
    });
  }
  if (candidates.length > 1) {
    return resultFor(session, {
      action: 'wait',
      state: 'ambiguous',
      candidates,
      message:
        `${candidates.length} new measurements appeared, so which one to use is not known. Ask the user which is the ` +
        `${pending.channel} sweep (and which speaker they heard in it), then confirm with its measurement_uuid.`
    });
  }
  return resultFor(session, {
    action: 'wait',
    state: 'candidate',
    candidates,
    message:
      `REW has one new measurement, "${candidates[0].name}". Ask the user which speaker they heard during the sweep ` +
      '(do not assume it), then confirm with its measurement_uuid and speaker_played.'
  });
}

async function confirm(
  client: REWApiClient,
  session: SessionState,
  input: z.output<typeof ApiCaptureInputSchema>
): Promise<ToolResponse<ApiCaptureResult>> {
  const pending = session.pending_capture;
  if (!pending) return fail('not_armed', 'This session is not waiting for a measurement', 'Call arm first');
  if (!input.measurement_uuid || !input.speaker_played) {
    return fail('validation_error', 'confirm needs measurement_uuid and speaker_played', 'Use the UUID that wait reported, and ask the user which speaker played');
  }

  const candidates = await newMeasurements(client, session);
  const candidate = candidates.find(c => c.uuid === input.measurement_uuid);
  if (!candidate) {
    return fail(
      'not_a_candidate',
      `Measurement ${input.measurement_uuid} is not one that appeared in REW since this capture was armed`,
      candidates.length > 0 ? 'Confirm one of the new measurements in details' : 'Call wait to look for the new measurement',
      { candidates }
    );
  }

  if (input.speaker_played === 'unsure' || input.speaker_played === 'both') {
    const updated = reject(session, pending, candidate.uuid);
    return resultFor(updated, {
      action: 'confirm',
      state: 'not_recorded',
      message:
        `"${candidate.name}" was not recorded: ${input.speaker_played === 'both' ? 'both speakers played' : 'which speaker played is not known'}. ` +
        `Ask the user to route ${CHANNEL_LABELS[pending.channel]} and press Measure again, then call wait.`
    });
  }

  const channel = input.speaker_played;
  if (!PROFILE_CHANNELS[session.profile].includes(channel)) {
    return fail('sequence_error', `This session (profile ${session.profile}) does not measure ${channel}`, `Its channels: ${PROFILE_CHANNELS[session.profile].join(', ')}`);
  }

  const fetched = await executeApiGetMeasurement({
    measurement_uuid: candidate.uuid,
    include_ir: true,
    smoothing: 'none',
    store_measurement: true,
    metadata: { speaker_id: SPEAKER_IDS[channel], condition: input.condition }
  });
  const data = fetched.data;
  if (fetched.status === 'error' || !data?.measurement_id) {
    return fail(fetched.error_type ?? 'fetch_failed', `"${candidate.name}" could not be fetched, so nothing was recorded: ${fetched.message ?? 'no data'}`, 'Call confirm again, or measure again');
  }
  const measurementId = data.measurement_id;

  if (!input.accept_similar) {
    const twin = similarChannel(session, channel, measurementId);
    if (twin) {
      measurementStore.delete(measurementId);
      reject(session, pending, candidate.uuid);
      return fail(
        'same_speaker_suspected',
        `"${candidate.name}" is nearly identical to the ${twin.channel} measurement (their difference scatters by only ` +
          `${twin.std_dev_db.toFixed(2)} dB; two speakers in a room differ by more), so the same speaker may have played twice. Nothing was recorded.`,
        `Ask the user to check that only the ${channel} speaker plays and press Measure again, then call wait; or confirm with accept_similar: true if they are certain`,
        { compared_with: twin.channel, difference_std_dev_db: twin.std_dev_db }
      );
    }
  }

  const previousStep = session.sequence_step;
  const measurement = { uuid: candidate.uuid, measurement_id: measurementId, name: candidate.name, channel, timestamp: Date.now() };
  const updated = recordMeasurement(session.session_id, measurement);
  const guidance = getStepGuidance(updated.sequence_step, updated.profile);
  tuiEventBus.emit('workflow:step_changed', {
    session_id: updated.session_id,
    previous_step: previousStep,
    current_step: updated.sequence_step,
    next_step: getNextStep(updated.sequence_step, updated.profile),
    guidance,
    measurement_just_completed: measurement
  });

  const next = nextChannel(updated.profile, updated.measurements.map(m => m.channel));
  const asked = channel === pending.channel ? '' : ` (the session had asked for ${pending.channel}; it is recorded as ${channel}, the speaker the user heard)`;
  return resultFor(updated, {
    action: 'confirm',
    state: 'recorded',
    recorded: {
      channel,
      measurement_id: measurementId,
      measurement_uuid: candidate.uuid,
      name: candidate.name,
      has_impulse_data: data.summary.has_impulse_data,
      data_quality: data.data_quality,
      ...(data.rew_record.notes !== undefined && { notes: data.rew_record.notes })
    },
    message: `"${candidate.name}" is recorded as ${channel}${asked}. ` +
      (next ? `Call arm for ${next}.` : 'Every channel is measured: call rew_checkup with this session_id.')
  });
}

/** Stop offering a new measurement that was not recorded; it can still be confirmed by its UUID. */
function reject(session: SessionState, pending: PendingCapture, uuid: string): SessionState {
  return updateSession(session.session_id, {
    pending_capture: { ...pending, rejected_uuids: [...(pending.rejected_uuids ?? []), uuid] }
  });
}

/** Another main channel of the session that the new measurement is nearly identical to. */
function similarChannel(
  session: SessionState,
  channel: SessionChannel,
  measurementId: string
): { channel: SessionChannel; std_dev_db: number } | undefined {
  const fr = measurementStore.get(measurementId)?.frequency_response;
  if (!fr || (channel !== 'left' && channel !== 'right')) return undefined;
  const other = session.measurements.find(m => m.channel === (channel === 'left' ? 'right' : 'left'));
  const otherFr = other && measurementStore.get(other.measurement_id ?? other.uuid ?? '')?.frequency_response;
  if (!other || !otherFr) return undefined;
  const comparison = compareSweeps(fr, otherFr);
  return comparison.status === 'same_speaker_suspected' ? { channel: other.channel, std_dev_db: comparison.std_dev_db } : undefined;
}

/** Whether two sweeps look like one speaker measured twice. */
export type SweepComparison =
  | { status: 'same_speaker_suspected' | 'different'; std_dev_db: number }
  | { status: 'not_compared'; reason: string };

function compareSweeps(a: FrequencyResponseData, b: FrequencyResponseData): SweepComparison {
  const stdDev = responseDifferenceStdDev(a, b);
  if (stdDev === undefined) return { status: 'not_compared', reason: 'the responses share too few points' };
  return { status: stdDev < SAME_SPEAKER_STD_DEV_DB ? 'same_speaker_suspected' : 'different', std_dev_db: stdDev };
}

/** {@link compareSweeps} on two measurements in REW. Never throws: a response that cannot be read is not compared. */
export async function compareSweepsInRew(
  client: Partial<Pick<REWApiClient, 'getFrequencyResponse'>>,
  uuidA: string,
  uuidB: string
): Promise<SweepComparison> {
  if (!client.getFrequencyResponse) return { status: 'not_compared', reason: 'responses cannot be read from REW here' };
  try {
    return compareSweeps(await client.getFrequencyResponse(uuidA), await client.getFrequencyResponse(uuidB));
  } catch (error) {
    return { status: 'not_compared', reason: `REW did not give both responses (${error instanceof Error ? error.message : String(error)})` };
  }
}
