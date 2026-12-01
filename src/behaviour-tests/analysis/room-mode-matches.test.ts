/**
 * Ticket 09: room-mode matches that mean something.
 *
 * A peak reported as "matching a room mode" must be unlikely to be a chance
 * match, and the mode-distribution rating must tell a well-proportioned room
 * from a poor one. All dimensions here go to `rew_analyze_room_modes`, which
 * are in metres (`room_dimensions` with `unit: 'm'`).
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildFrequencyResponse, peakAt, startRewServer } from '../../test-support/index.js';
import type { RewTestServer, ToolJson } from '../../test-support/index.js';

type Room = { length: number; width: number; height: number };

const ROOMS: Record<string, Room> = {
  // Louden 1:1.4:1.9 with a 2.4 m ceiling
  louden: { length: 4.56, width: 3.36, height: 2.4 },
  medium: { length: 5, width: 4, height: 2.5 },
  large: { length: 7.3, width: 5.2, height: 2.9 },
  cube: { length: 3, width: 3, height: 3 }
};

const CONFIDENCE_RANK: Record<string, number> = { uncertain: 0, low: 1, medium: 2, high: 3 };
const QUALITY_RANK: Record<string, number> = { poor: 0, fair: 1, good: 2 };

let rew: RewTestServer;

beforeAll(async () => {
  rew = await startRewServer();
});

afterAll(async () => {
  await rew.close();
});

function peakResponse(frequencyHz: number) {
  return buildFrequencyResponse({ features: [peakAt(frequencyHz, 9, 8)], endHz: 2000 });
}

async function analyse(measurementId: string, room: Room): Promise<ToolJson> {
  return rew.callOk('rew_analyze_room_modes', {
    measurement_id: measurementId,
    room_dimensions: { ...room, unit: 'm' }
  });
}

/** The detected peak closest to `frequencyHz` (within 5%), or undefined. */
function peakNear(result: ToolJson, frequencyHz: number): ToolJson | undefined {
  const near = (result.detected_peaks as ToolJson[])
    .filter(p => Math.abs(p.frequency_hz - frequencyHz) / frequencyHz <= 0.05)
    .sort((a, b) => Math.abs(a.frequency_hz - frequencyHz) - Math.abs(b.frequency_hz - frequencyHz));
  return near[0];
}

async function peakInRoom(frequencyHz: number, room: Room): Promise<{ result: ToolJson; peak: ToolJson }> {
  const id = await rew.ingest(peakResponse(frequencyHz));
  const result = await analyse(id, room);
  const peak = peakNear(result, frequencyHz);
  expect(peak, `peak at ${frequencyHz} Hz detected`).toBeDefined();
  return { result, peak };
}

describe('ticket 09: room-mode matches', () => {
  it('rarely reports a mode match for an arbitrary frequency (measured chance-match rate)', async () => {
    // Log sweep 25–290 Hz with a step unrelated to any room's mode spacing.
    const frequencies: number[] = [];
    for (let f = 25; f <= 290; f *= 1.083) frequencies.push(Number(f.toFixed(2)));

    let total = 0;
    let matched = 0;
    let totalAbove80 = 0;
    let matchedAbove80 = 0;

    for (const f of frequencies) {
      const id = await rew.ingest(peakResponse(f));
      for (const room of Object.values(ROOMS)) {
        const result = await analyse(id, room);
        const peak = peakNear(result, f);
        expect(peak, `peak at ${f} Hz detected`).toBeDefined();
        // Every peak says what the correlation found, including "not informative".
        expect(['matched', 'no_mode_nearby', 'not_informative']).toContain(
          peak.mode_correlation_assessment.status
        );
        const isMatch = peak.mode_correlation !== undefined;
        expect(isMatch).toBe(peak.mode_correlation_assessment.status === 'matched');
        total++;
        if (isMatch) matched++;
        if (f >= 80) {
          totalAbove80++;
          if (isMatch) matchedAbove80++;
        }
      }
    }

    // The frequencies were chosen without reference to the rooms, so every
    // reported match is a chance match. The old ±5% all-mode-type correlation
    // matched 95–100% of frequencies in 80–300 Hz.
    expect(total).toBeGreaterThan(100);
    expect(matched / total).toBeLessThanOrEqual(0.1);
    expect(matchedAbove80 / totalAbove80).toBeLessThanOrEqual(0.1);
  }, 60_000);

  it('reports a peak on an isolated low axial mode as a match, with its chance probability', async () => {
    // 5 x 4 x 2.5 m: first length mode 343 / (2 * 5) = 34.3 Hz
    const { peak } = await peakInRoom(34.3, ROOMS.medium);

    expect(peak.mode_correlation).toMatchObject({ mode_type: 'axial', dimension: 'Length', order: 1 });
    expect(peak.mode_correlation.chance_match_probability).toBeLessThanOrEqual(0.1);
    expect(peak.mode_correlation_assessment.status).toBe('matched');
    expect(peak.classification.type).toContain('Room mode');
    expect(peak.classification.confidence).toBe(peak.mode_correlation.confidence);
  });

  it('says correlation is not informative where mode density makes any match likely', async () => {
    // 5 x 4 x 2.5 m: fifth length mode at 171.5 Hz, among many neighbouring modes
    const { peak, result } = await peakInRoom(171.5, ROOMS.medium);

    expect(peak.mode_correlation).toBeUndefined();
    expect(peak.mode_correlation_assessment.status).toBe('not_informative');
    expect(peak.mode_correlation_assessment.chance_match_probability).toBeGreaterThan(0.1);
    expect(peak.mode_correlation_assessment.explanation).toMatch(/not informative/i);
    expect(peak.classification?.type ?? '').not.toContain('Room mode');
    expect(result.summary.correlations_not_informative).toBeGreaterThanOrEqual(1);
    expect(result.summary.modes_correlated).toBe(0);
  });

  it('derives correlation confidence from the match rather than fixing it', async () => {
    const exact = (await peakInRoom(34.3, ROOMS.medium)).peak;
    // 2.5% above the same mode: still inside tolerance, but a much weaker match
    const offset = (await peakInRoom(35.16, ROOMS.medium)).peak;

    expect(exact.mode_correlation).toBeDefined();
    expect(offset.mode_correlation_assessment.chance_match_probability).toBeGreaterThan(
      exact.mode_correlation.chance_match_probability
    );
    if (offset.mode_correlation) {
      expect(CONFIDENCE_RANK[offset.mode_correlation.confidence]).toBeLessThan(
        CONFIDENCE_RANK[exact.mode_correlation.confidence]
      );
    } else {
      expect(offset.mode_correlation_assessment.status).toBe('not_informative');
    }
  });

  it('rates a known-good room ratio (1:1.4:1.9) better than a cube', async () => {
    const id = await rew.ingest(peakResponse(100));
    const louden = (await analyse(id, ROOMS.louden)).mode_distribution_assessment;
    const cube = (await analyse(id, ROOMS.cube)).mode_distribution_assessment;
    // Sepmeyer 1:1.28:1.54 (good) and 1:2:4 (known bad) as a second pair
    const sepmeyer = (await analyse(id, { length: 3.7, width: 3.07, height: 2.4 })).mode_distribution_assessment;
    const doubled = (await analyse(id, { length: 9.6, width: 4.8, height: 2.4 })).mode_distribution_assessment;

    expect(QUALITY_RANK[louden.mode_spacing_quality]).toBeGreaterThan(QUALITY_RANK[cube.mode_spacing_quality]);
    expect(louden.mode_spacing_quality).toBe('good');
    expect(cube.mode_spacing_quality).toBe('poor');
    expect(QUALITY_RANK[sepmeyer.mode_spacing_quality]).toBeGreaterThan(QUALITY_RANK[doubled.mode_spacing_quality]);
    // The cube's axial modes coincide in threes
    expect(cube.problematic_clusters.some((c: ToolJson) => c.severity === 'significant')).toBe(true);
  });
});
