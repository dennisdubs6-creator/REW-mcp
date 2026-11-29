/**
 * Self-tests for the room-model fixtures (comparison-findings ticket 05).
 *
 * Each expectation is computed here from the textbook formula, not with the
 * fixture's own helpers or the production analysis code.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildImpulseResponse,
  buildRoomResponse,
  roomDimensionsArgument,
  roomImpulseSpec,
  ROOM_LAYOUTS,
  ROOM_LAYOUT_5x4x2_5,
  startRewServer
} from './index.js';
import type { RewTestServer, RoomModelSpec } from './index.js';

const C = 343;

/** Index of the lowest SPL among points in [loHz, hiHz]. */
function minimumIn(f: number[], spl: number[], loHz: number, hiHz: number): number {
  let best = -1;
  for (let i = 0; i < f.length; i++) {
    if (f[i] < loHz || f[i] > hiHz) continue;
    if (best < 0 || spl[i] < spl[best]) best = i;
  }
  return best;
}

/** Frequencies of local maxima of the SPL in [loHz, hiHz]. */
function localMaxima(f: number[], spl: number[], loHz: number, hiHz: number): number[] {
  const out: number[] = [];
  for (let i = 1; i < f.length - 1; i++) {
    if (f[i] >= loHz && f[i] <= hiHz && spl[i] > spl[i - 1] && spl[i] > spl[i + 1]) out.push(f[i]);
  }
  return out;
}

/** Speaker 0.857 m from the front wall, listener 3 m behind it: front-wall path 4.714 m. */
const SINGLE_REFLECTION: RoomModelSpec = {
  room: { length: 5, width: 4, height: 2.5 },
  speaker: { from_left: 1, from_front: 0.857, from_floor: 1.2 },
  listener: { from_left: 1, from_front: 3.857, from_floor: 1.2 },
  include: 'reflections',
  surfaces: ['front_wall'],
  endHz: 1000
};

describe('room model: a single reflection', () => {
  const fr = buildRoomResponse(SINGLE_REFLECTION);
  const front = fr.truth.reflections.find(r => r.surface === 'front_wall');

  it('reports the path, delay, amplitude and predicted null of the front wall', () => {
    expect(fr.truth.directPathM).toBeCloseTo(3.0, 9);
    expect(front).toMatchObject({ included: true });
    expect(front?.reflectedPathM).toBeCloseTo(4.714, 9);
    expect(front?.pathDifferenceM).toBeCloseTo(1.714, 9);
    expect(front?.delayMs).toBeCloseTo((1.714 / C) * 1000, 9);
    expect(front?.amplitudeRatio).toBeCloseTo(3 / 4.714, 9);
    expect(front?.firstNullHz).toBeCloseTo(C / (2 * 1.714), 9);
    expect(front?.deepestNullDb).toBeCloseTo(-20 * Math.log10(1 - 3 / 4.714), 9);
    expect(fr.truth.reflections.filter(r => r.included).map(r => r.surface)).toEqual(['front_wall']);
  });

  it('puts the first null at 100 Hz, 8.8 dB deep, with further nulls near 300 and 500 Hz', () => {
    const first = minimumIn(fr.frequencies_hz, fr.spl_db, 50, 200);
    expect(Math.abs(fr.frequencies_hz[first] / 100 - 1)).toBeLessThan(0.01);
    expect(Math.abs(75 - fr.spl_db[first] - 8.8)).toBeLessThan(0.5);
    for (const hz of [300, 500]) {
      const i = minimumIn(fr.frequencies_hz, fr.spl_db, hz * 0.8, hz * 1.2);
      expect(Math.abs(fr.frequencies_hz[i] / hz - 1)).toBeLessThan(0.01);
      expect(Math.abs(75 - fr.spl_db[i] - 8.8)).toBeLessThan(0.5);
    }
    expect(fr.baselineAt(100)).toBe(75);
  });
});

describe('room model: modes', () => {
  const layout = ROOM_LAYOUT_5x4x2_5;
  const fr = buildRoomResponse({ ...layout, include: 'modes' });

  it('lists the rectangular-room mode frequencies of the 5 x 4 x 2.5 m room', () => {
    const expected: Array<{ hz: number; key: string; nonzero: number }> = [];
    for (let l = 0; l < 20; l++) {
      for (let w = 0; w < 20; w++) {
        for (let h = 0; h < 20; h++) {
          if (l + w + h === 0) continue;
          const hz = (C / 2) * Math.sqrt((l / 5) ** 2 + (w / 4) ** 2 + (h / 2.5) ** 2);
          if (hz <= 300) expected.push({ hz, key: `${l},${w},${h}`, nonzero: [l, w, h].filter(n => n > 0).length });
        }
      }
    }
    // Degenerate modes share a frequency, so compare by indices, not by sort order.
    const listed = fr.truth.modes.filter(m => m.frequencyHz <= 300);
    const byKey = new Map(listed.map(m => [`${m.indices.length},${m.indices.width},${m.indices.height}`, m]));
    expect(byKey.size).toBe(expected.length);
    for (const e of expected) {
      const m = byKey.get(e.key);
      expect(m?.frequencyHz).toBeCloseTo(e.hz, 9);
      expect(m?.type).toBe(['axial', 'tangential', 'oblique'][e.nonzero - 1]);
    }
    expect(listed.every((m, i) => i === 0 || m.frequencyHz >= listed[i - 1].frequencyHz)).toBe(true);
    expect(listed[0]).toMatchObject({ type: 'axial', indices: { length: 1, width: 0, height: 0 } });
    expect(listed[0].frequencyHz).toBeCloseTo(34.3, 9);
  });

  it('gives each mode its pressure shape at the speaker and the listener', () => {
    const shape = (l: number, w: number, h: number, p: { from_left: number; from_front: number; from_floor: number }) =>
      Math.cos((w * Math.PI * p.from_left) / 4) * Math.cos((l * Math.PI * p.from_front) / 5) * Math.cos((h * Math.PI * p.from_floor) / 2.5);
    for (const m of fr.truth.modes.slice(0, 40)) {
      const { length: l, width: w, height: h } = m.indices;
      expect(m.shapeAtSpeaker).toBeCloseTo(shape(l, w, h, layout.speaker), 9);
      expect(m.shapeAtListener).toBeCloseTo(shape(l, w, h, layout.listener), 9);
    }
  });

  it('shows no peak at the first width mode for a listener at half the width, and one off-centre', () => {
    const widthHz = C / (2 * 4);
    const centred = fr.truth.modes.find(m => m.indices.length === 0 && m.indices.width === 1 && m.indices.height === 0);
    expect(layout.listener.from_left).toBe(2);
    expect(centred?.frequencyHz).toBeCloseTo(widthHz, 9);
    expect(centred?.shapeAtListener).toBe(0);
    expect(localMaxima(fr.frequencies_hz, fr.spl_db, widthHz * 0.97, widthHz * 1.03)).toEqual([]);

    const offCentre = buildRoomResponse({ ...layout, include: 'modes', listener: { ...layout.listener, from_left: 0.5 } });
    expect(Math.abs(offCentre.truth.modes.find(m => m.frequencyHz === centred?.frequencyHz)?.shapeAtListener ?? 0)).toBeGreaterThan(0.5);
    expect(localMaxima(offCentre.frequencies_hz, offCentre.spl_db, widthHz * 0.97, widthHz * 1.03)).toHaveLength(1);
  });

  it('peaks just below the first length mode, which both positions couple to', () => {
    // The (0,0,0) pressure-chamber term skews the peak low, as in a real room.
    const lengthHz = C / (2 * 5);
    expect(localMaxima(fr.frequencies_hz, fr.spl_db, lengthHz * 0.93, lengthHz * 1.03)).toHaveLength(1);
  });
});

describe('room model: the matching impulse response', () => {
  const fr = buildRoomResponse({ ...ROOM_LAYOUT_5x4x2_5, include: 'reflections' });

  it('puts each surface reflection at its predicted delay and level', () => {
    const ir = buildImpulseResponse({ ...roomImpulseSpec(fr.truth), tailLevelDb: -120, seed: 3 });
    const fs = ir.truth.sampleRateHz;
    const expectedAt = new Map<number, number>();
    for (const r of fr.truth.reflections) {
      const path = r.reflectedPathM;
      const index = ir.truth.peakIndex + Math.round(((path - fr.truth.directPathM) / C) * fs);
      expectedAt.set(index, (expectedAt.get(index) ?? 0) + fr.truth.directPathM / path);
    }
    expect(expectedAt.size).toBeGreaterThan(1);
    for (const [index, amplitude] of expectedAt) expect(ir.samples[index]).toBeCloseTo(amplitude, 4);
    expect(ir.truth.t60Seconds).toBe(fr.truth.t60Seconds);
  });
});

describe('room model: layouts, determinism and ingest', () => {
  let rew: RewTestServer;
  beforeAll(async () => {
    rew = await startRewServer();
  });
  afterAll(async () => {
    await rew.close();
  });

  it('builds every spec layout and gives the same output for the same seed', () => {
    expect(ROOM_LAYOUTS).toHaveLength(4);
    for (const layout of ROOM_LAYOUTS) {
      const a = buildRoomResponse({ ...layout, noise: { stdDb: 0.3, seed: 7 } });
      const b = buildRoomResponse({ ...layout, noise: { stdDb: 0.3, seed: 7 } });
      const c = buildRoomResponse({ ...layout, noise: { stdDb: 0.3, seed: 8 } });
      expect(a.text).toBe(b.text);
      expect(a.text).not.toBe(c.text);
      expect(a.truth).toEqual(b.truth);
    }
  });

  it('ingests through the harness and runs a room analysis with the layout as room dimensions', async () => {
    const fr = buildRoomResponse({ ...ROOM_LAYOUT_5x4x2_5, includePhase: true });
    const id = await rew.ingest(fr);
    const out = await rew.callOk('rew_analyze_room_modes', {
      measurement_id: id,
      room_dimensions: roomDimensionsArgument(ROOM_LAYOUT_5x4x2_5)
    });
    expect(out).toBeTypeOf('object');
  });

  it('rejects a position outside the room', () => {
    expect(() =>
      buildRoomResponse({ ...ROOM_LAYOUT_5x4x2_5, listener: { from_left: 5, from_front: 3, from_floor: 1.2 } })
    ).toThrow(/not inside the room/);
  });
});
