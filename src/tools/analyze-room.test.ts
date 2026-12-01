/**
 * Unit tests for the rew_analyze_room tool's handling of room dimensions.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { executeAnalyzeRoom } from './analyze-room.js';
import type { StoredMeasurement } from '../types/index.js';

vi.mock('../store/measurement.js', () => ({
  measurementStore: {
    get: vi.fn()
  }
}));

import { measurementStore } from '../store/measurement.js';
const mockMeasurementStoreGet = vi.mocked(measurementStore.get);

function flatMeasurement(): StoredMeasurement {
  const frequencies_hz: number[] = [];
  const spl_db: number[] = [];
  for (let freq = 20; freq <= 300; freq += 1) {
    frequencies_hz.push(freq);
    spl_db.push(80);
  }

  return {
    id: 'm1',
    metadata: { speaker_id: 'L', condition: 'test' },
    timestamp: new Date().toISOString(),
    frequency_response: { frequencies_hz, spl_db, phase_degrees: [] },
    quick_stats: {
      bass_avg_db: 80,
      midrange_avg_db: 80,
      treble_avg_db: 80,
      variance_20_200hz_db: 0,
      variance_200_2000hz_db: 0,
      variance_2000_20000hz_db: 0
    },
    data_quality: { confidence: 'high', warnings: [] }
  };
}

async function lowestLengthMode(room_dimensions: unknown): Promise<number> {
  const result = await executeAnalyzeRoom({
    measurement_id: 'm1',
    room_dimensions
  } as Parameters<typeof executeAnalyzeRoom>[0]);

  expect(result.status).toBe('success');
  const modes = result.data!.analysis_sections.room_modes!.data.theoretical_modes;
  return modes.find(m => m.mode_type === 'axial' && m.dimension === 'Length')!.frequency_hz;
}

describe('executeAnalyzeRoom - room_dimensions units', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMeasurementStoreGet.mockReturnValue(flatMeasurement());
  });

  it('computes the same room modes for a room given in feet as in metres', async () => {
    // A 5 m long room: first axial length mode = 343 / (2 * 5) = 34.3 Hz
    const inMetres = await lowestLengthMode({ length: 5, width: 4, height: 2.5, unit: 'm' });
    const inFeet = await lowestLengthMode({ length: 16.404, width: 13.123, height: 8.202, unit: 'ft' });

    expect(inMetres).toBeCloseTo(34.3, 1);
    expect(inFeet).toBeCloseTo(34.3, 1);
  });

  it('rejects room_dimensions without a unit instead of guessing one', async () => {
    const result = await executeAnalyzeRoom({
      measurement_id: 'm1',
      // @ts-expect-error unit is required
      room_dimensions: { length: 16.4, width: 13.1, height: 8.2 }
    });

    expect(result.status).toBe('error');
    expect(result.error_type).toBe('validation_error');
    expect(result.message).toContain('room_dimensions.unit');
  });
});
