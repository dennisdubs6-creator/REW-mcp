import { describe, it, expect } from 'vitest';
import { DISPLAY_RANGE_HZ, MAX_DISPLAY_POINTS, displayCurve } from './display-curve.js';

/** A flat response at `level` dB with a one-point dip of `depth` dB at index `at`. */
function dipped(frequencies: number[], level: number, at: number, depth: number): { frequencies_hz: number[]; spl_db: number[] } {
  return { frequencies_hz: frequencies, spl_db: frequencies.map((_, i) => (i === at ? level - depth : level)) };
}

const logGrid = (pointsPerOctave: number, from = 20, to = 20000): number[] => {
  const out: number[] = [];
  for (let i = 0; from * Math.pow(2, i / pointsPerOctave) <= to; i++) out.push(from * Math.pow(2, i / pointsPerOctave));
  return out;
};

describe('displayCurve', () => {
  it('gives the measured points as they are when there are few enough', () => {
    const curve = displayCurve({ frequencies_hz: [20, 40, 80], spl_db: [70.123, 75.456, 72] });
    expect(curve).toEqual({ frequencies_hz: [20, 40, 80], spl_db: [70.12, 75.46, 72], smoothing: 'none', measured_points: 3 });
  });

  it('leaves out what cannot be drawn: outside the range, no level, or out of order', () => {
    const curve = displayCurve({
      frequencies_hz: [5, 20, 40, 40, 30, 80, 160, 30000],
      spl_db: [60, 70, 71, 99, 99, NaN, 73, 60]
    });
    expect(curve.frequencies_hz).toEqual([20, 40, 160]);
    expect(curve.spl_db).toEqual([70, 71, 73]);
    expect(Math.min(...curve.frequencies_hz)).toBeGreaterThanOrEqual(DISPLAY_RANGE_HZ[0]);
    expect(displayCurve({ frequencies_hz: [], spl_db: [] })).toMatchObject({ frequencies_hz: [], spl_db: [], measured_points: 0 });
  });

  it('thins a dense response without losing its deepest null or highest peak', () => {
    const frequencies = Array.from({ length: 60000 }, (_, i) => 20 + i * 0.3);
    const response = dipped(frequencies, 80, 12345, 30);
    response.spl_db[40000] = 95;
    const curve = displayCurve(response);
    expect(curve.measured_points).toBe(60000);
    expect(curve.frequencies_hz.length).toBeLessThanOrEqual(MAX_DISPLAY_POINTS);
    expect(Math.min(...curve.spl_db)).toBe(50);
    expect(Math.max(...curve.spl_db)).toBe(95);
    expect(curve.frequencies_hz).toEqual([...curve.frequencies_hz].sort((a, b) => a - b));
  });

  it('smooths by power over the fraction of an octave asked for', () => {
    const frequencies = logGrid(48);
    const at = frequencies.findIndex(f => f >= 1000);
    const response = dipped(frequencies, 80, at, 40);
    const depthAt = (smoothing: '1/12' | '1/6' | '1/3'): number => 80 - displayCurve(response, smoothing).spl_db[at];
    // One point of N in the window at (nearly) no power: the level drops by 10·log10(N / (N − 1))
    expect(depthAt('1/12')).toBeCloseTo(10 * Math.log10(5 / 4), 1);
    expect(depthAt('1/6')).toBeCloseTo(10 * Math.log10(9 / 8), 1);
    expect(depthAt('1/3')).toBeCloseTo(10 * Math.log10(17 / 16), 1);
    // Far from the dip nothing changes
    expect(displayCurve(response, '1/3').spl_db[at - 48]).toBe(80);
  });

  it('gives the same smoothed curve for linearly and logarithmically spaced points', () => {
    const level = (hz: number): number => 80 + 6 * Math.sin(3 * Math.log2(hz));
    const sample = (frequencies: number[]): { frequencies_hz: number[]; spl_db: number[] } => ({ frequencies_hz: frequencies, spl_db: frequencies.map(level) });
    const log = displayCurve(sample(logGrid(96, 100, 3200)), '1/3');
    const linear = displayCurve(sample(Array.from({ length: 6201 }, (_, i) => 100 + i * 0.5)), '1/3');
    const at = (curve: typeof log, hz: number): number => curve.spl_db[curve.frequencies_hz.findIndex(f => f >= hz)];
    for (const hz of [200, 400, 800, 1600]) expect(at(linear, hz)).toBeCloseTo(at(log, hz), 0);
  });
});
