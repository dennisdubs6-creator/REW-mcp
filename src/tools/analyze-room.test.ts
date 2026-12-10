/**
 * Tests for rew_analyze_room
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { analyzeRoomTool, type AnalyzeRoomResult } from './analyze-room.js';
import { runTool } from './runner.js';
import { measurementStore } from '../store/measurement.js';
import type { StoredMeasurement, ToolResponse } from '../types/index.js';

// 20 Hz - 20 kHz at 1/48 octave
const FREQS: number[] = [];
for (let f = 20; f <= 20000; f *= Math.pow(2, 1 / 48)) FREQS.push(f);

function storeMeasurement(id: string, spl: (f: number) => number): void {
  const measurement: StoredMeasurement = {
    id,
    metadata: { speaker_id: 'L', condition: 'test' },
    timestamp: new Date().toISOString(),
    frequency_response: {
      frequencies_hz: FREQS,
      spl_db: FREQS.map(spl),
      phase_degrees: FREQS.map(() => 0)
    },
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
  measurementStore.store(measurement);
}

async function analyze(input: Record<string, unknown>): Promise<AnalyzeRoomResult> {
  const response = await runTool(analyzeRoomTool, input) as ToolResponse<AnalyzeRoomResult>;
  expect(response.status).toBe('success');
  return response.data!;
}

describe('rew_analyze_room', () => {
  beforeEach(() => {
    measurementStore.clear();
    storeMeasurement('with_sub', () => 80);
    storeMeasurement('left_solo', f => 80 - (f < 80 ? 12 * Math.log2(80 / f) : 0));
    storeMeasurement('sub', f => 80 - (f > 80 ? 24 * Math.log2(f / 80) : 0));
  });

  it('should read room dimensions as feet', async () => {
    // 10 ft = 3.048 m, so the first length mode is 343 / (2 * 3.048) = 56.3 Hz
    const result = await analyze({
      measurement_id: 'with_sub',
      room_dimensions: { length: 10, width: 8, height: 7 }
    });

    const modes = result.analysis_sections.room_modes!.data.theoretical_modes;
    const firstLength = modes.find(m => m.mode_type === 'axial' && m.dimension === 'Length');
    expect(firstLength!.frequency_hz).toBeCloseTo(56.3, 1);
    expect(Math.min(...modes.map(m => m.frequency_hz))).toBeCloseTo(56.3, 1);
  });

  it('should compare the sub against a speaker measured without it', async () => {
    const result = await analyze({
      measurement_id: 'with_sub',
      left_measurement_id: 'left_solo',
      right_measurement_id: 'left_solo',
      sub_measurement_id: 'sub'
    });

    const sub = result.analysis_sections.sub_integration!;
    const crossover = sub.data.analysis.crossover_analysis.detected_crossover_hz;
    expect(crossover).toBeGreaterThan(50);
    expect(crossover).toBeLessThan(130);
    expect(sub.summary).not.toContain('Low confidence');
  });

  it('should say so when no measurement without the sub is available', async () => {
    const result = await analyze({
      measurement_id: 'with_sub',
      sub_measurement_id: 'sub'
    });

    const sub = result.analysis_sections.sub_integration!;
    expect(sub.summary).toContain('Low confidence');
    expect(sub.summary).toContain('does not roll off');
    expect(sub.confidence).toBe('low');
  });
});
