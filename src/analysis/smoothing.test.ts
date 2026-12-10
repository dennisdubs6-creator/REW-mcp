/**
 * Tests for fractional-octave smoothing
 */

import { describe, it, expect } from 'vitest';
import { smoothFractionalOctave } from './smoothing.js';
import type { FrequencyResponseData } from '../types/index.js';

describe('smoothFractionalOctave', () => {
  it('should leave a flat response flat', () => {
    const frequencies_hz = Array.from({ length: 1000 }, (_, i) => 20 + i);
    const fr: FrequencyResponseData = {
      frequencies_hz,
      spl_db: frequencies_hz.map(() => 80),
      phase_degrees: frequencies_hz.map(() => 0)
    };

    const smoothed = smoothFractionalOctave(fr, 12);

    smoothed.spl_db.forEach(v => expect(v).toBeCloseTo(80, 6));
  });

  it('should remove fine structure narrower than the window', () => {
    // 1 Hz grid alternating +/-10 dB around 10 kHz: far narrower than 1/12 octave
    const frequencies_hz = Array.from({ length: 2000 }, (_, i) => 9000 + i);
    const fr: FrequencyResponseData = {
      frequencies_hz,
      spl_db: frequencies_hz.map((_, i) => (i % 2 === 0 ? 90 : 70)),
      phase_degrees: frequencies_hz.map(() => 0)
    };

    const smoothed = smoothFractionalOctave(fr, 12).spl_db.slice(500, 1500);

    expect(Math.max(...smoothed) - Math.min(...smoothed)).toBeLessThan(0.1);
  });

  it('should not change points spaced wider than the window', () => {
    const fr: FrequencyResponseData = {
      frequencies_hz: [20, 25, 30, 35, 40, 45, 50],
      spl_db: [80, 80, 80, 95, 80, 80, 80],
      phase_degrees: Array(7).fill(0)
    };

    const smoothed = smoothFractionalOctave(fr, 12);

    smoothed.spl_db.forEach((v, i) => expect(v).toBeCloseTo(fr.spl_db[i], 6));
  });

  it('should return the response unchanged when smoothing is disabled', () => {
    const fr: FrequencyResponseData = {
      frequencies_hz: [100, 101, 102],
      spl_db: [70, 90, 70],
      phase_degrees: [0, 0, 0]
    };

    expect(smoothFractionalOctave(fr, 0)).toBe(fr);
  });
});
