/**
 * Ticket 10: evidence-graded causes.
 *
 * Each peak or null carries candidate causes, each with a grade derived from
 * the inputs present, and the advice follows from that grade
 * (docs/guardrails.md, "Never Claim Certainty About Causes").
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildFrequencyResponse, nullAt, peakAt, startRewServer } from '../../test-support/index.js';
import type { RewTestServer, ToolJson } from '../../test-support/index.js';

const SPEED_OF_SOUND_FT_S = 343 / 0.3048;
const METRES_PER_FOOT = 0.3048;

/** A room whose length axial mode #2 sits exactly at 86.2 Hz (343 / 86.2 m long). */
const MODE_HZ = 86.2;
const ROOM_M = { length: 343 / MODE_HZ, width: 3.05, height: 2.44, unit: 'm' } as const;
const ROOM_FT = {
  length: ROOM_M.length / METRES_PER_FOOT,
  width: ROOM_M.width / METRES_PER_FOOT,
  height: ROOM_M.height / METRES_PER_FOOT,
  unit: 'ft'
} as const;

/** Certainty wording the guardrails forbid for an unconfirmed cause. */
const ASSERTED_BOUNDARY = /move (the )?(speaker|monitors?) away from (the )?boundary/i;

let rew: RewTestServer;

beforeAll(async () => {
  rew = await startRewServer();
});

afterAll(async () => {
  await rew.close();
});

function near(frequencyHz: number, targetHz: number, fraction = 0.05): boolean {
  return Math.abs(frequencyHz - targetHz) / targetHz <= fraction;
}

/** The analyze_room recommendation about the feature near `hz`. */
function recNear(out: ToolJson, kind: 'peak' | 'null', hz: number): ToolJson | undefined {
  return (out.top_recommendations as ToolJson[]).find(
    r => r.feature?.kind === kind && near(r.feature.frequency_hz, hz)
  );
}

function candidate(causes: ToolJson, cause: string): ToolJson | undefined {
  return (causes.candidates as ToolJson[]).find(c => c.cause === cause);
}

describe('ticket 10: evidence-graded causes', () => {
  describe('without boundary-distance evidence, SBIR is at most possible', () => {
    it.each([84, 150])('a narrow %d Hz null: SBIR possible, alternatives listed, advice worded as possible', async hz => {
      const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(hz, 15, 12)] }));

      const room = await rew.callOk('rew_analyze_room', { measurement_id: id });
      const rec = recNear(room, 'null', hz);
      expect(rec, 'a recommendation for the null').toBeDefined();
      const sbir = candidate(rec!.causes, 'sbir');
      expect(sbir).toBeDefined();
      expect(sbir!.grade).toBe('possible');
      // More than one cause fits: the room mode is listed too
      expect(candidate(rec!.causes, 'room_mode')?.grade).toBe('possible');
      // The quarter-wave figure stays information
      expect(sbir!.quarter_wave_distance.feet).toBeCloseTo(SPEED_OF_SOUND_FT_S / (4 * rec!.feature.frequency_hz), 1);
      expect(sbir!.evidence).toMatch(/would produce a null/);
      expect(rec!.action).not.toMatch(ASSERTED_BOUNDARY);
      expect(rec!.action).toMatch(/possible/i);
      expect(rec!.action).not.toMatch(/\d+(\.\d+)? ft/);

      const opt = await rew.callOk('rew_optimize_room', { action: 'get_recommendation', measurement_id: id });
      expect(opt.recommendation.causes.candidates.every((c: ToolJson) => c.grade !== 'likely' || c.cause === 'room_mode')).toBe(true);
      expect(candidate(opt.recommendation.causes, 'sbir')?.grade).toBe('possible');
      expect(opt.recommendation.action).not.toMatch(ASSERTED_BOUNDARY);
      expect(opt.recommendation.confidence).not.toBe('high');

      const modes = await rew.callOk('rew_analyze_room_modes', { measurement_id: id });
      const detectedNull = (modes.detected_nulls as ToolJson[]).find(n => near(n.frequency_hz, hz));
      expect(candidate(detectedNull!.causes, 'sbir')?.grade).toBe('possible');
      for (const r of modes.summary.recommended_priority as ToolJson[]) {
        expect(r.action).not.toMatch(ASSERTED_BOUNDARY);
      }
    });
  });

  describe('with room dimensions, a null on an axial mode', () => {
    // The match with the length mode is not informative in this room, so (comparison-findings
    // ticket 08) the mode is listed but nothing says repositioning the speaker may not move it.
    it('lists the length mode alongside SBIR, without saying repositioning the speaker may not move it (rew_analyze_room, feet)', async () => {
      const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(MODE_HZ, 15, 8)] }));
      const out = await rew.callOk('rew_analyze_room', { measurement_id: id, room_dimensions: ROOM_FT });
      const rec = recNear(out, 'null', MODE_HZ);
      expect(rec).toBeDefined();

      const mode = candidate(rec!.causes, 'room_mode');
      expect(mode).toBeDefined();
      expect(mode!.mode).toMatchObject({ mode_type: 'axial', dimension: 'Length', order: 2 });
      expect(mode!.mode.frequency_hz).toBeCloseTo(MODE_HZ, 1);
      expect(mode!.mode.correlation).toBe('not_informative');
      expect(candidate(rec!.causes, 'sbir')?.grade).toBe('possible');
      expect(rec!.causes.speaker_move_may_not_move_it).toBe(false);
      expect(rec!.causes.transition_basis).toBe('schroeder');

      expect(rec!.action).not.toMatch(/repositioning the speaker may not move it/i);
      expect(rec!.action).toMatch(/moving the listening position/i);
      expect(rec!.action).not.toMatch(ASSERTED_BOUNDARY);
      expect(rec!.action).not.toMatch(/3\.3 ft/);
    });

    it('does the same in rew_optimize_room (feet) and rew_analyze_room_modes (metres)', async () => {
      const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(MODE_HZ, 15, 8)] }));

      const opt = await rew.callOk('rew_optimize_room', {
        action: 'get_recommendation',
        measurement_id: id,
        room_dimensions: ROOM_FT
      });
      const rec = opt.recommendation;
      expect(near(rec.finding.frequency_hz, MODE_HZ)).toBe(true);
      expect(candidate(rec.causes, 'room_mode')?.mode).toMatchObject({ dimension: 'Length', order: 2 });
      expect(candidate(rec.causes, 'sbir')).toBeDefined();
      expect(rec.action).not.toMatch(/repositioning the speaker may not move it/i);
      expect(rec.action).toMatch(/moving the listening position/i);

      const modes = await rew.callOk('rew_analyze_room_modes', { measurement_id: id, room_dimensions: ROOM_M });
      const detectedNull = (modes.detected_nulls as ToolJson[]).find(n => near(n.frequency_hz, MODE_HZ));
      expect(detectedNull.mode_correlation_assessment).toBeDefined();
      expect(candidate(detectedNull.causes, 'room_mode')?.mode).toMatchObject({ dimension: 'Length', order: 2 });
      expect(candidate(detectedNull.causes, 'sbir')).toBeDefined();
      const nullRec = (modes.summary.recommended_priority as ToolJson[]).find(r => /^Null at 86/.test(r.issue));
      expect(nullRec.action).not.toMatch(/repositioning the speaker may not move it/i);
    });
  });

  describe('boundary and placement causes only below the transition frequency', () => {
    it('does not attribute a 2.2 kHz peak to boundary gain (rew_optimize_room)', async () => {
      const id = await rew.ingest(buildFrequencyResponse({ features: [peakAt(2200, 10, 4)] }));
      const out = await rew.callOk('rew_optimize_room', { action: 'get_recommendation', measurement_id: id });
      const rec = out.recommendation;

      expect(near(rec.finding.frequency_hz, 2200)).toBe(true);
      expect(rec.causes.region).toBe('above_transition');
      expect(rec.causes.transition_frequency_hz).toBe(300);
      const kinds = (rec.causes.candidates as ToolJson[]).map(c => c.cause);
      expect(kinds).not.toContain('boundary_gain');
      expect(kinds).not.toContain('sbir');
      expect(kinds).not.toContain('room_mode');
      expect(kinds).toEqual(expect.arrayContaining(['speaker_response', 'reflection']));
      expect(rec.reason).not.toMatch(/boundary/i);
      expect(rec.action).not.toMatch(/boundary|wall/i);
      expect(rec.action).toMatch(/EQ/);
    });

    it('does not attribute a 2.2 kHz peak to boundary gain (rew_analyze_room)', async () => {
      const id = await rew.ingest(buildFrequencyResponse({ features: [peakAt(2200, 12, 4)] }));
      const out = await rew.callOk('rew_analyze_room', { measurement_id: id });
      const rec = recNear(out, 'peak', 2200);
      expect(rec).toBeDefined();
      expect(rec!.action).not.toMatch(/boundary|wall/i);
      expect((rec!.causes.candidates as ToolJson[]).map(c => c.cause)).not.toContain('boundary_gain');
    });

    it('still offers boundary reinforcement as a possible cause of a low-frequency peak', async () => {
      const id = await rew.ingest(buildFrequencyResponse({ features: [peakAt(120, 10, 4)] }));
      const out = await rew.callOk('rew_optimize_room', { action: 'get_recommendation', measurement_id: id });
      const gain = candidate(out.recommendation.causes, 'boundary_gain');
      expect(gain?.grade).toBe('possible');
    });

    it("uses the room's Schroeder frequency as the transition when dimensions are known", async () => {
      // Schroeder frequency of this ~29.6 m³ room at RT60 0.3 s is about 200 Hz.
      const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(250, 12, 8)] }));
      const without = await rew.callOk('rew_optimize_room', { action: 'get_recommendation', measurement_id: id });
      expect(candidate(without.recommendation.causes, 'sbir')).toBeDefined();

      const withDims = await rew.callOk('rew_optimize_room', {
        action: 'get_recommendation',
        measurement_id: id,
        room_dimensions: ROOM_FT
      });
      const causes = withDims.recommendation.causes;
      expect(causes.transition_basis).toBe('schroeder');
      expect(causes.transition_frequency_hz).toBeLessThan(250);
      expect(causes.region).toBe('above_transition');
      expect(candidate(causes, 'sbir')).toBeUndefined();
      expect(withDims.recommendation.action).not.toMatch(/wall|boundary/i);
    });
  });

  describe('left/right level offset', () => {
    const TOE_IN_OR_REFLECTION = /toe-in|reflection|boundar/i;

    async function offsetPair(leftDb: number, rightDb: number): Promise<[string, string, string]> {
      const main = await rew.ingest(buildFrequencyResponse({}));
      const left = await rew.ingest(buildFrequencyResponse({ levelDb: leftDb, speakerId: 'L' }));
      const right = await rew.ingest(buildFrequencyResponse({ levelDb: rightDb, speakerId: 'R' }));
      return [main, left, right];
    }

    it('recommends a level trim for a constant 3 dB offset (rew_analyze_room)', async () => {
      const [main, left, right] = await offsetPair(78, 75);
      const out = await rew.callOk('rew_analyze_room', {
        measurement_id: main,
        left_measurement_id: left,
        right_measurement_id: right
      });

      const lr = (out.top_recommendations as ToolJson[]).filter(r => r.category === 'lr_symmetry');
      expect(lr.length).toBeGreaterThan(0);
      expect(lr[0].action).toMatch(/trim the left/i);
      expect(lr[0].action).toMatch(/3\.0 dB/);
      expect(lr[0].fixability).toBe('settings');
      for (const rec of lr) expect(rec.action).not.toMatch(TOE_IN_OR_REFLECTION);
      expect(out.analysis_sections.lr_symmetry.data.level_offset.offset_db).toBeCloseTo(3, 1);
      expect(out.overall_summary).toMatch(/level trim/);
      expect(out.overall_summary).not.toMatch(/speaker positioning requires attention/);
    });

    it('recommends a level trim for a constant 3 dB offset (rew_optimize_room)', async () => {
      const [main, left, right] = await offsetPair(75, 78);
      const out = await rew.callOk('rew_optimize_room', {
        action: 'get_recommendation',
        measurement_id: main,
        left_measurement_id: left,
        right_measurement_id: right
      });

      expect(out.recommendation.issue_category).toBe('lr_symmetry');
      expect(out.recommendation.action).toMatch(/trim the right/i);
      expect(out.recommendation.action).toMatch(/3\.0 dB/);
      expect(out.recommendation.action).not.toMatch(TOE_IN_OR_REFLECTION);
      expect(out.total_issues).toBe(1);
    });

    it('treats a frequency-dependent difference as a placement question, not a trim', async () => {
      const main = await rew.ingest(buildFrequencyResponse({}));
      const left = await rew.ingest(buildFrequencyResponse({ speakerId: 'L' }));
      const right = await rew.ingest(buildFrequencyResponse({ speakerId: 'R', features: [peakAt(100, 6, 1)] }));
      const out = await rew.callOk('rew_optimize_room', {
        action: 'get_recommendation',
        measurement_id: main,
        left_measurement_id: left,
        right_measurement_id: right
      });

      expect(out.recommendation.issue_category).toBe('lr_symmetry');
      expect(out.recommendation.action).not.toMatch(/trim/i);
      expect(out.recommendation.action).toMatch(/placement/i);
    });
  });

  describe('GLM is named only for a GLM user', () => {
    it('gives GLM-neutral peak and null advice when GLM is not declared', async () => {
      const id = await rew.ingest(buildFrequencyResponse({ features: [peakAt(120, 12, 4), nullAt(84, 15, 8)] }));
      const out = await rew.callOk('rew_analyze_room', { measurement_id: id });
      const recs = out.top_recommendations as ToolJson[];
      expect(recs.length).toBeGreaterThan(0);
      for (const rec of recs) {
        expect(rec.action).not.toMatch(/GLM/);
        expect(rec.expected_impact).not.toMatch(/GLM/);
      }
      expect(out.analysis_sections.peaks_nulls.summary).not.toMatch(/GLM/);
      expect(recNear(out, 'peak', 120)!.action).toMatch(/EQ cut/);
    });

    it('may name GLM when the caller declares it in use', async () => {
      const id = await rew.ingest(buildFrequencyResponse({ features: [peakAt(120, 12, 4)] }));
      const out = await rew.callOk('rew_analyze_room', { measurement_id: id, glm_in_use: true });
      expect(recNear(out, 'peak', 120)!.action).toMatch(/GLM/);
    });
  });
});
