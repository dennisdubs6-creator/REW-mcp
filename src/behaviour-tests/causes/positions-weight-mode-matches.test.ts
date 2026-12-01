/**
 * Comparison findings, ticket 08: positions make room-mode matches informative
 * (.scratch/comparison-findings/issues/08-positions-weight-mode-matches.md).
 *
 * With speaker and listener positions, a peak is compared only with modes both
 * positions couple to, and a null only with modes the speaker or the listener
 * sits near the node of. Fewer candidates lower the chance of a match, so a
 * true match is reported again; the chance rule itself is that of
 * trustworthy-advice ticket 09.
 *
 * Mode shapes are computed here, independently of the production code, as
 * cos(n_w·π·x/W)·cos(n_l·π·y/L)·cos(n_h·π·z/H) of a rigid rectangular room.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ROOM_LAYOUTS,
  ROOM_LAYOUT_5x4x2_5,
  buildFrequencyResponse,
  buildRoomResponse,
  createSeededRandom,
  nullAt,
  peakAt,
  roomDimensionsArgument,
  startRewServer
} from '../../test-support/index.js';
import type { RewTestServer, ToolJson } from '../../test-support/index.js';
import { assessModeMatch } from '../../analysis/room-modes.js';
import { assessCauses } from '../../analysis/causes.js';

const C = 343;
const COUPLING = 0.3;
const TOLERANCE = 0.03;

interface Position { from_left: number; from_front: number; from_floor: number }
interface Room { length: number; width: number; height: number }
interface Indices { length: number; width: number; height: number }
interface Layout { room: Room; speaker: Position; listener: Position }

function shape(n: Indices, room: Room, p: Position): number {
  return Math.cos((n.width * Math.PI * p.from_left) / room.width) *
    Math.cos((n.length * Math.PI * p.from_front) / room.length) *
    Math.cos((n.height * Math.PI * p.from_floor) / room.height);
}

function modeHz(n: Indices, room: Room): number {
  return (C / 2) * Math.hypot(n.length / room.length, n.width / room.width, n.height / room.height);
}

/** Indices of an axial or tangential mode from the tools' dimension name and order encoding. */
function indicesOf(dimension: string, order: number): Indices {
  const n: Indices = { length: 0, width: 0, height: 0 };
  const names = dimension.toLowerCase().split('-') as Array<keyof Indices>;
  if (names.length === 1) n[names[0]] = order;
  else { n[names[0]] = Math.floor(order / 10); n[names[1]] = order % 10; }
  return n;
}

function schroeder(room: Room): number {
  return 2000 * Math.sqrt(0.3 / (room.length * room.width * room.height));
}

function placementOf(layout: Layout) {
  const point = (p: Position) => ({ x: p.from_left, y: p.from_front, z: p.from_floor });
  return { speaker_id: 'L' as const, source: point(layout.speaker), listener: point(layout.listener) };
}

function candidate(causes: ToolJson, cause: string): ToolJson | undefined {
  return (causes.candidates as ToolJson[]).find(c => c.cause === cause);
}

const near = (f: number, target: number, fraction = 0.03): boolean => Math.abs(f - target) / target <= fraction;

let rew: RewTestServer;

beforeAll(async () => {
  rew = await startRewServer();
});

afterAll(async () => {
  await rew.close();
});

const L1 = ROOM_LAYOUT_5x4x2_5;
const WIDTH_1_HZ = C / (2 * L1.room.width); // 42.875 Hz; the listener is at half the width, on its node

describe('cf-08: in the 5 × 4 × 2.5 m modal-sum fixture, peaks on modes both positions couple to are mode matches', () => {
  const fixture = () => buildRoomResponse({ ...L1, include: 'modes' });

  it('the peaks on the length #2 (68.6 Hz) and height #2 (137.2 Hz) axial modes are matched, naming those modes', async () => {
    const fx = fixture();
    // Independent truth: both positions couple to these modes
    for (const n of [{ length: 2, width: 0, height: 0 }, { length: 0, width: 0, height: 2 }]) {
      expect(Math.abs(shape(n, L1.room, L1.speaker))).toBeGreaterThanOrEqual(COUPLING);
      expect(Math.abs(shape(n, L1.room, L1.listener))).toBeGreaterThanOrEqual(COUPLING);
    }
    const id = await rew.ingest(fx);
    const out = await rew.callOk('rew_analyze_room_modes', { measurement_id: id, room_dimensions: roomDimensionsArgument(L1) });
    const peaks = out.detected_peaks as ToolJson[];

    for (const [hz, dimension] of [[modeHz({ length: 2, width: 0, height: 0 }, L1.room), 'Length'], [modeHz({ length: 0, width: 0, height: 2 }, L1.room), 'Height']] as const) {
      const peak = peaks.find(p => near(p.frequency_hz, hz));
      expect(peak, `a peak is detected near ${hz.toFixed(1)} Hz`).toBeDefined();
      expect(peak!.mode_correlation_assessment.status).toBe('matched');
      expect(peak!.mode_correlation).toMatchObject({ mode_type: 'axial', dimension, order: 2 });
      expect(peak!.mode_correlation.theoretical_mode_hz).toBeCloseTo(hz, 3);
      expect(peak!.classification.type).toBe('Room mode (axial)');
      expect(peak!.mode_correlation_assessment.explanation).toMatch(/both positions couple to it/);
      expect(peak!.mode_correlation_assessment.explanation).toMatch(/rigid rectangular room/);
      const causes = candidate(peak!.causes, 'room_mode');
      expect(causes?.mode).toMatchObject({ dimension, order: 2, correlation: 'matched' });
    }
    expect(out.summary.modes_correlated).toBe(2);
    expect(out.room_positions_used).toBeDefined();
  });

  it('every reported match names a mode of the fixture within tolerance that both positions couple to', async () => {
    const fx = fixture();
    const id = await rew.ingest(fx);
    const out = await rew.callOk('rew_analyze_room_modes', { measurement_id: id, room_dimensions: roomDimensionsArgument(L1) });
    const matched = (out.detected_peaks as ToolJson[]).filter(p => p.mode_correlation);
    expect(matched.length).toBeGreaterThan(0);
    for (const peak of matched) {
      const n = indicesOf(peak.mode_correlation.dimension, peak.mode_correlation.order);
      const truth = fx.truth.modes.find(m =>
        m.indices.length === n.length && m.indices.width === n.width && m.indices.height === n.height);
      expect(truth).toBeDefined();
      expect(near(peak.frequency_hz, truth!.frequencyHz, TOLERANCE)).toBe(true);
      expect(Math.abs(truth!.shapeAtSpeaker)).toBeGreaterThanOrEqual(COUPLING);
      expect(Math.abs(truth!.shapeAtListener)).toBeGreaterThanOrEqual(COUPLING);
      expect(peak.mode_correlation.mode_shape.at_speaker).toBeCloseTo(truth!.shapeAtSpeaker, 6);
      expect(peak.mode_correlation.mode_shape.at_listener).toBeCloseTo(truth!.shapeAtListener, 6);
    }
  });

  it('rew_analyze_room reports the same matches in its room-mode section and its causes', async () => {
    const id = await rew.ingest(fixture());
    const out = await rew.callOk('rew_analyze_room', { measurement_id: id, room_dimensions: roomDimensionsArgument(L1) });
    const correlated = (out.analysis_sections.room_modes.data.correlated_peaks as ToolJson[]).filter(p => p.mode_correlation);
    expect(correlated.map(p => `${p.mode_correlation.dimension} #${p.mode_correlation.order}`).sort()).toEqual(['Height #2', 'Length #2']);
    expect(out.analysis_sections.room_modes.data.positions_used).toBe(true);
    const peakCauses = (out.analysis_sections.peaks_nulls.data.peaks as ToolJson[]).map(p => candidate(p.causes, 'room_mode')?.mode);
    expect(peakCauses.filter(m => m?.correlation === 'matched')).toHaveLength(2);
  });

  it('without positions the same peaks are not informative (the state before this ticket)', async () => {
    const id = await rew.ingest(fixture());
    const out = await rew.callOk('rew_analyze_room_modes', { measurement_id: id, room_dimensions: { ...L1.room, unit: 'm' } });
    expect(out.summary.modes_correlated).toBe(0);
  });
});

describe('cf-08: a mode a position sits on the node of is not offered for a peak', () => {
  it('a peak at the first width mode, with the listener at half the width, is not matched to it; the evidence names the listener', async () => {
    expect(Math.abs(shape({ length: 0, width: 1, height: 0 }, L1.room, L1.listener))).toBeLessThan(1e-9);
    const id = await rew.ingest(buildFrequencyResponse({ features: [peakAt(WIDTH_1_HZ, 8, 8)] }));
    const out = await rew.callOk('rew_analyze_room_modes', { measurement_id: id, room_dimensions: roomDimensionsArgument(L1) });
    const peak = (out.detected_peaks as ToolJson[]).find(p => near(p.frequency_hz, WIDTH_1_HZ))!;
    expect(peak).toBeDefined();
    const assessment = peak.mode_correlation_assessment;
    expect(assessment.status).toBe('no_mode_nearby');
    expect(peak.mode_correlation).toBeUndefined();
    expect(assessment.positions_rule).toMatchObject({ feature: 'peak', coupling_threshold: COUPLING });
    const ruledOut = (assessment.positions_rule.ruled_out_modes as ToolJson[]).find(m => m.dimension === 'Width' && m.order === 1);
    expect(ruledOut?.mode_shape.node_at).toEqual(['listener']);
    expect(assessment.explanation).toMatch(/Width mode #1 at 42\.9 Hz \(the listener sits near its node/);
    expect(assessment.explanation).toMatch(/rigid rectangular room/);
    expect(candidate(peak.causes, 'room_mode')).toBeUndefined();
    expect(peak.causes.speaker_move_may_not_move_it).toBe(false);

    // Without positions the same peak matches that mode
    const without = await rew.callOk('rew_analyze_room_modes', { measurement_id: id, room_dimensions: { ...L1.room, unit: 'm' } });
    const before = (without.detected_peaks as ToolJson[]).find(p => near(p.frequency_hz, WIDTH_1_HZ))!;
    expect(before.mode_correlation).toMatchObject({ dimension: 'Width', order: 1 });
  });
});

describe('cf-08: a null at the first width mode with the listener on its node', () => {
  const nullFixture = () => buildFrequencyResponse({ features: [nullAt(WIDTH_1_HZ, 15, 8)] });

  function checkCauses(causes: ToolJson): void {
    const mode = candidate(causes, 'room_mode');
    expect(mode?.mode).toMatchObject({ mode_type: 'axial', dimension: 'Width', order: 1, correlation: 'matched' });
    expect(mode!.mode.mode_shape.node_at).toEqual(['listener']);
    expect(mode!.evidence).toMatch(/the listener sits near its node/);
    expect(mode!.evidence).toMatch(/rigid rectangular room/);
    expect(causes.explanation).toMatch(/put the listener near the node of the width axial mode #1/);
    expect(causes.speaker_move_may_not_move_it).toBe(true);
  }

  it('rew_analyze_room_modes names the mode, says the listener sits on its node, and advises moving the listening position', async () => {
    const id = await rew.ingest(nullFixture());
    const out = await rew.callOk('rew_analyze_room_modes', { measurement_id: id, room_dimensions: roomDimensionsArgument(L1) });
    const found = (out.detected_nulls as ToolJson[]).find(n => near(n.frequency_hz, WIDTH_1_HZ))!;
    expect(found.mode_correlation).toMatchObject({ dimension: 'Width', order: 1 });
    expect(found.mode_correlation_assessment.positions_rule.feature).toBe('null');
    checkCauses(found.causes);
    const rec = (out.summary.recommended_priority as ToolJson[]).find(r => /^Null at 4[23]/.test(r.issue));
    expect(rec.action).toMatch(/^Try moving the listening position/);
    expect(rec.action).toMatch(/listening position sits near its node/);
  });

  it('rew_optimize_room and rew_analyze_room advise moving the listening position', async () => {
    const id = await rew.ingest(nullFixture());
    const opt = await rew.callOk('rew_optimize_room', { action: 'get_recommendation', measurement_id: id, room_dimensions: roomDimensionsArgument(L1) });
    checkCauses(opt.recommendation.causes);
    expect(opt.recommendation.element).toBe('listening_position');
    expect(opt.recommendation.action).toMatch(/^Try moving the listening position/);

    const room = await rew.callOk('rew_analyze_room', { measurement_id: id, room_dimensions: roomDimensionsArgument(L1) });
    const rec = (room.top_recommendations as ToolJson[]).find(r => r.feature?.kind === 'null' && near(r.feature.frequency_hz, WIDTH_1_HZ));
    checkCauses(rec.causes);
    expect(rec.action).toMatch(/^Try moving the listening position/);
  });

  it('with the speaker, not the listener, at half the width, the advice is to move the speaker', async () => {
    const swapped: Layout = {
      room: L1.room,
      speaker: { from_left: 2.0, from_front: 0.8, from_floor: 1.2 },
      listener: { from_left: 1.0, from_front: 3.0, from_floor: 1.2 }
    };
    const id = await rew.ingest(nullFixture());
    const opt = await rew.callOk('rew_optimize_room', { action: 'get_recommendation', measurement_id: id, room_dimensions: roomDimensionsArgument(swapped) });
    const mode = candidate(opt.recommendation.causes, 'room_mode');
    expect(mode?.mode).toMatchObject({ dimension: 'Width', order: 1, correlation: 'matched' });
    expect(mode!.mode.mode_shape.node_at).toEqual(['speaker']);
    expect(opt.recommendation.causes.speaker_move_may_not_move_it).toBe(false);
    expect(opt.recommendation.action).toMatch(/^Try moving the speaker/);
    expect(opt.recommendation.element).toBe('monitors');
  });
});

describe('cf-08: a chance match stays at most 10% across the four layouts', () => {
  it('at the grading function: 5,000 random frequencies below the transition per layout, for peaks and for nulls', () => {
    for (const layout of ROOM_LAYOUTS) {
      const positions = placementOf(layout);
      const transition = schroeder(layout.room);
      for (const kind of ['peak', 'null'] as const) {
        const random = createSeededRandom(808);
        const n = 5000;
        let matched = 0;
        for (let i = 0; i < n; i++) {
          const f = 40 * Math.pow(transition / 40, random.uniform());
          if (assessModeMatch(f, layout.room, { kind, positions }).assessment.status === 'matched') matched++;
        }
        // Measured: peaks 7.1%, 7.2%, 5.3%, 6.8%; nulls 3.7%, 2.2%, 1.5%, 1.9%
        expect(matched / n, `${kind}s in the ${layout.room.length} m room`).toBeLessThanOrEqual(0.1);
      }
    }
  });

  it('through rew_analyze_room_modes: random-frequency peaks and nulls are mode matches at most 10% of the time', async () => {
    for (const kind of ['peak', 'null'] as const) {
      let total = 0;
      let matched = 0;
      for (const layout of ROOM_LAYOUTS) {
        const random = createSeededRandom(18);
        const transition = schroeder(layout.room);
        for (let i = 0; i < 40; i++) {
          const f = 40 * Math.pow(transition / 40, random.uniform());
          const feature = kind === 'peak' ? peakAt(f, 8, 8) : nullAt(f, 8, 8);
          const id = await rew.ingest(buildFrequencyResponse({ features: [feature] }));
          const out = await rew.callOk('rew_analyze_room_modes', { measurement_id: id, room_dimensions: roomDimensionsArgument(layout) });
          const list = (kind === 'peak' ? out.detected_peaks : out.detected_nulls) as ToolJson[];
          const found = list.find(p => near(p.frequency_hz, f, 0.05));
          expect(found, `${kind} at ${f.toFixed(1)} Hz is detected`).toBeDefined();
          total++;
          if (found!.mode_correlation_assessment.status === 'matched') matched++;
        }
      }
      expect(total).toBe(160);
      expect(matched / total, kind).toBeLessThanOrEqual(0.1);
    }
  });
});

describe('cf-08: speaker_move_may_not_move_it only from a reported mode match', () => {
  it('a null on a mode whose match is not informative does not set it (5 × 4 × 2.5 m, 100 Hz, no positions)', () => {
    const causes = assessCauses({ kind: 'null', frequency_hz: 100, depth_db: 10 }, L1.room);
    expect(candidate(causes as unknown as ToolJson, 'room_mode')?.mode?.correlation).toBe('not_informative');
    expect(causes.speaker_move_may_not_move_it).toBe(false);
    expect(causes.explanation).not.toMatch(/repositioning the speaker may not move it/);
  });

  it('across random peaks and nulls in the four layouts, with and without positions, it is true only for a matched mode', () => {
    let flagged = 0;
    let notInformative = 0;
    for (const layout of ROOM_LAYOUTS) {
      const random = createSeededRandom(5);
      const transition = schroeder(layout.room);
      for (let i = 0; i < 1000; i++) {
        const f = 40 * Math.pow(transition / 40, random.uniform());
        for (const kind of ['peak', 'null'] as const) {
          for (const placement of [undefined, placementOf(layout)]) {
            const causes = assessCauses({ kind, frequency_hz: f, depth_db: 6 }, layout.room, placement);
            const mode = causes.candidates.find(c => c.cause === 'room_mode')?.mode;
            if (mode?.correlation === 'not_informative') notInformative++;
            if (causes.speaker_move_may_not_move_it) {
              flagged++;
              expect(mode?.correlation).toBe('matched');
            }
          }
        }
      }
    }
    expect(flagged).toBeGreaterThan(0);
    expect(notInformative).toBeGreaterThan(0);
  });
});

/**
 * Mode-match assessments without positions, as the code before this ticket
 * gave them: [layout index, frequency Hz, status, candidate modes in the
 * octave, nearest mode Hz, chance], for 12 seeded frequencies per layout.
 */
const BEFORE_WITHOUT_POSITIONS: Array<[number, number, string, number, number | null, number | null]> = [
  [0,153.199,"no_mode_nearby",11,null,null],
  [0,113.983,"no_mode_nearby",12,null,null],
  [0,64.996,"no_mode_nearby",7,null,null],
  [0,61.843,"no_mode_nearby",7,null,null],
  [0,61.852,"no_mode_nearby",7,null,null],
  [0,43.054,"matched",3,42.875,0.0868],
  [0,82.513,"not_informative",10,80.896,0.4892],
  [0,60.622,"no_mode_nearby",7,null,null],
  [0,45.965,"no_mode_nearby",3,null,null],
  [0,52.16,"no_mode_nearby",4,null,null],
  [0,37.492,"no_mode_nearby",2,null,null],
  [0,189.533,"no_mode_nearby",11,null,null],
  [1,153.199,"not_informative",12,152.072,0.331],
  [1,113.983,"not_informative",13,111.673,0.6486],
  [1,64.996,"not_informative",6,66.092,0.2736],
  [1,61.843,"no_mode_nearby",5,null,null],
  [1,61.852,"no_mode_nearby",5,null,null],
  [1,43.054,"no_mode_nearby",2,null,null],
  [1,82.513,"not_informative",9,82.302,0.2607],
  [1,60.622,"no_mode_nearby",5,null,null],
  [1,45.965,"no_mode_nearby",2,null,null],
  [1,52.16,"not_informative",4,51.97,0.1249],
  [1,37.492,"no_mode_nearby",2,null,null],
  [1,189.533,"no_mode_nearby",10,null,null],
  [2,153.199,"not_informative",11,152.444,0.2495],
  [2,113.983,"not_informative",11,114.333,0.2654],
  [2,64.996,"not_informative",10,63.519,0.5593],
  [2,61.843,"not_informative",10,63.519,0.6356],
  [2,61.852,"not_informative",10,63.519,0.6333],
  [2,43.054,"no_mode_nearby",3,null,null],
  [2,82.513,"not_informative",11,81.405,0.3309],
  [2,60.622,"no_mode_nearby",9,null,null],
  [2,45.965,"no_mode_nearby",4,null,null],
  [2,52.16,"no_mode_nearby",6,null,null],
  [2,37.492,"not_informative",3,38.111,0.1401],
  [2,189.533,"not_informative",11,190.556,0.2533],
  [3,153.199,"not_informative",12,153.926,0.3004],
  [3,113.983,"not_informative",12,114.333,0.3284],
  [3,64.996,"no_mode_nearby",6,null,null],
  [3,61.843,"no_mode_nearby",5,null,null],
  [3,61.852,"no_mode_nearby",5,null,null],
  [3,43.054,"no_mode_nearby",2,null,null],
  [3,82.513,"no_mode_nearby",7,null,null],
  [3,60.622,"no_mode_nearby",4,null,null],
  [3,45.965,"no_mode_nearby",2,null,null],
  [3,52.16,"no_mode_nearby",3,null,null],
  [3,37.492,"no_mode_nearby",1,null,null],
  [3,189.533,"not_informative",10,190.556,0.2386]
];

describe('cf-08: without positions, output is unchanged', () => {
  it('assessModeMatch gives the assessments the code before this ticket gave, for peaks and for nulls', () => {
    for (const [layoutIndex, f, status, inOctave, nearestHz, chance] of BEFORE_WITHOUT_POSITIONS) {
      for (const kind of ['peak', 'null'] as const) {
        const { assessment } = assessModeMatch(f, ROOM_LAYOUTS[layoutIndex].room, { kind });
        expect(assessment.status).toBe(status);
        expect(assessment.candidate_modes_in_octave).toBe(inOctave);
        expect(assessment.nearest_mode_hz ?? null).toBeCloseTo(nearestHz ?? 0, 2);
        if (chance === null) expect(assessment.chance_match_probability).toBeUndefined();
        else expect(assessment.chance_match_probability).toBeCloseTo(chance, 3);
        expect(Object.keys(assessment)).not.toContain('positions_rule');
      }
    }
    // The wording, too
    expect(assessModeMatch(WIDTH_1_HZ, L1.room).assessment.explanation).toBe(
      'Matches the Width mode #1 at 42.9 Hz (0.0% error); with 3 axial and low-order tangential modes in the octave ' +
      'around 42.9 Hz, a random frequency lands this close to one about 9% of the time, so a chance match is unlikely.'
    );
  });

  it('rew_analyze_room_modes with dimensions only reports no position fields', async () => {
    const id = await rew.ingest(buildRoomResponse({ ...L1, include: 'modes' }));
    const out = await rew.callOk('rew_analyze_room_modes', { measurement_id: id, room_dimensions: { ...L1.room, unit: 'm' } });
    expect(JSON.stringify(out)).not.toMatch(/positions_rule|nearest_mode_shape|mode_shape|ruled_out_modes/);
    const room = await rew.callOk('rew_analyze_room', { measurement_id: id, room_dimensions: { ...L1.room, unit: 'm' } });
    expect(JSON.stringify(room)).not.toMatch(/positions_rule|nearest_mode_shape|mode_shape|positions_used/);
  });
});
