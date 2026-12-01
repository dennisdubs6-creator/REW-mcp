/**
 * Unit tests for optimization validation
 *
 * Feature outcomes (improved / unchanged / worsened / moved) are tested at the
 * tool seam in src/behaviour-tests/advice/validation-outcomes.test.ts. These cover the
 * band-range categories and the metric names.
 */

import { describe, it, expect } from 'vitest';
import { validateAdjustment, type TargetIssue } from './validation.js';
import type { StoredMeasurement, FrequencyResponseData } from '../types/index.js';

// ============================================================================
// Test Helpers
// ============================================================================

function createMockFrequencyResponse(variance: number, targetFreq: number = 100): FrequencyResponseData {
  // Create a simple frequency response with controlled variance
  const frequencies: number[] = [];
  const spl: number[] = [];

  // Generate frequency points from 20 Hz to 200 Hz
  for (let freq = 20; freq <= 200; freq += 10) {
    frequencies.push(freq);

    // Create variance pattern centered around target frequency
    if (freq === targetFreq) {
      // Peak/null at target frequency
      spl.push(80 + variance);
    } else {
      // Base level
      spl.push(80);
    }
  }

  return {
    frequencies_hz: frequencies,
    spl_db: spl
  };
}

function createMockMeasurement(
  variance: number,
  targetFreq: number = 100,
  id: string = 'test-measurement'
): StoredMeasurement {
  return {
    id,
    name: 'Test Measurement',
    timestamp: new Date().toISOString(),
    frequency_response: createMockFrequencyResponse(variance, targetFreq),
    quick_stats: {
      range_20_200hz_db: variance,
      peak_deviation_db: variance,
      worst_null_db: -variance
    },
    source: 'api'
  };
}

// ============================================================================
// Band-range categories
// ============================================================================

describe('validateAdjustment - band-range categories', () => {
  const subTarget: TargetIssue = { frequency_hz: 80, category: 'sub_integration' };

  it('reports a band range that shrank by 1 dB or more as improved, ready for the next issue', () => {
    const result = validateAdjustment(createMockMeasurement(10, 80), createMockMeasurement(6, 80), subTarget);

    expect(result.metric_name).toContain('Sub integration');
    expect(result.improvement_type).toBe('improved');
    if (result.improvement_type === 'not_measurable') throw new Error('expected a comparison');
    expect(result.improvement_db).toBeCloseTo(4, 5);
    expect(result.improvement_percent).toBeCloseTo(40, 5);
    expect(result.next_action).toContain('Ready to address next issue');
  });

  it('reports a change under 1 dB as unchanged, whatever the size, and does not move on', () => {
    const result = validateAdjustment(createMockMeasurement(12, 80), createMockMeasurement(11.2, 80), subTarget);

    expect(result.improvement_type).toBe('unchanged');
    expect(result.next_action).toContain('different adjustment');
    expect(result.next_action).not.toContain('next issue');
  });

  it('reports a band range that grew by 1 dB or more as worsened, with opposite-direction guidance', () => {
    const result = validateAdjustment(createMockMeasurement(6, 80), createMockMeasurement(8, 80), subTarget);

    expect(result.improvement_type).toBe('worsened');
    expect(result.next_action).toContain('opposite direction');
    expect(result.summary).toContain('worsened');
  });

  it('names the L/R symmetry metric', () => {
    const result = validateAdjustment(
      createMockMeasurement(4, 100),
      createMockMeasurement(2, 100),
      { frequency_hz: 100, category: 'lr_symmetry' }
    );

    expect(result.metric_name).toContain('L/R symmetry');
    expect(result.improvement_type).toBe('improved');
  });
});

// ============================================================================
// Metric names
// ============================================================================

describe('validateAdjustment - metric names', () => {
  it.each([
    ['peak', 'Peak at 125 Hz'],
    ['null', 'Null at 125 Hz'],
    ['sbir', 'SBIR null at 125 Hz'],
    ['room_modes', 'Room mode at 125 Hz']
  ])('names a %s target "%s" in the metric and the summary', (category, name) => {
    const result = validateAdjustment(
      createMockMeasurement(0, 125),
      createMockMeasurement(0, 125),
      { frequency_hz: 125, category }
    );

    expect(result.metric_name).toBe(name);
    expect(result.summary).toContain(name);
  });
});
