/**
 * Ticket 08: recommendations built from structured issues.
 *
 * The recommendation generator receives each finding's frequency, depth, Q and
 * kind as data; the orchestrating analysis keeps each interpreter's own
 * severity, action and expected impact (category templates are a fallback);
 * the top-priority item is something to do.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildFrequencyResponse, nullAt, peakAt, startRewServer } from '../../test-support/index.js';
import type { RewTestServer, ToolJson } from '../../test-support/index.js';

/** A finding label used as if it were an action ("Deep null at 84 Hz", "Peak at 300 Hz (8 dB)"). */
const FINDING_LABEL = /^(deep null|sbir null|null|peak|modal peak|room mode)s? at \d/i;

describe('Ticket 08: recommendations built from structured issues', () => {
  let rew: RewTestServer;

  beforeEach(async () => {
    rew = await startRewServer();
  });

  afterEach(async () => {
    await rew.close();
  });

  describe('rew_analyze_room', () => {
    it('makes every recommendation, the top one first, an action rather than an issue label', async () => {
      const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(84, 15, 8)] }));
      const out = await rew.callOk('rew_analyze_room', { measurement_id: id });
      const recs = out.top_recommendations as ToolJson[];

      expect(recs.length).toBeGreaterThan(0);
      for (const rec of recs) {
        expect(typeof rec.finding).toBe('string');
        expect(rec.action).not.toBe(rec.finding);
        expect(rec.action).not.toMatch(FINDING_LABEL);
        expect(rec.expected_impact).not.toBe('Improvement depends on specific fix applied');
      }
      expect(recs[0].action).toMatch(/^(move|reposition|adjust|apply|try|check|add|reduce|invert|consider)\b/i);
    });

    it("keeps the interpreter's own expected impact instead of the category template", async () => {
      const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(84, 15, 8)] }));
      const out = await rew.callOk('rew_analyze_room', { measurement_id: id });
      const sbir = (out.top_recommendations as ToolJson[]).find(r => r.category === 'sbir');

      expect(sbir).toBeDefined();
      expect(sbir!.action).toMatch(/84 Hz/);
      // The peaks/nulls interpreter's own impact, not the generic 'sbir' template
      expect(sbir!.expected_impact).toMatch(/only avoided through repositioning/);
    });

    it("gives each recommendation its own finding's severity, not its section's", async () => {
      const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(100, 7, 8), peakAt(300, 12, 4)] }));
      const out = await rew.callOk('rew_analyze_room', { measurement_id: id });

      const nullIssue = (out.detected_issues.issues as ToolJson[]).find(
        i => i.kind === 'null' && Math.abs(i.frequency_hz / 100 - 1) < 0.05
      );
      expect(nullIssue).toBeDefined();
      expect(out.analysis_sections.peaks_nulls.severity).toBe('significant');
      expect(nullIssue!.severity).not.toBe('significant');

      const sbir = (out.top_recommendations as ToolJson[]).find(r => r.category === 'sbir');
      expect(sbir).toBeDefined();
      expect(sbir!.severity).toBe(nullIssue!.severity);

      const peak = (out.top_recommendations as ToolJson[]).find(r => r.category === 'peak');
      expect(peak).toBeDefined();
      expect(peak!.severity).toBe('significant');
      // The peak's own impact, not the "treatment or EQ" template
      expect(peak!.expected_impact).toMatch(/parametric EQ cuts/);
    });

    it("keeps an 'unfixable' finding's own impact text and promises no dB improvement", async () => {
      const id = await rew.ingest(buildFrequencyResponse({}));
      const out = await rew.callOk('rew_analyze_room', {
        measurement_id: id,
        room_dimensions: { length: 30, width: 12, height: 8, unit: 'ft' }
      });
      const unfixable = (out.top_recommendations as ToolJson[]).filter(r => r.fixability === 'unfixable');

      expect(unfixable.length).toBeGreaterThan(0);
      for (const rec of unfixable) {
        expect(rec.expected_impact).not.toMatch(/\d\s*dB/);
        expect(rec.expected_impact).toMatch(/informational only/i);
      }
      const gap = unfixable.find(r => r.category === 'room_modes');
      expect(gap).toBeDefined();
      expect(gap!.expected_impact).toMatch(/uneven bass response/);
      expect(gap!.severity).toBe('significant');
    });
  });

  describe('rew_optimize_room get_recommendation', () => {
    it('builds the recommendation from the detected issue as data', async () => {
      const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(84, 15, 8)] }));
      const out = await rew.callOk('rew_optimize_room', { action: 'get_recommendation', measurement_id: id });

      const detected = (out.detected_issues.issues as ToolJson[]).find(i => i.kind === 'null');
      expect(detected).toBeDefined();
      const rec = out.recommendation;
      expect(rec.finding).toEqual(detected);
      // The exact detected frequency, not a whole number parsed back out of text
      expect(rec.issue_frequency_hz).toBe(detected!.frequency_hz);
      expect(rec.issue_severity).toBe(detected!.severity);
      expect(rec.action).toMatch(/84 Hz/);
    });

    it('reports no issue frequency for a finding that has none, instead of a default', async () => {
      const left = buildFrequencyResponse({ levelDb: 75, speakerId: 'L' });
      const right = buildFrequencyResponse({ levelDb: 71, speakerId: 'R' });
      const main = buildFrequencyResponse({});
      const [mainId, leftId, rightId] = [await rew.ingest(main), await rew.ingest(left), await rew.ingest(right)];

      const out = await rew.callOk('rew_optimize_room', {
        action: 'get_recommendation',
        measurement_id: mainId,
        left_measurement_id: leftId,
        right_measurement_id: rightId
      });

      expect(out.recommendation.issue_category).toBe('lr_symmetry');
      expect(out.recommendation).not.toHaveProperty('issue_frequency_hz');
      expect(out.recommendation).not.toHaveProperty('finding');
    });
  });
});
