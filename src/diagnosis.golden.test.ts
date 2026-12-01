/**
 * Golden tests for diagnosis and validation, on synthetic responses whose
 * physics is known: what a boundary reflection, a set of room modes and a
 * resonance actually look like at 20-300 Hz.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { detectPeaks, detectNulls } from './analysis/peaks-nulls.js';
import { validateAdjustment } from './optimization/validation.js';
import { executeAnalyzeRoom } from './tools/analyze-room.js';
import { executeOptimizeRoom, type GetRecommendationResult } from './tools/optimize-room.js';
import { measurementStore } from './store/measurement.js';
import type { FrequencyResponseData, StoredMeasurement } from './types/index.js';

// ============================================================================
// Synthetic responses
// ============================================================================

/** Log-spaced frequencies, as REW returns them (96 points per octave by default). */
function frequencies(ppo = 96, from = 20, to = 400): number[] {
  const out: number[] = [];
  for (let i = 0; from * 2 ** (i / ppo) <= to; i++) out.push(from * 2 ** (i / ppo));
  return out;
}

/**
 * Direct sound plus one reflection off a boundary `distanceM` behind the
 * speaker: the reflection travels 2 x distance further and arrives `strength`
 * times as loud. First null at 343 / (4 x distance).
 */
function reflection(distanceM: number, strength: number, f: number[]): number[] {
  return f.map(hz => {
    const phase = 2 * Math.PI * hz * (2 * distanceM) / 343;
    return 80 + 10 * Math.log10(1 + strength * strength + 2 * strength * Math.cos(phase));
  });
}

/** Sound pressure of a set of room modes at one point: peaks at the modes, dips between them. */
function roomModes(modes: Array<{ hz: number; q: number }>, f: number[]): number[] {
  return f.map(hz => {
    let re = 0;
    let im = 0;
    for (const mode of modes) {
      const dr = 1 - (hz / mode.hz) ** 2;
      const di = hz / (mode.hz * mode.q);
      re += dr / (dr * dr + di * di);
      im -= di / (dr * dr + di * di);
    }
    return 80 + 20 * Math.log10(Math.hypot(re, im));
  });
}

/** A flat response with resonant bumps (positive gain) or notches (negative gain). */
function bumps(features: Array<{ hz: number; gainDb: number; q: number }>, f: number[]): number[] {
  return f.map(hz => 80 + features.reduce(
    (sum, b) => sum + b.gainDb / (1 + (b.q * (hz / b.hz - b.hz / hz)) ** 2), 0));
}

function response(spl_db: number[], f: number[]): FrequencyResponseData {
  return { frequencies_hz: f, spl_db, phase_degrees: f.map(() => 0) };
}

function store(id: string, spl_db: number[], f: number[]): StoredMeasurement {
  const measurement: StoredMeasurement = {
    id,
    metadata: { speaker_id: 'L', condition: 'golden' },
    timestamp: new Date().toISOString(),
    frequency_response: response(spl_db, f),
    quick_stats: {
      bass_avg_db: 80,
      midrange_avg_db: 80,
      treble_avg_db: 80,
      variance_20_200hz_db: 0,
      variance_200_2000hz_db: 0,
      variance_2000_20000hz_db: 0
    },
    data_quality: { confidence: 'high', warnings: [] },
    parsed_file_metadata: {}
  };
  measurementStore.store(measurement);
  return measurement;
}

const F = frequencies();

// A wall 0.686 m behind the speaker, reflecting 70% of the pressure: null at 125 Hz
const TYPICAL_REFLECTION = reflection(0.686, 0.7, F);

// Modes at 43/100/150/215 Hz: the dip between 100 and 150 Hz is not a reflection
const MODAL_ROOM = roomModes([{ hz: 43, q: 12 }, { hz: 100, q: 15 }, { hz: 150, q: 15 }, { hz: 215, q: 15 }], F);

// ============================================================================
// Detection
// ============================================================================

describe('golden: detection', () => {
  it('finds the null of a typical boundary reflection, with the width physics predicts', () => {
    for (const ppo of [96, 48]) {
      const f = frequencies(ppo);
      const nulls = detectNulls(response(reflection(0.686, 0.7, f), f), { threshold_db: -3, max_frequency_hz: 300 });

      expect(nulls).toHaveLength(1);
      expect(nulls[0].frequency_hz).toBeCloseTo(125, -1);
      // 10.5 dB below the direct sound; about 8.5 dB below the surrounding octaves
      expect(nulls[0].depth_db).toBeGreaterThan(7);
      expect(nulls[0].depth_db).toBeLessThan(10.5);
      // +3 dB above the floor of |1 + 0.7 e^jx| is 0.72 rad wide: Q = pi / 0.72 = 4.4
      expect(nulls[0].q_factor).toBeGreaterThan(3.5);
      expect(nulls[0].q_factor).toBeLessThan(5.5);
    }
  });

  it('finds the comb of a reflection: a broad first null and a narrow third-order one', () => {
    // 1.0 m: nulls at 343 / 4 = 85.75 Hz and three times that, 257.25 Hz
    const nulls = detectNulls(response(reflection(1.0, 0.7, F), F), { threshold_db: -3, max_frequency_hz: 300 });

    expect(nulls).toHaveLength(2);
    expect(Math.abs(nulls[0].frequency_hz - 85.75)).toBeLessThan(1);
    expect(Math.abs(nulls[1].frequency_hz - 257.25)).toBeLessThan(2);
    expect(nulls[1].q_factor).toBeGreaterThan(2 * nulls[0].q_factor);
  });

  it('measures the Q of a resonant peak', () => {
    const peaks = detectPeaks(response(bumps([{ hz: 63, gainDb: 12, q: 12 }], F), F), { threshold_db: 3 });

    expect(peaks).toHaveLength(1);
    expect(peaks[0].frequency_hz).toBeCloseTo(63, 0);
    expect(peaks[0].q_factor).toBeGreaterThan(10);
    expect(peaks[0].q_factor).toBeLessThan(14);
  });

  it('reports each mode and each dip of a modal response once', () => {
    const band = { max_frequency_hz: 300 };
    const peaks = detectPeaks(response(MODAL_ROOM, F), { threshold_db: 3, ...band });
    const nulls = detectNulls(response(MODAL_ROOM, F), { threshold_db: -3, ...band });

    expect(peaks.map(p => Math.round(p.frequency_hz / 5) * 5)).toEqual([40, 100, 150, 215]);
    expect(nulls.map(n => Math.round(n.frequency_hz / 5) * 5)).toEqual([50, 115, 175]);
  });

  it('is not misled by the ripple of an unsmoothed measurement', () => {
    // 1.5 dB of fast ripple on top of the reflection, as comb filtering from later reflections leaves
    const rippled = TYPICAL_REFLECTION.map((db, i) => db + 1.5 * Math.sin(i * 1.9));
    const nulls = detectNulls(response(rippled, F), { threshold_db: -3, max_frequency_hz: 300 });
    const peaks = detectPeaks(response(rippled, F), { threshold_db: 3, max_frequency_hz: 300 });

    expect(nulls).toHaveLength(1);
    expect(nulls[0].frequency_hz).toBeCloseTo(125, -1);
    expect(peaks).toHaveLength(0);
  });

  it('finds a spike one point wide, which smoothing spreads into a flat top', () => {
    const spike = F.map(hz => Math.abs(hz - 125) < 0.5 ? 100 : 80);
    expect(spike.filter(db => db === 100)).toHaveLength(1);

    const peaks = detectPeaks(response(spike, F), { threshold_db: 3 });

    expect(peaks).toHaveLength(1);
    expect(peaks[0].frequency_hz).toBeCloseTo(125, 0);
  });

  it('finds nothing in a flat response', () => {
    const flat = response(F.map(() => 80), F);

    expect(detectPeaks(flat, { threshold_db: 3 })).toHaveLength(0);
    expect(detectNulls(flat, { threshold_db: -3 })).toHaveLength(0);
  });
});

// ============================================================================
// Diagnosis through the tools
// ============================================================================

describe('golden: diagnosis', () => {
  beforeEach(() => {
    measurementStore.clear();
  });

  const recommend = async (extra: Record<string, unknown> = {}): Promise<GetRecommendationResult> => {
    const result = await executeOptimizeRoom({
      action: 'get_recommendation',
      measurement_id: 'm',
      ...extra
    } as Parameters<typeof executeOptimizeRoom>[0]);
    expect(result.status).toBe('success');
    return result.data as GetRecommendationResult;
  };

  it('reports a typical reflection null as an SBIR candidate and asks for the distance that settles it', async () => {
    store('m', TYPICAL_REFLECTION, F);

    const { recommendation } = await recommend({ room_dimensions: { length: 5, width: 4, height: 2.5, unit: 'm' } });

    expect(recommendation.issue_category).toBe('sbir_candidate');
    expect(recommendation.issue_frequency_hz).toBe(125);
    expect(recommendation.confidence).toBe('low');
    expect(recommendation.action).toContain('Before moving anything, measure');
    // 343 / (4 x 125) = 0.69 m
    expect(recommendation.action).toContain('If one is about 0.69 m');
    expect(recommendation.reason).toContain('fits a room mode dip equally well');
  });

  it('does not send a candidate on to validation: the next step is the distance check', async () => {
    store('m', TYPICAL_REFLECTION, F);

    const candidate = await recommend();
    expect(candidate.next_steps).toContain('Nothing to move yet');
    expect(candidate.next_steps).toContain('call get_recommendation again with the measured speaker_boundary_distances');

    const confirmed = await recommend({ speaker_boundary_distances: { wall_behind_speaker: 0.7, unit: 'm' } });
    expect(confirmed.next_steps).toContain('validate_adjustment');
  });

  it('confirms SBIR, and names the boundary, when a measured distance matches', async () => {
    store('m', TYPICAL_REFLECTION, F);

    const { recommendation } = await recommend({
      speaker_boundary_distances: { wall_behind_speaker: 2.3, side_wall: 4.6, unit: 'ft' }
    });

    expect(recommendation.issue_category).toBe('sbir');
    expect(recommendation.confidence).toBe('high');
    expect(recommendation.element).toBe('monitors');
    expect(recommendation.action).toContain('Change the distance between the speaker and the wall behind the speaker');
    expect(recommendation.reason).toContain('the measured distance is 2.3 ft');
  });

  it('keeps both explanations for a room mode dip, which a response cannot tell from a reflection', async () => {
    store('m', MODAL_ROOM, F);

    const result = await executeAnalyzeRoom({ measurement_id: 'm' });
    const sbirNulls = result.data!.analysis_sections.peaks_nulls!.data.sbir_nulls;
    const dip = sbirNulls.find(n => Math.abs(n.frequency_hz - 115) < 5)!;

    // In SBIR range, so SBIR stays possible - and so does the true cause
    expect(dip.sbir_classification.status).toBe('candidate');
    expect(dip.sbir_classification.alternatives).toEqual(['room mode dip']);
    expect(sbirNulls.every(n => n.sbir_classification.status !== 'confirmed')).toBe(true);
    expect(result.data!.overall_summary).toContain('may be SBIR boundary interference or room mode dips');
    expect(result.data!.overall_summary).not.toContain('confirmed as SBIR');
  });

  it('never calls a peak SBIR, however sharp', async () => {
    store('m', bumps([{ hz: 125, gainDb: 12, q: 12 }], F), F);

    const { recommendation, total_issues } = await recommend();

    expect(total_issues).toBe(1);
    expect(recommendation.issue_category).toBe('peak');
    expect(recommendation.action).not.toMatch(/null|SBIR/i);
  });

  it('gives a peak on a room mode the listening position advice, in the unit of the room', async () => {
    // 5 m long room: first length mode at 343 / (2 x 5) = 34.3 Hz
    store('m', bumps([{ hz: 34.3, gainDb: 12, q: 12 }], F), F);

    const metres = await recommend({ room_dimensions: { length: 5, width: 4, height: 2.5, unit: 'm' } });
    expect(metres.recommendation.issue_category).toBe('room_modes');
    expect(metres.recommendation.element).toBe('listening_position');
    // 38% of 5 m
    expect(metres.recommendation.action).toContain('approximately 1.90 m from front wall');

    const feet = await recommend({ room_dimensions: { length: 16.404, width: 13.123, height: 8.202, unit: 'ft' } });
    expect(feet.recommendation.action).toContain('approximately 6.2 ft from front wall');

    // Without the room there is no mode to match it to
    expect((await recommend()).recommendation.issue_category).toBe('peak');
  });

  it('sends the listener sideways, not front to back, for a width mode', async () => {
    // 4 m wide room: first width mode at 343 / (2 x 4) = 42.9 Hz
    store('m', bumps([{ hz: 42.9, gainDb: 12, q: 12 }], F), F);

    const { recommendation } = await recommend({ room_dimensions: { length: 5, width: 4, height: 2.5, unit: 'm' } });

    expect(recommendation.issue_category).toBe('room_modes');
    expect(recommendation.element).toBe('listening_position');
    expect(recommendation.action).toContain('Move the listening position sideways, across the width of the room');
    expect(recommendation.action).toContain('Moving front to back does not change this peak');
    expect(recommendation.reason).toContain('width mode');
  });

  it('offers both axes when a width mode and a height mode coincide', async () => {
    // 4.8 m wide, 2.4 m high: second width mode and first height mode both at 71.5 Hz
    store('m', bumps([{ hz: 71.5, gainDb: 12, q: 12 }], F), F);

    const { recommendation } = await recommend({ room_dimensions: { length: 6, width: 4.8, height: 2.4, unit: 'm' } });

    expect(recommendation.issue_category).toBe('room_modes');
    expect(recommendation.confidence).toBe('low');
    expect(recommendation.action).toContain('Test one axis at a time');
    expect(recommendation.action).toContain('sideways, across the width of the room; then up or down');
    expect(recommendation.reason).toContain('fits a width mode and a height mode');
  });

  it('agrees with itself about what to move for a plain peak', async () => {
    store('m', bumps([{ hz: 125, gainDb: 12, q: 12 }], F), F);

    const { recommendation } = await recommend();

    expect(recommendation.action).toContain('speaker distance');
    expect(recommendation.element).toBe('monitors');
  });

  it('treats a later null of a measured boundary as a test move, not as something already settled', async () => {
    // Wall 1.0 m behind: its third null falls at 257 Hz
    store('m', bumps([{ hz: 257, gainDb: -14, q: 10 }], F), F);

    const result = await recommend({ speaker_boundary_distances: { wall_behind_speaker: 1.0, unit: 'm' } });

    expect(result.recommendation.issue_category).toBe('sbir_candidate');
    expect(result.recommendation.action).toContain('As a test, change the distance between the speaker and the wall behind the speaker by a known amount and re-measure');
    expect(result.recommendation.action).toContain('anything else leaves the question open');
    expect(result.next_steps).toContain('This move is a test');
    expect(result.next_steps).toContain('any other result is inconclusive');
    expect(result.next_steps).not.toContain('speaker_boundary_distances');
  });

  it('words a deep null the same way in the GLM section as in the peaks and nulls section', async () => {
    // 85% reflection: deep enough (>10 dB) for the GLM section to list it
    store('m', reflection(0.686, 0.85, F), F);

    const result = await executeAnalyzeRoom({ measurement_id: 'm' });
    const sections = result.data!.analysis_sections;
    const peaksNullsAction = result.data!.top_recommendations.find(r => r.category === 'sbir_candidate')!.action;
    const glmSolutions = sections.glm_comparison!.data.glm_persistent[0].recommended_solutions;

    expect(glmSolutions[0].action).toBe(peaksNullsAction);
    // A candidate is not high confidence, and the room mode route stays on the list
    expect(glmSolutions[0].confidence).toBe('low');
    expect(glmSolutions[1].action).toContain('If that check points to a room mode dip: reposition');
  });
});

// ============================================================================
// Validation
// ============================================================================

describe('golden: validation', () => {
  const measurement = (features: Array<{ hz: number; gainDb: number; q: number }>): StoredMeasurement =>
    store('v', bumps(features, F), F);

  const peak = (hz: number, gainDb = 12): { hz: number; gainDb: number; q: number } => ({ hz, gainDb, q: 10 });
  const notch = (hz: number, gainDb = -12): { hz: number; gainDb: number; q: number } => ({ hz, gainDb, q: 10 });

  it('does not call a peak fixed when it only moved', () => {
    // Same height, 62 Hz -> 70 Hz. This used to score a 100% success.
    const result = validateAdjustment(measurement([peak(62)]), measurement([peak(70)]), { frequency_hz: 62, category: 'peak' });

    expect(result.improvement_type).toBe('unchanged');
    expect(result.moved_to_hz).toBeCloseTo(70, 0);
    expect(result.summary).toMatch(/No peak remains at 62 Hz; a peak of \d+\.\d dB, which was not there before, now sits at 70 Hz - possibly the same peak, moved/);
    expect(result.pre_frequency_hz).toBeCloseTo(62, 0);
    expect(result.post_frequency_hz).toBeCloseTo(70, 0);
    expect(result.post_value_db).toBeCloseTo(result.pre_value_db, 0);
  });

  it('calls a peak that is gone a success', () => {
    const result = validateAdjustment(measurement([peak(62)]), measurement([]), { frequency_hz: 62, category: 'peak' });

    expect(result.improvement_type).toBe('success');
    expect(result.post_value_db).toBe(0);
    expect(result.moved_to_hz).toBeUndefined();
    expect(result.new_issues).toBeUndefined();
  });

  it('calls a peak cut by more than half a success, one cut by less partial, one barely touched unchanged', () => {
    const before = measurement([peak(62, 12)]);
    const after = (gainDb: number): string =>
      validateAdjustment(before, measurement([peak(62, gainDb)]), { frequency_hz: 62, category: 'peak' }).improvement_type;

    expect(after(5)).toBe('success');
    expect(after(7)).toBe('partial');
    expect(after(11)).toBe('unchanged');
  });

  it('keeps the sign for nulls: gone is success, deeper is worsened, moved is not fixed', () => {
    const before = measurement([notch(125)]);
    const target = { frequency_hz: 125, category: 'sbir_candidate' };

    expect(validateAdjustment(before, measurement([]), target).improvement_type).toBe('success');
    expect(validateAdjustment(before, measurement([notch(125, -20)]), target).improvement_type).toBe('worsened');

    const moved = validateAdjustment(before, measurement([notch(140)]), target);
    expect(moved.improvement_type).toBe('unchanged');
    expect(moved.moved_to_hz).toBeCloseTo(140, -1);
  });

  it('does not count a peak that jumped out of the band as a clean success', () => {
    // 62 Hz -> 100 Hz is beyond a third of an octave
    const result = validateAdjustment(measurement([peak(62)]), measurement([peak(100)]), { frequency_hz: 62, category: 'peak' });

    expect(result.improvement_type).toBe('partial');
    expect(result.new_issues).toHaveLength(1);
    expect(result.new_issues![0].frequency_hz).toBeCloseTo(100, 0);
    expect(result.next_action).toContain('may have moved rather than gone');
  });

  it('does not say the peak moved onto one that was already there', () => {
    // 72 Hz is inside the band around 62 Hz, and was there before
    const result = validateAdjustment(
      measurement([peak(62), peak(72, 7)]),
      measurement([peak(72, 7)]),
      { frequency_hz: 62, category: 'peak' }
    );

    // The requested peak is gone; the neighbour is unchanged, so it is neither "moved to" nor new
    expect(result.improvement_type).toBe('success');
    expect(result.post_value_db).toBe(0);
    expect(result.post_frequency_hz).toBeUndefined();
    expect(result.moved_to_hz).toBeUndefined();
    expect(result.summary).toMatch(/The strongest peak in the band is at 72 Hz \(\d+\.\d dB\), which was \d+\.\d dB before/);
    expect(result.new_issues).toBeUndefined();
  });

  it('does not call the target gone while it is still there', () => {
    // 62 Hz drops but stays; the neighbour at 72 Hz, unchanged, is now the strongest
    const result = validateAdjustment(
      measurement([peak(62, 14), peak(72, 10)]),
      measurement([peak(62, 6), peak(72, 10)]),
      { frequency_hz: 62, category: 'peak' }
    );

    expect(result.metric_name).toBe('Peak at 62 Hz');
    expect(result.improvement_type).toBe('success');
    expect(Math.abs(result.post_frequency_hz! - 62)).toBeLessThan(1.5);
    expect(result.summary).toMatch(/The strongest peak in the band is at 72 Hz \(\d+\.\d dB\), which was \d+\.\d dB before/);
    expect(result.summary).not.toContain('No peak remains');
    expect(result.moved_to_hz).toBeUndefined();
    expect(result.new_issues).toBeUndefined();
  });

  it('judges the requested peak, not a stronger neighbour that happens to be in the band', () => {
    // 62 Hz is asked about and gets worse; the stronger peak at 77 Hz is removed
    const result = validateAdjustment(
      measurement([peak(62, 12), peak(77, 20)]),
      measurement([peak(62, 18)]),
      { frequency_hz: 62, category: 'peak' }
    );

    expect(result.metric_name).toBe('Peak at 62 Hz');
    expect(result.improvement_type).toBe('worsened');
    expect(result.post_value_db).toBeGreaterThan(result.pre_value_db);
    expect(result.moved_to_hz).toBeUndefined();
  });

  it('does not read an untouched neighbour as stronger once the peak beside it is gone', () => {
    // Two equal peaks; one is removed, the other is exactly as it was
    const result = validateAdjustment(
      measurement([peak(62, 9), peak(74, 9)]),
      measurement([peak(74, 9)]),
      { frequency_hz: 62, category: 'peak' }
    );

    expect(result.improvement_type).toBe('success');
    expect(result.new_issues).toBeUndefined();
    expect(result.moved_to_hz).toBeUndefined();
  });

  it('counts a neighbour that crosses 3 dB as new', () => {
    const result = validateAdjustment(
      measurement([peak(62, 12), peak(74, 1.5)]),
      measurement([peak(62, 4), peak(74, 4)]),
      { frequency_hz: 62, category: 'peak' }
    );

    expect(result.new_issues).toHaveLength(1);
    expect(result.new_issues![0].frequency_hz).toBeCloseTo(74, 0);
    expect(result.improvement_type).toBe('partial');
  });

  it('reports where a null was measured before and after, whatever the verdict on its depth', () => {
    // Third null of a wall reflection: 1.00 m -> 257 Hz, 0.96 m -> 268 Hz. Same depth, shifted as predicted.
    const before = store('wall-100', reflection(1.0, 0.7, F), F);
    const after = store('wall-096', reflection(0.96, 0.7, F), F);

    const result = validateAdjustment(before, after, { frequency_hz: 257, category: 'sbir_candidate' });

    expect(result.improvement_type).toBe('unchanged');
    expect(Math.abs(result.pre_frequency_hz! - 257.25)).toBeLessThan(2);
    expect(Math.abs(result.post_frequency_hz! - 268)).toBeLessThan(2);
    expect(result.summary).toMatch(/It was measured at 25\d Hz before and at 26\d Hz after/);
  });

  it('reports a new peak inside the band next to a target that only shrank', () => {
    const result = validateAdjustment(
      // 16.9 dB before; 4.0 dB after, with a new 4.0 dB peak beside it
      measurement([peak(62, 30)]),
      measurement([peak(62, 10), peak(74, 10)]),
      { frequency_hz: 62, category: 'peak' }
    );

    expect(result.improvement_type).toBe('partial');
    expect(result.new_issues).toHaveLength(1);
    expect(result.new_issues![0].frequency_hz).toBeCloseTo(74, 0);
    expect(result.moved_to_hz).toBeUndefined();
  });

  it('does not report an improvement when a neighbour in the band grew past the peak that went', () => {
    // 62 Hz (about 4.9 dB) disappears while 72 Hz grows from about 4.1 to about 6.8 dB
    const result = validateAdjustment(
      measurement([peak(62, 8.5), peak(72, 7)]),
      measurement([peak(72, 11.7)]),
      { frequency_hz: 62, category: 'peak' }
    );

    expect(result.post_value_db).toBeGreaterThan(result.pre_value_db);
    expect(result.improvement_type).toBe('worsened');
  });

  it('follows the peak to a new, smaller one inside the band', () => {
    const result = validateAdjustment(measurement([peak(62)]), measurement([peak(72, 7)]), { frequency_hz: 62, category: 'peak' });

    expect(result.moved_to_hz).toBeCloseTo(72, 0);
    expect(result.post_value_db).toBeGreaterThan(3);
    expect(result.summary).toContain('possibly the same peak, moved');
    // Smaller, but new: reported, and not a clean success
    expect(result.new_issues).toHaveLength(1);
    expect(result.improvement_type).not.toBe('success');
  });

  it('flags a ripple nearby that grew into a peak', () => {
    // 2 dB at 100 Hz before, far stronger after
    const result = validateAdjustment(
      measurement([peak(62), peak(100, 2)]),
      measurement([peak(100, 12)]),
      { frequency_hz: 62, category: 'peak' }
    );

    expect(result.improvement_type).toBe('partial');
    expect(result.new_issues).toHaveLength(1);
    expect(result.new_issues![0].frequency_hz).toBeCloseTo(100, 0);
  });

  it('does not score identical data as improved when one sweep stops short', () => {
    // The after sweep covers the band (99-157 Hz) but little around it
    const cropped = frequencies(96, 95, 160);
    const before = store('full', TYPICAL_REFLECTION, F);
    const after = store('cropped', reflection(0.686, 0.7, cropped), cropped);

    const result = validateAdjustment(before, after, { frequency_hz: 125, category: 'null' });

    expect(result.improvement_type).toBe('not_validated');
    expect(result.summary).toContain('would not be compared like for like');
  });

  it('refuses to compare sweeps that reach differently far around the target', () => {
    // A peak at 100 Hz after the change: with a before sweep that stops at 84 Hz or at 102 Hz
    // it cannot be told whether that peak is new, or even measured the same way
    for (const stop of [84, 102]) {
      const short = frequencies(96, 20, stop);
      const before = store(`short-${stop}`, bumps([peak(62)], short), short);

      const result = validateAdjustment(before, measurement([peak(100)]), { frequency_hz: 62, category: 'peak' });

      expect(result.improvement_type).toBe('not_validated');
      expect(result.summary).toContain('would not be compared like for like');
      expect(result.next_action).toContain('same sweep range');
    }
  });

  it('does not score a sweep with no data in the sub band as a fixed sub', () => {
    const high = frequencies(96, 105, 400);
    const after = store('high', bumps([], high), high);

    const result = validateAdjustment(measurement([peak(62)]), after, { frequency_hz: 0, category: 'sub_integration' });

    expect(result.improvement_type).toBe('not_validated');
    expect(result.summary).toContain('do not both cover 40-100 Hz');
  });

  it('does not score a sweep with a hole in the sub band as a fixed sub', () => {
    // A hole across the whole band, and one inside it (50-85 Hz)
    for (const hole of [[40, 100], [50, 85]]) {
      const holed = F.filter(hz => hz < hole[0] || hz > hole[1]);
      const after = store(`holed-${hole[0]}`, bumps([peak(62)], holed), holed);

      const result = validateAdjustment(measurement([peak(62)]), after, { frequency_hz: 0, category: 'sub_integration' });

      expect(result.improvement_type).toBe('not_validated');
      expect(result.summary).toContain('without gaps');
    }
  });

  it('does not validate a peak across a hole in the data, however narrow', () => {
    // The second hole is under a third of an octave and sits exactly on the peak
    for (const hole of [[70, 95], [58, 67]]) {
      const holed = F.filter(hz => hz < hole[0] || hz > hole[1]);
      const after = store(`holed-peak-${hole[0]}`, bumps([peak(62)], holed), holed);

      const result = validateAdjustment(measurement([peak(62)]), after, { frequency_hz: 62, category: 'peak' });

      expect(result.improvement_type).toBe('not_validated');
      expect(result.summary).toContain('gap');
    }
  });

  it('does not validate across a single missing point', () => {
    // 24 points per octave; the one point nearest 64 Hz is taken out of the after sweep
    const coarse = frequencies(24);
    const nearest64 = coarse.reduce((best, hz) => Math.abs(hz - 64) < Math.abs(best - 64) ? hz : best);
    const holed = coarse.filter(hz => hz !== nearest64);
    const before = store('coarse', bumps([peak(62)], coarse), coarse);
    const after = store('coarse-holed', bumps([peak(62)], holed), holed);

    const result = validateAdjustment(before, after, { frequency_hz: 62, category: 'peak' });

    expect(result.improvement_type).toBe('not_validated');
    expect(result.summary).toContain('gap');
  });

  it('does not read a sweep taken at another level as a change in the peak or null', () => {
    const louder = (levels: number[], db: number): number[] => levels.map(level => level + db);
    const peakBefore = store('gain-peak', bumps([peak(62)], F), F);
    const nullBefore = store('gain-null', TYPICAL_REFLECTION, F);

    for (const db of [-2.5, 2.5]) {
      const peakResult = validateAdjustment(
        peakBefore, store(`gain-peak-${db}`, louder(bumps([peak(62)], F), db), F), { frequency_hz: 62, category: 'peak' });
      expect(peakResult.improvement_type).toBe('unchanged');
      expect(peakResult.post_value_db).toBeCloseTo(peakResult.pre_value_db, 1);
      expect(peakResult.summary).toContain(`2.5 dB ${db > 0 ? 'louder' : 'quieter'} overall`);

      const nullResult = validateAdjustment(
        nullBefore, store(`gain-null-${db}`, louder(TYPICAL_REFLECTION, db), F), { frequency_hz: 125, category: 'null' });
      expect(nullResult.improvement_type).toBe('unchanged');
      expect(nullResult.post_value_db).toBeCloseTo(nullResult.pre_value_db, 1);
    }
  });

  it('takes a level change out when the change at the target is narrow enough to tell from it', () => {
    // A sharp peak (Q 40): most of the band is untouched by its removal and moves with the level alone
    const sharp = (gainDb: number): { hz: number; gainDb: number; q: number } => ({ hz: 62, gainDb, q: 40 });
    const before = measurement([sharp(14)]);
    const sameLevel = validateAdjustment(before, measurement([sharp(4)]), { frequency_hz: 62, category: 'peak' });
    const quieter = validateAdjustment(
      before, store('quieter', bumps([sharp(4)], F).map(level => level - 2.5), F), { frequency_hz: 62, category: 'peak' });

    expect(sameLevel.improvement_type).toBe('success');
    expect(quieter.improvement_type).toBe('success');
    expect(quieter.post_value_db).toBeCloseTo(sameLevel.post_value_db, 1);
    expect(quieter.summary).toContain('2.5 dB quieter overall');
  });

  it('gives no verdict when the level changed and the band changed with it', () => {
    // A broad peak cut from 12 to 5 dB in a sweep that is also 2.5 dB quieter: the band as a whole
    // moved differently from the rest, which a level change and a change in the response both explain
    const result = validateAdjustment(
      measurement([peak(62, 12)]),
      store('quieter-broad', bumps([peak(62, 5)], F).map(level => level - 2.5), F),
      { frequency_hz: 62, category: 'peak' }
    );

    expect(result.improvement_type).toBe('not_validated');
    expect(result.next_action).toContain('same level');
  });

  it('does not read a rise in the level around an untouched peak as the peak improving', () => {
    const before = measurement([peak(100)]);
    const flat = bumps([peak(100)], F);

    // The octave around the peak rises 2.5 dB; the peak itself and everything further out do not
    const aroundThePeak = store('raised-around', flat.map((level, i) =>
      F[i] >= 50 && F[i] <= 200 && (F[i] < 90 || F[i] > 111) ? level + 2.5 : level), F);
    const nearby = validateAdjustment(before, aroundThePeak, { frequency_hz: 100, category: 'peak' });
    expect(nearby.improvement_type).toBe('unchanged');
    expect(nearby.post_value_db).toBeCloseTo(nearby.pre_value_db, 0);

    // Everything but the band rises: a louder sweep with the peak cut, or the rest of the
    // response lifted around an untouched peak. The data cannot say which, so no verdict.
    for (const db of [2, 10]) {
      const allButTheBand = store(`raised-${db}`, flat.map((level, i) => F[i] >= 79 && F[i] <= 126 ? level : level + db), F);
      const result = validateAdjustment(before, allButTheBand, { frequency_hz: 100, category: 'peak' });

      expect(result.improvement_type).toBe('not_validated');
      expect(result.summary).toContain('louder nearly everywhere, but not in 79-126 Hz');
    }
  });

  it('still sees a peak that barely stands out from its immediate surroundings', () => {
    // After: no sharp peak any more, but a broad hump that is still well above the typical level
    const result = validateAdjustment(
      measurement([peak(62)]),
      measurement([{ hz: 62, gainDb: 8, q: 2.5 }]),
      { frequency_hz: 62, category: 'peak' }
    );

    expect(result.post_value_db).toBeGreaterThan(3);
    expect(result.improvement_type).not.toBe('success');
  });

  it('ignores a peak elsewhere that was already there before', () => {
    const result = validateAdjustment(
      measurement([peak(62), peak(100)]),
      measurement([peak(100)]),
      { frequency_hz: 62, category: 'peak' }
    );

    expect(result.improvement_type).toBe('success');
    expect(result.new_issues).toBeUndefined();
  });

  it('says so when there was nothing at the target to validate', () => {
    const result = validateAdjustment(measurement([peak(62)]), measurement([]), { frequency_hz: 150, category: 'peak' });

    expect(result.improvement_type).toBe('not_validated');
    expect(result.summary).toContain('no peak of 3 dB or more in 119-189 Hz');
  });

  it('says so when a measurement does not cover the band', () => {
    const f = frequencies(96, 100, 400);
    const narrow = store('narrow', bumps([], f), f);
    const result = validateAdjustment(measurement([peak(62)]), narrow, { frequency_hz: 62, category: 'peak' });

    expect(result.improvement_type).toBe('not_validated');
    expect(result.summary).toContain('the before and after measurements do not both cover 49-78 Hz');
  });
});
