/**
 * Ticket cf-06, review follow-up: the baseline validation reads against
 * leaves out neighbouring features, as detection's does.
 *
 * `readAgainstBaseline` reads an after-measurement at a before-feature's
 * frequency when no feature is detected there any more. Its flanks must be
 * the ones detection uses, or a neighbour changes the level it reads.
 */

import { describe, it, expect } from 'vitest';
import { buildFrequencyResponse, nullAt, peakAt } from '../../test-support/index.js';
import { detectPeaks, readAgainstBaseline } from '../../analysis/peaks-nulls.js';
import type { FrequencyResponseData } from '../../types/index.js';

function responseOf(features: Parameters<typeof buildFrequencyResponse>[0]): FrequencyResponseData {
  const fixture = buildFrequencyResponse(features);
  return {
    frequencies_hz: fixture.frequencies_hz,
    spl_db: fixture.spl_db,
    phase_degrees: fixture.phase_degrees
  };
}

describe('cf-06 follow-up: the validation baseline leaves out neighbours', () => {
  const alone = responseOf({ features: [peakAt(63, 9, 8)] });
  const withNeighbour = responseOf({ features: [peakAt(63, 9, 8), nullAt(110, 15, 8)] });

  it('a +9 dB peak at 63 Hz reads within 1 dB of 9 dB with a 15 dB null at 110 Hz beside it', () => {
    const reading = readAgainstBaseline(withNeighbour, 63, 8);
    expect(reading).not.toBeNull();
    expect(Math.abs((reading?.deviation_db ?? NaN) - 9)).toBeLessThan(1);
  });

  it('the neighbour changes the reading by under 0.5 dB', () => {
    const without = readAgainstBaseline(alone, 63, 8);
    const beside = readAgainstBaseline(withNeighbour, 63, 8);
    expect(Math.abs((beside?.deviation_db ?? NaN) - (without?.deviation_db ?? NaN))).toBeLessThan(0.5);
  });

  it('agrees with what detection reports for the same peak', () => {
    const detected = detectPeaks(withNeighbour).find(p => Math.abs(p.frequency_hz - 63) < 2);
    const reading = readAgainstBaseline(withNeighbour, 63, detected?.q_factor);
    expect(detected).toBeDefined();
    expect(Math.abs((reading?.deviation_db ?? NaN) - (detected?.deviation_db ?? NaN))).toBeLessThan(0.5);
  });
});
