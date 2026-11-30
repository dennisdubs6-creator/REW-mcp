/**
 * State machine for the measurement sequence of a session.
 *
 * A session measures the channels of its profile, in order. The default
 * profile is Left -> Right -> Sub:
 * idle -> measuring_left -> measuring_right -> (measuring_sub ->) complete
 *
 * Prevents out-of-order measurements and provides user guidance. A channel
 * that was measured can be measured again at any time (a retry).
 */

/** A channel a session measures. `mono`: a system with one speaker. */
export type SessionChannel = 'left' | 'right' | 'sub' | 'mono';

/** Which channels a session measures. */
export type SessionProfile = 'stereo_sub' | 'stereo' | 'mono';

/** Each profile's channels, in measuring order. */
export const PROFILE_CHANNELS: Record<SessionProfile, readonly SessionChannel[]> = {
  stereo_sub: ['left', 'right', 'sub'],
  stereo: ['left', 'right'],
  mono: ['mono']
};

const CHANNEL_NAMES: Record<SessionChannel, string> = {
  left: 'Left speaker',
  right: 'Right speaker',
  sub: 'Subwoofer',
  mono: 'speaker'
};

/**
 * Measurement sequence steps.
 */
export type SequenceStep =
  | 'idle'              // Session created, no measurements yet
  | 'measuring_left'    // Left speaker measured
  | 'measuring_right'   // Right speaker measured
  | 'measuring_sub'     // Subwoofer measured
  | 'measuring_mono'    // The only speaker measured
  | 'complete';         // All measurements done

/** Steps of a profile, in order, from idle to complete. */
function stepsOf(profile: SessionProfile): SequenceStep[] {
  return ['idle', ...PROFILE_CHANNELS[profile].map(channelToStep), 'complete'];
}

/**
 * Validates if a state transition is allowed.
 *
 * @param from - Current state
 * @param to - Desired next state
 * @param profile - The session's channels
 * @throws Error if transition is invalid
 */
export function validateTransition(from: SequenceStep, to: SequenceStep, profile: SessionProfile = 'stereo_sub'): void {
  const next = getNextStep(from, profile);

  if (next !== to) {
    throw new Error(
      `Invalid measurement sequence: Cannot go from '${from}' to '${to}'. Expected next step: ${next ?? 'none (sequence complete)'}`
    );
  }
}

/**
 * Gets the next expected step in the sequence.
 *
 * @param current - Current sequence step
 * @param profile - The session's channels
 * @returns Next step, or null if sequence is complete
 */
export function getNextStep(current: SequenceStep, profile: SessionProfile = 'stereo_sub'): SequenceStep | null {
  const steps = stepsOf(profile);
  const index = steps.indexOf(current);
  return index === -1 ? null : steps[index + 1] ?? null;
}

/** The first channel of the profile that has not been measured, or null when all have. */
export function nextChannel(profile: SessionProfile, measured: SessionChannel[]): SessionChannel | null {
  return PROFILE_CHANNELS[profile].find(c => !measured.includes(c)) ?? null;
}

/**
 * The step a session is at from the channels measured so far: complete when
 * every channel of the profile is, otherwise the last one before the first gap.
 */
export function stepFor(profile: SessionProfile, measured: SessionChannel[]): SequenceStep {
  const next = nextChannel(profile, measured);
  if (next === null) return 'complete';
  const steps = stepsOf(profile);
  return steps[steps.indexOf(channelToStep(next)) - 1];
}

/**
 * Gets user-friendly guidance for the current step.
 *
 * @param step - Current sequence step
 * @param profile - The session's channels
 * @returns Guidance message for user
 */
export function getStepGuidance(step: SequenceStep, profile: SessionProfile = 'stereo_sub'): string {
  if (step === 'complete') return 'Measurement sequence complete. Use stop_session to end.';
  const steps = stepsOf(profile);
  const index = steps.indexOf(step);
  const channels = PROFILE_CHANNELS[profile];
  const next = channels[index];
  if (step === 'idle') return `Ready to start. Measure ${CHANNEL_NAMES[next]} first.`;
  if (next === undefined) return 'All speakers measured. Sequence complete.';
  const done = channels.slice(0, index).map(c => CHANNEL_NAMES[c].replace(' speaker', '')).join(' and ');
  return index === 1
    ? `${CHANNEL_NAMES[channels[0]]} measured. Measure ${CHANNEL_NAMES[next]} next.`
    : `${done} measured. Measure ${CHANNEL_NAMES[next]} next.`;
}

/**
 * Maps channel name to corresponding sequence step.
 * Helper for transition validation when recording measurements.
 *
 * @param channel - Channel being measured
 * @returns Corresponding sequence step
 */
export function channelToStep(channel: SessionChannel): SequenceStep {
  switch (channel) {
    case 'left':
      return 'measuring_left';
    case 'right':
      return 'measuring_right';
    case 'sub':
      return 'measuring_sub';
    case 'mono':
      return 'measuring_mono';
  }
}
