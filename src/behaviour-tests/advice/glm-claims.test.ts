/**
 * Ticket 07: GLM claims only for GLM users, scored from data.
 *
 * GLM statements appear only when the caller says GLM is in use or supplies
 * a pre/post pair. The pre/post comparison pairs features through the shared
 * feature matching, so a moved peak is not credited to GLM and a 0.2 dB
 * change is not a correction. The effectiveness score is computed from the
 * matched peaks; with nothing to score it is "not measurable", never a fixed
 * number.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildBeforeAfter, buildFrequencyResponse, nullAt, peakAt, startRewServer } from '../../test-support/index.js';
import type { FrequencyResponseSpec, RewTestServer, ToolJson } from '../../test-support/index.js';

let rew: RewTestServer;

beforeEach(async () => {
  rew = await startRewServer();
});

afterEach(async () => {
  await rew.close();
});

/** Ingest a pre/post pair and interpret it with GLM context. */
async function interpretPair(
  pre: FrequencyResponseSpec,
  post: FrequencyResponseSpec,
  shared: FrequencyResponseSpec = {}
): Promise<ToolJson> {
  const pair = buildBeforeAfter(shared, pre, post);
  const ids = await rew.ingestAll({ before: pair.before, after: pair.after });
  return rew.callOk('rew_interpret_with_glm_context', {
    measurement_id: ids.after,
    pre_measurement_id: ids.before
  });
}

/** Ingest a pre/post pair and run the room analysis as a pre/post GLM comparison. */
async function analyzePair(pre: FrequencyResponseSpec, post: FrequencyResponseSpec): Promise<ToolJson> {
  const pair = buildBeforeAfter({}, pre, post);
  const ids = await rew.ingestAll({ before: pair.before, after: pair.after });
  return rew.callOk('rew_analyze_room', {
    measurement_id: ids.after,
    pre_measurement_id: ids.before
  });
}

describe('Ticket 07: GLM statements only for GLM users', () => {
  it('a flat measurement with no GLM declared produces no GLM statements from the room analysis', async () => {
    const id = await rew.ingest(buildFrequencyResponse({}));
    const out = await rew.callOk('rew_analyze_room', { measurement_id: id });

    expect(out.analysis_sections.glm_comparison).toBeUndefined();
    expect(JSON.stringify(out)).not.toMatch(/GLM/);
  });

  it('a measurement with a deep null and no GLM declared gets no GLM section and no beyond-GLM-scope findings', async () => {
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(80, 15, 6)] }));
    const out = await rew.callOk('rew_analyze_room', { measurement_id: id });

    expect(out.detected_issues.issues.length).toBeGreaterThan(0);
    expect(out.analysis_sections.glm_comparison).toBeUndefined();
    expect(out.overall_summary).not.toMatch(/GLM/);
    expect(out.top_recommendations.map((r: { category: string }) => r.category)).not.toContain('glm_beyond_scope');
  });

  it('with glm_in_use the room analysis runs the post-only GLM heuristic: medium confidence, no corrections listed', async () => {
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(80, 15, 6)] }));
    const out = await rew.callOk('rew_analyze_room', { measurement_id: id, glm_in_use: true });

    const glm = out.analysis_sections.glm_comparison;
    expect(glm).toBeDefined();
    expect(glm.data.mode).toBe('post_only_heuristic');
    expect(glm.confidence).toBe('medium');
    expect(glm.data.glm_successes).toHaveLength(0);
    expect(glm.data.effectiveness.status).toBe('not_measurable');
    expect(glm.data.glm_persistent.length).toBeGreaterThan(0);
  });
});

describe('Ticket 07: pre/post comparison through the shared feature matching', () => {
  it('a 9 dB peak that moved from 60 to 68 Hz is not credited to GLM as a correction', async () => {
    const out = await interpretPair({ features: [peakAt(60, 9, 5)] }, { features: [peakAt(68, 9, 5)] });

    expect(out.interpretation_type).toBe('pre_post_glm_comparison');
    expect(out.corrections_successfully_applied).toHaveLength(0);
    const moved = out.glm_behavior_notes.find((n: { observation: string }) => /moved/i.test(n.observation));
    expect(moved).toBeDefined();
    expect(moved.explanation).toMatch(/re-measure/i);
    expect(JSON.stringify(out)).not.toMatch(/successfully corrected/i);
    // The only peak moved, so there is nothing to score.
    expect(out.glm_effectiveness_assessment.status).toBe('not_measurable');
    expect(out.glm_effectiveness_assessment.score).toBeUndefined();
  });

  it('the room analysis does not report a moved peak as corrected by GLM', async () => {
    const out = await analyzePair({ features: [peakAt(60, 9, 5)] }, { features: [peakAt(68, 9, 5)] });

    const glm = out.analysis_sections.glm_comparison;
    expect(glm.data.mode).toBe('full_comparison');
    expect(glm.data.glm_successes).toHaveLength(0);
    expect(glm.summary).not.toMatch(/corrected/i);
    expect(glm.summary).toMatch(/moved/i);
    expect(out.overall_summary).not.toMatch(/corrected/i);
  });

  it('a 0.2 dB change across the detection threshold is not reported as a highly effective filter', async () => {
    const out = await interpretPair({ features: [peakAt(100, 3.1, 5)] }, { features: [peakAt(100, 2.9, 5)] });

    expect(out.corrections_successfully_applied).toHaveLength(0);
    expect(JSON.stringify(out)).not.toMatch(/highly_effective/);
    const unchanged = out.glm_behavior_notes.find((n: { observation: string }) => /unchanged/i.test(n.observation));
    expect(unchanged).toBeDefined();
    // Scored from the matched peak's real after-level: about 6 %, not 100.
    expect(out.glm_effectiveness_assessment.peaks_scored).toBe(1);
    expect(out.glm_effectiveness_assessment.score).toBeLessThan(15);
    expect(out.glm_effectiveness_assessment.overall).toBe('poor');
  });

  it('a peak GLM genuinely reduced (10 dB to 2 dB) is a correction, scored from its measured reduction', async () => {
    const out = await interpretPair({ features: [peakAt(80, 10, 4)] }, { features: [peakAt(80, 2, 4)] });

    expect(out.corrections_successfully_applied).toHaveLength(1);
    const correction = out.corrections_successfully_applied[0];
    expect(Math.abs(correction.pre_deviation_db - 10)).toBeLessThan(1);
    expect(Math.abs(correction.post_deviation_db - 2)).toBeLessThan(1);
    expect(correction.effectiveness).toBe('highly_effective');
    expect(Math.abs(out.glm_effectiveness_assessment.score - 80)).toBeLessThan(10);
  });

  it('the effectiveness score follows the data, not a fixed band', async () => {
    const half = await interpretPair({ features: [peakAt(80, 10, 4)] }, { features: [peakAt(80, 5, 4)] });
    await rew.close();
    rew = await startRewServer();
    const most = await interpretPair({ features: [peakAt(80, 10, 4)] }, { features: [peakAt(80, 1.5, 4)] });

    expect(Math.abs(half.glm_effectiveness_assessment.score - 50)).toBeLessThan(10);
    expect(most.glm_effectiveness_assessment.score).toBeGreaterThan(half.glm_effectiveness_assessment.score + 20);
  });

  it('with nothing to score, effectiveness is not measurable and no score is returned', async () => {
    const out = await interpretPair({}, {});

    expect(out.glm_effectiveness_assessment.status).toBe('not_measurable');
    expect(out.glm_effectiveness_assessment.reason).toMatch(/no peak/i);
    expect(out.glm_effectiveness_assessment.score).toBeUndefined();
    expect(out.glm_effectiveness_assessment.overall).toBeUndefined();
  });

  it('post-only interpretation lists no corrections and reports effectiveness as not measurable', async () => {
    const id = await rew.ingest(buildFrequencyResponse({ features: [peakAt(80, 8, 4)] }));
    const out = await rew.callOk('rew_interpret_with_glm_context', { measurement_id: id });

    expect(out.interpretation_type).toBe('single_measurement');
    expect(out.analysis_confidence).toBe('medium');
    expect(out.corrections_successfully_applied).toHaveLength(0);
    expect(out.glm_effectiveness_assessment.status).toBe('not_measurable');
  });
});

describe('Ticket 07: GLM behaviour statements agree with docs/glm-context.md', () => {
  it('deep nulls are explained without "never boosts" and without an uncited manufacturer quotation', async () => {
    const out = await interpretPair({ features: [nullAt(80, 15, 6)] }, { features: [nullAt(80, 15, 6)] });

    expect(out.issues_beyond_glm_scope.length).toBeGreaterThan(0);
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/never boost/i);
    expect(text).not.toMatch(/User Guide/i);
    expect(text).not.toMatch(/cuts only/i);
    for (const issue of out.issues_beyond_glm_scope) {
      expect(issue.why_glm_cannot_fix.reference).toBeUndefined();
      expect(issue.why_glm_cannot_fix.explanation).toMatch(/does not boost deep nulls/i);
    }
  });

  it('the room analysis GLM section uses the same wording', async () => {
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(80, 15, 6)] }));
    const out = await rew.callOk('rew_analyze_room', { measurement_id: id, glm_in_use: true });

    const text = JSON.stringify(out);
    expect(text).not.toMatch(/never boost/i);
    expect(text).not.toMatch(/User Guide/i);
    expect(text).not.toMatch(/cuts only/i);
  });
});

describe('Ticket 07: GLM interpretation input schema', () => {
  it('rejects the removed analysis_results input with a validation error', async () => {
    const outcome = await rew.call('rew_interpret_with_glm_context', {
      analysis_results: { detected_peaks: [{ frequency_hz: 'eighty' }] }
    });

    expect(outcome.isError).toBe(true);
    expect(outcome.json.error_type).toBe('validation_error');
  });

  it('rejects pre_measurement_id without measurement_id', async () => {
    const id = await rew.ingest(buildFrequencyResponse({}));
    const outcome = await rew.call('rew_interpret_with_glm_context', { pre_measurement_id: id });

    expect(outcome.isError).toBe(true);
    expect(outcome.json.error_type).toBe('validation_error');
  });
});
