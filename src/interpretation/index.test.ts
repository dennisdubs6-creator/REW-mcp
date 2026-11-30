/**
 * Interpretation Layer Unit Tests
 *
 * Tests for all interpretation modules:
 * - Prioritization engine (fixability + severity weighting)
 * - Cause grading (SBIR at most possible, transition frequency)
 * - L/R symmetry ratings (<1/1-2/2-3/>3 dB thresholds)
 * - Phase inversion detection (150-210 deg range)
 * - Room modes correlation
 * - Peaks/nulls interpretation
 * - GLM comparison (module exports and integration)
 */

import { describe, it, expect } from 'vitest';
import {
  prioritizeIssues,
  WEIGHTS,
  type IssueInput
} from './prioritization.js';
import { interpretPeaksNulls } from './peaks-nulls-interpret.js';
import { assessCauses } from '../analysis/causes.js';
import {
  interpretLRSymmetry,
  type SymmetryRating,
  type ImagingImpact
} from './lr-symmetry.js';
import {
  detectPhaseInversion,
  type PhaseInversionDetection
} from './sub-integration-interpret.js';
import {
  interpretRoomModes
} from './room-modes-interpret.js';
import {
  compareGLMCalibration,
  analyzePostOnly,
  detectOvercorrection,
  generateGLMSummary
} from './glm-comparison.js';
import type {
  DetectedPeak,
  DetectedNull,
  FrequencyResponseData,
  RoomDimensions
} from '../types/index.js';
import type { CrossoverAnalysis, PolarityRecommendation } from '../analysis/sub-integration.js';

// ============================================================================
// 1. Prioritization Engine Tests
// ============================================================================

describe('Prioritization Engine', () => {
  it('should apply 60% fixability + 40% severity weighting', () => {
    const issues: IssueInput[] = [
      {
        issue: 'High severity, low fixability',
        severity: 'significant', // 100
        fixability: 'unfixable', // 10
        category: 'test'
      },
      {
        issue: 'Medium severity, high fixability',
        severity: 'moderate', // 60
        fixability: 'placement', // 100
        category: 'test'
      }
    ];

    const prioritized = prioritizeIssues(issues);

    // Calculate expected scores
    // Issue 1: 10 * 0.6 + 100 * 0.4 = 6 + 40 = 46
    // Issue 2: 100 * 0.6 + 60 * 0.4 = 60 + 24 = 84
    expect(prioritized[0].priority_score).toBe(84); // placement wins
    expect(prioritized[1].priority_score).toBe(46);
    expect(prioritized[0].issue).toBe('Medium severity, high fixability');
  });

  it('should use correct fixability weights', () => {
    expect(WEIGHTS.fixability.placement).toBe(100);
    expect(WEIGHTS.fixability.settings).toBe(75);
    expect(WEIGHTS.fixability.treatment).toBe(50);
    expect(WEIGHTS.fixability.unfixable).toBe(10);
  });

  it('should use correct severity weights', () => {
    expect(WEIGHTS.severity.significant).toBe(100);
    expect(WEIGHTS.severity.moderate).toBe(60);
    expect(WEIGHTS.severity.minor).toBe(30);
    expect(WEIGHTS.severity.negligible).toBe(10);
  });

  it('should sort by priority score descending', () => {
    const issues: IssueInput[] = [
      { issue: 'Low priority', severity: 'minor', fixability: 'treatment', category: 'test' },
      { issue: 'High priority', severity: 'significant', fixability: 'placement', category: 'test' },
      { issue: 'Medium priority', severity: 'moderate', fixability: 'settings', category: 'test' }
    ];

    const prioritized = prioritizeIssues(issues);

    // Verify descending order
    expect(prioritized[0].issue).toBe('High priority');
    expect(prioritized[1].issue).toBe('Medium priority');
    expect(prioritized[2].issue).toBe('Low priority');

    // Verify scores are descending
    expect(prioritized[0].priority_score).toBeGreaterThan(prioritized[1].priority_score);
    expect(prioritized[1].priority_score).toBeGreaterThan(prioritized[2].priority_score);
  });
});

// ============================================================================
// 2. Cause grading
// ============================================================================

describe('Cause grading', () => {
  const causesOf = (kind: 'peak' | 'null', frequency_hz: number) =>
    assessCauses({ kind, frequency_hz }).candidates.map(c => c.cause);

  it('offers SBIR for a low null only as a possible cause, with the quarter-wave distance as information', () => {
    const result = assessCauses({ kind: 'null', frequency_hz: 150 });
    const sbir = result.candidates.find(c => c.cause === 'sbir');

    expect(sbir?.grade).toBe('possible');
    expect(sbir!.quarter_wave_distance!.feet).toBeCloseTo(343 / 0.3048 / 600, 6);
    expect(result.candidates.find(c => c.cause === 'room_mode')?.grade).toBe('possible');
    expect(result.explanation).toContain('not determined');
  });

  it('does not offer SBIR when the quarter wavelength is longer than a plausible boundary distance', () => {
    // 343 / (4 × 30) = 2.86 m
    expect(causesOf('null', 30)).toEqual(['room_mode']);
  });

  it('offers no boundary or modal cause above the default 300 Hz transition frequency', () => {
    expect(causesOf('null', 400)).toEqual(['reflection', 'speaker_response']);
    expect(causesOf('peak', 2200)).toEqual(['speaker_response', 'reflection']);
    expect(assessCauses({ kind: 'peak', frequency_hz: 2200 }).transition_frequency_hz).toBe(300);
  });

  it('offers boundary reinforcement for a low peak as a possible cause', () => {
    expect(causesOf('peak', 100)).toEqual(['room_mode', 'boundary_gain']);
  });
});

// ============================================================================
// 3. L/R Symmetry Rating Tests
// ============================================================================

describe('L/R Symmetry', () => {
  const createFR = (avgDb: number, variance: number): FrequencyResponseData => {
    // Create simple frequency response with specified avg and variance
    const frequencies: number[] = [];
    const spl: number[] = [];

    // Generate data across all bands
    for (let f = 60; f <= 20000; f *= 1.1) {
      frequencies.push(f);
      // Add some variance around the average
      const deviation = (Math.random() - 0.5) * variance;
      spl.push(avgDb + deviation);
    }

    return {
      frequencies_hz: frequencies,
      spl_db: spl
    };
  };

  it('should rate <1 dB deviation as excellent', () => {
    const left = createFR(75, 0.5);
    const right = createFR(75.5, 0.5); // 0.5 dB difference

    const result = interpretLRSymmetry(left, right);

    expect(result.data.overall_rating).toBe('excellent');
  });

  it('should rate 1-2 dB deviation as good', () => {
    const left = createFR(75, 1);
    const right = createFR(76.5, 1); // 1.5 dB difference

    const result = interpretLRSymmetry(left, right);

    expect(result.data.overall_rating).toBe('good');
  });

  it('should rate 2-3 dB deviation as fair', () => {
    const left = createFR(75, 1);
    const right = createFR(77.5, 1); // 2.5 dB difference

    const result = interpretLRSymmetry(left, right);

    expect(result.data.overall_rating).toBe('fair');
  });

  it('should rate >3 dB deviation as poor', () => {
    const left = createFR(75, 1);
    const right = createFR(79, 1); // 4 dB difference

    const result = interpretLRSymmetry(left, right);

    expect(result.data.overall_rating).toBe('poor');
  });

  it('should identify worst asymmetric band', () => {
    // Create asymmetry in bass region only
    const frequencies = [70, 100, 150, 500, 1000, 3000, 8000];
    const leftSpl = [70, 72, 71, 75, 75, 75, 75]; // Bass ~71 dB
    const rightSpl = [75, 77, 76, 75, 75, 75, 75]; // Bass ~76 dB (5 dB higher)

    const left: FrequencyResponseData = {
      frequencies_hz: frequencies,
      spl_db: leftSpl
    };

    const right: FrequencyResponseData = {
      frequencies_hz: frequencies,
      spl_db: rightSpl
    };

    const result = interpretLRSymmetry(left, right);

    expect(result.data.worst_band).toBeDefined();
    expect(result.data.worst_band?.band_name).toBe('Bass');
    expect(result.data.worst_band?.level_deviation_db).toBeGreaterThan(3);
  });

  it('does not call a band-range difference a significant asymmetry with excellent symmetry', () => {
    const frequencies = Array.from({ length: 300 }, (_, i) => 20 * Math.pow(1000, i / 299));
    const right = { frequencies_hz: frequencies, spl_db: frequencies.map(() => 75) };
    // Same average level in every band; the left's midrange swings +-4 dB
    const left = {
      frequencies_hz: frequencies,
      spl_db: frequencies.map((f, i) => (f > 200 && f < 2000 ? 75 + (i % 2 ? 4 : -4) : 75))
    };

    const result = interpretLRSymmetry(left, right);

    expect(result.data.frequency_dependent).toMatchObject({ rating: 'excellent', imaging_impact: 'significant' });
    expect(result.severity).toBe('significant');
    expect(result.recommendations.map(r => [r.finding, r.severity])).toEqual([
      ['L/R band-range asymmetry in Midrange', 'significant']
    ]);
    expect(result.summary).toContain('excellent L/R level match');
    const rangeReason = 'Band-range differences alone give this imaging impact; they are largest in Midrange (8.0 dB)';
    expect(result.summary).toContain(rangeReason);

    // A broadband offset that rates poor does not hide it
    const louder = { ...left, spl_db: left.spl_db.map(db => db + 3) };
    expect(interpretLRSymmetry(louder, right).summary).toContain(rangeReason);
  });

  it('should assess imaging impact based on deviation thresholds', () => {
    // <1 dB level AND <2 dB variance = none
    const excellent = createFR(75, 0.5);
    const excellentPair = createFR(75.5, 0.5);
    const excellentResult = interpretLRSymmetry(excellent, excellentPair);
    expect(excellentResult.data.overall_imaging_impact).toBe('none');

    // >3 dB level = significant
    const poor = createFR(75, 1);
    const poorPair = createFR(79, 1);
    const poorResult = interpretLRSymmetry(poor, poorPair);
    expect(poorResult.data.overall_imaging_impact).toBe('significant');
  });
});

// ============================================================================
// 4. Phase Inversion Detection Tests
// ============================================================================

describe('Phase Inversion Detection', () => {
  const createCrossover = (phaseDiff: number): CrossoverAnalysis => ({
    detected_crossover_hz: 80,
    mains_rolloff_hz: 80,
    sub_rolloff_hz: 80,
    overlap_range_hz: [60, 100],
    phase_at_crossover_mains_deg: 0,
    phase_at_crossover_sub_deg: phaseDiff,
    phase_difference_deg: phaseDiff,
    phase_alignment_quality: Math.abs(phaseDiff) > 45 ? 'poor' : 'good'
  });

  const createPolarity = (inverted: boolean): PolarityRecommendation => ({
    current_polarity: inverted ? 'inverted' : 'normal',
    recommended_polarity: inverted ? 'normal' : 'inverted',
    invert_recommended: inverted,
    expected_improvement_db: inverted ? 6 : 0,
    confidence: 'high'
  });

  it('should detect inversion at 180 degrees', () => {
    const crossover = createCrossover(180);
    const polarity = createPolarity(true);

    const result = detectPhaseInversion(crossover, polarity);

    expect(result.is_inverted).toBe(true);
    expect(result.confidence).toBe('high');
    expect(result.explanation).toContain('polarity inversion');
  });

  it('should detect inversion in 150-210 degree range', () => {
    // Test lower bound
    const lower = detectPhaseInversion(createCrossover(150), createPolarity(true));
    expect(lower.is_inverted).toBe(true);

    // Test upper bound
    const upper = detectPhaseInversion(createCrossover(210), createPolarity(true));
    expect(upper.is_inverted).toBe(true);

    // Test middle
    const middle = detectPhaseInversion(createCrossover(175), createPolarity(true));
    expect(middle.is_inverted).toBe(true);
    expect(middle.confidence).toBe('high');
  });

  it('should not flag 90 degrees as inversion', () => {
    const crossover = createCrossover(90);
    const polarity = createPolarity(false);

    const result = detectPhaseInversion(crossover, polarity);

    expect(result.is_inverted).toBe(false);
    expect(result.explanation).toContain('within normal range');
  });

  it('should detect timing misalignment for phase >90 but <150', () => {
    const crossover = createCrossover(120);
    const polarity = createPolarity(false);

    const result = detectPhaseInversion(crossover, polarity);

    expect(result.is_inverted).toBe(false);
    expect(result.explanation).toContain('timing misalignment');
  });

  it('should have high confidence near 180 degrees', () => {
    const near180 = detectPhaseInversion(createCrossover(175), createPolarity(true));
    expect(near180.confidence).toBe('high');

    const exact180 = detectPhaseInversion(createCrossover(180), createPolarity(true));
    expect(exact180.confidence).toBe('high');
  });

  it('should have medium confidence at range edges', () => {
    const edge1 = detectPhaseInversion(createCrossover(150), createPolarity(true));
    expect(edge1.confidence).toBe('medium');

    const edge2 = detectPhaseInversion(createCrossover(210), createPolarity(true));
    expect(edge2.confidence).toBe('medium');
  });
});

// ============================================================================
// 5. Room Modes Interpretation Tests
// ============================================================================

describe('Room Modes', () => {
  const createPeak = (freq: number, magnitude: number): DetectedPeak => ({
    frequency_hz: freq,
    magnitude_db: magnitude,
    q_factor: 8,
    severity: magnitude > 6 ? 'significant' : 'moderate',
    bandwidth_hz: freq / 8,
    glm_addressable: true
  });

  it('should report only mode matches that are unlikely to be chance', () => {
    // 20 x 15 x 10 ft, in metres (interpretRoomModes takes metres)
    const dimensions: RoomDimensions = {
      length: 20 * 0.3048,
      width: 15 * 0.3048,
      height: 10 * 0.3048
    };

    // Theoretical axial modes (speed of sound = 1125 ft/s):
    // Length: 1125/(2*20) = 28.125 Hz, 56.25 Hz
    // Width: 1125/(2*15) = 37.5 Hz, 75 Hz
    // Height: 1125/(2*10) = 56.25 Hz, 112.5 Hz

    const peaks: DetectedPeak[] = [
      createPeak(28, 8),  // Isolated length mode: match
      createPeak(37.5, 7), // Isolated width mode: match
      createPeak(56, 9),   // Length/height modes amid tangential ones: not informative
      createPeak(75, 6),   // Dense region: not informative
      createPeak(200, 5)   // Dense region: never a meaningful match
    ];

    const result = interpretRoomModes(peaks, dimensions);

    expect(result.data.dimensions_provided).toBe(true);
    expect(result.data.theoretical_modes.length).toBeGreaterThan(0);
    const statuses = result.data.correlated_peaks!.map(p => p.mode_correlation_assessment?.status);
    expect(statuses.slice(0, 2)).toEqual(['matched', 'matched']);
    expect(statuses[2]).toBe('not_informative');
    expect(statuses[3]).toBe('not_informative');
    expect(statuses[4]).not.toBe('matched');
    expect(result.summary).toContain('not informative');
    // Confidence is that of the strongest match, not fixed by dimensions being present
    const rank = { uncertain: 0, low: 1, medium: 2, high: 3 } as const;
    const strongest = result.data.correlated_peaks!
      .map(p => p.mode_correlation?.confidence)
      .filter((c): c is NonNullable<typeof c> => c !== undefined)
      .sort((a, b) => rank[b] - rank[a])[0];
    expect(result.confidence).toBe(strongest);
  });

  it('should note missing dimensions with medium confidence', () => {
    const peaks: DetectedPeak[] = [
      createPeak(50, 8),
      createPeak(100, 7)
    ];

    const result = interpretRoomModes(peaks);

    expect(result.data.dimensions_provided).toBe(false);
    expect(result.confidence).toBe('medium');
    expect(result.summary).toContain('Provide room dimensions');
  });

  it('should calculate Schroeder frequency when dimensions provided', () => {
    const dimensions: RoomDimensions = {
      length: 20,
      width: 15,
      height: 10
    };

    const peaks: DetectedPeak[] = [createPeak(100, 6)];
    const result = interpretRoomModes(peaks, dimensions, 0.3);

    expect(result.data.schroeder_frequency_hz).toBeDefined();
    expect(result.data.schroeder_frequency_hz).toBeGreaterThan(0);
  });
});

// ============================================================================
// 6. Peaks/Nulls Interpretation Tests
// ============================================================================

describe('Peaks and Nulls Interpretation', () => {
  const createPeak = (freq: number, magnitude: number, glmAddressable = true): DetectedPeak => ({
    frequency_hz: freq,
    level_db: 80 + magnitude,
    deviation_db: magnitude,
    q_factor: 8,
    severity: magnitude > 6 ? 'significant' : 'moderate',
    bandwidth_hz: freq / 8,
    glm_addressable: glmAddressable
  });

  const createNull = (freq: number, depth: number, q = 8): DetectedNull => ({
    frequency_hz: freq,
    depth_db: depth,
    q_factor: q,
    severity: depth > 10 ? 'significant' : 'moderate',
    bandwidth_hz: freq / q,
    glm_addressable: false
  });

  it('should grade each null\'s causes and count the possible SBIR ones', () => {
    const peaks: DetectedPeak[] = [];
    const nulls: DetectedNull[] = [
      createNull(100, 12, 10),  // quarter wave 0.86 m: SBIR possible
      createNull(150, 10, 8),   // quarter wave 0.57 m: SBIR possible
      createNull(30, 15, 3),    // quarter wave 2.86 m: no SBIR candidate
      createNull(400, 8, 10)    // above the 300 Hz transition: no boundary cause
    ];

    const result = interpretPeaksNulls(peaks, nulls);

    expect(result.data.nulls.length).toBe(4);
    expect(result.data.transition_frequency_hz).toBe(300);
    const withSbir = result.data.nulls.filter(n => n.causes?.candidates.some(c => c.cause === 'sbir'));
    expect(withSbir.map(n => n.frequency_hz)).toEqual([100, 150]);
    expect(withSbir.every(n => n.causes!.candidates.find(c => c.cause === 'sbir')!.grade === 'possible')).toBe(true);
    expect(result.summary).toContain('Speaker-boundary interference is a possible cause of 2 null(s)');
  });

  it('should note EQ addressability for peaks without naming GLM', () => {
    const peaks: DetectedPeak[] = [
      createPeak(100, 8, true),
      createPeak(200, 7, true),
      createPeak(300, 6, false)
    ];
    const nulls: DetectedNull[] = [];

    const result = interpretPeaksNulls(peaks, nulls);

    const glmAddressable = result.data.peaks.filter(p => p.glm_addressable).length;
    expect(glmAddressable).toBe(2);
    expect(result.summary).toContain('addressable with EQ cuts');
    expect(result.summary).not.toMatch(/GLM/);
  });

  it('should warn that nulls cannot be boosted', () => {
    const peaks: DetectedPeak[] = [];
    const nulls: DetectedNull[] = [
      createNull(100, 12, 8)
    ];

    const result = interpretPeaksNulls(peaks, nulls);

    expect(result.summary).toContain('CANNOT be fixed by EQ boost');
    expect(result.summary).not.toMatch(/GLM/);
  });

  it('should recommend a position change for a null with SBIR among its candidates, without asserting it', () => {
    const peaks: DetectedPeak[] = [];
    const nulls: DetectedNull[] = [
      createNull(100, 12, 10)
    ];

    const result = interpretPeaksNulls(peaks, nulls);

    const sbirRecs = result.recommendations.filter(r => r.category === 'sbir');
    expect(sbirRecs.length).toBeGreaterThan(0);
    expect(sbirRecs[0].fixability).toBe('placement');
    expect(sbirRecs[0].action).toContain("Try changing the speaker's distance from nearby walls");
    expect(sbirRecs[0].action).toContain('possible causes');
    expect(sbirRecs[0].causes?.candidates.map(c => c.cause)).toEqual(['room_mode', 'sbir']);
  });

  it('should name EQ, not GLM, in peak advice unless GLM is in use', () => {
    const peaks: DetectedPeak[] = [createPeak(100, 12, true)];

    const neutral = interpretPeaksNulls(peaks, []);
    expect(neutral.recommendations[0].action).toContain('parametric EQ cut');
    expect(neutral.recommendations[0].action).not.toMatch(/GLM/);

    const glm = interpretPeaksNulls(peaks, [], { glmInUse: true });
    expect(glm.recommendations[0].action).toMatch(/GLM/);
  });
});

// ============================================================================
// 7. GLM Comparison Module Export Tests
// ============================================================================

describe('GLM Comparison Module', () => {
  it('exports compareGLMCalibration function', () => {
    expect(typeof compareGLMCalibration).toBe('function');
  });

  it('exports analyzePostOnly function', () => {
    expect(typeof analyzePostOnly).toBe('function');
  });

  it('exports detectOvercorrection function', () => {
    expect(typeof detectOvercorrection).toBe('function');
  });

  it('exports generateGLMSummary function', () => {
    expect(typeof generateGLMSummary).toBe('function');
  });

  it('compareGLMCalibration returns full comparison mode', () => {
    const mockMeasurement = {
      id: 'test',
      metadata: { speaker_id: 'L' as const, condition: 'test' },
      timestamp: new Date().toISOString(),
      frequency_response: {
        frequencies_hz: [100],
        spl_db: [80],
        phase_degrees: [0]
      },
      quick_stats: {
        bass_avg_db: 80,
        midrange_avg_db: 80,
        treble_avg_db: 80,
        range_20_200hz_db: 4,
        range_200_2000hz_db: 3,
        range_2000_20000hz_db: 2
      },
      data_quality: { confidence: 'high' as const, warnings: [] },
      parsed_file_metadata: { measurement_name: 'Test' }
    };

    const result = compareGLMCalibration(mockMeasurement, mockMeasurement);
    expect(result.mode).toBe('full_comparison');
    expect(result.confidence).toBe('high');
  });

  it('analyzePostOnly returns heuristic mode', () => {
    const mockMeasurement = {
      id: 'test',
      metadata: { speaker_id: 'L' as const, condition: 'test' },
      timestamp: new Date().toISOString(),
      frequency_response: {
        frequencies_hz: [100],
        spl_db: [80],
        phase_degrees: [0]
      },
      quick_stats: {
        bass_avg_db: 80,
        midrange_avg_db: 80,
        treble_avg_db: 80,
        range_20_200hz_db: 4,
        range_200_2000hz_db: 3,
        range_2000_20000hz_db: 2
      },
      data_quality: { confidence: 'high' as const, warnings: [] },
      parsed_file_metadata: { measurement_name: 'Test' }
    };

    const result = analyzePostOnly(mockMeasurement);
    expect(result.mode).toBe('post_only_heuristic');
    expect(result.confidence).toBe('medium');
    expect(result.glm_successes).toHaveLength(0); // Cannot determine without baseline
  });
});
