/**
 * Unit tests for success criteria evaluation
 *
 * Tests zone-based classification at exact boundaries:
 * - Smoothness: 3.0/3.1/5.0/5.1 dB thresholds
 * - L/R Balance: 1.0/1.1/2.0/2.1 dB thresholds
 * - Sub Integration: mains + sub summed with phase; not measured without a sub or phase
 * - overall_zone calculation (worst of the measured criteria)
 * - should_stop logic (every measured criterion good)
 * - Progress summary formatting
 */

import { describe, it, expect } from 'vitest';
import {
  evaluateSuccessCriteria,
  type SuccessZone
} from './success-criteria.js';
import type { StoredMeasurement, FrequencyResponseData } from '../types/index.js';

// ============================================================================
// Test Helpers
// ============================================================================

function createMockFrequencyResponse(variance40_200: number): FrequencyResponseData {
  const frequencies: number[] = [];
  const spl: number[] = [];

  // Generate frequency points from 20 Hz to 300 Hz
  for (let freq = 20; freq <= 300; freq += 5) {
    frequencies.push(freq);

    // Create controlled variance within specific bands
    if (freq >= 40 && freq <= 200) {
      // Alternate between peaks and nulls to create variance
      // Use pattern that affects both 40-100 Hz (sub) and 40-200 Hz (smoothness)
      const deviation = Math.sin((freq - 40) * 0.05) * (variance40_200 / 2);
      spl.push(80 + deviation);
    } else {
      spl.push(80);
    }
  }

  return {
    frequencies_hz: frequencies,
    spl_db: spl
  };
}

function createMockMeasurement(
  variance40_200: number,
  id: string = 'test-measurement'
): StoredMeasurement {
  return {
    id,
    name: 'Test Measurement',
    timestamp: new Date().toISOString(),
    frequency_response: createMockFrequencyResponse(variance40_200),
    quick_stats: {
      range_20_200hz_db: variance40_200,
      peak_deviation_db: variance40_200 / 2,
      worst_null_db: -variance40_200 / 2
    },
    source: 'api'
  };
}

/** A copy of `m` carrying constant (non-zero) phase, so it counts as having phase data. */
function withPhase(m: StoredMeasurement, phaseDeg: number = 10): StoredMeasurement {
  return {
    ...m,
    frequency_response: {
      ...m.frequency_response,
      phase_degrees: m.frequency_response.frequencies_hz.map(() => phaseDeg)
    }
  };
}

/** A sub measurement at `levelDb` everywhere, in phase with {@link withPhase} mains. */
function flatSub(levelDb: number, phaseDeg: number = 10): StoredMeasurement {
  const frequencies = Array.from({ length: 57 }, (_, i) => 20 + i * 5);
  return {
    id: 'sub',
    name: 'Sub',
    timestamp: new Date().toISOString(),
    frequency_response: {
      frequencies_hz: frequencies,
      spl_db: frequencies.map(() => levelDb),
      phase_degrees: frequencies.map(() => phaseDeg)
    },
    quick_stats: { range_20_200hz_db: 0, peak_deviation_db: 0, worst_null_db: 0 },
    source: 'api'
  } as unknown as StoredMeasurement;
}

// ============================================================================
// Smoothness Zone Threshold Tests
// ============================================================================

describe('evaluateSuccessCriteria - smoothness zone thresholds', () => {
  it('should classify 3.0 dB as good', () => {
    const measurement = createMockMeasurement(3.0);
    const result = evaluateSuccessCriteria(measurement);

    expect(result.smoothness.zone).toBe('good');
    expect(result.smoothness.message).toContain('further gains will be marginal');
  });

  it('should classify 3.1 dB as acceptable', () => {
    const measurement = createMockMeasurement(3.1);
    const result = evaluateSuccessCriteria(measurement);

    expect(result.smoothness.zone).toBe('acceptable');
    expect(result.smoothness.message).toContain('Close to target');
  });

  it('should classify 5.0 dB as acceptable', () => {
    const measurement = createMockMeasurement(5.0);
    const result = evaluateSuccessCriteria(measurement);

    expect(result.smoothness.zone).toBe('acceptable');
    expect(result.smoothness.message).toContain('Close to target');
  });

  it('should classify 5.1 dB as needs_work', () => {
    const measurement = createMockMeasurement(5.1);
    const result = evaluateSuccessCriteria(measurement);

    expect(result.smoothness.zone).toBe('needs_work');
    expect(result.smoothness.message).toContain('5.1 dB range');
    expect(result.smoothness.message).toContain('target is a range of 3 dB or less (max - min)');
  });
});

// ============================================================================
// L/R Balance Zone Threshold Tests
// ============================================================================

describe('evaluateSuccessCriteria - L/R balance zone thresholds', () => {
  it('should classify 1.0 dB as good', () => {
    const measurement = createMockMeasurement(4);
    const leftMeasurement = createMockMeasurement(4, 'left');
    const rightMeasurement = createMockMeasurement(5, 'right'); // 1 dB max deviation

    const result = evaluateSuccessCriteria(measurement, { leftMeasurement, rightMeasurement });

    expect(result.lr_balance.zone).toBe('good');
    expect(result.lr_balance.message).toContain('Excellent balance');
  });

  it('should classify 1.1 dB as acceptable', () => {
    const measurement = createMockMeasurement(4);

    // Create measurements with 1.1 dB deviation
    const leftMeasurement = createMockMeasurement(4, 'left');
    const rightFreqResponse = createMockFrequencyResponse(4);
    rightFreqResponse.spl_db[10] = rightFreqResponse.spl_db[10] + 1.1; // Add 1.1 dB deviation

    const rightMeasurement: StoredMeasurement = {
      id: 'right',
      name: 'Right',
      timestamp: new Date().toISOString(),
      frequency_response: rightFreqResponse,
      quick_stats: { range_20_200hz_db: 4, peak_deviation_db: 2, worst_null_db: -2 },
      source: 'api'
    };

    const result = evaluateSuccessCriteria(measurement, { leftMeasurement, rightMeasurement });

    expect(result.lr_balance.zone).toBe('acceptable');
    expect(result.lr_balance.message).toContain('Good balance');
  });

  it('should classify 2.0 dB as acceptable', () => {
    const measurement = createMockMeasurement(4);

    const leftMeasurement = createMockMeasurement(4, 'left');
    const rightFreqResponse = createMockFrequencyResponse(4);
    rightFreqResponse.spl_db[10] = rightFreqResponse.spl_db[10] + 2.0;

    const rightMeasurement: StoredMeasurement = {
      id: 'right',
      name: 'Right',
      timestamp: new Date().toISOString(),
      frequency_response: rightFreqResponse,
      quick_stats: { range_20_200hz_db: 4, peak_deviation_db: 2, worst_null_db: -2 },
      source: 'api'
    };

    const result = evaluateSuccessCriteria(measurement, { leftMeasurement, rightMeasurement });

    expect(result.lr_balance.zone).toBe('acceptable');
  });

  it('should classify 2.1 dB as needs_work', () => {
    const measurement = createMockMeasurement(4);

    const leftMeasurement = createMockMeasurement(4, 'left');
    const rightFreqResponse = createMockFrequencyResponse(4);
    rightFreqResponse.spl_db[10] = rightFreqResponse.spl_db[10] + 2.1;

    const rightMeasurement: StoredMeasurement = {
      id: 'right',
      name: 'Right',
      timestamp: new Date().toISOString(),
      frequency_response: rightFreqResponse,
      quick_stats: { range_20_200hz_db: 4, peak_deviation_db: 2, worst_null_db: -2 },
      source: 'api'
    };

    const result = evaluateSuccessCriteria(measurement, { leftMeasurement, rightMeasurement });

    expect(result.lr_balance.zone).toBe('needs_work');
    expect(result.lr_balance.message).toContain('2.1 dB deviation');
  });
});

// ============================================================================
// Sub Integration Zone Threshold Tests
// ============================================================================

describe('evaluateSuccessCriteria - sub integration zone thresholds', () => {
  it('should be not measured without a sub measurement', () => {
    const measurement = createMockMeasurement(4.0);
    const result = evaluateSuccessCriteria(measurement);

    expect(result.sub_integration.zone).toBe('not_measured');
    expect(result.criteria_not_measured).toContain('sub_integration');
  });

  it('should be not measured when the mains or sub has no phase data', () => {
    const measurement = createMockMeasurement(4.0); // no phase
    const result = evaluateSuccessCriteria(measurement, { subMeasurement: flatSub(80) });

    expect(result.sub_integration.zone).toBe('not_measured');
    if (result.sub_integration.zone === 'not_measured') {
      expect(result.sub_integration.reason).toContain('mains');
    }
  });

  it('should classify a smooth mains + sub sum as good', () => {
    const mains = withPhase(createMockMeasurement(0));
    const result = evaluateSuccessCriteria(mains, { subMeasurement: flatSub(80) });

    expect(result.sub_integration.zone).toBe('good');
    expect(result.sub_integration.message).toContain('Smooth crossover');
  });

  it('should classify a high crossover range as needs_work', () => {
    // A negligible sub leaves the mains' own 40-100 Hz ripple in the sum
    const mains = withPhase(createMockMeasurement(15.0));
    const result = evaluateSuccessCriteria(mains, { subMeasurement: flatSub(-100) });

    expect(result.sub_integration.zone).toBe('needs_work');
    if (result.sub_integration.zone !== 'not_measured') {
      expect(result.sub_integration.range_db).toBeGreaterThan(6);
    }
  });

  it('should be not measured when a measurement stops inside the crossover band', () => {
    // A sub trace of 20-60 Hz leaves 60-100 Hz of the band without a sum to judge
    const mains = withPhase(createMockMeasurement(0));
    const sub = flatSub(80);
    const kept = sub.frequency_response.frequencies_hz.filter(f => f <= 60).length;
    const shortSub: StoredMeasurement = {
      ...sub,
      frequency_response: {
        frequencies_hz: sub.frequency_response.frequencies_hz.slice(0, kept),
        spl_db: sub.frequency_response.spl_db.slice(0, kept),
        phase_degrees: sub.frequency_response.phase_degrees.slice(0, kept)
      }
    };
    const result = evaluateSuccessCriteria(mains, { subMeasurement: shortSub });

    expect(result.sub_integration.zone).toBe('not_measured');
    expect(result.criteria_not_measured).toContain('sub_integration');
    if (result.sub_integration.zone === 'not_measured') {
      expect(result.sub_integration.reason).toContain('sub');
      expect(result.sub_integration.reason).toContain('20-60 Hz');
      expect(result.sub_integration.reason).toContain('40-100 Hz');
    }
  });
});

describe('evaluateSuccessCriteria - band edges', () => {
  /** `m` on a 1/48-octave grid from `lowHz`, flat at `levelDb`, with phase. */
  function grid(lowHz: number, highHz: number, levelDb = 80): StoredMeasurement {
    const f: number[] = [];
    for (let hz = lowHz; hz <= highHz; hz *= 2 ** (1 / 48)) f.push(hz);
    return {
      ...createMockMeasurement(0),
      frequency_response: { frequencies_hz: f, spl_db: f.map(() => levelDb), phase_degrees: f.map(hz => -0.1 * hz) }
    };
  }

  it('judges a sub that ends one grid point short of the band edge', () => {
    const sub = grid(20, 99.9);
    expect(Math.max(...sub.frequency_response.frequencies_hz)).toBeLessThan(100);
    expect(evaluateSuccessCriteria(grid(20, 20000), { subMeasurement: sub }).sub_integration.zone).toBe('good');
  });

  it('still refuses one that ends clearly short of it', () => {
    expect(evaluateSuccessCriteria(grid(20, 20000), { subMeasurement: grid(20, 95) }).sub_integration.zone).toBe('not_measured');
  });

  it('does not compare left and right on a sliver of the band', () => {
    const result = evaluateSuccessCriteria(grid(20, 20000), { leftMeasurement: grid(20, 20000), rightMeasurement: grid(195, 20000) });
    expect(result.lr_balance.zone).toBe('not_measured');
    if (result.lr_balance.zone === 'not_measured') expect(result.lr_balance.reason).toContain('40-200 Hz');
  });
});

// ============================================================================
// Overall Zone Calculation Tests
// ============================================================================

describe('evaluateSuccessCriteria - overall_zone calculation', () => {
  it('should return good when all metrics are good', () => {
    const measurement = withPhase(createMockMeasurement(3.0));
    const leftMeasurement = createMockMeasurement(3.0, 'left');
    const rightMeasurement = createMockMeasurement(3.0, 'right');

    const result = evaluateSuccessCriteria(measurement, {
      leftMeasurement,
      rightMeasurement,
      subMeasurement: flatSub(80)
    });

    expect(result.smoothness.zone).toBe('good');
    expect(result.lr_balance.zone).toBe('good');
    expect(result.sub_integration.zone).toBe('good');
    expect(result.overall_zone).toBe('good');
  });

  it('should return needs_work when one metric is needs_work', () => {
    const measurement = createMockMeasurement(6.0); // acceptable smoothness
    const leftMeasurement = createMockMeasurement(6.0, 'left');

    // Create right measurement with 2.5 dB deviation (needs_work)
    const rightFreqResponse = createMockFrequencyResponse(6.0);
    rightFreqResponse.spl_db[10] = rightFreqResponse.spl_db[10] + 2.5;

    const rightMeasurement: StoredMeasurement = {
      id: 'right',
      name: 'Right',
      timestamp: new Date().toISOString(),
      frequency_response: rightFreqResponse,
      quick_stats: { range_20_200hz_db: 6, peak_deviation_db: 3, worst_null_db: -3 },
      source: 'api'
    };

    const result = evaluateSuccessCriteria(measurement, { leftMeasurement, rightMeasurement });

    expect(result.lr_balance.zone).toBe('needs_work');
    expect(result.overall_zone).toBe('needs_work');
  });

  it('should return acceptable when smoothness is acceptable', () => {
    const measurement = createMockMeasurement(4.5); // acceptable smoothness
    const result = evaluateSuccessCriteria(measurement);

    expect(result.smoothness.zone).toBe('acceptable');
    expect(result.overall_zone).toBe('acceptable');
  });
});

// ============================================================================
// should_stop Logic Tests
// ============================================================================

describe('evaluateSuccessCriteria - should_stop logic', () => {
  it('should stop when smoothness is good', () => {
    const measurement = createMockMeasurement(3.0);
    const result = evaluateSuccessCriteria(measurement);

    expect(result.smoothness.zone).toBe('good');
    expect(result.should_stop).toBe(true);
  });

  it('should not stop when smoothness is acceptable', () => {
    const measurement = createMockMeasurement(4.5);
    const result = evaluateSuccessCriteria(measurement);

    expect(result.smoothness.zone).toBe('acceptable');
    expect(result.should_stop).toBe(false);
  });

  it('should not stop when measured L/R balance needs work, even with good smoothness', () => {
    const measurement = createMockMeasurement(3.0);
    const leftMeasurement = createMockMeasurement(3.0, 'left');

    // Create right measurement with 3 dB deviation
    const rightFreqResponse = createMockFrequencyResponse(3.0);
    rightFreqResponse.spl_db[10] = rightFreqResponse.spl_db[10] + 3.0;

    const rightMeasurement: StoredMeasurement = {
      id: 'right',
      name: 'Right',
      timestamp: new Date().toISOString(),
      frequency_response: rightFreqResponse,
      quick_stats: { range_20_200hz_db: 3, peak_deviation_db: 1.5, worst_null_db: -1.5 },
      source: 'api'
    };

    const result = evaluateSuccessCriteria(measurement, { leftMeasurement, rightMeasurement });

    expect(result.smoothness.zone).toBe('good');
    expect(result.lr_balance.zone).toBe('needs_work');
    expect(result.should_stop).toBe(false); // every measured criterion counts
  });

  it('should not stop when nothing was measured', () => {
    const empty = createMockMeasurement(3.0);
    empty.frequency_response = { frequencies_hz: [1000, 2000], spl_db: [80, 80] } as FrequencyResponseData;
    const result = evaluateSuccessCriteria(empty);

    expect(result.smoothness.zone).toBe('not_measured');
    expect(result.overall_zone).toBe('not_measured');
    expect(result.should_stop).toBe(false);
  });
});

// ============================================================================
// Message Format Tests
// ============================================================================

describe('evaluateSuccessCriteria - message formatting', () => {
  it('should include "further gains will be marginal" for good zone', () => {
    const measurement = createMockMeasurement(2.8);
    const result = evaluateSuccessCriteria(measurement);

    expect(result.smoothness.zone).toBe('good');
    expect(result.smoothness.message).toContain('further gains will be marginal');
  });

  it('should include variance value and target for needs_work zone', () => {
    const measurement = createMockMeasurement(7.5);
    const result = evaluateSuccessCriteria(measurement);

    expect(result.smoothness.zone).toBe('needs_work');
    expect(result.smoothness.message).toContain('7.5 dB');
    expect(result.smoothness.message).toContain('range of 3 dB or less');
  });

  it('never words a band-range target as +-: a response within +-2.9 dB has a 5.8 dB range and needs work', () => {
    const result = evaluateSuccessCriteria(createMockMeasurement(5.8));

    expect(result.smoothness.zone).toBe('needs_work');
    expect(JSON.stringify(result.smoothness)).not.toContain('+-');
    expect(result.limitation_note ?? '').not.toContain('+-');
  });

  it('should generate plain language progress summary', () => {
    const measurement = createMockMeasurement(4.5);
    const result = evaluateSuccessCriteria(measurement);

    expect(result.progress_summary).toContain('Smoothness:');
    expect(result.progress_summary).toContain('Sub:');
  });

  it('should include L/R balance in progress summary when L/R measurements provided', () => {
    const measurement = createMockMeasurement(4);
    const leftMeasurement = createMockMeasurement(4, 'left');

    // Create right measurement with actual deviation to trigger max_deviation_db > 0
    const rightFreqResponse = createMockFrequencyResponse(4);
    rightFreqResponse.spl_db[10] = rightFreqResponse.spl_db[10] + 1.5; // Add deviation

    const rightMeasurement: StoredMeasurement = {
      id: 'right',
      name: 'Right',
      timestamp: new Date().toISOString(),
      frequency_response: rightFreqResponse,
      quick_stats: { range_20_200hz_db: 4, peak_deviation_db: 2, worst_null_db: -2 },
      source: 'api'
    };

    const result = evaluateSuccessCriteria(measurement, { leftMeasurement, rightMeasurement });

    expect(result.progress_summary).toContain('Smoothness:');
    expect(result.progress_summary).toContain('L/R Balance:');
    expect(result.progress_summary).toContain('Sub:');
  });
});

// ============================================================================
// Options Handling Tests
// ============================================================================

describe('evaluateSuccessCriteria - options handling', () => {
  it('should report missing L/R measurements as not measured', () => {
    const measurement = createMockMeasurement(4);
    const result = evaluateSuccessCriteria(measurement);

    expect(result.lr_balance.zone).toBe('not_measured');
    expect(result.lr_balance.message).toContain('Not measured');
    expect(result.criteria_not_measured).toEqual(['lr_balance', 'sub_integration']);
  });

  it('should report a missing sub measurement as not measured', () => {
    const measurement = createMockMeasurement(4);
    const result = evaluateSuccessCriteria(measurement);

    expect(result.sub_integration.zone).toBe('not_measured');
    expect(result.progress_summary).toContain('Sub: Not measured');
  });

  it('should accept all optional measurements', () => {
    const measurement = withPhase(createMockMeasurement(3));
    const leftMeasurement = createMockMeasurement(3, 'left');
    const rightMeasurement = createMockMeasurement(3, 'right');
    const subMeasurement = flatSub(80);

    const result = evaluateSuccessCriteria(measurement, {
      leftMeasurement,
      rightMeasurement,
      subMeasurement
    });

    expect(result).toBeTruthy();
    expect(result.overall_zone).toBe('good');
  });
});
