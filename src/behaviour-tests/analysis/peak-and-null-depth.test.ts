/**
 * Ticket 05: peaks and nulls reported at true depth.
 *
 * Detection reports a feature at the depth a user sees on the REW graph (the
 * baseline excludes the feature itself), finds broad features, is stable under
 * ripple, says when Q cannot be measured, and warns when the export is too
 * coarse to resolve narrow features. The fixture ground truth is the arbiter.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildFrequencyResponse, nullAt, peakAt, startRewServer } from '../../test-support/index.js';
import type { FrequencyResponseSpec, RewTestServer, ToolJson } from '../../test-support/index.js';

interface ReportedIssue {
  kind: 'peak' | 'null';
  frequency_hz: number;
  magnitude_db: number;
  q_factor: number | 'undetermined';
  severity: string;
}

let rew: RewTestServer;

beforeEach(async () => {
  rew = await startRewServer();
});

afterEach(async () => {
  await rew.close();
});

/** Ingest `spec` and return the issue list `rew_analyze_room` reports for it. */
async function issueListFor(spec: FrequencyResponseSpec): Promise<ToolJson> {
  const id = await rew.ingest(buildFrequencyResponse(spec));
  const room = await rew.callOk('rew_analyze_room', { measurement_id: id });
  return room.detected_issues;
}

/** Issues of `kind` within ±`octaves` of `frequencyHz`. */
function near(list: ToolJson, kind: 'peak' | 'null', frequencyHz: number, octaves = 0.5): ReportedIssue[] {
  return (list.issues as ReportedIssue[]).filter(
    i => i.kind === kind && Math.abs(Math.log2(i.frequency_hz / frequencyHz)) <= octaves
  );
}

const relativeError = (reported: number, truth: number): number => Math.abs(reported / truth - 1);

describe('Ticket 05: true-depth peaks and nulls', () => {
  it('detects a broad 10 dB peak with Q of 2 at its depth', async () => {
    const list = await issueListFor({ features: [peakAt(50, 10, 2)] });

    const peaks = near(list, 'peak', 50);
    expect(peaks).toHaveLength(1);
    expect(relativeError(peaks[0].frequency_hz, 50)).toBeLessThan(0.03);
    expect(Math.abs(peaks[0].magnitude_db - 10)).toBeLessThanOrEqual(1);
    expect(relativeError(peaks[0].q_factor as number, 2)).toBeLessThan(0.15);
  });

  it('detects a very broad 10 dB peak with Q of 1, both near the bottom of the data and mid-band', async () => {
    for (const frequencyHz of [50, 500]) {
      const list = await issueListFor({ features: [peakAt(frequencyHz, 10, 1)] });

      const peaks = near(list, 'peak', frequencyHz);
      expect(peaks, `peak at ${frequencyHz} Hz`).toHaveLength(1);
      expect(relativeError(peaks[0].frequency_hz, frequencyHz)).toBeLessThan(0.05);
      // A Q=1 feature's skirts reach two octaves out; it reads within 2 dB, at least 'moderate'.
      expect(Math.abs(peaks[0].magnitude_db - 10)).toBeLessThanOrEqual(2);
      expect(['moderate', 'significant']).toContain(peaks[0].severity);
    }
  });

  it('reports a 15 dB, Q=8 null within 1 dB of 15 dB, with its Q', async () => {
    for (const frequencyHz of [84, 120]) {
      const list = await issueListFor({ features: [nullAt(frequencyHz, 15, 8)] });

      const nulls = near(list, 'null', frequencyHz);
      expect(nulls, `null at ${frequencyHz} Hz`).toHaveLength(1);
      expect(relativeError(nulls[0].frequency_hz, frequencyHz)).toBeLessThan(0.01);
      expect(Math.abs(nulls[0].magnitude_db - 15)).toBeLessThanOrEqual(1);
      expect(nulls[0].severity).toBe('significant');
      expect(relativeError(nulls[0].q_factor as number, 8)).toBeLessThan(0.1);
    }
  });

  it('reports the broad 12 dB dip at 83 Hz at its depth, not a third of it', async () => {
    const list = await issueListFor({ features: [nullAt(83, 12, 2)] });

    const nulls = near(list, 'null', 83);
    expect(nulls).toHaveLength(1);
    expect(Math.abs(nulls[0].magnitude_db - 12)).toBeLessThanOrEqual(1);
    expect(nulls[0].severity).toBe('significant');
  });

  it('reports a 12 dB, Q=3 peak with 1.5 dB ripple once, near its frequency, with a Q of the right order', async () => {
    for (const phaseDeg of [0, 90, 180, 270]) {
      for (const frequencyHz of [60, 200]) {
        const label = `${frequencyHz} Hz, ripple phase ${phaseDeg}°`;
        const list = await issueListFor({
          features: [peakAt(frequencyHz, 12, 3)],
          ripple: { amplitudeDb: 1.5, phaseDeg }
        });

        const peaks = near(list, 'peak', frequencyHz, 1);
        expect(peaks, label).toHaveLength(1);
        expect(relativeError(peaks[0].frequency_hz, frequencyHz), label).toBeLessThan(0.04);
        expect(Math.abs(peaks[0].magnitude_db - 12), label).toBeLessThanOrEqual(2);
        expect(peaks[0].q_factor, label).toBeGreaterThan(1.5);
        expect(peaks[0].q_factor, label).toBeLessThan(6);
        // The ripple itself (±1.5 dB) is not reported as features.
        expect(list.issues, label).toHaveLength(1);
      }
    }
  });

  it("reports Q as 'undetermined' when a half-depth point is not inside the data", async () => {
    // A broad null whose lower half-depth point (~37 Hz) lies below the 40 Hz start of the data.
    const list = await issueListFor({ startHz: 40, features: [nullAt(60, 10, 1)] });

    const nulls = near(list, 'null', 60);
    expect(nulls).toHaveLength(1);
    expect(nulls[0].q_factor).toBe('undetermined');

    // The same null with data down to 20 Hz has a measurable Q.
    const full = await issueListFor({ features: [nullAt(60, 10, 1)] });
    expect(typeof near(full, 'null', 60)[0].q_factor).toBe('number');
  });

  it('does not invent peaks or nulls on a flat response, a tilt, or a speaker roll-off', async () => {
    const smooth: Record<string, FrequencyResponseSpec> = {
      flat: {},
      'flat with 0.3 dB noise': { noise: { stdDb: 0.3, seed: 7 } },
      'gentle tilt': { tiltDbPerOctave: -1.5 },
      'rising tilt': { tiltDbPerOctave: 1 },
      'highpass (mains roll-off)': { highpass: { frequencyHz: 40 } },
      'second-order highpass': { highpass: { frequencyHz: 80, order: 2, alignment: 'butterworth' } },
      'lowpass (subwoofer)': { endHz: 500, lowpass: { frequencyHz: 80 } },
      'band-limited speaker': { highpass: { frequencyHz: 50 }, lowpass: { frequencyHz: 5000 } }
    };

    for (const [label, spec] of Object.entries(smooth)) {
      const list = await issueListFor(spec);
      expect(list.issues, label).toEqual([]);
    }
  });

  it('computes points per octave at ingest and warns below 24 that peaks may be missed', async () => {
    const coarse = buildFrequencyResponse({ pointsPerOctave: 12, features: [nullAt(84, 15, 8)] });
    const ingest = await rew.callOk('rew_ingest_measurement', {
      file_contents: coarse.text,
      metadata: coarse.metadata
    });
    expect(ingest.summary.points_per_octave).toBe(12);
    expect(ingest.data_quality.warnings.map((w: { type: string }) => w.type)).toContain('peaks_may_be_missed');

    const id = ingest.measurement_id as string;
    const room = await rew.callOk('rew_analyze_room', { measurement_id: id });
    const modes = await rew.callOk('rew_analyze_room_modes', { measurement_id: id });
    const recommendation = await rew.callOk('rew_optimize_room', { action: 'get_recommendation', measurement_id: id });
    for (const output of [room, modes, recommendation]) {
      expect(output.detected_issues.points_per_octave).toBe(12);
      expect(output.detected_issues.peaks_may_be_missed).toBe(true);
      expect(output.detected_issues.resolution_warning).toMatch(/peaks may be missed/i);
    }

    // At 48 points per octave there is no warning.
    const fine = buildFrequencyResponse({ features: [nullAt(84, 15, 8)] });
    const fineIngest = await rew.callOk('rew_ingest_measurement', { file_contents: fine.text, metadata: fine.metadata });
    expect(fineIngest.summary.points_per_octave).toBe(48);
    expect(fineIngest.data_quality.warnings.map((w: { type: string }) => w.type)).not.toContain('peaks_may_be_missed');
    const fineRoom = await rew.callOk('rew_analyze_room', { measurement_id: fineIngest.measurement_id });
    expect(fineRoom.detected_issues.peaks_may_be_missed).toBe(false);
    expect(fineRoom.detected_issues.resolution_warning).toBeUndefined();
  });
});
