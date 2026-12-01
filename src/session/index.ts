/**
 * Session management module for REW MCP server.
 *
 * Provides session state management and measurement sequence enforcement.
 */

export {
  SessionState,
  SessionMeasurement,
  SessionChannel,
  createSession,
  getSession,
  updateSession,
  listActiveSessions,
  endSession,
  clearAllSessions,
} from './session-state.js';

export {
  SequenceStep,
  SESSION_CHANNELS,
  currentMeasurements,
  missingChannels,
  sequenceStep,
  getNextStep,
  getStepGuidance,
  channelToStep,
} from './sequence-state-machine.js';
