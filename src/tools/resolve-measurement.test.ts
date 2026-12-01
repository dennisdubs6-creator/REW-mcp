/**
 * Tests for the measurement resolver shared by the frequency-response tools.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { resolveMeasurement } from './resolve-measurement.js';
import { executeAnalyzeRoom } from './analyze-room.js';
import { executeOptimizeRoom } from './optimize-room.js';
import { measurementStore } from '../store/measurement.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { FrequencyResponseData, StoredMeasurement } from '../types/index.js';

vi.mock('./api-connect.js', () => ({
  getActiveApiClient: vi.fn()
}));

import { getActiveApiClient } from './api-connect.js';
const mockGetActiveApiClient = vi.mocked(getActiveApiClient);

const LEFT_UUID = '0a1b2c3d-1111-4222-8333-444455556666';
const RIGHT_UUID = '0a1b2c3d-1111-4222-8333-444455557777';

function flatResponse(level = 80): FrequencyResponseData {
  const frequencies_hz: number[] = [];
  for (let freq = 20; freq <= 300; freq += 1) frequencies_hz.push(freq);
  return {
    frequencies_hz,
    spl_db: frequencies_hz.map(() => level),
    phase_degrees: frequencies_hz.map(() => 0)
  };
}

function storedMeasurement(id: string): StoredMeasurement {
  return {
    id,
    metadata: { speaker_id: 'L', condition: 'test' },
    timestamp: new Date().toISOString(),
    frequency_response: flatResponse(),
    quick_stats: {
      bass_avg_db: 80,
      midrange_avg_db: 80,
      treble_avg_db: 80,
      variance_20_200hz_db: 0,
      variance_200_2000hz_db: 0,
      variance_2000_20000hz_db: 0
    },
    data_quality: { confidence: 'high', warnings: [] },
    parsed_file_metadata: {}
  };
}

describe('resolveMeasurement', () => {
  const mockClient = {
    isConnected: vi.fn(),
    getMeasurement: vi.fn(),
    getFrequencyResponse: vi.fn()
  };

  beforeEach(() => {
    vi.clearAllMocks();
    measurementStore.clear();
    mockClient.isConnected.mockReturnValue(true);
    mockClient.getMeasurement.mockImplementation((uuid: string) =>
      Promise.resolve({ uuid, name: `Sweep ${uuid.slice(-4)}`, metadata: {} }));
    mockClient.getFrequencyResponse.mockResolvedValue(flatResponse());
    mockGetActiveApiClient.mockReturnValue(mockClient as never);
  });

  it('returns a stored measurement by its store ID without asking REW', async () => {
    measurementStore.store(storedMeasurement('l_pre_glm'));

    const result = await resolveMeasurement('l_pre_glm');

    expect(result?.id).toBe('l_pre_glm');
    expect(mockClient.getMeasurement).not.toHaveBeenCalled();
  });

  it('fetches an unknown REW UUID with the least smoothing REW offers, keeps it under the UUID and records where it came from', async () => {
    const result = await resolveMeasurement(LEFT_UUID);

    expect(mockClient.getFrequencyResponse).toHaveBeenCalledWith(LEFT_UUID, { smoothing: '1/48', ppo: 96 });
    expect(result?.id).toBe(LEFT_UUID);
    expect(result?.rew_uuid).toBe(LEFT_UUID);
    expect(result?.parsed_file_metadata.measurement_name).toBe('Sweep 6666');
    expect(measurementStore.get(LEFT_UUID)).toBe(result);
  });

  it('fetches a REW UUID only once', async () => {
    const first = await resolveMeasurement(LEFT_UUID);
    const second = await resolveMeasurement(LEFT_UUID);

    expect(second).toBe(first);
    expect(mockClient.getFrequencyResponse).toHaveBeenCalledTimes(1);
    expect(measurementStore.count).toBe(1);
  });

  it('takes a response REW cannot resample to 96 ppo at its own spacing', async () => {
    // Live REW 5.40 answers 500 to ?ppo=96 on a response imported at 48 ppo
    mockClient.getFrequencyResponse.mockRejectedValueOnce(
      new REWApiError('Unexpected error (500): <html><body><h2>500 Internal Server Error</h2></body></html>', 'INTERNAL_ERROR', 500));

    const result = await resolveMeasurement(LEFT_UUID);

    expect(mockClient.getFrequencyResponse).toHaveBeenLastCalledWith(LEFT_UUID, { smoothing: 'None' });
    expect(result?.frequency_response.frequencies_hz).toHaveLength(281);
  });

  it('does not look up an ID in REW unless it is a UUID', async () => {
    // REW would read "1" as a measurement index, and indices shift
    expect(await resolveMeasurement('1')).toBeUndefined();
    expect(await resolveMeasurement('l_missing')).toBeUndefined();
    expect(mockClient.getMeasurement).not.toHaveBeenCalled();
  });

  it('returns undefined for a REW UUID when not connected', async () => {
    mockGetActiveApiClient.mockReturnValue(null);
    expect(await resolveMeasurement(LEFT_UUID)).toBeUndefined();

    mockGetActiveApiClient.mockReturnValue(mockClient as never);
    mockClient.isConnected.mockReturnValue(false);
    expect(await resolveMeasurement(LEFT_UUID)).toBeUndefined();
  });

  it('returns undefined when REW has no measurement with that UUID, and passes other failures on', async () => {
    mockClient.getMeasurement.mockRejectedValueOnce(new REWApiError('Measurement not found', 'NOT_FOUND', 404));
    expect(await resolveMeasurement(LEFT_UUID)).toBeUndefined();

    mockClient.getMeasurement.mockRejectedValueOnce(new REWApiError('Connection to REW failed', 'CONNECTION_REFUSED', 0));
    await expect(resolveMeasurement(LEFT_UUID)).rejects.toThrow('Connection to REW failed');
    expect(measurementStore.count).toBe(0);
  });

  describe('handoff from capture to analysis', () => {
    it('lets rew_analyze_room take the REW UUIDs a capture reports', async () => {
      const result = await executeAnalyzeRoom({
        measurement_id: LEFT_UUID,
        left_measurement_id: LEFT_UUID,
        right_measurement_id: RIGHT_UUID
      });

      expect(result.status).toBe('success');
      expect(result.data?.analysis_sections.lr_symmetry).toBeDefined();
      // Left is used twice but fetched once
      expect(mockClient.getFrequencyResponse).toHaveBeenCalledTimes(2);
    });

    it('lets rew_optimize_room validate a re-measurement by REW UUID', async () => {
      const result = await executeOptimizeRoom({
        action: 'validate_adjustment',
        pre_measurement_id: LEFT_UUID,
        measurement_id: RIGHT_UUID,
        target_frequency_hz: 100,
        target_category: 'peak'
      });

      expect(result.status).toBe('success');
    });

    it('still reports an unknown ID as not found, with a hint about both kinds of ID', async () => {
      mockGetActiveApiClient.mockReturnValue(null);

      const result = await executeOptimizeRoom({
        action: 'get_recommendation',
        measurement_id: LEFT_UUID
      });

      expect(result.status).toBe('error');
      expect(result.error_type).toBe('measurement_not_found');
      expect(result.message).toContain('REW measurement UUID');
    });
  });
});
