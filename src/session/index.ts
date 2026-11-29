/**
 * Session management module for REW MCP server.
 *
 * Provides session state management and measurement sequence enforcement.
 */

export {
  SessionState,
  SessionMeasurement,
  PendingCapture,
  recordMeasurement,
  createSession,
  getSession,
  updateSession,
  listActiveSessions,
  endSession,
  clearAllSessions,
} from './session-state.js';

export {
  SequenceStep,
  SessionChannel,
  SessionProfile,
  PROFILE_CHANNELS,
  nextChannel,
  stepFor,
  validateTransition,
  getNextStep,
  getStepGuidance,
  channelToStep,
} from './sequence-state-machine.js';
