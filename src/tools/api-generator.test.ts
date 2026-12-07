/**
 * Unit tests for executeApiGenerator tool handler
 *
 * Tests all action branches, error paths, and edge cases.
 * Target: 70%+ line coverage of api-generator.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { apiGeneratorTool } from './api-generator.js';
import { runTool } from './runner.js';
import { fakeClient } from './fake-client.js';
import { REWApiError } from '../api/rew-api-error.js';
import { z } from 'zod';


describe('executeApiGenerator', () => {
  // Mock client structure
  const mockClient = fakeClient({
    getGeneratorStatus: vi.fn(),
    getGeneratorSignal: vi.fn(),
    getGeneratorLevel: vi.fn(),
    getGeneratorFrequency: vi.fn(),
    getGeneratorCommands: vi.fn(),
    getGeneratorSignals: vi.fn(),
    executeGeneratorCommand: vi.fn(),
    setGeneratorSignal: vi.fn(),
    setGeneratorLevel: vi.fn(),
    setGeneratorFrequency: vi.fn()
  });

  const run = (input: unknown) => runTool(apiGeneratorTool, input, mockClient);

  beforeEach(() => {
    vi.clearAllMocks();
  });


  describe('status action', () => {
    beforeEach(() => {
    });

    it('should return complete generator status when playing', async () => {
      mockClient.getGeneratorStatus.mockResolvedValue({
        signal: 'Pink noise',
        level: -18,
        level_unit: 'dBFS',
        available_commands: ['Play', 'Stop'],
      });
      mockClient.getGeneratorFrequency.mockResolvedValue(1000);

      const result = await run({ action: 'status' });

      expect(result.status).toBe('success');
      expect(result.data?.action).toBe('status');
      expect(result.data?.success).toBe(true);
      expect(result.data?.generator_status?.signal).toBe('Pink noise');
      expect(result.data?.generator_status?.level_db).toBe(-18);
      expect(result.data?.generator_status?.playing).toBe(true);
      expect(result.data?.generator_status?.frequency_hz).toBe(1000);
      expect(result.data?.available_commands).toEqual(['Play', 'Stop']);
    });

    it('should return complete generator status when stopped', async () => {
      mockClient.getGeneratorStatus.mockResolvedValue({
        signal: 'Sine',
        level: -12,
        level_unit: 'dBFS',
        available_commands: ['Play'],
      });
      mockClient.getGeneratorFrequency.mockResolvedValue(500);

      const result = await run({ action: 'status' });

      expect(result.status).toBe('success');
      expect(result.data?.generator_status?.playing).toBe(false);
    });

    it('should handle null/undefined status values gracefully', async () => {
      mockClient.getGeneratorStatus.mockResolvedValue({
        signal: 'unknown',
        level: 0,
        level_unit: 'dBFS',
        available_commands: [],
      });
      mockClient.getGeneratorFrequency.mockResolvedValue(null);

      const result = await run({ action: 'status' });

      expect(result.status).toBe('success');
      expect(result.data?.generator_status?.playing).toBe(false);
      expect(result.data?.generator_status?.signal).toBe('unknown');
    });

    it('should use signal from composed getGeneratorStatus', async () => {
      mockClient.getGeneratorStatus.mockResolvedValue({
        signal: 'Pink noise',
        level: -18,
        level_unit: 'dBFS',
        available_commands: ['Play', 'Stop'],
      });
      mockClient.getGeneratorFrequency.mockResolvedValue(1000);

      const result = await run({ action: 'status' });

      expect(result.data?.generator_status?.signal).toBe('Pink noise');
    });

    it('should use level from composed getGeneratorStatus', async () => {
      mockClient.getGeneratorStatus.mockResolvedValue({
        signal: 'Pink noise',
        level: -15,
        level_unit: 'dBFS',
        available_commands: ['Play', 'Stop'],
      });
      mockClient.getGeneratorFrequency.mockResolvedValue(1000);

      const result = await run({ action: 'status' });

      expect(result.data?.generator_status?.level_db).toBe(-15);
    });
  });

  describe('list_signals action', () => {
    beforeEach(() => {
    });

    it('should return available signals list', async () => {
      mockClient.getGeneratorSignals.mockResolvedValue([
        'Pink noise',
        'White noise',
        'Sine',
        'Sweep'
      ]);

      const result = await run({ action: 'list_signals' });

      expect(result.status).toBe('success');
      expect(result.data?.action).toBe('list_signals');
      expect(result.data?.success).toBe(true);
      expect(result.data?.message).toContain('4 signals available');
      expect(result.data?.available_signals).toHaveLength(4);
      expect(result.data?.available_signals).toContain('Pink noise');
    });

    it('should handle empty signals list', async () => {
      mockClient.getGeneratorSignals.mockResolvedValue([]);

      const result = await run({ action: 'list_signals' });

      expect(result.status).toBe('success');
      expect(result.data?.message).toContain('0 signals available');
      expect(result.data?.available_signals).toEqual([]);
    });
  });

  describe('start action', () => {
    beforeEach(() => {
    });

    it('should call executeGeneratorCommand with Play when successful', async () => {
      mockClient.executeGeneratorCommand.mockResolvedValue(true);

      const result = await run({ action: 'start' });

      expect(result.status).toBe('success');
      expect(result.data?.action).toBe('start');
      expect(result.data?.success).toBe(true);
      expect(result.data?.message).toBe('Generator started');
      expect(mockClient.executeGeneratorCommand).toHaveBeenCalledWith('Play');
    });

    it('should return failure message when executeGeneratorCommand returns false', async () => {
      mockClient.executeGeneratorCommand.mockResolvedValue(false);

      const result = await run({ action: 'start' });

      expect(result.status).toBe('success');
      expect(result.data?.success).toBe(false);
      expect(result.data?.message).toBe('Failed to start generator');
    });
  });

  describe('stop action', () => {
    beforeEach(() => {
    });

    it('should call executeGeneratorCommand with Stop when successful', async () => {
      mockClient.executeGeneratorCommand.mockResolvedValue(true);

      const result = await run({ action: 'stop' });

      expect(result.status).toBe('success');
      expect(result.data?.action).toBe('stop');
      expect(result.data?.success).toBe(true);
      expect(result.data?.message).toBe('Generator stopped');
      expect(mockClient.executeGeneratorCommand).toHaveBeenCalledWith('Stop');
    });

    it('should return failure message when executeGeneratorCommand returns false', async () => {
      mockClient.executeGeneratorCommand.mockResolvedValue(false);

      const result = await run({ action: 'stop' });

      expect(result.status).toBe('success');
      expect(result.data?.success).toBe(false);
      expect(result.data?.message).toBe('Failed to stop generator');
    });
  });

  describe('set_signal action', () => {
    beforeEach(() => {
    });

    it('should return validation error when signal not provided', async () => {
      const result = await run({ action: 'set_signal' });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('validation_error');
      expect(result.message).toContain('Signal type required');
      expect(result.suggestion).toContain('list_signals');
    });

    it('should return success when setGeneratorSignal succeeds', async () => {
      mockClient.setGeneratorSignal.mockResolvedValue(true);

      const result = await run({
        action: 'set_signal',
        signal: 'Pink noise'
      });

      expect(result.status).toBe('success');
      expect(result.data?.action).toBe('set_signal');
      expect(result.data?.success).toBe(true);
      expect(result.data?.message).toContain('Pink noise');
      expect(mockClient.setGeneratorSignal).toHaveBeenCalledWith('Pink noise');
    });

    it('should return success with failure message when setGeneratorSignal returns false', async () => {
      mockClient.setGeneratorSignal.mockResolvedValue(false);

      const result = await run({
        action: 'set_signal',
        signal: 'Invalid Signal'
      });

      expect(result.status).toBe('success');
      expect(result.data?.success).toBe(false);
      expect(result.data?.message).toContain('Failed to set signal');
      expect(result.data?.message).toContain('Check signal name is correct');
    });
  });

  describe('set_level action', () => {
    beforeEach(() => {
    });

    it('should return validation error when level_db not provided', async () => {
      const result = await run({ action: 'set_level' });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('validation_error');
      expect(result.message).toContain('Level required');
      expect(result.suggestion).toContain('between -60 and 0');
    });

    it('should return success when setGeneratorLevel succeeds', async () => {
      mockClient.setGeneratorLevel.mockResolvedValue(true);

      const result = await run({
        action: 'set_level',
        level_db: -18
      });

      expect(result.status).toBe('success');
      expect(result.data?.action).toBe('set_level');
      expect(result.data?.success).toBe(true);
      expect(result.data?.message).toContain('-18 dBFS');
      expect(mockClient.setGeneratorLevel).toHaveBeenCalledWith(-18, 'dBFS');
    });

    it('should handle level_db = 0 (valid edge case)', async () => {
      mockClient.setGeneratorLevel.mockResolvedValue(true);

      const result = await run({
        action: 'set_level',
        level_db: 0
      });

      expect(result.status).toBe('success');
      expect(result.data?.message).toContain('0 dBFS');
      expect(mockClient.setGeneratorLevel).toHaveBeenCalledWith(0, 'dBFS');
    });

    it('should return success with failure message when setGeneratorLevel returns false', async () => {
      mockClient.setGeneratorLevel.mockResolvedValue(false);

      const result = await run({
        action: 'set_level',
        level_db: -25
      });

      expect(result.status).toBe('success');
      expect(result.data?.success).toBe(false);
      expect(result.data?.message).toContain('Failed to set level');
    });
  });

  describe('set_frequency action', () => {
    beforeEach(() => {
    });

    it('should return validation error when frequency_hz not provided', async () => {
      const result = await run({ action: 'set_frequency' });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('validation_error');
      expect(result.message).toContain('Frequency required');
      expect(result.suggestion).toContain('between 20 and 20000');
    });

    it('should return success when setGeneratorFrequency succeeds', async () => {
      mockClient.setGeneratorFrequency.mockResolvedValue(true);

      const result = await run({
        action: 'set_frequency',
        frequency_hz: 1000
      });

      expect(result.status).toBe('success');
      expect(result.data?.action).toBe('set_frequency');
      expect(result.data?.success).toBe(true);
      expect(result.data?.message).toContain('1000 Hz');
      expect(mockClient.setGeneratorFrequency).toHaveBeenCalledWith(1000);
    });

    it('should handle edge case frequencies (20 Hz, 20000 Hz)', async () => {
      mockClient.setGeneratorFrequency.mockResolvedValue(true);

      const result20 = await run({
        action: 'set_frequency',
        frequency_hz: 20
      });
      expect(result20.data?.message).toContain('20 Hz');

      const result20k = await run({
        action: 'set_frequency',
        frequency_hz: 20000
      });
      expect(result20k.data?.message).toContain('20000 Hz');
    });

    it('should return success with failure message when setGeneratorFrequency returns false', async () => {
      mockClient.setGeneratorFrequency.mockResolvedValue(false);

      const result = await run({
        action: 'set_frequency',
        frequency_hz: 500
      });

      expect(result.status).toBe('success');
      expect(result.data?.success).toBe(false);
      expect(result.data?.message).toContain('Failed to set frequency');
      expect(result.data?.message).toContain('may not support frequency');
    });
  });
});
