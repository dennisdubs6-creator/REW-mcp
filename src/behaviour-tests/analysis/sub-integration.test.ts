/**
 * Ticket 13: sub integration finds the real crossover, is honest about delay
 * ambiguity, and a subwoofer's own ringing is not reported as a reflection.
 *
 * At the MCP tool seam: ingest synthetic mains/sub responses and impulse
 * responses with known ground truth, and assert on what the user is told.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildImpulseResponse, buildSpeakerSet, nullAt, startRewServer } from '../../test-support/index.js';
import type { RewTestServer, SpeakerSetOptions } from '../../test-support/index.js';

interface Reflection {
  delay_ms: number;
  level_relative_db: number;
  severity: string;
}

interface Alternative {
  adjustment_needed_ms: number;
  invert_polarity: boolean;
}

describe('ticket 13: sub integration and sub reflections', () => {
  let rew: RewTestServer;

  beforeEach(async () => {
    rew = await startRewServer();
  });

  afterEach(async () => {
    await rew.close();
  });

  /** rew_analyze_room's sub integration section for a left/sub pair. */
  async function subSection(options: SpeakerSetOptions) {
    const set = buildSpeakerSet(options);
    const ids = await rew.ingestAll({ left: set.left, sub: set.sub! });
    const out = await rew.callOk('rew_analyze_room', { measurement_id: ids.left, sub_measurement_id: ids.sub });
    return { out, section: out.analysis_sections.sub_integration };
  }

  // --------------------------------------------------------------------------
  // Crossover
  // --------------------------------------------------------------------------

  describe('crossover detection', () => {
    it('finds an 80 Hz LR4 crossover at about 80 Hz when the mains have a null at 250 Hz', async () => {
      const { section } = await subSection({ crossoverHz: 80, left: { features: [nullAt(250, 15, 4)] } });

      const crossover = section.data.analysis.crossover_analysis;
      expect(crossover.detected_crossover_hz).toBeGreaterThan(76);
      expect(crossover.detected_crossover_hz).toBeLessThan(84);
      expect(crossover.crossover_source).toBe('intersection');
      expect(section.summary).toMatch(/Crossover detected at 80 Hz/);
    });

    it('finds a 120 Hz crossover at about 120 Hz', async () => {
      const { section } = await subSection({ crossoverHz: 120 });

      const crossover = section.data.analysis.crossover_analysis;
      expect(crossover.detected_crossover_hz).toBeGreaterThan(114);
      expect(crossover.detected_crossover_hz).toBeLessThan(126);
    });
  });

  // --------------------------------------------------------------------------
  // Delay
  // --------------------------------------------------------------------------

  describe('delay estimated across the crossover region', () => {
    // Half a cycle at 80 Hz is 6.25 ms: 2 and 4 ms are below it, 10 ms above it
    for (const delayMs of [2, 4, 10]) {
      it(`tells the user to reduce sub delay by ${delayMs} ms when the sub is ${delayMs} ms late`, async () => {
        const { section } = await subSection({ sub: { phase: { delayMs } } });

        const timing = section.data.analysis.timing_recommendations;
        expect(timing.status).toBe('assessed');
        expect(timing.adjustment_needed_ms).toBeCloseTo(-delayMs, 0);
        expect(timing.invert_polarity).toBe(false);
        expect(section.data.analysis.polarity_recommendation.invert_recommended).toBe(false);

        expect(section.summary).toContain(`Sub needs ${delayMs.toFixed(1)} ms advance`);
        expect(section.summary).not.toMatch(/polarity inversion/i);
      });
    }

    it('does not report a sub 10 ms late as +2.5 ms (the wrapped-phase answer)', async () => {
      const { out, section } = await subSection({ sub: { phase: { delayMs: 10 } } });

      expect(section.data.analysis.timing_recommendations.adjustment_needed_ms).not.toBeCloseTo(2.5, 0);
      const text = JSON.stringify(out);
      expect(text).not.toMatch(/2\.5 ms/);
      expect(text).toMatch(/Reduce subwoofer delay by 10\.0 ms/);
    });

    it('does not turn a sub 4 ms late into "invert and add 2.2 ms"', async () => {
      const { out } = await subSection({ sub: { phase: { delayMs: 4 } } });

      const text = JSON.stringify(out);
      expect(text).not.toMatch(/Invert subwoofer polarity/);
      expect(text).toMatch(/Reduce subwoofer delay by 4\.0 ms/);
    });

    it('recommends a polarity flip and no delay change for an inverted sub', async () => {
      const { section } = await subSection({ sub: { invertPolarity: true } });

      const analysis = section.data.analysis;
      expect(analysis.timing_recommendations.status).toBe('assessed');
      expect(Math.abs(analysis.timing_recommendations.adjustment_needed_ms)).toBeLessThan(0.3);
      expect(analysis.polarity_recommendation.invert_recommended).toBe(true);
      expect(section.data.phase_inversion.is_inverted).toBe(true);
      // A synthetic perfect cancellation is not reported as a 200+ dB improvement
      expect(analysis.summation_prediction.improvement_db).toBeLessThan(60);
    });

    it('recommends a polarity flip and the delay together for an inverted sub that is also 3 ms late', async () => {
      const { section } = await subSection({ sub: { invertPolarity: true, phase: { delayMs: 3 } } });

      const analysis = section.data.analysis;
      expect(analysis.timing_recommendations.adjustment_needed_ms).toBeCloseTo(-3, 0);
      expect(analysis.timing_recommendations.invert_polarity).toBe(true);
      expect(analysis.polarity_recommendation.invert_recommended).toBe(true);
    });

    describe('when the phase slope cannot resolve the whole cycle', () => {
      // A first-order sub roll-off against LR4 mains: the sub-minus-mains phase is
      // not a pure delay, and its slope falls between two settings that both
      // align phase at the crossover.
      const mismatched: SpeakerSetOptions = {
        sub: { lowpass: { frequencyHz: 80, order: 1, alignment: 'butterworth' } }
      };

      it('says the delay is ambiguous and gives the alternatives instead of one answer', async () => {
        const { section } = await subSection(mismatched);

        const analysis = section.data.analysis;
        const timing = analysis.timing_recommendations;
        expect(timing.status).toBe('ambiguous');
        expect(timing.optimal_delay_ms).toBeUndefined();
        expect(timing.adjustment_needed_ms).toBeUndefined();
        expect(timing.reason).toMatch(/verify/i);

        // The alternatives are cycle-equivalent: half a period apart with a polarity flip
        const alternatives = timing.alternatives as Alternative[];
        expect(alternatives.length).toBeGreaterThanOrEqual(2);
        const halfPeriodMs = 500 / analysis.crossover_analysis.detected_crossover_hz;
        const [first, second] = alternatives;
        const gap = Math.abs(first.adjustment_needed_ms - second.adjustment_needed_ms);
        expect(gap / halfPeriodMs).toBeCloseTo(Math.round(gap / halfPeriodMs), 1);

        // Polarity depends on which alternative is right, so no polarity verdict
        expect(analysis.polarity_recommendation.status).toBe('cannot_assess');
        expect(section.data.phase_inversion.status).toBe('cannot_assess');
        expect(analysis.summation_prediction.predicted_dip_after_optimization_db).toBeNull();

        expect(section.summary).toMatch(/ambiguous/i);
        for (const alternative of alternatives) {
          expect(section.summary).toContain(`${Math.abs(alternative.adjustment_needed_ms).toFixed(1)} ms`);
        }
      });

      it('does not present one delay as the action in rew_analyze_room or rew_optimize_room', async () => {
        const set = buildSpeakerSet(mismatched);
        const ids = await rew.ingestAll({ left: set.left, sub: set.sub! });

        const room = await rew.callOk('rew_analyze_room', { measurement_id: ids.left, sub_measurement_id: ids.sub });
        const roomText = JSON.stringify(room.top_recommendations);
        expect(roomText).not.toMatch(/(Add|Reduce) subwoofer delay by/);
        expect(roomText).not.toMatch(/Invert subwoofer polarity/);
        expect(room.overall_summary).toMatch(/ambiguous/i);

        const optimize = await rew.callOk('rew_optimize_room', {
          action: 'get_recommendation',
          measurement_id: ids.left,
          sub_measurement_id: ids.sub
        });
        const optimizeText = JSON.stringify(optimize);
        expect(optimizeText).not.toMatch(/(Add|Reduce) subwoofer delay by/);
        expect(optimizeText).not.toMatch(/phase flip/i);
      });
    });
  });

  // --------------------------------------------------------------------------
  // Reflections in a sub-only impulse response
  // --------------------------------------------------------------------------

  describe('rew_analyze_impulse on a sub-only impulse response', () => {
    const subOnly = [
      { name: '80 Hz 4th-order sub in a 0.4 s room', spec: { t60Seconds: 0.4, lowpass: { frequencyHz: 80 } } },
      {
        name: '120 Hz 8th-order sub with no room tail (filter ringing only)',
        spec: { t60Seconds: 0.4, tailLevelDb: -200, lowpass: { frequencyHz: 120, order: 8 } }
      }
    ];

    for (const { name, spec } of subOnly) {
      it(`reports no significant reflection from the sub's own ringing: ${name}`, async () => {
        const id = await rew.ingest(buildImpulseResponse(spec));

        const out = await rew.callOk('rew_analyze_impulse', { measurement_id: id });

        const reflections = out.early_reflections as Reflection[];
        expect(reflections.filter(r => r.severity === 'severe' || r.severity === 'significant')).toEqual([]);
        expect(['poor', 'short']).not.toContain(out.initial_time_delay_gap.assessment);
        expect(out.summary.primary_issues.join(' ')).not.toMatch(/ITD|severe/i);
        expect(out.reflection_search.band_limited).toBe(true);
        expect(out.reflection_search.method).toBe('envelope');
        expect(out.reflection_search.note).toMatch(/band-limited/i);
      });
    }

    it('still finds a real reflection on a sub beyond its own ringing', async () => {
      const id = await rew.ingest(
        buildImpulseResponse({
          t60Seconds: 0.4,
          tailLevelDb: -200,
          lowpass: { frequencyHz: 80 },
          reflections: [{ delayMs: 30, levelDb: -3 }]
        })
      );

      const out = await rew.callOk('rew_analyze_impulse', { measurement_id: id });

      const reflections = out.early_reflections as Reflection[];
      expect(reflections).toHaveLength(1);
      expect(reflections[0].delay_ms).toBeGreaterThan(28.5);
      expect(reflections[0].delay_ms).toBeLessThan(31.5);
      expect(reflections[0].level_relative_db).toBeGreaterThan(-4);
      expect(reflections[0].level_relative_db).toBeLessThan(-2);
    });
  });

  describe('rew_analyze_impulse on a full-range impulse response', () => {
    it('still finds real reflections at their delay and level', async () => {
      const id = await rew.ingest(
        buildImpulseResponse({
          t60Seconds: 0.4,
          tailLevelDb: -40,
          noiseFloorDb: -70,
          reflections: [
            { delayMs: 3, levelDb: -3 },
            { delayMs: 12, levelDb: -8 }
          ]
        })
      );

      const out = await rew.callOk('rew_analyze_impulse', { measurement_id: id });

      expect(out.reflection_search.band_limited).toBe(false);
      expect(out.reflection_search.method).toBe('samples');
      const reflections = out.early_reflections as Reflection[];
      expect(reflections).toHaveLength(2);
      expect(reflections[0].delay_ms).toBeCloseTo(3, 1);
      expect(reflections[0].level_relative_db).toBeCloseTo(-3, 0);
      expect(reflections[0].severity).toBe('severe');
      expect(reflections[1].delay_ms).toBeCloseTo(12, 1);
      expect(reflections[1].level_relative_db).toBeCloseTo(-8, 0);
      expect(out.initial_time_delay_gap.assessment).toBe('poor');
    });
  });
});
