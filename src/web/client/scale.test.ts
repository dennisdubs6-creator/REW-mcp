import { describe, it, expect } from 'vitest';
import { CHART_RANGES, dbAxis, formatHz, frequencyAt, frequencyTicks, levelAt, logPosition } from './scale.js';

describe('the frequency axis', () => {
  it('places frequencies by their logarithm, and back', () => {
    const [low, high] = CHART_RANGES.full;
    expect(logPosition(low, low, high)).toBe(0);
    expect(logPosition(high, low, high)).toBeCloseTo(1, 12);
    // 632 Hz is the geometric middle of 20 Hz and 20 kHz
    expect(logPosition(Math.sqrt(low * high), low, high)).toBeCloseTo(0.5, 12);
    for (const hz of [20, 45.5, 1000, 20000]) expect(frequencyAt(logPosition(hz, low, high), low, high)).toBeCloseTo(hz, 6);
  });

  it('labels 1, 2 and 5 of each decade and draws the rest fainter', () => {
    expect(frequencyTicks(20, 500)).toEqual({ major: [20, 50, 100, 200, 500], minor: [30, 40, 60, 70, 80, 90, 300, 400] });
    const full = frequencyTicks(20, 20000);
    expect(full.major).toEqual([20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]);
    expect(full.minor).toContain(3000);
    expect([...full.major, ...full.minor].every(f => f >= 20 && f <= 20000)).toBe(true);
  });

  it('writes frequencies short', () => {
    expect([41.92, 98.07, 155.5, 1000, 2500, 12345, 20000].map(formatHz)).toEqual(['41.9', '98.1', '156', '1k', '2.5k', '12.3k', '20k']);
  });
});

describe('levelAt', () => {
  const curve = { frequencies_hz: [100, 200, 400], spl_db: [70, 80, 60] };

  it('reads a measured point as it is and interpolates in log frequency between two', () => {
    expect(levelAt(curve, 100)).toBe(70);
    expect(levelAt(curve, 400)).toBe(60);
    expect(levelAt(curve, Math.sqrt(100 * 200))).toBeCloseTo(75, 10);
    expect(levelAt(curve, Math.sqrt(200 * 400))).toBeCloseTo(70, 10);
  });

  it('gives no level outside the data', () => {
    expect(levelAt(curve, 99)).toBeUndefined();
    expect(levelAt(curve, 401)).toBeUndefined();
    expect(levelAt({ frequencies_hz: [], spl_db: [] }, 100)).toBeUndefined();
  });
});

describe('dbAxis', () => {
  it('holds every curve in the range shown, on whole steps', () => {
    const axis = dbAxis([{ frequencies_hz: [20, 100, 500], spl_db: [52, 94, 70] }, { frequencies_hz: [50, 5000], spl_db: [60, 130] }], 20, 500)!;
    // 52 to 94 dB, padded, on steps of 10; the 130 dB at 5 kHz lies outside 20-500 Hz and does not stretch the axis
    expect(axis).toMatchObject({ low: 40, high: 100, step: 10 });
    expect(axis.ticks[0]).toBe(axis.low);
    expect(axis.ticks.at(-1)).toBe(axis.high);
  });

  it('keeps at least 30 dB, so a flat response is not drawn as a rough one', () => {
    const axis = dbAxis([{ frequencies_hz: [20, 500], spl_db: [79, 81] }], 20, 500)!;
    expect(axis.high - axis.low).toBeGreaterThanOrEqual(30);
    expect(axis.low).toBeLessThanOrEqual(65);
    expect(axis.high).toBeGreaterThanOrEqual(95);
  });

  it('is undefined when no curve has a point in the range', () => {
    expect(dbAxis([], 20, 500)).toBeUndefined();
    expect(dbAxis([{ frequencies_hz: [1000], spl_db: [80] }], 20, 500)).toBeUndefined();
    expect(dbAxis([{ frequencies_hz: [100], spl_db: [NaN] }], 20, 500)).toBeUndefined();
  });
});
