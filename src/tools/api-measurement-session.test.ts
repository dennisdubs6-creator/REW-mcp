/**
 * Unit tests for api-measurement-session tool handler
 *
 * Tests all action branches (start_session, measure, get_status, stop_session) and error paths.
 * Uses vi.mock for getActiveApiClient.
 * Target: 80%+ line coverage of api-measurement-session.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { executeApiMeasurementSession } from './api-measurement-session.js';
import { REWApiError } from '../api/rew-api-error.js';
import { clearAllSessions } from '../session/index.js';

// Mock getActiveApiClient
vi.mock('./api-connect.js', () => ({
  getActiveApiClient: vi.fn()
}));

import { getActiveApiClient } from './api-connect.js';
const mockGetActiveApiClient = vi.mocked(getActiveApiClient);

describe('executeApiMeasurementSession', () => {
  // Mock REW client
  const mockClient = {
    setMeasureNotes: vi.fn(),
    setBlockingMode: vi.fn(),
    listMeasurements: vi.fn(),
    executeMeasureCommand: vi.fn()
  };

  beforeEach(() => {
    vi.clearAllMocks();
    clearAllSessions();
  });

  describe('Connection handling', () => {
    it('should return connection_error when not connected (measure action)', async () => {
      mockGetActiveApiClient.mockReturnValue(null);

      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.status === 'success' ? session.data?.session_id : '';

      const result = await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'left'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('connection_error');
      expect(result.message).toContain('Not connected to REW API');
      expect(result.suggestion).toContain('rew_api_connect');
    });
  });

  describe('start_session action', () => {
    it('should create session and return session_id', async () => {
      const result = await executeApiMeasurementSession({ action: 'start_session' });

      expect(result.status).toBe('success');
      expect(result.data?.action).toBe('start_session');
      expect(result.data?.session_id).toBeTruthy();
      expect(result.data?.sequence_step).toBe('idle');
    });

    it('should return guidance for next step', async () => {
      const result = await executeApiMeasurementSession({ action: 'start_session' });

      expect(result.status).toBe('success');
      expect(result.data?.guidance).toBeTruthy();
      expect(result.data?.guidance).toContain('Left');
    });

    it('should initialize with empty measurements', async () => {
      const result = await executeApiMeasurementSession({ action: 'start_session' });

      expect(result.status).toBe('success');
      expect(result.data?.measurements).toEqual([]);
    });

    it('should store notes when provided', async () => {
      const result = await executeApiMeasurementSession({
        action: 'start_session',
        notes: 'Test session notes'
      });

      expect(result.status).toBe('success');
      expect(result.data?.session_id).toBeTruthy();
    });

    it('should reject if session_id is provided', async () => {
      const result = await executeApiMeasurementSession({
        action: 'start_session',
        session_id: '00000000-0000-0000-0000-000000000000'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('validation_error');
      expect(result.message).toContain('Cannot provide session_id');
      expect(result.suggestion).toContain('Omit session_id');
    });
  });

  describe('measure action', () => {
    beforeEach(() => {
      mockGetActiveApiClient.mockReturnValue(mockClient as any);
    });

    it('should require session_id', async () => {
      const result = await executeApiMeasurementSession({
        action: 'measure',
        channel: 'left'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('validation_error');
      expect(result.message).toContain('session_id required');
      expect(result.suggestion).toContain('start_session');
    });

    it('should require channel', async () => {
      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      const result = await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('validation_error');
      expect(result.message).toContain('channel required');
      expect(result.suggestion).toContain('left, right, sub, or combined');
    });

    it('should return session_error when session not found', async () => {
      const result = await executeApiMeasurementSession({
        action: 'measure',
        session_id: '00000000-0000-0000-0000-000000000001',
        channel: 'left'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('session_error');
      expect(result.message).toContain('Session not found');
      expect(result.suggestion).toContain('get_status');
    });

    it('should take the channels in any order', async () => {
      mockClient.setMeasureNotes.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);
      mockClient.executeMeasureCommand.mockResolvedValue({ success: true, status: 200 });
      mockClient.listMeasurements
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ uuid: 'right-uuid' }]);

      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      // Right before left
      const result = await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'right'
      });

      expect(result.status).toBe('success');
      expect(result.data?.sequence_step).toBe('measuring_right');
      expect(result.data?.missing_channels).toEqual(['left']);
      expect(result.data?.current_measurements?.right?.uuid).toBe('right-uuid');
    });

    it('should set measurement name before measuring', async () => {
      mockClient.setMeasureNotes.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);
      mockClient.listMeasurements.mockResolvedValue([]);
      mockClient.executeMeasureCommand.mockResolvedValue({
        success: true,
        status: 200
      });

      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'left'
      });

      expect(mockClient.setMeasureNotes).toHaveBeenCalled();
      const measurementName = mockClient.setMeasureNotes.mock.calls[0][0];
      expect(measurementName).toContain('left');
    });

    it('should enable blocking mode', async () => {
      mockClient.setMeasureNotes.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);
      mockClient.listMeasurements.mockResolvedValue([]);
      mockClient.executeMeasureCommand.mockResolvedValue({
        success: true,
        status: 200
      });

      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'left'
      });

      expect(mockClient.setBlockingMode).toHaveBeenCalledWith(true);
    });

    it('should execute Measure command', async () => {
      mockClient.setMeasureNotes.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);
      mockClient.listMeasurements.mockResolvedValue([]);
      mockClient.executeMeasureCommand.mockResolvedValue({
        success: true,
        status: 200
      });

      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'left'
      });

      expect(mockClient.executeMeasureCommand).toHaveBeenCalledWith('Measure');
    });

    it('should update session state on success', async () => {
      mockClient.setMeasureNotes.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);
      mockClient.listMeasurements.mockResolvedValue([
        { uuid: 'existing-uuid' }
      ]).mockResolvedValueOnce([]);
      mockClient.executeMeasureCommand.mockResolvedValue({
        success: true,
        status: 200
      });

      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      const result = await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'left'
      });

      expect(result.status).toBe('success');
      expect(result.data?.sequence_step).toBe('measuring_left');
      expect(result.data?.measurements).toHaveLength(1);
    });

    it('should return measurement details and guidance', async () => {
      mockClient.setMeasureNotes.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);
      mockClient.listMeasurements.mockResolvedValue([
        { uuid: 'new-uuid' }
      ]).mockResolvedValueOnce([]);
      mockClient.executeMeasureCommand.mockResolvedValue({
        success: true,
        status: 200
      });

      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      const result = await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'left'
      });

      expect(result.status).toBe('success');
      expect(result.data?.message).toContain('Measurement complete');
      expect(result.data?.guidance).toContain('Still needed: right');
      // One more speaker completes the session
      expect(result.data?.next_step).toBe('complete');
    });

    it('should wait for a manual sweep, not fail, when Pro is required', async () => {
      mockClient.setMeasureNotes.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);
      mockClient.listMeasurements.mockResolvedValue([]);
      mockClient.executeMeasureCommand.mockResolvedValue({
        success: false,
        status: 401,
        proLicenseRequired: true
      });

      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      const result = await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'left'
      });

      expect(result.status).toBe('success');
      expect(result.data?.message).toContain('manually');
      expect(result.data?.message).toContain('rew_api_measurement_session with action adopt');
      expect(result.data?.awaiting_manual_sweep).toEqual(['left']);
      expect(result.data?.measurements).toEqual([]);
      expect(result.data?.sequence_step).toBe('idle');
    });

    it('should set sequence_step to complete after subwoofer measurement', async () => {
      mockClient.setMeasureNotes.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);
      mockClient.listMeasurements.mockResolvedValue([
        { uuid: 'uuid-1' }
      ]).mockResolvedValueOnce([]);
      mockClient.executeMeasureCommand.mockResolvedValue({
        success: true,
        status: 200
      });

      // Start session
      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      // Measure left
      await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'left'
      });

      // Measure right
      mockClient.listMeasurements.mockResolvedValue([
        { uuid: 'uuid-2' }
      ]).mockResolvedValueOnce([{ uuid: 'uuid-1' }]);

      await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'right'
      });

      // Measure sub
      mockClient.listMeasurements.mockResolvedValue([
        { uuid: 'uuid-3' }
      ]).mockResolvedValueOnce([{ uuid: 'uuid-1' }, { uuid: 'uuid-2' }]);

      const result = await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'sub'
      });

      expect(result.status).toBe('success');
      expect(result.data?.sequence_step).toBe('complete');
      expect(result.data?.next_step).toBeNull();
    });

    it('should reach the manual-sweep path when REW refuses even the measurement label', async () => {
      // A REW without a Pro licence answers 401 to POST /measure/notes as well as to the sweep
      mockClient.setMeasureNotes.mockResolvedValue(false);
      mockClient.setBlockingMode.mockResolvedValue(true);
      mockClient.listMeasurements.mockResolvedValue([]);
      mockClient.executeMeasureCommand.mockResolvedValue({
        success: false,
        status: 401,
        proLicenseRequired: true
      });

      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      const result = await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'left'
      });

      expect(result.status).toBe('success');
      expect(result.data?.awaiting_manual_sweep).toEqual(['left']);
    });

    it('should return api_error when setBlockingMode fails', async () => {
      mockClient.setMeasureNotes.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(false);

      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      const result = await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'left'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('api_error');
      expect(result.message).toContain('Failed to set blocking mode');
    });

    it('should return api_error when measurement fails', async () => {
      mockClient.setMeasureNotes.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);
      mockClient.listMeasurements.mockResolvedValue([]);
      mockClient.executeMeasureCommand.mockResolvedValue({
        success: false,
        status: 500,
        message: 'Internal error'
      });

      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      const result = await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'left'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('api_error');
      expect(result.message).toContain('Internal error');
    });
  });

  describe('get_status action', () => {
    it('should return session details when session_id provided', async () => {
      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      const result = await executeApiMeasurementSession({
        action: 'get_status',
        session_id: sessionId
      });

      expect(result.status).toBe('success');
      expect(result.data?.action).toBe('get_status');
      expect(result.data?.session_id).toBe(sessionId);
      expect(result.data?.sequence_step).toBe('idle');
      expect(result.data?.guidance).toBeTruthy();
      expect(result.data?.session).toBeTruthy();
    });

    it('should list all active sessions when no session_id provided', async () => {
      // Create multiple sessions
      await executeApiMeasurementSession({ action: 'start_session' });
      await executeApiMeasurementSession({ action: 'start_session' });

      const result = await executeApiMeasurementSession({
        action: 'get_status'
      });

      expect(result.status).toBe('success');
      expect(result.data?.action).toBe('get_status');
      expect(result.data?.active_sessions).toHaveLength(2);
    });

    it('should return session_error when session not found', async () => {
      const result = await executeApiMeasurementSession({
        action: 'get_status',
        session_id: '00000000-0000-0000-0000-000000000002'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('session_error');
      expect(result.message).toContain('Session not found');
      expect(result.suggestion).toContain('get_status without session_id');
    });

    it('should include next_step in status', async () => {
      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      const result = await executeApiMeasurementSession({
        action: 'get_status',
        session_id: sessionId
      });

      expect(result.status).toBe('success');
      expect(result.data?.next_step).toBe('measuring_left');
    });
  });

  describe('stop_session action', () => {
    it('should require session_id', async () => {
      const result = await executeApiMeasurementSession({
        action: 'stop_session'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('validation_error');
      expect(result.message).toContain('session_id required');
      expect(result.suggestion).toContain('Provide session_id');
    });

    it('should end session and return summary', async () => {
      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      const result = await executeApiMeasurementSession({
        action: 'stop_session',
        session_id: sessionId
      });

      expect(result.status).toBe('success');
      expect(result.data?.action).toBe('stop_session');
      expect(result.data?.message).toContain('Session stopped');
      expect(result.data?.measurements).toEqual([]);
    });

    it('should return session_error when session not found', async () => {
      const result = await executeApiMeasurementSession({
        action: 'stop_session',
        session_id: '00000000-0000-0000-0000-000000000003'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('session_error');
      expect(result.message).toContain('Session not found');
      expect(result.suggestion).toContain('get_status');
    });

    it('should include measurement count in summary', async () => {
      mockGetActiveApiClient.mockReturnValue(mockClient as any);
      mockClient.setMeasureNotes.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);
      mockClient.listMeasurements.mockResolvedValue([
        { uuid: 'uuid-1' }
      ]).mockResolvedValueOnce([]);
      mockClient.executeMeasureCommand.mockResolvedValue({
        success: true,
        status: 200
      });

      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      // Take one measurement
      await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'left'
      });

      const result = await executeApiMeasurementSession({
        action: 'stop_session',
        session_id: sessionId
      });

      expect(result.status).toBe('success');
      expect(result.data?.message).toContain('1');
      expect(result.data?.measurements).toHaveLength(1);
    });

    it('should remove session from active sessions', async () => {
      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      await executeApiMeasurementSession({
        action: 'stop_session',
        session_id: sessionId
      });

      // Verify session no longer exists
      const statusResult = await executeApiMeasurementSession({
        action: 'get_status',
        session_id: sessionId
      });

      expect(statusResult.status).toBe('error');
      expect(statusResult.error_type).toBe('session_error');
    });
  });

  describe('Error handling', () => {
    it('should handle validation_error for invalid action', async () => {
      const result = await executeApiMeasurementSession({
        action: 'invalid_action' as any
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('validation_error');
      expect(result.message).toContain('Invalid input');
    });

    it('should handle REWApiError', async () => {
      mockGetActiveApiClient.mockReturnValue(mockClient as any);
      mockClient.setMeasureNotes.mockRejectedValue(
        new REWApiError('Connection refused', 'CONNECTION_REFUSED', 0)
      );

      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      const result = await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'left'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('connection_refused');
      expect(result.suggestion).toContain('REW is running with API enabled');
    });

    it('should handle unknown errors', async () => {
      mockGetActiveApiClient.mockReturnValue(mockClient as any);
      mockClient.setMeasureNotes.mockRejectedValue(
        new Error('Unexpected error')
      );

      const session = await executeApiMeasurementSession({ action: 'start_session' });
      const sessionId = session.data?.session_id || '';

      const result = await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'left'
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('internal_error');
      expect(result.message).toBe('Unexpected error');
    });
  });

  describe('Full workflow', () => {
    beforeEach(() => {
      mockGetActiveApiClient.mockReturnValue(mockClient as any);
      mockClient.setMeasureNotes.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);
      mockClient.executeMeasureCommand.mockResolvedValue({
        success: true,
        status: 200
      });
    });

    it('should execute complete L/R/Sub workflow', async () => {
      // Start session
      const session = await executeApiMeasurementSession({ action: 'start_session' });
      expect(session.status).toBe('success');
      const sessionId = session.data?.session_id || '';

      // Measure left
      mockClient.listMeasurements
        .mockResolvedValueOnce([])  // before measurement
        .mockResolvedValueOnce([{ uuid: 'left-uuid' }]);  // after measurement

      const leftResult = await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'left'
      });
      expect(leftResult.status).toBe('success');
      expect(leftResult.data?.sequence_step).toBe('measuring_left');
      expect(leftResult.data?.next_step).toBe('complete');
      expect(leftResult.data?.measurements).toHaveLength(1);

      // Measure right
      mockClient.listMeasurements
        .mockResolvedValueOnce([{ uuid: 'left-uuid' }])  // before measurement
        .mockResolvedValueOnce([{ uuid: 'left-uuid' }, { uuid: 'right-uuid' }]);  // after measurement

      const rightResult = await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'right'
      });
      expect(rightResult.status).toBe('success');
      // Left plus right is a complete session; the sub is optional
      expect(rightResult.data?.sequence_step).toBe('complete');
      expect(rightResult.data?.next_step).toBeNull();
      expect(rightResult.data?.missing_channels).toEqual([]);
      expect(rightResult.data?.measurements).toHaveLength(2);

      // Measure sub
      mockClient.listMeasurements
        .mockResolvedValueOnce([{ uuid: 'left-uuid' }, { uuid: 'right-uuid' }])  // before measurement
        .mockResolvedValueOnce([
          { uuid: 'left-uuid' },
          { uuid: 'right-uuid' },
          { uuid: 'sub-uuid' }
        ]);  // after measurement

      const subResult = await executeApiMeasurementSession({
        action: 'measure',
        session_id: sessionId,
        channel: 'sub'
      });
      expect(subResult.status).toBe('success');
      expect(subResult.data?.sequence_step).toBe('complete');
      expect(subResult.data?.next_step).toBeNull();
      expect(subResult.data?.measurements).toHaveLength(3);

      // Stop session
      const stopResult = await executeApiMeasurementSession({
        action: 'stop_session',
        session_id: sessionId
      });
      expect(stopResult.status).toBe('success');
      expect(stopResult.data?.measurements).toHaveLength(3);
    });
  });

  describe('sessions that match real use', () => {
    const LEFT_1 = { uuid: 'left-1', title: 'Left take 1' };
    const LEFT_2 = { uuid: 'left-2', title: 'Left take 2' };
    const RIGHT_1 = { uuid: 'right-1', title: 'Right take 1' };

    let sessionId: string;

    beforeEach(async () => {
      mockGetActiveApiClient.mockReturnValue(mockClient as any);
      mockClient.setMeasureNotes.mockResolvedValue(true);
      mockClient.setBlockingMode.mockResolvedValue(true);
      mockClient.executeMeasureCommand.mockResolvedValue({ success: true, status: 200 });
      sessionId = (await executeApiMeasurementSession({ action: 'start_session' })).data?.session_id || '';
    });

    const measure = (channel: 'left' | 'right' | 'sub' | 'combined') =>
      executeApiMeasurementSession({ action: 'measure', session_id: sessionId, channel });
    const adopt = (channel: 'left' | 'right' | 'sub' | 'combined', measurement_uuid?: string) =>
      executeApiMeasurementSession({ action: 'adopt', session_id: sessionId, channel, measurement_uuid });
    // REW's measurement list before and after one call
    const rewHolds = (...lists: Array<Array<{ uuid: string; title?: string }>>) => {
      mockClient.listMeasurements.mockReset();
      for (const list of lists) mockClient.listMeasurements.mockResolvedValueOnce(list);
    };
    const noProLicence = () => mockClient.executeMeasureCommand.mockResolvedValue(
      { success: false, status: 401, proLicenseRequired: true });

    it('re-measures a channel: the new take is current and the old one stays in the history', async () => {
      rewHolds([], [LEFT_1]);
      await measure('left');
      rewHolds([LEFT_1], [LEFT_1, LEFT_2]);
      const result = await measure('left');

      expect(result.status).toBe('success');
      expect(result.data?.measurements?.map(m => m.uuid)).toEqual(['left-1', 'left-2']);
      expect(result.data?.current_measurements?.left?.uuid).toBe('left-2');
      expect(result.data?.sequence_step).toBe('measuring_left');
    });

    it('finds the new sweep by UUID, wherever REW lists it', async () => {
      // The new measurement is not the last entry
      rewHolds([RIGHT_1], [LEFT_1, RIGHT_1]);
      const result = await measure('left');

      expect(result.data?.current_measurements?.left?.uuid).toBe('left-1');
    });

    it('records nothing when the sweep ran but no new measurement appeared', async () => {
      rewHolds([RIGHT_1], [RIGHT_1]);
      const result = await measure('left');

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('measurement_not_verified');

      const status = await executeApiMeasurementSession({ action: 'get_status', session_id: sessionId });
      expect(status.data?.measurements).toEqual([]);
      expect(status.data?.sequence_step).toBe('idle');
    });

    it('holds a combined measurement without needing it', async () => {
      rewHolds([], [{ uuid: 'combined-1' }]);
      const result = await measure('combined');

      expect(result.status).toBe('success');
      expect(result.data?.current_measurements?.combined?.uuid).toBe('combined-1');
      expect(result.data?.missing_channels).toEqual(['left', 'right']);
    });

    it('adopts the one sweep the user ran after REW refused the API sweep', async () => {
      noProLicence();
      rewHolds([RIGHT_1]);
      const refused = await measure('left');
      expect(refused.data?.awaiting_manual_sweep).toEqual(['left']);

      // The user has swept by hand
      rewHolds([RIGHT_1, LEFT_1]);
      const result = await adopt('left');

      expect(result.status).toBe('success');
      expect(result.data?.current_measurements?.left).toMatchObject({ uuid: 'left-1', name: 'Left take 1', source: 'adopted' });
      expect(result.data?.awaiting_manual_sweep).toEqual([]);
      expect(result.data?.sequence_step).toBe('measuring_left');
    });

    it('completes a whole session without a Pro licence and without a sub', async () => {
      noProLicence();
      rewHolds([]);
      await measure('left');
      rewHolds([LEFT_1]);
      await adopt('left');

      rewHolds([LEFT_1]);
      await measure('right');
      rewHolds([LEFT_1, RIGHT_1]);
      const result = await adopt('right');

      expect(result.data?.sequence_step).toBe('complete');
      expect(result.data?.missing_channels).toEqual([]);
      expect(result.data?.measurements?.map(m => `${m.channel}:${m.uuid}`)).toEqual(['left:left-1', 'right:right-1']);
    });

    it('does not adopt before the sweep has appeared', async () => {
      noProLicence();
      rewHolds([RIGHT_1]);
      await measure('left');

      rewHolds([RIGHT_1]);
      const result = await adopt('left');

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('no_new_measurement');
    });

    it('asks which one when several sweeps appeared, and adopts the one named', async () => {
      noProLicence();
      rewHolds([]);
      await measure('left');

      rewHolds([LEFT_1, LEFT_2]);
      const ambiguous = await adopt('left');
      expect(ambiguous.status).toBe('error');
      expect(ambiguous.error_type).toBe('ambiguous_measurement');
      expect(ambiguous.message).toContain('Left take 1 (left-1)');
      expect(ambiguous.message).toContain('Left take 2 (left-2)');

      rewHolds([LEFT_1, LEFT_2]);
      const result = await adopt('left', 'left-2');
      expect(result.status).toBe('success');
      expect(result.data?.current_measurements?.left?.uuid).toBe('left-2');
    });

    it('does not offer a sweep another channel already took', async () => {
      noProLicence();
      rewHolds([]);
      await measure('left');
      rewHolds([]);
      await measure('right');

      // Both sweeps are in REW; left is named, right is then the only one left
      rewHolds([LEFT_1, RIGHT_1]);
      await adopt('left', 'left-1');
      rewHolds([LEFT_1, RIGHT_1]);
      const result = await adopt('right');

      expect(result.status).toBe('success');
      expect(result.data?.current_measurements?.right?.uuid).toBe('right-1');
    });

    it('adopts an existing measurement by UUID without a measure call first', async () => {
      rewHolds([LEFT_1, RIGHT_1]);
      const result = await adopt('right', 'right-1');

      expect(result.status).toBe('success');
      expect(result.data?.current_measurements?.right?.uuid).toBe('right-1');
    });

    it('keeps the first baseline when measure is asked again after the user has swept', async () => {
      noProLicence();
      rewHolds([RIGHT_1]);
      await measure('left');

      // The sweep is already in REW when measure is called a second time
      rewHolds([RIGHT_1, LEFT_1]);
      const again = await measure('left');
      expect(again.data?.awaiting_manual_sweep).toEqual(['left']);

      rewHolds([RIGHT_1, LEFT_1]);
      const result = await adopt('left');
      expect(result.status).toBe('success');
      expect(result.data?.current_measurements?.left?.uuid).toBe('left-1');
    });

    it('does not let one sweep be two channels', async () => {
      rewHolds([LEFT_1]);
      await adopt('left', 'left-1');

      rewHolds([LEFT_1]);
      const result = await adopt('right', 'left-1');

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('measurement_already_assigned');

      const status = await executeApiMeasurementSession({ action: 'get_status', session_id: sessionId });
      expect(status.data?.sequence_step).toBe('measuring_left');
      expect(status.data?.missing_channels).toEqual(['right']);
    });

    it('adopting the same sweep for the same channel twice changes nothing', async () => {
      rewHolds([LEFT_1]);
      await adopt('left', 'left-1');
      rewHolds([LEFT_1]);
      const result = await adopt('left', 'left-1');

      expect(result.status).toBe('success');
      expect(result.data?.measurements).toHaveLength(1);
    });

    it('records both channels when two adopts overlap', async () => {
      mockClient.listMeasurements.mockReset();
      mockClient.listMeasurements.mockResolvedValue([LEFT_1, RIGHT_1]);

      const [left, right] = await Promise.all([adopt('left', 'left-1'), adopt('right', 'right-1')]);
      expect(left.status).toBe('success');
      expect(right.status).toBe('success');

      const status = await executeApiMeasurementSession({ action: 'get_status', session_id: sessionId });
      expect(status.data?.current_measurements?.left?.uuid).toBe('left-1');
      expect(status.data?.current_measurements?.right?.uuid).toBe('right-1');
      expect(status.data?.sequence_step).toBe('complete');
    });

    it('does not let an API sweep and an overlapping adopt record the same measurement', async () => {
      // measure(left) is held between its sweep and its readback while adopt(right, left-1) records
      let releaseReadback: (list: Array<{ uuid: string; title?: string }>) => void = () => {};
      const readback = new Promise<Array<{ uuid: string; title?: string }>>(resolve => { releaseReadback = resolve; });
      mockClient.listMeasurements.mockReset();
      mockClient.listMeasurements
        .mockResolvedValueOnce([])            // measure: what REW holds before the sweep
        .mockReturnValueOnce(readback)        // measure: readback after the sweep, held
        .mockResolvedValueOnce([LEFT_1]);     // adopt: what REW holds

      const measuring = measure('left');
      await vi.waitFor(() => expect(mockClient.listMeasurements).toHaveBeenCalledTimes(2));

      const adopted = await adopt('right', 'left-1');
      expect(adopted.status).toBe('success');

      releaseReadback([LEFT_1]);
      const measured = await measuring;

      expect(measured.status).toBe('error');
      expect(measured.error_type).toBe('measurement_already_assigned');
      const status = await executeApiMeasurementSession({ action: 'get_status', session_id: sessionId });
      expect(status.data?.measurements).toHaveLength(1);
      expect(status.data?.sequence_step).toBe('measuring_right');
    });

    it('rejects a UUID REW does not hold, and an adopt with nothing waiting', async () => {
      rewHolds([LEFT_1]);
      const unknown = await adopt('left', 'not-in-rew');
      expect(unknown.status).toBe('error');
      expect(unknown.error_type).toBe('measurement_not_found');

      rewHolds([LEFT_1]);
      const nothingWaiting = await adopt('left');
      expect(nothingWaiting.status).toBe('error');
      expect(nothingWaiting.error_type).toBe('validation_error');
      expect(nothingWaiting.message).toContain('Nothing is waiting to be adopted for left');
    });
  });
});
