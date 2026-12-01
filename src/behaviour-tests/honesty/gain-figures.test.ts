/**
 * Comparison-findings ticket 11: gain figures are sourced or removed.
 *
 * No tool output states an expected improvement in dB that was not derived
 * from the measurement, and the boundary-gain sentence gives the pressure
 * figure (up to +6 dB per nearby boundary, up to +18 dB in a corner), not the
 * sound-power one.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildFrequencyResponse,
  buildImpulseResponse,
  buildSpeakerSet,
  nullAt,
  peakAt,
  startRewServer
} from '../../test-support/index.js';
import type { RewTestServer, ToolJson } from '../../test-support/index.js';

/** A fixed dB range such as "3-6 dB", "6–10 dB" or "3-6" before " dB". */
const FIXED_RANGE_DB = /\d+(\.\d+)?\s*[-–]\s*\d+(\.\d+)?\s*dB/;

/** A room whose length axial mode #1 sits at 42.9 Hz and #2 at 85.75 Hz. */
const MODE_HZ = 85.75;
const ROOM = { length: 343 / MODE_HZ, width: 3.05, height: 2.44, unit: 'm' } as const;

let rew: RewTestServer;

beforeAll(async () => {
  rew = await startRewServer();
});

afterAll(async () => {
  await rew.close();
});

describe('cf-11: gain figures are sourced or removed', () => {
  describe('rew_optimize_room subwoofer recommendation', () => {
    async function invertedSubRecommendation(): Promise<{ rec: ToolJson; polarity: ToolJson }> {
      const set = buildSpeakerSet({ sub: { invertPolarity: true } });
      const ids = await rew.ingestAll({ left: set.left, sub: set.sub! });
      const out = await rew.callOk('rew_optimize_room', {
        action: 'get_recommendation',
        measurement_id: ids.left,
        sub_measurement_id: ids.sub
      });
      const room = await rew.callOk('rew_analyze_room', { measurement_id: ids.left, sub_measurement_id: ids.sub });
      return {
        rec: out.recommendation,
        polarity: room.analysis_sections.sub_integration.data.analysis.polarity_recommendation
      };
    }

    it('gives the pressure figure for boundary loading: up to 6 dB per boundary, up to 18 dB in a corner, less in a real room', async () => {
      const { rec } = await invertedSubRecommendation();

      expect(rec.issue_category).toBe('sub_integration');
      expect(rec.boundary_loading).toMatch(/up to 6 dB for each nearby boundary/);
      expect(rec.boundary_loading).toMatch(/up to 18 dB in a corner/);
      expect(rec.boundary_loading).toMatch(/less in a real room/);
      expect(rec.boundary_loading).not.toMatch(/\+3 ?dB per boundary/);
      expect(rec.boundary_loading).not.toMatch(/\+9 ?dB/);
    });

    it('keeps the phase-flip improvement computed from the measurement and states its source', async () => {
      const { rec, polarity } = await invertedSubRecommendation();

      expect(polarity.invert_recommended).toBe(true);
      const expected = (polarity.expected_improvement_db as number).toFixed(1);
      expect(rec.phase_suggestion).toContain(`${expected} dB`);
      expect(rec.phase_suggestion).toMatch(/computed from these measurements/);
      expect(rec.phase_suggestion).not.toMatch(FIXED_RANGE_DB);
    });
  });

  describe('rew_analyze_impulse reflection treatment', () => {
    it.each([
      ['severe', -2],
      ['significant', -8]
    ])('a %s reflection states no fixed reduction', async (_label, levelDb) => {
      const ir = buildImpulseResponse({
        t60Seconds: 0.3,
        tailLevelDb: -60,
        noiseFloorDb: -90,
        durationSeconds: 0.5,
        reflections: [{ delayMs: 3, levelDb }]
      });
      const id = await rew.ingest(ir);
      const out = await rew.callOk('rew_analyze_impulse', { measurement_id: id });

      const reflections = out.early_reflections as ToolJson[];
      expect(reflections.length).toBeGreaterThan(0);
      for (const r of reflections) {
        expect(r.suggested_treatment.expected_reduction_db).not.toMatch(FIXED_RANGE_DB);
        expect(r.suggested_treatment.expected_reduction_db).toMatch(/cannot be predicted from this measurement/);
      }
    });
  });

  describe('room-mode, null and sub advice carries no fixed dB range', () => {
    it('rew_analyze_room and rew_optimize_room with a modal peak, a null and a sub', async () => {
      const set = buildSpeakerSet({
        left: { features: [peakAt(MODE_HZ, 10, 6), peakAt(2 * MODE_HZ, 9, 6), nullAt(120, 14, 8)] }
      });
      const ids = await rew.ingestAll({ left: set.left, sub: set.sub! });

      for (const args of [
        { measurement_id: ids.left },
        { measurement_id: ids.left, room_dimensions: ROOM },
        { measurement_id: ids.left, sub_measurement_id: ids.sub, room_dimensions: ROOM }
      ]) {
        const room = await rew.callOk('rew_analyze_room', args);
        expect(JSON.stringify(room)).not.toMatch(FIXED_RANGE_DB);
        const optimize = await rew.callOk('rew_optimize_room', { action: 'get_recommendation', ...args });
        expect(JSON.stringify(optimize)).not.toMatch(FIXED_RANGE_DB);
      }
    });

    it('rew_analyze_room_modes with mode clusters and modal peaks', async () => {
      const id = await rew.ingest(buildFrequencyResponse({
        features: [peakAt(MODE_HZ / 2, 12, 6), peakAt(MODE_HZ, 12, 6), peakAt(2 * MODE_HZ, 10, 6)]
      }));
      const out = await rew.callOk('rew_analyze_room_modes', { measurement_id: id, room_dimensions: ROOM });
      expect(JSON.stringify(out)).not.toMatch(FIXED_RANGE_DB);
    });

    it('rew_interpret_with_glm_context with a deep low-frequency null', async () => {
      const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(MODE_HZ / 2, 15, 6)] }));
      const out = await rew.callOk('rew_interpret_with_glm_context', { measurement_id: id });
      expect(JSON.stringify(out)).not.toMatch(FIXED_RANGE_DB);
    });
  });
});
