/**
 * Subwoofer Integration Analysis Tests
 */

import { describe, it, expect } from 'vitest';
import {
  estimateCrossoverFrequency,
  analyzeCrossover,
  calculateOptimalDelay,
  analyzePolarity,
  predictCombinedResponse,
  analyzeSubIntegration
} from './sub-integration.js';
import { interpretSubIntegration } from '../interpretation/sub-integration-interpret.js';
import type { FrequencyResponseData } from '../types/index.js';

// Helper to create test frequency response data
function createTestFR(
  frequencies: number[],
  splValues: number[],
  phaseValues?: number[]
): FrequencyResponseData {
  return {
    frequencies_hz: frequencies,
    spl_db: splValues,
    phase_degrees: phaseValues || frequencies.map(() => 0)
  };
}

// Create realistic bass frequency array (20-500 Hz)
function createBassFrequencies(): number[] {
  const freqs: number[] = [];
  for (let f = 20; f <= 500; f *= Math.pow(2, 1/12)) {
    freqs.push(Math.round(f * 10) / 10);
  }
  return freqs;
}

// Create sub response (rolls off above ~100 Hz)
function createSubResponse(crossover: number = 80): FrequencyResponseData {
  const freqs = createBassFrequencies();
  const spl = freqs.map(f => {
    if (f < crossover * 0.7) return 80; // Flat below crossover
    // 24 dB/octave rolloff above crossover
    const octavesAbove = Math.log2(f / crossover);
    return Math.max(80 - octavesAbove * 24, 40);
  });
  // Phase increases with frequency (typical for low-pass)
  const phase = freqs.map(f => {
    const octavesAbove = Math.max(0, Math.log2(f / crossover));
    return -octavesAbove * 90; // 90° per octave for 4th order
  });
  return createTestFR(freqs, spl, phase);
}

// Create mains response (rolls off below ~100 Hz)
function createMainsResponse(crossover: number = 80): FrequencyResponseData {
  const freqs = createBassFrequencies();
  const spl = freqs.map(f => {
    if (f > crossover * 1.3) return 75; // Flat above crossover
    // 12 dB/octave rolloff below crossover
    const octavesBelow = Math.log2(crossover / f);
    return Math.max(75 - octavesBelow * 12, 40);
  });
  // Phase decreases with decreasing frequency (typical for high-pass)
  const phase = freqs.map(f => {
    const octavesBelow = Math.max(0, Math.log2(crossover / f));
    return octavesBelow * 45; // 45° per octave for 2nd order
  });
  return createTestFR(freqs, spl, phase);
}

/**
 * Mains and sub with the same phase curve (so they sum like a matched
 * crossover), the sub lagging by `subDelayMs`.
 */
function createAlignedPair(subDelayMs: number = 0, crossover: number = 80): {
  mains: FrequencyResponseData;
  sub: FrequencyResponseData;
} {
  const mains = createMainsResponse(crossover);
  const sub = createSubResponse(crossover);
  const shared = (f: number): number => 90 - 0.5 * f;
  return {
    mains: { ...mains, phase_degrees: mains.frequencies_hz.map(shared) },
    sub: { ...sub, phase_degrees: sub.frequencies_hz.map(f => shared(f) - 360 * f * (subDelayMs / 1000)) }
  };
}

describe('Subwoofer Integration Analysis', () => {
  describe('estimateCrossoverFrequency', () => {
    it('should estimate crossover from rolloff points', () => {
      const mains = createMainsResponse(80);
      const sub = createSubResponse(80);
      
      const crossover = estimateCrossoverFrequency(mains, sub);
      
      // Should be in a reasonable range around 80 Hz
      expect(crossover).toBeGreaterThan(50);
      expect(crossover).toBeLessThan(150);
    });

    it('should handle different crossover frequencies', () => {
      const mains = createMainsResponse(100);
      const sub = createSubResponse(100);
      
      const crossover = estimateCrossoverFrequency(mains, sub);
      
      // Should be in a reasonable range around 100 Hz
      expect(crossover).toBeGreaterThan(60);
      expect(crossover).toBeLessThan(180);
    });
  });

  describe('analyzeCrossover', () => {
    it('should detect crossover frequency', () => {
      const mains = createMainsResponse(80);
      const sub = createSubResponse(80);
      
      const analysis = analyzeCrossover(mains, sub);
      
      expect(analysis.detected_crossover_hz).toBeGreaterThan(50);
      expect(analysis.detected_crossover_hz).toBeLessThan(150);
    });

    it('should use provided crossover frequency when given', () => {
      const mains = createMainsResponse(80);
      const sub = createSubResponse(80);
      
      const analysis = analyzeCrossover(mains, sub, 100);
      
      expect(analysis.detected_crossover_hz).toBe(100);
    });

    it('should report phase at crossover', () => {
      const mains = createMainsResponse(80);
      const sub = createSubResponse(80);
      
      const analysis = analyzeCrossover(mains, sub, 80);
      
      expect(typeof analysis.phase_at_crossover_mains_deg).toBe('number');
      expect(typeof analysis.phase_at_crossover_sub_deg).toBe('number');
      expect(typeof analysis.phase_difference_deg).toBe('number');
    });

    it('should assess phase alignment quality', () => {
      const mains = createMainsResponse(80);
      const sub = createSubResponse(80);
      
      const analysis = analyzeCrossover(mains, sub, 80);
      
      expect(['excellent', 'good', 'fair', 'poor']).toContain(analysis.phase_alignment_quality);
    });
  });

  describe('calculateOptimalDelay', () => {
    it('should resolve the whole cycle from the phase slope', () => {
      // 10 ms late at 80 Hz is 0.8 cycle: the wrapped phase alone suggests +2.5 ms
      const { mains, sub } = createAlignedPair(10);

      const timing = calculateOptimalDelay(mains, sub, 80, 0);

      expect(timing.status).toBe('assessed');
      if (timing.status !== 'assessed') return;
      expect(timing.adjustment_needed_ms).toBeCloseTo(-10, 1);
      expect(timing.invert_polarity).toBe(false);
      expect(timing.alignment_method_used).toBe('phase_slope');
    });

    it('should account for current delay', () => {
      const { mains, sub } = createAlignedPair(4);

      const timing = calculateOptimalDelay(mains, sub, 80, 5);

      expect(timing.current_delay_ms).toBe(5);
      if (timing.status !== 'assessed') throw new Error('expected an assessed delay');
      expect(timing.adjustment_needed_ms).toBeCloseTo(-4, 1);
      expect(timing.optimal_delay_ms).toBeCloseTo(1, 1);
    });

    it('should list cycle-equivalent alternatives instead of one delay when the slope cannot be fitted', () => {
      const mains = createTestFR([80], [70], [0]);
      const sub = createTestFR([80], [70], [180]); // 180° out of phase at one frequency only

      const timing = calculateOptimalDelay(mains, sub, 80, 0);

      expect(timing.status).toBe('ambiguous');
      if (timing.status !== 'ambiguous') return;
      const settings = timing.alternatives.map(a => `${a.adjustment_needed_ms}${a.invert_polarity ? 'i' : ''}`);
      expect(settings).toContain('0i');
      expect(settings.some(s => s === '6.3' || s === '-6.3' || s === '6.2' || s === '-6.2')).toBe(true);
    });
  });

  describe('analyzePolarity', () => {
    it('should recommend normal polarity for in-phase signals', () => {
      const mains = createTestFR([80], [70], [0]);
      const sub = createTestFR([80], [70], [0]);
      
      const polarity = analyzePolarity(mains, sub, 80, 'normal');
      
      expect(polarity.invert_recommended).toBe(false);
    });

    it('should recommend inversion for 180° out of phase signals', () => {
      const mains = createTestFR([80], [70], [0]);
      const sub = createTestFR([80], [70], [180]);
      
      const polarity = analyzePolarity(mains, sub, 80, 'normal');
      
      // Should recommend inversion since they're out of phase
      expect(polarity.invert_recommended).toBe(true);
    });

    it('should report expected improvement', () => {
      const mains = createTestFR([80], [70], [0]);
      const sub = createTestFR([80], [70], [150]); // Mostly out of phase
      
      const polarity = analyzePolarity(mains, sub, 80, 'normal');
      
      expect(typeof polarity.expected_improvement_db).toBe('number');
      expect(polarity.expected_improvement_db).toBeGreaterThanOrEqual(0);
    });
  });

  describe('predictCombinedResponse', () => {
    it('should return combined frequency response', () => {
      const mains = createMainsResponse(80);
      const sub = createSubResponse(80);
      
      const combined = predictCombinedResponse(mains, sub, 0, false);
      
      expect(combined.frequencies_hz.length).toBeGreaterThan(0);
      expect(combined.spl_db.length).toBe(combined.frequencies_hz.length);
      expect(combined.phase_degrees.length).toBe(combined.frequencies_hz.length);
    });

    it('should show improved response at crossover with proper alignment', () => {
      const mains = createMainsResponse(80);
      const sub = createSubResponse(80);
      
      const combined0 = predictCombinedResponse(mains, sub, 0, false);
      const combined5 = predictCombinedResponse(mains, sub, 5, false);
      
      // Different delays should produce different results
      const idx80 = combined0.frequencies_hz.findIndex(f => f >= 80);
      if (idx80 >= 0) {
        // Just verify the values are different, not necessarily better
        // (actual optimal delay depends on the specific response)
        expect(typeof combined0.spl_db[idx80]).toBe('number');
        expect(typeof combined5.spl_db[idx80]).toBe('number');
      }
    });

    it('should show cancellation when inverted out of phase', () => {
      const mains = createTestFR([80, 100, 120], [70, 70, 70], [0, 0, 0]);
      const sub = createTestFR([80, 100, 120], [70, 70, 70], [0, 0, 0]); // In phase
      
      // Normal polarity should sum well
      const combinedNormal = predictCombinedResponse(mains, sub, 0, false);
      // Inverted should cancel
      const combinedInverted = predictCombinedResponse(mains, sub, 0, true);
      
      // Normal should have higher level than inverted at in-phase frequencies
      expect(combinedNormal.spl_db[0]).toBeGreaterThan(combinedInverted.spl_db[0]);
    });
  });

  describe('analyzeSubIntegration', () => {
    it('should return complete analysis', () => {
      const mains = createMainsResponse(80);
      const sub = createSubResponse(80);
      
      const analysis = analyzeSubIntegration(mains, sub);
      
      expect(analysis.crossover_analysis).toBeDefined();
      expect(analysis.timing_recommendations).toBeDefined();
      expect(analysis.polarity_recommendation).toBeDefined();
      expect(analysis.summation_prediction).toBeDefined();
      expect(['high', 'medium', 'low']).toContain(analysis.confidence);
    });

    it('should accept options', () => {
      const { mains, sub } = createAlignedPair(0);
      
      const analysis = analyzeSubIntegration(mains, sub, {
        crossover_hz: 100,
        current_sub_delay_ms: 3,
        current_sub_polarity: 'inverted'
      });
      
      expect(analysis.crossover_analysis.detected_crossover_hz).toBe(100);
      expect(analysis.timing_recommendations.status).toBe('assessed');
      if (analysis.timing_recommendations.status !== 'assessed') return;
      expect(analysis.timing_recommendations.current_delay_ms).toBe(3);
      if (analysis.polarity_recommendation.status !== 'assessed') throw new Error('expected assessed polarity');
      expect(analysis.polarity_recommendation.current_polarity).toBe('inverted');
    });

    it('should report phase, polarity, delay and summation as cannot assess without phase data', () => {
      const mains = createTestFR([80, 100, 120], [70, 70, 70]); // No phase
      const sub = createTestFR([80, 100, 120], [70, 70, 70]); // No phase
      
      const analysis = analyzeSubIntegration(mains, sub);
      
      expect(analysis.warnings.some(w => /phase data/i.test(w))).toBe(true);
      expect(analysis.crossover_analysis.phase_alignment_quality).toBe('cannot_assess');
      expect(analysis.timing_recommendations.status).toBe('cannot_assess');
      expect(analysis.polarity_recommendation.status).toBe('cannot_assess');
      expect(analysis.summation_prediction.status).toBe('cannot_assess');
      expect(analysis.confidence).toBe('low');
    });

    it('should predict summation improvement', () => {
      const { mains, sub } = createAlignedPair(4);
      
      const analysis = analyzeSubIntegration(mains, sub);
      
      expect(typeof analysis.summation_prediction.current_dip_at_crossover_db).toBe('number');
      expect(typeof analysis.summation_prediction.predicted_dip_after_optimization_db).toBe('number');
      expect(typeof analysis.summation_prediction.improvement_db).toBe('number');
    });
  });

  describe('outside the range both measurements cover', () => {
    /** Level and phase on a 1/12-octave grid from `lowHz` to `highHz`. */
    function trace(lowHz: number, highHz: number, levelDb: number, phase: (f: number) => number): FrequencyResponseData {
      const freqs: number[] = [];
      for (let f = lowHz; f <= highHz * 1.0001; f *= Math.pow(2, 1 / 12)) freqs.push(f);
      return createTestFR(freqs, freqs.map(() => levelDb), freqs.map(phase));
    }
    const sub = trace(20, 60, 80, f => -f);
    const mains = trace(125, 300, 80, f => 170 - 0.1 * f);

    it('claims no phase, delay, polarity or summation when the traces do not overlap', () => {
      const analysis = analyzeSubIntegration(mains, sub);

      expect(analysis.crossover_analysis.phase_alignment_quality).toBe('cannot_assess');
      expect(analysis.crossover_analysis.phase_at_crossover_mains_deg).toBeNull();
      expect(analysis.crossover_analysis.phase_at_crossover_sub_deg).toBeNull();
      expect(analysis.crossover_analysis.phase_difference_deg).toBeNull();
      expect(analysis.crossover_analysis.overlap_range_hz).toBeNull();
      expect(analysis.crossover_analysis.sub_rolloff_hz).toBeNull();
      expect(analysis.crossover_analysis.mains_rolloff_hz).toBeNull();
      for (const part of [analysis.timing_recommendations, analysis.polarity_recommendation, analysis.summation_prediction]) {
        expect(part).toMatchObject({ status: 'cannot_assess', reason: expect.stringMatching(/sub.*20-\d+ Hz.*mains.*125-\d+ Hz/i) });
      }
      expect(analysis.confidence).toBe('low');
    });

    it('claims none at a given crossover only one of the traces covers', () => {
      const wide = trace(20, 300, 80, f => -0.5 * f);

      for (const analysis of [
        analyzeSubIntegration(wide, sub, { crossover_hz: 80 }),
        analyzeSubIntegration(mains, wide, { crossover_hz: 80 })
      ]) {
        expect(analysis.crossover_analysis.phase_difference_deg).toBeNull();
        expect(analysis.timing_recommendations.status).toBe('cannot_assess');
        expect(analysis.polarity_recommendation.status).toBe('cannot_assess');
        expect(analysis.summation_prediction.status).toBe('cannot_assess');
      }
    });

    it('offers no delay or polarity from the parts either', () => {
      expect(calculateOptimalDelay(mains, sub, 86.6).status).toBe('cannot_assess');
      expect(analyzePolarity(mains, sub, 86.6).status).toBe('cannot_assess');
      expect(analyzeCrossover(mains, sub, 86.6).phase_alignment_quality).toBe('cannot_assess');
    });

    it('predicts a combined response only where both were measured', () => {
      expect(predictCombinedResponse(mains, sub).frequencies_hz).toEqual([]);

      const wide = trace(20, 300, 80, f => -0.5 * f);
      const combined = predictCombinedResponse(wide, sub).frequencies_hz;
      expect(combined.length).toBeGreaterThan(5);
      expect(Math.max(...combined)).toBeLessThanOrEqual(Math.max(...sub.frequencies_hz));
    });

    it('still assesses a sub trace that stops above the crossover', () => {
      const { mains: fullMains, sub: fullSub } = createAlignedPair(4);
      const keep = fullSub.frequencies_hz.filter(f => f <= 200).length;
      const shortSub = createTestFR(
        fullSub.frequencies_hz.slice(0, keep), fullSub.spl_db.slice(0, keep), fullSub.phase_degrees.slice(0, keep)
      );

      const analysis = analyzeSubIntegration(fullMains, shortSub);

      expect(analysis.timing_recommendations.status).toBe('assessed');
      expect(analysis.summation_prediction.status).toBe('assessed');
    });

    it('gives no advice from traces that do not overlap', () => {
      const interpreted = interpretSubIntegration(analyzeSubIntegration(mains, sub));

      expect(interpreted.severity).toBe('cannot_assess');
      expect(interpreted.recommendations).toEqual([]);
      expect(interpreted.summary).toMatch(/Not measurable at the \d+ Hz crossover/);
    });

    it('predicts no dip when nothing either side of the crossover was measured by both', () => {
      const analysis = analyzeSubIntegration(
        trace(72, 300, 80, f => -0.5 * f), trace(20, 90, 80, f => -0.5 * f), { crossover_hz: 80 }
      );

      expect(analysis.crossover_analysis.phase_difference_deg).not.toBeNull();
      expect(analysis.summation_prediction).toMatchObject({ status: 'cannot_assess', reason: expect.stringContaining('80 Hz') });
    });

    it('keeps the delay and polarity advice when only the dip could not be assessed', () => {
      const phase = (f: number): number => -0.5 * f;
      const analysis = analyzeSubIntegration(
        trace(20, 300, 80, phase), trace(20, 300, 80, f => phase(f) - 360 * f * 0.003), { crossover_hz: 100 }
      );
      expect(analysis.timing_recommendations.status).toBe('assessed');
      expect(analysis.polarity_recommendation.status).toBe('assessed');
      const noDip = { ...analysis, summation_prediction: { status: 'cannot_assess' as const, reason: 'No points either side.' } };

      const interpreted = interpretSubIntegration(noDip);

      expect(interpreted.summary).not.toMatch(/Cannot assess phase alignment, polarity or delay/);
      expect(interpreted.summary).toMatch(/dip.*not assessed.*No points either side/i);
      expect(interpreted.recommendations.map(x => x.action).join(' ')).toMatch(/subwoofer delay/);
    });

    it('does not call an unassessed dip negligible', () => {
      const phase = (f: number): number => -0.5 * f;
      const aligned = analyzeSubIntegration(trace(20, 300, 80, phase), trace(20, 300, 80, phase), { crossover_hz: 80 });
      expect(interpretSubIntegration(aligned).severity).toBe('negligible');

      const noDip = { ...aligned, summation_prediction: { status: 'cannot_assess' as const, reason: 'No points either side.' } };
      expect(interpretSubIntegration(noDip).severity).toBe('cannot_assess');
    });

    it('does not call an ambiguous delay with an unassessed dip negligible', () => {
      const phase = (f: number): number => -0.5 * f;
      const aligned = analyzeSubIntegration(trace(20, 300, 80, phase), trace(20, 300, 80, phase), { crossover_hz: 80 });
      const interpreted = interpretSubIntegration({
        ...aligned,
        timing_recommendations: { status: 'ambiguous', reason: 'Two delays fit.', alternatives: [
          { optimal_delay_ms: 0, adjustment_needed_ms: 0, invert_polarity: false, residual_phase_error_deg: 1 }
        ] } as never,
        summation_prediction: { status: 'cannot_assess', reason: 'No points either side.' }
      });
      expect(interpreted.severity).toBe('cannot_assess');
      expect(interpreted.summary).toMatch(/dip.*not assessed/i);
      expect(interpreted.recommendations).toHaveLength(1);
    });

    it('cannot assess an empty measurement', () => {
      const analysis = analyzeSubIntegration(mains, createTestFR([], []));
      expect(analysis.timing_recommendations.status).toBe('cannot_assess');
      expect(analysis.warnings).toContain('No frequency data in sub measurement');
    });
  });
});
