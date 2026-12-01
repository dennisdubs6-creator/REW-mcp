/**
 * Progress of a measurement session.
 *
 * A session has one slot per channel. Channels can be measured in any order
 * and measured again: the latest measurement of a channel is its current one,
 * and earlier ones stay in the session's history. Left and right are needed
 * for a complete session; sub and combined are optional.
 */

import type { SessionChannel, SessionMeasurement, SessionState } from './session-state.js';

export const SESSION_CHANNELS: SessionChannel[] = ['left', 'right', 'sub', 'combined'];

const REQUIRED_CHANNELS: SessionChannel[] = ['left', 'right'];

/**
 * A one-word summary of how far a session has got.
 */
export type SequenceStep =
  | 'idle'              // Nothing measured yet
  | 'measuring_left'    // Left measured, right still needed
  | 'measuring_right'   // Right measured, left still needed
  | 'measuring_sub'     // Only the subwoofer measured so far
  | 'complete';         // Left and right measured

/**
 * The current (latest) measurement of each channel.
 */
export function currentMeasurements(
  measurements: SessionMeasurement[]
): Partial<Record<SessionChannel, SessionMeasurement>> {
  const current: Partial<Record<SessionChannel, SessionMeasurement>> = {};
  for (const measurement of measurements) {
    current[measurement.channel] = measurement;
  }
  return current;
}

/**
 * Channels a complete session still needs.
 */
export function missingChannels(measurements: SessionMeasurement[]): SessionChannel[] {
  const current = currentMeasurements(measurements);
  return REQUIRED_CHANNELS.filter(channel => !current[channel]);
}

export function sequenceStep(measurements: SessionMeasurement[]): SequenceStep {
  const current = currentMeasurements(measurements);

  if (current.left && current.right) return 'complete';
  if (current.left) return 'measuring_left';
  if (current.right) return 'measuring_right';
  if (current.sub) return 'measuring_sub';
  return 'idle';
}

/**
 * The step that measuring the next needed channel leads to, or null when
 * nothing more is needed.
 */
export function getNextStep(measurements: SessionMeasurement[]): SequenceStep | null {
  const missing = missingChannels(measurements);
  if (missing.length === 0) return null;
  return missing.length === 1 ? 'complete' : channelToStep(missing[0]);
}

/**
 * User-facing guidance for where a session stands.
 */
export function getStepGuidance(session: Pick<SessionState, 'measurements' | 'pending_manual'>): string {
  const current = currentMeasurements(session.measurements);
  const measured = SESSION_CHANNELS.filter(channel => current[channel]);
  const missing = missingChannels(session.measurements);
  const optional = SESSION_CHANNELS.filter(channel => !REQUIRED_CHANNELS.includes(channel) && !current[channel]);
  const awaiting = SESSION_CHANNELS.filter(channel => session.pending_manual?.[channel]);

  const parts: string[] = [];

  if (measured.length === 0) {
    parts.push('Ready to start. Measure Left and Right, in either order.');
  } else if (missing.length > 0) {
    parts.push(`Measured: ${measured.join(', ')}. Still needed: ${missing.join(', ')}.`);
  } else {
    parts.push(`Measured: ${measured.join(', ')}. Left and right are in, so the session is complete; use stop_session to end it.`);
  }

  if (optional.length > 0) {
    parts.push(`Optional: ${optional.join(', ')}.`);
  }

  if (awaiting.length > 0) {
    parts.push(`Waiting for a manual sweep of: ${awaiting.join(', ')}. After the sweep, call adopt for that channel.`);
  }

  parts.push('Any channel can be measured again.');

  return parts.join(' ');
}

/**
 * The step a session is at once only this channel has been measured.
 */
export function channelToStep(channel: SessionChannel): SequenceStep {
  switch (channel) {
    case 'left':
      return 'measuring_left';
    case 'right':
      return 'measuring_right';
    case 'sub':
      return 'measuring_sub';
    case 'combined':
      return 'idle';
  }
}
