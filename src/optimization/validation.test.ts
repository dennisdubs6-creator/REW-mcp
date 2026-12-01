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
// Bands without data
// ============================================================================

describe('validateAdjustment - bands without data', () => {
  const sub: TargetIssue = { frequency_hz: 80, category: 'sub_integration' };

  /** 1/24-octave data from `lowHz` to `highHz`, with a 12 dB null at 80 Hz when `nullDb` is given. */
  function sweep(lowHz: number, highHz: number, nullDb = 0): StoredMeasurement {
    const f: number[] = [];
    for (let hz = lowHz; hz <= highHz * 1.0001; hz *= 2 ** (1 / 24)) f.push(hz);
    const base = createMockMeasurement(0);
    return {
      ...base,
      frequency_response: { frequencies_hz: f, spl_db: f.map(hz => 80 - nullDb * Math.exp(-((Math.log2(hz / 80) / 0.2) ** 2))) }
    };
  }

  it.each([
    ['sub_integration', '40-100 Hz'],
    ['lr_symmetry', '20-200 Hz']
  ] as const)('%s: an after-measurement with no data in the band is not measurable, naming the band', (category, band) => {
    const target: TargetIssue = { frequency_hz: 80, category };
    for (const [pre, post] of [
      [sweep(20, 20000, 12), sweep(210, 20000)],
      [sweep(210, 20000), sweep(20, 20000, 12)],
      [sweep(20, 20000, 12), { ...sweep(20, 20000), frequency_response: { frequencies_hz: [], spl_db: [] } }]
    ]) {
      const result = validateAdjustment(pre, post, target);
      expect(result.improvement_type).toBe('not_measurable');
      if (result.improvement_type !== 'not_measurable') throw new Error('expected not_measurable');
      expect(result.reason).toContain(band);
      expect(result.next_action).toContain(band);
      expect(result.next_action).not.toMatch(/ready|different adjustment/i);
    }
  });

  it('does not judge the band on a sliver of it', () => {
    expect(validateAdjustment(sweep(20, 20000, 12), sweep(90, 20000), sub).improvement_type).toBe('not_measurable');
    expect(validateAdjustment(sweep(90, 20000, 12), sweep(90, 20000), sub).improvement_type).toBe('not_measurable');
  });

  it('is not measurable when the validated frequency lies in the part of the band one measurement lacks', () => {
    const at45: TargetIssue = { frequency_hz: 45, category: 'sub_integration' };
    expect(validateAdjustment(sweep(20, 20000, 12), sweep(55, 20000), at45).improvement_type).toBe('not_measurable');
  });

  it('compares the same part of the band on both sides, and says which', () => {
    // A deep roll-off below 50 Hz that only the before-measurement covers is not an improvement
    const pre = sweep(20, 20000);
    pre.frequency_response.spl_db = pre.frequency_response.frequencies_hz.map(hz => (hz < 50 ? 60 : 80));
    const result = validateAdjustment(pre, sweep(50.5, 20000), sub);
    expect(result.improvement_type).toBe('unchanged');
    expect(result.summary).toContain('51-100 Hz');
  });
});

// ============================================================================
// Left/right symmetry stands on one measurement
// ============================================================================

describe('validateAdjustment - lr_symmetry sends the user to a check of both channels', () => {
  it.each([[4, 4, 'unchanged'], [4, 2, 'improved'], [2, 4, 'worsened']])('%d dB to %d dB (%s)', (before, after, outcome) => {
    const result = validateAdjustment(
      createMockMeasurement(before, 100),
      createMockMeasurement(after, 100),
      { frequency_hz: 100, category: 'lr_symmetry' }
    );
    expect(result.improvement_type).toBe(outcome);
    expect(result.next_action).toMatch(/both channels/);
    expect(result.next_action).toContain('rew_analyze_room');
    expect(result.next_action).not.toMatch(/ready to address|different adjustment|opposite direction/i);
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
