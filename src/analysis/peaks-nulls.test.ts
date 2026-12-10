/**
 * Tests for Peak and Null Detection
 */

import { describe, it, expect } from 'vitest';
import { detectPeaks, detectNulls, calculateQuickStats } from './peaks-nulls.js';
import type { FrequencyResponseData } from '../types/index.js';

describe('Peak and Null Detection', () => {
  describe('detectPeaks', () => {
    it('should detect a clear peak', () => {
      const fr: FrequencyResponseData = {
        frequencies_hz: [20, 25, 30, 35, 40, 45, 50, 55, 60],
        spl_db: [80, 80, 80, 95, 80, 80, 80, 80, 80], // Clear 15dB peak at 35 Hz
        phase_degrees: Array(9).fill(0)
      };
      
      const peaks = detectPeaks(fr, { threshold_db: 5 });
      
      expect(peaks.length).toBeGreaterThan(0);
      const mainPeak = peaks.find(p => p.frequency_hz === 35);
      expect(mainPeak).toBeDefined();
      expect(mainPeak!.deviation_db).toBeGreaterThan(5);
      expect(mainPeak!.severity).toBe('significant');
    });

    it('should not detect small variations as peaks', () => {
      const fr: FrequencyResponseData = {
        frequencies_hz: [20, 25, 30, 35, 40, 45, 50],
        spl_db: [80, 81, 82, 81, 80, 81, 80], // No significant peaks
        phase_degrees: Array(7).fill(0)
      };
      
      const peaks = detectPeaks(fr, { threshold_db: 5 });
      
      expect(peaks.length).toBe(0);
    });

    it('should respect frequency range limits', () => {
      const fr: FrequencyResponseData = {
        frequencies_hz: [20, 50, 100, 200, 500],
        spl_db: [90, 92, 85, 93, 86], // Peaks at 50 and 200
        phase_degrees: Array(5).fill(0)
      };
      
      const peaks = detectPeaks(fr, {
        threshold_db: 3,
        min_frequency_hz: 100,
        max_frequency_hz: 300
      });
      
      // Should only detect peak at 200 Hz
      expect(peaks.every(p => p.frequency_hz >= 100 && p.frequency_hz <= 300)).toBe(true);
    });
  });

  describe('unsmoothed sweeps', () => {
    // 0.5 Hz grid, 80 dB with +/-8 dB point-to-point ripple from 5 kHz up,
    // and one broad 10 dB room mode at 60 Hz
    const frequencies_hz = Array.from({ length: 30000 }, (_, i) => 20 + i * 0.5);
    const fr: FrequencyResponseData = {
      frequencies_hz,
      spl_db: frequencies_hz.map((f, i) => {
        const mode = 10 * Math.exp(-Math.pow(Math.log2(f / 60) / 0.1, 2));
        const ripple = f >= 5000 ? (i % 2 === 0 ? 8 : -8) : 0;
        return 80 + mode + ripple;
      }),
      phase_degrees: frequencies_hz.map(() => 0)
    };

    it('should not report fine structure as peaks or nulls', () => {
      expect(detectPeaks(fr).filter(p => p.frequency_hz >= 5000)).toEqual([]);
      expect(detectNulls(fr).filter(n => n.frequency_hz >= 5000)).toEqual([]);
    });

    it('should still detect a room mode', () => {
      const peaks = detectPeaks(fr);

      expect(peaks).toHaveLength(1);
      expect(peaks[0].frequency_hz).toBeCloseTo(60, 0);
    });

    it('should report fine structure when smoothing is disabled', () => {
      const peaks = detectPeaks(fr, { smoothing_octave_fraction: 0 });

      expect(peaks.filter(p => p.frequency_hz >= 5000).length).toBeGreaterThan(100);
    });
  });

  describe('features of known size', () => {
    // Magnitude of a peaking filter: gain_db at centre_hz, bandwidth set by q
    const bell = (f: number, centre_hz: number, gain_db: number, q: number): number => {
      const a = Math.pow(10, gain_db / 40);
      const w = f / centre_hz;
      const num = Math.pow(1 - w * w, 2) + Math.pow((a * w) / q, 2);
      const den = Math.pow(1 - w * w, 2) + Math.pow(w / (a * q), 2);
      return 10 * Math.log10(num / den);
    };
    const curve = (
      frequencies_hz: number[],
      features: Array<[centre_hz: number, gain_db: number, q: number]>
    ): FrequencyResponseData => ({
      frequencies_hz,
      spl_db: frequencies_hz.map(f => 75 + features.reduce((sum, [c, g, q]) => sum + bell(f, c, g, q), 0)),
      phase_degrees: frequencies_hz.map(() => 0)
    });
    // What REW returns for a smoothed curve: 96 points per octave
    const logGrid = Array.from({ length: 96 * 10 + 1 }, (_, i) => 20 * Math.pow(2, i / 96));
    // What REW returns for an unsmoothed curve: 0.366 Hz steps
    const linearGrid = Array.from({ length: 54559 }, (_, i) => 20.1416 + i * 0.3662);
    const near = (hz: number, target: number): boolean => Math.abs(Math.log2(hz / target)) < 1 / 12;

    it.each([
      ['96 points per octave', logGrid],
      ['a linear grid', linearGrid]
    ])('should read a 10 dB peak as close to 10 dB on %s', (_name, grid) => {
      const peaks = detectPeaks(curve(grid, [[60, 10, 5]]));

      expect(peaks).toHaveLength(1);
      expect(near(peaks[0].frequency_hz, 60)).toBe(true);
      expect(peaks[0].deviation_db).toBeGreaterThan(8);
      expect(peaks[0].deviation_db).toBeLessThan(11);
    });

    it('should detect a deep narrow null on 96 points per octave', () => {
      const nulls = detectNulls(curve(logGrid, [[120, -20, 8]]));

      expect(nulls).toHaveLength(1);
      expect(near(nulls[0].frequency_hz, 120)).toBe(true);
      expect(nulls[0].depth_db).toBeGreaterThan(12);
    });

    it('should report each feature once', () => {
      const fr = curve(logGrid, [[48, 12, 14], [131, 10, 8], [180, 8, 5], [63, -9, 6], [233, -15, 20]]);

      expect(detectPeaks(fr).map(p => Math.round(p.frequency_hz))).toEqual([48, 131, 180]);
      expect(detectNulls(fr).map(n => Math.round(n.frequency_hz))).toEqual([63, 233]);
    });

    it('should give a null the Q of its width', () => {
      const [found] = detectNulls(curve(logGrid, [[120, -10, 8]]));

      expect(found.q_factor).toBeGreaterThan(4);
      expect(found.q_factor).toBeLessThan(25);
    });

    it('should not report a null within a third of an octave of the first point', () => {
      // 24 dB/octave rolloff below 45 Hz with a dip at 22 Hz: too close to the
      // first point at 20 Hz to tell a null from the rolloff
      const fr = curve(logGrid, [[22, -15, 10]]);
      fr.spl_db = fr.spl_db.map((spl, i) => spl - 10 * Math.log10(1 + Math.pow(45 / logGrid[i], 8)));

      expect(detectNulls(fr).filter(n => n.frequency_hz < 25)).toEqual([]);
    });
  });

  describe('detectNulls', () => {
    it('should detect a clear null', () => {
      const fr: FrequencyResponseData = {
        frequencies_hz: [20, 25, 30, 35, 40, 45, 50, 55, 60],
        spl_db: [80, 80, 80, 65, 80, 80, 80, 80, 80], // Clear 15dB null at 35 Hz
        phase_degrees: Array(9).fill(0)
      };
      
      const nulls = detectNulls(fr, { threshold_db: -6 });
      
      expect(nulls.length).toBeGreaterThan(0);
      const mainNull = nulls.find(n => n.frequency_hz === 35);
      expect(mainNull).toBeDefined();
      expect(mainNull!.depth_db).toBeGreaterThan(6);
      expect(mainNull!.severity).toBe('significant');
      expect(mainNull!.glm_addressable).toBe(false); // GLM cannot boost nulls
    });

    it('should suggest resolution for nulls', () => {
      const fr: FrequencyResponseData = {
        frequencies_hz: [50, 80, 100, 120, 150, 200],
        spl_db: [80, 80, 65, 80, 80, 80], // Clear null at 100 Hz
        phase_degrees: Array(6).fill(0)
      };
      
      const nulls = detectNulls(fr, { threshold_db: -6 });
      
      expect(nulls.length).toBeGreaterThan(0);
      expect(nulls[0].suggested_resolution).toBeDefined();
      expect(nulls[0].suggested_resolution).toContain('repositioning');
    });
  });

  describe('calculateQuickStats', () => {
    it('should calculate band averages', () => {
      const fr: FrequencyResponseData = {
        frequencies_hz: [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000],
        spl_db: [85, 85, 84, 80, 78, 77, 76, 75, 74],
        phase_degrees: Array(9).fill(0)
      };
      
      const stats = calculateQuickStats(fr);
      
      expect(stats.bass_avg_db).toBeGreaterThan(80);
      expect(stats.midrange_avg_db).toBeGreaterThan(75);
      expect(stats.treble_avg_db).toBeGreaterThan(70);
    });

    it('should calculate variance within bands', () => {
      const fr: FrequencyResponseData = {
        frequencies_hz: [20, 50, 100, 150, 200],
        spl_db: [80, 90, 75, 88, 82], // 15 dB variance in bass
        phase_degrees: Array(5).fill(0)
      };
      
      const stats = calculateQuickStats(fr);
      
      expect(stats.variance_20_200hz_db).toBeGreaterThan(10);
    });

    it('should handle missing frequency ranges', () => {
      const fr: FrequencyResponseData = {
        frequencies_hz: [500, 1000],
        spl_db: [80, 82],
        phase_degrees: [0, 0]
      };
      
      const stats = calculateQuickStats(fr);
      
      // Should not crash with missing bass data
      expect(stats.bass_avg_db).toBe(0);
      expect(stats.midrange_avg_db).toBeGreaterThan(0);
    });
  });
});
