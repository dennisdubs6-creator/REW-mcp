/**
 * Ticket 04: 'not measured' replaces fabricated values.
 *
 * At the MCP tool seam: when a value cannot be computed or its input is
 * absent, the tools say so with a reason. No plausible default (a 0.3 s decay,
 * "excellent" phase alignment, a "good" L/R balance) is substituted.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  buildFrequencyResponse,
  buildImpulseResponse,
  buildSpeakerSet,
  nullAt,
  startRewServer
} from '../../test-support/index.js';
import type { RewTestServer } from '../../test-support/index.js';
import { measurementStore } from '../../store/measurement.js';

interface DecayPoint {
  frequency_hz: number;
  t60_seconds: number;
}

interface NotMeasurablePoint {
  frequency_hz: number;
  reason: string;
}

/** Every t60 the decay tool reported as a measured value. */
function reportedT60s(out: { acceptable_frequencies: DecayPoint[]; problematic_frequencies: DecayPoint[] }): number[] {
  return [...out.acceptable_frequencies, ...out.problematic_frequencies].map(p => p.t60_seconds);
}

describe('ticket 04: not measured replaces fabricated values', () => {
  let rew: RewTestServer;

  beforeEach(async () => {
    rew = await startRewServer();
  });

  afterEach(async () => {
    await rew.close();
  });

  // --------------------------------------------------------------------------
  // Decay
  // --------------------------------------------------------------------------

  describe('rew_analyze_decay', () => {
    it('reports an anechoic impulse at 500 Hz as not measurable, not a well-controlled 0.3 s', async () => {
      // Direct sound only: the tail is 200 dB down, so no room decay exists to fit
      const id = await rew.ingest(buildImpulseResponse({ t60Seconds: 0.3, tailLevelDb: -200, durationSeconds: 0.5 }));

      const out = await rew.callOk('rew_analyze_decay', { measurement_id: id, frequency_range_hz: [500, 500] });

      expect(reportedT60s(out)).toEqual([]);
      const notMeasurable = out.not_measurable_frequencies as NotMeasurablePoint[];
      expect(notMeasurable.map(p => p.frequency_hz)).toEqual([500]);
      expect(notMeasurable[0].reason).toMatch(/fit/i);
      expect(out.overall_assessment.quality).toBe('not_measurable');
      expect(out.overall_assessment.average_bass_t60_seconds).toBeNull();
      expect(JSON.stringify(out)).not.toMatch(/Well controlled/);
    });

    it('reports frequencies below 20 Hz as not measurable with the limit as the reason', async () => {
      const id = await rew.ingest(buildImpulseResponse({ t60Seconds: 0.5 }));

      const out = await rew.callOk('rew_analyze_decay', { measurement_id: id, frequency_range_hz: [10, 15] });

      expect(reportedT60s(out)).toEqual([]);
      const notMeasurable = out.not_measurable_frequencies as NotMeasurablePoint[];
      expect(notMeasurable.length).toBeGreaterThan(0);
      for (const p of notMeasurable) {
        expect(p.frequency_hz).toBeLessThan(20);
        expect(p.reason).toMatch(/20 Hz/);
      }
      expect(out.overall_assessment.quality).toBe('not_measurable');
      expect(out.recommendations).toEqual([]);
    });

    it('reports a silent impulse response as not measurable', async () => {
      // Ingest rejects all-zero IRs, so put one straight into the store to exercise the analysis guard
      const id = await rew.ingest(buildImpulseResponse({ t60Seconds: 0.5, durationSeconds: 0.5 }));
      const stored = measurementStore.get(id)!;
      stored.impulse_response = { ...stored.impulse_response!, samples: stored.impulse_response!.samples.map(() => 0) };

      const out = await rew.callOk('rew_analyze_decay', { measurement_id: id, frequency_range_hz: [100, 100] });

      expect(reportedT60s(out)).toEqual([]);
      const notMeasurable = out.not_measurable_frequencies as NotMeasurablePoint[];
      expect(notMeasurable).toHaveLength(1);
      expect(notMeasurable[0].reason).toMatch(/silent/i);
      expect(out.frequency_band_summary[0].avg_t60_seconds).toBeNull();
      expect(out.frequency_band_summary[0].assessment).toBe('Not measurable');
    });

    it('still reports a measured decay where one exists', async () => {
      const id = await rew.ingest(buildImpulseResponse({ t60Seconds: 0.5 }));

      const out = await rew.callOk('rew_analyze_decay', { measurement_id: id, frequency_range_hz: [250, 250] });

      expect(out.not_measurable_frequencies).toEqual([]);
      const [t60] = reportedT60s(out);
      expect(t60).toBeGreaterThan(0.4);
      expect(t60).toBeLessThan(0.6);
    });
  });

  // --------------------------------------------------------------------------
  // Sub integration
  // --------------------------------------------------------------------------

  describe('sub integration without phase data', () => {
    it('rew_analyze_room says cannot assess for phase, polarity and delay, never excellent', async () => {
      const set = buildSpeakerSet({ left: { phase: 'none' }, sub: { phase: 'none' } });
      const ids = await rew.ingestAll({ left: set.left, sub: set.sub });

      const out = await rew.callOk('rew_analyze_room', {
        measurement_id: ids.left,
        sub_measurement_id: ids.sub
      });

      const section = out.analysis_sections.sub_integration;
      const analysis = section.data.analysis;
      expect(analysis.crossover_analysis.phase_alignment_quality).toBe('cannot_assess');
      expect(analysis.crossover_analysis.phase_difference_deg).toBeNull();
      for (const part of [analysis.timing_recommendations, analysis.polarity_recommendation, analysis.summation_prediction]) {
        expect(part.status).toBe('cannot_assess');
        expect(part.reason).toMatch(/phase/i);
      }
      expect(section.data.phase_inversion.status).toBe('cannot_assess');
      expect(section.severity).toBe('cannot_assess');
      expect(section.summary).toMatch(/cannot assess/i);
      expect(section.summary).not.toMatch(/excellent|no adjustment needed|well aligned/i);
      expect(JSON.stringify(out.top_recommendations)).not.toMatch(/polarity|delay/i);
    });

    it('rew_analyze_room cannot assess when only the sub lacks phase data', async () => {
      const set = buildSpeakerSet({ sub: { phase: 'none' } });
      const ids = await rew.ingestAll({ left: set.left, sub: set.sub });

      const out = await rew.callOk('rew_analyze_room', { measurement_id: ids.left, sub_measurement_id: ids.sub });

      const analysis = out.analysis_sections.sub_integration.data.analysis;
      expect(analysis.crossover_analysis.phase_alignment_quality).toBe('cannot_assess');
      expect(analysis.timing_recommendations.status).toBe('cannot_assess');
      expect(analysis.timing_recommendations.reason).toMatch(/sub/i);
    });

    it('rew_analyze_room still assesses phase when both measurements carry it', async () => {
      const set = buildSpeakerSet();
      const ids = await rew.ingestAll({ left: set.left, sub: set.sub });

      const out = await rew.callOk('rew_analyze_room', { measurement_id: ids.left, sub_measurement_id: ids.sub });

      const analysis = out.analysis_sections.sub_integration.data.analysis;
      expect(['excellent', 'good', 'fair', 'poor']).toContain(analysis.crossover_analysis.phase_alignment_quality);
      expect(typeof analysis.crossover_analysis.phase_difference_deg).toBe('number');
      expect(typeof analysis.timing_recommendations.optimal_delay_ms).toBe('number');
    });

    it('rew_optimize_room get_recommendation makes no phase statement and says the sub could not be assessed', async () => {
      const set = buildSpeakerSet({ left: { phase: 'none' }, sub: { phase: 'none' } });
      const ids = await rew.ingestAll({ left: set.left, sub: set.sub });

      const out = await rew.callOk('rew_optimize_room', {
        action: 'get_recommendation',
        measurement_id: ids.left,
        sub_measurement_id: ids.sub
      });

      expect(out.recommendation.issue_category).not.toBe('sub_integration');
      expect(out.sub_integration.status).toBe('cannot_assess');
      expect(out.sub_integration.reason).toMatch(/phase/i);
    });
  });

  // --------------------------------------------------------------------------
  // Progress check
  // --------------------------------------------------------------------------

  describe('rew_optimize_room check_progress', () => {
    it('lists L/R balance as not measured when only one side is given', async () => {
      const set = buildSpeakerSet({ sub: false });
      const ids = await rew.ingestAll({ left: set.left });

      const out = await rew.callOk('rew_optimize_room', {
        action: 'check_progress',
        measurement_id: ids.left,
        left_measurement_id: ids.left
      });

      expect(out.lr_balance.zone).toBe('not_measured');
      expect(out.lr_balance.reason).toMatch(/right/i);
      expect(out.lr_balance.max_deviation_db).toBeUndefined();
      expect(out.criteria_not_measured).toEqual(expect.arrayContaining(['lr_balance']));
      expect(out.progress_summary).toMatch(/L\/R Balance: Not measured/);
    });

    it('lists sub integration as not measured without a sub and excludes it from the verdict', async () => {
      const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(60, 4, 3)] }));

      const out = await rew.callOk('rew_optimize_room', { action: 'check_progress', measurement_id: id });

      expect(out.sub_integration.zone).toBe('not_measured');
      expect(out.sub_integration.reason).toMatch(/sub_measurement_id|sub measurement/i);
      expect(out.sub_integration.range_db).toBeUndefined();
      expect(out.lr_balance.zone).toBe('not_measured');
      expect(out.criteria_not_measured).toEqual(['lr_balance', 'sub_integration']);
      expect(out.overall_zone).toBe(out.smoothness.zone);
      expect(out.progress_summary).toMatch(/Sub: Not measured/);
      expect(out.progress_summary).not.toMatch(/Sub: Good/);
    });

    it('assesses sub integration from the sub measurement, not from the mains alone', async () => {
      // Mains high-passed at 80 Hz alone have a large range in 40-100 Hz; with the
      // LR4 sub they sum flat, so integration is good.
      const set = buildSpeakerSet({ crossoverHz: 80 });
      const ids = await rew.ingestAll({ left: set.left, sub: set.sub });

      const out = await rew.callOk('rew_optimize_room', {
        action: 'check_progress',
        measurement_id: ids.left,
        sub_measurement_id: ids.sub
      });

      expect(out.sub_integration.zone).toBe('good');
      expect(out.sub_integration.range_db).toBeLessThan(2);
      expect(out.criteria_not_measured).not.toContain('sub_integration');
    });

    it('lists sub integration as not measured when the sub has no phase data', async () => {
      const set = buildSpeakerSet({ sub: { phase: 'none' } });
      const ids = await rew.ingestAll({ left: set.left, sub: set.sub });

      const out = await rew.callOk('rew_optimize_room', {
        action: 'check_progress',
        measurement_id: ids.left,
        sub_measurement_id: ids.sub
      });

      expect(out.sub_integration.zone).toBe('not_measured');
      expect(out.sub_integration.reason).toMatch(/phase/i);
      expect(out.criteria_not_measured).toContain('sub_integration');
    });

    it('does not signal stop when smoothness is good but measured L/R balance needs work', async () => {
      const set = buildSpeakerSet({ sub: false, right: { levelDb: 72 } }); // 3 dB level offset
      const ids = await rew.ingestAll({ left: set.left, right: set.right });

      const out = await rew.callOk('rew_optimize_room', {
        action: 'check_progress',
        measurement_id: ids.left,
        left_measurement_id: ids.left,
        right_measurement_id: ids.right
      });

      expect(out.smoothness.zone).toBe('good');
      expect(out.lr_balance.zone).toBe('needs_work');
      expect(out.overall_zone).toBe('needs_work');
      expect(out.should_stop).toBe(false);
    });

    it('signals stop when every measured criterion is good', async () => {
      const set = buildSpeakerSet({ sub: false });
      const ids = await rew.ingestAll({ left: set.left, right: set.right });

      const out = await rew.callOk('rew_optimize_room', {
        action: 'check_progress',
        measurement_id: ids.left,
        left_measurement_id: ids.left,
        right_measurement_id: ids.right
      });

      expect(out.smoothness.zone).toBe('good');
      expect(out.lr_balance.zone).toBe('good');
      expect(out.should_stop).toBe(true);
    });

    it('does not signal stop when smoothness needs work', async () => {
      const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(84, 12, 4)] }));

      const out = await rew.callOk('rew_optimize_room', { action: 'check_progress', measurement_id: id });

      expect(out.smoothness.zone).toBe('needs_work');
      expect(out.should_stop).toBe(false);
    });
  });

  // --------------------------------------------------------------------------
  // Target comparison
  // --------------------------------------------------------------------------

  describe('rew_compare_to_target', () => {
    it.each([
      [[5, 15]],
      [[2000, 500]]
    ])('returns a cannot-evaluate error for an evaluation range %j with no points', async range => {
      const id = await rew.ingest(buildFrequencyResponse());

      const out = await rew.call('rew_compare_to_target', { measurement_id: id, evaluation_range_hz: range });

      expect(out.isError).toBe(true);
      expect(out.json.error_type).toBe('insufficient_data');
      expect(out.json.message).toMatch(/cannot evaluate/i);
      expect(JSON.stringify(out.json)).not.toMatch(/acceptable/);
    });
  });
});
