/**
 * Unit tests for recommendation generation
 *
 * Tests physics-based recommendations for all element types:
 * - generatePlacementRecommendation (SBIR, room modes, peaks, nulls)
 * - generateSubRecommendation (phase, boundary, crossover context)
 * - generateListeningPositionRecommendation (38% rule, dimensions)
 * - determineElement (category-based routing)
 */

import { describe, it, expect } from 'vitest';
import {
  generatePlacementRecommendation,
  generateSubRecommendation,
  generateListeningPositionRecommendation,
  determineElement
} from './recommendations.js';
import { generateRecommendation } from '../interpretation/prioritization.js';
import type { IssueInput, PrioritizedIssue } from '../interpretation/types.js';
import type { QFactor, RoomDimensions, Severity } from '../types/index.js';

// ============================================================================
// Test Helpers
// ============================================================================

interface MockData {
  /** A detected peak or null at this frequency. */
  feature?: { kind: 'peak' | 'null'; frequency_hz: number; magnitude_db?: number; q_factor?: QFactor };
  /** A finding frequency without a peak/null (e.g. a crossover). */
  frequency_hz?: number;
}

/** A prioritized issue whose label is deliberately unparseable: generators must use the data. */
function createMockIssue(
  category: string,
  data: MockData = {},
  severity: Severity = 'moderate'
): PrioritizedIssue {
  const input: IssueInput = {
    issue: 'label that carries no numbers',
    severity,
    fixability: 'placement',
    category,
    ...(data.feature && {
      feature: {
        kind: data.feature.kind,
        frequency_hz: data.feature.frequency_hz,
        magnitude_db: data.feature.magnitude_db ?? 8,
        q_factor: data.feature.q_factor ?? 8,
        severity
      }
    }),
    ...(data.frequency_hz !== undefined && { frequency_hz: data.frequency_hz })
  };
  return { ...input, priority_score: 80, recommendation: generateRecommendation(input) };
}

const nullAt = (frequency_hz: number, q_factor: QFactor = 8): MockData => ({ feature: { kind: 'null', frequency_hz, q_factor } });
const peakAt = (frequency_hz: number): MockData => ({ feature: { kind: 'peak', frequency_hz } });
const at = (frequency_hz: number): MockData => ({ frequency_hz });

// ============================================================================
// generatePlacementRecommendation Tests
// ============================================================================

describe('generatePlacementRecommendation', () => {
  it('should keep a narrow null at low confidence: SBIR is only possible without boundary distances', () => {
    const issue = createMockIssue('sbir', nullAt(125, 12), 'significant');
    const result = generatePlacementRecommendation(issue);

    expect(result.confidence).toBe('low');
    expect(result.element).toBe('monitors');
    expect(result.causes?.candidates.find(c => c.cause === 'sbir')?.grade).toBe('possible');
  });

  it('should give the quarter-wavelength distance as information, not an instruction', () => {
    const issue = createMockIssue('sbir', nullAt(125, 8), 'significant');
    const result = generatePlacementRecommendation(issue);

    // 1125 / (4 * 125) = 2.25 ft
    const sbir = result.causes?.candidates.find(c => c.cause === 'sbir');
    expect(sbir?.quarter_wave_distance?.feet).toBeCloseTo(2.25, 2);
    expect(result.reason).toContain('2.3 ft');
    expect(result.reason).toContain('would produce a null here');
    expect(result.action).toContain('125 Hz');
    expect(result.action).not.toContain('2.3');
  });

  it('should list the alternatives in the reason field', () => {
    const issue = createMockIssue('sbir', nullAt(100, 10), 'significant');
    const result = generatePlacementRecommendation(issue);

    expect(result.reason).toContain('not determined');
    expect(result.reason).toContain('room mode');
    expect(result.reason).toContain('speaker-boundary interference');
  });

  it('should say a null cannot be boosted, only avoided through repositioning', () => {
    const issue = createMockIssue('sbir', nullAt(125, 10), 'significant');
    const result = generatePlacementRecommendation(issue);

    expect(result.expected_improvement.toLowerCase()).toContain('null');
    expect(result.expected_improvement.toLowerCase()).toContain('cannot be boosted');
    expect(result.expected_improvement.toLowerCase()).toContain('repositioning');
  });

  it('should recommend subwoofer for room mode <80Hz', () => {
    const issue = createMockIssue('room_modes', at(63), 'moderate');
    const result = generatePlacementRecommendation(issue);

    expect(result.element).toBe('subwoofer');
    expect(result.action).toContain('subwoofer');
    expect(result.reason).toContain('63 Hz');
  });

  it('should recommend listening position for room mode >80Hz', () => {
    const issue = createMockIssue('room_modes', at(125), 'moderate');
    const result = generatePlacementRecommendation(issue);

    expect(result.element).toBe('listening_position');
    expect(result.action).toContain('listening position');
    expect(result.reason).toContain('standing wave');
  });

  it('should recommend a position change for null (not EQ)', () => {
    const issue = createMockIssue('null', nullAt(100), 'significant');
    const result = generatePlacementRecommendation(issue);

    expect(result.action.toLowerCase()).toMatch(/moving the listening position|distance from nearby walls/);
    expect(result.action).toContain('Do not boost it with EQ');
    expect(result.expected_improvement.toLowerCase()).toContain('cannot be boosted');
  });

  it('should offer boundary reinforcement for a low peak only as a possible cause', () => {
    const issue = createMockIssue('peak', peakAt(80), 'moderate');
    const result = generatePlacementRecommendation(issue);

    expect(result.causes?.candidates.find(c => c.cause === 'boundary_gain')?.grade).toBe('possible');
    expect(result.action).toContain('EQ cut');
    expect(result.reason).toContain('Possible causes');
  });

  it('should not attribute a high-frequency peak to boundaries', () => {
    const issue = createMockIssue('peak', peakAt(2200), 'moderate');
    const result = generatePlacementRecommendation(issue);

    expect(result.causes?.region).toBe('above_transition');
    expect(result.reason).not.toMatch(/boundary/i);
    expect(result.action).not.toMatch(/boundary|wall/i);
  });

  it('should take the frequency and finding from the structured issue', () => {
    const issue = createMockIssue('sbir', nullAt(250.4), 'moderate');
    const result = generatePlacementRecommendation(issue);

    expect(result.issue_frequency_hz).toBe(250.4);
    expect(result.finding).toEqual(issue.feature);
    expect(result.action).toContain('250 Hz');
  });

  it('should report no frequency for an issue without one, not a default', () => {
    const issue = createMockIssue('generic', {}, 'moderate');
    const result = generatePlacementRecommendation(issue);

    expect(result).not.toHaveProperty('issue_frequency_hz');
    expect(result).not.toHaveProperty('finding');
    expect(result.action).toBeTruthy();
  });

  it('should not invent a frequency for a room mode without one', () => {
    const issue = createMockIssue('room_modes', {}, 'moderate');
    const result = generatePlacementRecommendation(issue);

    expect(result.element).toBe('listening_position');
    expect(result.reason).not.toMatch(/\d+ Hz/);
  });

  it('should treat an SBIR null with undetermined Q at low confidence', () => {
    const issue = createMockIssue('sbir', nullAt(125, 'undetermined'), 'significant');
    const result = generatePlacementRecommendation(issue);

    expect(result.confidence).toBe('low');
    expect(result.action).toContain('125 Hz');
  });
});

// ============================================================================
// generateSubRecommendation Tests
// ============================================================================

describe('generateSubRecommendation', () => {
  it('should include phase suggestion when phase inversion detected', () => {
    const issue = createMockIssue('sub_integration', at(80), 'significant');
    const phaseInfo = {
      is_inverted: true,
      phase_difference_deg: 175,
      expected_improvement_db: 6
    };

    const result = generateSubRecommendation(issue, phaseInfo);

    expect(result.phase_suggestion).toBeTruthy();
    expect(result.phase_suggestion).toContain('phase flip');
    expect(result.phase_suggestion).toContain('175');
    expect(result.phase_suggestion).toContain('6');
  });

  it('should include boundary loading context', () => {
    const issue = createMockIssue('sub_integration', {}, 'moderate');
    const result = generateSubRecommendation(issue);

    expect(result.boundary_loading).toBeTruthy();
    expect(result.boundary_loading).toContain('+3 dB per boundary');
    expect(result.boundary_loading).toContain('corner');
    expect(result.boundary_loading).toContain('+9 dB');
  });

  it('should include crossover context for issue near 80Hz', () => {
    const issue = createMockIssue('sub_integration', at(80), 'moderate');
    const result = generateSubRecommendation(issue);

    expect(result.crossover_context).toBeTruthy();
    expect(result.crossover_context).toContain('80 Hz');
    expect(result.crossover_context).toContain('crossover');
  });

  it('should include crossover context for issue at 70Hz', () => {
    const issue = createMockIssue('sub_integration', at(70), 'moderate');
    const result = generateSubRecommendation(issue);

    expect(result.crossover_context).toBeTruthy();
    expect(result.crossover_context).toContain('70 Hz');
  });

  it('should omit crossover context for issue at 50Hz', () => {
    const issue = createMockIssue('sub_integration', at(50), 'moderate');
    const result = generateSubRecommendation(issue);

    expect(result.crossover_context).toBeUndefined();
  });

  it('should omit crossover context for issue at 110Hz', () => {
    const issue = createMockIssue('sub_integration', at(110), 'moderate');
    const result = generateSubRecommendation(issue);

    expect(result.crossover_context).toBeUndefined();
  });

  it('should be more detailed than generic placement recommendation', () => {
    const issue = createMockIssue('sub_integration', at(80), 'moderate');
    const phaseInfo = {
      is_inverted: true,
      phase_difference_deg: 180,
      expected_improvement_db: 5
    };

    const subRec = generateSubRecommendation(issue, phaseInfo);
    const genericRec = generatePlacementRecommendation(issue);

    // Sub recommendation should have additional fields
    expect(subRec.phase_suggestion).toBeTruthy();
    expect(subRec.boundary_loading).toBeTruthy();

    // Generic recommendation should not have these
    expect((genericRec as any).phase_suggestion).toBeUndefined();
    expect((genericRec as any).boundary_loading).toBeUndefined();
  });

  it('should always set element to subwoofer', () => {
    const issue = createMockIssue('sub_integration', {}, 'moderate');
    const result = generateSubRecommendation(issue);

    expect(result.element).toBe('subwoofer');
  });
});

// ============================================================================
// generateListeningPositionRecommendation Tests
// ============================================================================

describe('generateListeningPositionRecommendation', () => {
  const roomDimensions: RoomDimensions = {
    length: 20,
    width: 15,
    height: 9
  };

  it('should use 38% rule when dimensions provided', () => {
    const issue = createMockIssue('room_modes', at(50), 'moderate');
    const result = generateListeningPositionRecommendation(issue, roomDimensions);

    // 20 * 0.38 = 7.6 ft
    expect(result.action).toContain('38%');
    expect(result.action).toContain('7.6 ft');
  });

  it('should explain 38% rule in reason when dimensions provided', () => {
    const issue = createMockIssue('room_modes', at(50), 'moderate');
    const result = generateListeningPositionRecommendation(issue, roomDimensions);

    expect(result.reason).toContain('38% rule');
    expect(result.reason).toContain('1/4, 1/2, and 3/4');
    expect(result.confidence).toBe('medium');
  });

  it('should provide generic guidance without dimensions', () => {
    const issue = createMockIssue('room_modes', {}, 'moderate');
    const result = generateListeningPositionRecommendation(issue);

    expect(result.action).toContain('position');
    expect(result.confidence).toBe('low');
  });

  it('should suggest avoiding null zone for null issue without dimensions', () => {
    const issue = createMockIssue('null', nullAt(50), 'significant');
    const result = generateListeningPositionRecommendation(issue);

    expect(result.action).toContain('forward or backward');
    expect(result.action).toContain('null zone');
    expect(result.reason).toContain('repositioning');
  });

  it('should always set element to listening_position', () => {
    const issue = createMockIssue('room_modes', {}, 'moderate');
    const result = generateListeningPositionRecommendation(issue, roomDimensions);

    expect(result.element).toBe('listening_position');
  });
});

// ============================================================================
// determineElement Tests
// ============================================================================

describe('determineElement', () => {
  it('should return monitors for SBIR category', () => {
    const issue = createMockIssue('sbir', nullAt(125), 'significant');
    const element = determineElement(issue);

    expect(element).toBe('monitors');
  });

  it('should return subwoofer for sub_integration category', () => {
    const issue = createMockIssue('sub_integration', {}, 'moderate');
    const element = determineElement(issue);

    expect(element).toBe('subwoofer');
  });

  it('should return monitors for lr_symmetry category', () => {
    const issue = createMockIssue('lr_symmetry', {}, 'moderate');
    const element = determineElement(issue);

    expect(element).toBe('monitors');
  });

  it('should return subwoofer for room_modes <80Hz', () => {
    const issue = createMockIssue('room_modes', at(50), 'moderate');
    const element = determineElement(issue);

    expect(element).toBe('subwoofer');
  });

  it('should return listening_position for room_modes 80-200Hz', () => {
    const issue = createMockIssue('room_modes', at(125), 'moderate');
    const element = determineElement(issue);

    expect(element).toBe('listening_position');
  });

  it('should return listening_position for room_modes >200Hz', () => {
    const issue = createMockIssue('room_modes', at(250), 'moderate');
    const element = determineElement(issue);

    expect(element).toBe('listening_position');
  });

  it('should return listening_position for unknown category', () => {
    const issue = createMockIssue('unknown', {}, 'moderate');
    const element = determineElement(issue);

    expect(element).toBe('listening_position');
  });
});
