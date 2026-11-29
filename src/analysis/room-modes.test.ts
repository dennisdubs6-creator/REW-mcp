/**
 * Tests for Room Mode Calculation
 */

import { describe, it, expect } from 'vitest';
import {
  calculateTheoreticalModes,
  assessModeMatch,
  calculateCorrelationCandidateModes,
  calculateSchroederFrequency,
  assessModeDistribution,
  MODE_MATCH_TOLERANCE_PERCENT,
  MODE_MATCH_MAX_CHANCE
} from './room-modes.js';
import { calculateQuickStats } from './peaks-nulls.js';
import type { RoomDimensions, FrequencyResponseData } from '../types/index.js';

describe('Room Mode Calculation', () => {
  const testRoom: RoomDimensions = {
    length: 5.0, // meters
    width: 4.0,
    height: 2.5
  };

  describe('calculateTheoreticalModes', () => {
    it('should calculate axial modes correctly', () => {
      const modes = calculateTheoreticalModes(testRoom, 200);
      
      // First length mode: 343 / (2 * 5) = 34.3 Hz
      const firstLengthMode = modes.find(
        m => m.mode_type === 'axial' && m.dimension === 'Length' && m.order === 1
      );
      
      expect(firstLengthMode).toBeDefined();
      expect(firstLengthMode!.frequency_hz).toBeCloseTo(34.3, 1);
      
      // First width mode: 343 / (2 * 4) = 42.875 Hz
      const firstWidthMode = modes.find(
        m => m.mode_type === 'axial' && m.dimension === 'Width' && m.order === 1
      );
      
      expect(firstWidthMode).toBeDefined();
      expect(firstWidthMode!.frequency_hz).toBeCloseTo(42.875, 1);
      
      // First height mode: 343 / (2 * 2.5) = 68.6 Hz
      const firstHeightMode = modes.find(
        m => m.mode_type === 'axial' && m.dimension === 'Height' && m.order === 1
      );
      
      expect(firstHeightMode).toBeDefined();
      expect(firstHeightMode!.frequency_hz).toBeCloseTo(68.6, 1);
    });

    it('should include tangential modes', () => {
      const modes = calculateTheoreticalModes(testRoom, 150);
      
      const tangentialModes = modes.filter(m => m.mode_type === 'tangential');
      expect(tangentialModes.length).toBeGreaterThan(0);
    });

    it('should sort modes by frequency', () => {
      const modes = calculateTheoreticalModes(testRoom, 200);
      
      for (let i = 1; i < modes.length; i++) {
        expect(modes[i].frequency_hz).toBeGreaterThanOrEqual(modes[i - 1].frequency_hz);
      }
    });

    it('should limit modes to max frequency', () => {
      const modes = calculateTheoreticalModes(testRoom, 100);
      
      expect(modes.every(m => m.frequency_hz <= 100)).toBe(true);
    });
  });

  describe('assessModeMatch', () => {
    it('matches a frequency on an isolated low axial mode', () => {
      const { assessment, correlation } = assessModeMatch(34.5, testRoom); // Length #1 at 34.3 Hz

      expect(assessment.status).toBe('matched');
      expect(correlation).toBeDefined();
      expect(correlation!.mode_type).toBe('axial');
      expect(correlation!.dimension).toBe('Length');
      expect(correlation!.match_error_percent).toBeLessThan(MODE_MATCH_TOLERANCE_PERCENT);
      expect(correlation!.chance_match_probability).toBeLessThanOrEqual(MODE_MATCH_MAX_CHANCE);
    });

    it('reports no mode nearby below the lowest mode', () => {
      const { assessment, correlation } = assessModeMatch(11.11, testRoom);

      expect(assessment.status).toBe('no_mode_nearby');
      expect(correlation).toBeUndefined();
    });

    it('does not match outside the tolerance', () => {
      // 4% above Length #1 (34.3 Hz), below Width #1 (42.9 Hz)
      expect(assessModeMatch(35.7, testRoom).assessment.status).toBe('no_mode_nearby');
    });

    it('calls a match not informative where modes are dense', () => {
      const { assessment, correlation } = assessModeMatch(171.5, testRoom); // Length #5

      expect(assessment.status).toBe('not_informative');
      expect(assessment.chance_match_probability).toBeGreaterThan(MODE_MATCH_MAX_CHANCE);
      expect(correlation).toBeUndefined();
    });

    it('correlates against axial and low-order tangential modes only', () => {
      const candidates = calculateCorrelationCandidateModes(testRoom, 300);

      expect(candidates.some(m => m.mode_type === 'oblique')).toBe(false);
      expect(candidates.filter(m => m.mode_type === 'tangential').map(m => m.order).sort())
        .toEqual([11, 11, 11, 12, 12, 12, 21, 21, 21]);
    });
  });

  describe('calculateSchroederFrequency', () => {
    it('should calculate reasonable Schroeder frequency', () => {
      const schroeder = calculateSchroederFrequency(testRoom, 0.3);
      
      // For a typical room, should be in the 100-300 Hz range
      expect(schroeder).toBeGreaterThan(50);
      expect(schroeder).toBeLessThan(500);
    });

    it('should increase with RT60', () => {
      const schroeder1 = calculateSchroederFrequency(testRoom, 0.2);
      const schroeder2 = calculateSchroederFrequency(testRoom, 0.5);
      
      expect(schroeder2).toBeGreaterThan(schroeder1);
    });
  });

  describe('assessModeDistribution', () => {
    it('rates a cube poor, with every axial mode coinciding in threes', () => {
      const assessment = assessModeDistribution({ length: 3, width: 3, height: 3 });

      expect(assessment.mode_spacing_quality).toBe('poor');
      expect(assessment.coincident_axial_fraction).toBe(1);
      expect(assessment.problematic_clusters.every(c => c.severity === 'significant')).toBe(true);
    });

    it('rates known-good ratios good', () => {
      // Louden 1:1.4:1.9 and Sepmeyer 1:1.28:1.54, 2.4 m ceiling
      expect(assessModeDistribution({ length: 4.56, width: 3.36, height: 2.4 }).mode_spacing_quality).toBe('good');
      expect(assessModeDistribution({ length: 3.7, width: 3.07, height: 2.4 }).mode_spacing_quality).toBe('good');
    });

    it('rates integer-multiple ratios poor', () => {
      // 1:2:4
      expect(assessModeDistribution({ length: 9.6, width: 4.8, height: 2.4 }).mode_spacing_quality).toBe('poor');
    });

    it('flags an octave gap between neighbouring axial modes', () => {
      // Cube: 57.2 Hz then 114.3 Hz
      const assessment = assessModeDistribution({ length: 3, width: 3, height: 3 });

      expect(assessment.mode_gaps[0].range_hz[0]).toBeCloseTo(57.17, 1);
      expect(assessment.mode_gaps[0].range_hz[1]).toBeCloseTo(114.33, 1);
      expect(assessment.mode_gaps[0].severity).toBe('significant');
    });
  });
});

describe('Quick Stats Calculation', () => {
  it('should calculate band averages correctly', () => {
    const fr: FrequencyResponseData = {
      frequencies_hz: [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000],
      spl_db: [85, 85, 84, 82, 80, 78, 76, 75, 74, 73],
      phase_degrees: Array(10).fill(0)
    };
    
    const stats = calculateQuickStats(fr);
    
    // Bass should be loudest
    expect(stats.bass_avg_db).toBeGreaterThan(stats.midrange_avg_db);
    expect(stats.midrange_avg_db).toBeGreaterThan(stats.treble_avg_db);
  });

  it('should calculate variance correctly', () => {
    const fr: FrequencyResponseData = {
      frequencies_hz: [20, 50, 100, 150],
      spl_db: [80, 95, 75, 90], // 20 dB variance (95 - 75)
      phase_degrees: Array(4).fill(0)
    };
    
    const stats = calculateQuickStats(fr);
    
    expect(stats.variance_20_200hz_db).toBe(20);
  });
});
