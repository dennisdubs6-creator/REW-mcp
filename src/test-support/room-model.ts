/**
 * Frequency responses computed from a rectangular room, with the truth exposed
 * (comparison-findings ticket 05).
 *
 * Unlike `buildFrequencyResponse`, whose peaks and nulls are symmetric EQ
 * shapes on a flat baseline, every peak and null here comes from the room:
 *
 * - **Modes**: a damped modal sum for a point source of constant volume
 *   acceleration (flat anechoic response), one damping for every mode:
 *   `p ∝ Σ ψ(speaker)·ψ(listener) / (Λ·(ωₙ² − ω² + 2jδω))`, with
 *   `ψ = cos(w·π·x/W)·cos(l·π·y/L)·cos(h·π·z/H)`, `Λ = Π(½ per nonzero index)`
 *   and `δ = 3·ln(10)/T60`. The (0,0,0) term (pressure-chamber gain) is in the
 *   sum. Scaled so the direct sound alone would read `levelDb`.
 * - **Reflections**: the direct sound plus each first-order image source,
 *   `1 + Σ aᵢ·e^(−jωΔᵢ/c)` with `aᵢ = coefficient · direct/reflected` (spherical
 *   spreading from a rigid surface unless a coefficient is given).
 * - **Both**: the modal sum multiplied by the reflections' comb, the way an
 *   SBIR is usually modelled on top of the room's modes. A modal sum already
 *   contains every reflection, so this is a fixture convenience, not a room
 *   simulation; it keeps each surface's null at its own frequency and depth.
 *
 * The geometry is computed here, not with `src/analysis`, so tests built on it
 * check the production code against an independent model.
 */

import { createSeededRandom } from './prng.js';
import {
  frequencyResponseText,
  logFrequencyGrid,
  roundFrequencyResponsePoint,
  toIngestMetadata
} from './frequency-response.js';
import type {
  ImpulseResponseSpec,
  RoomDimensionsM,
  RoomLayout,
  RoomModeTruth,
  RoomModelFixture,
  RoomModelSpec,
  RoomModelTruth,
  RoomPositionM,
  RoomSurface,
  SurfaceReflectionTruth
} from './types.js';

const DEFAULTS = {
  include: 'both',
  t60Seconds: 0.4,
  speedOfSoundMS: 343,
  startHz: 20,
  endHz: 500,
  pointsPerOctave: 96,
  levelDb: 75
} as const;

const ALL_SURFACES: readonly RoomSurface[] = ['front_wall', 'rear_wall', 'left_wall', 'right_wall', 'floor', 'ceiling'];

/** The four layouts of the comparison-findings spec ("Layouts"), metres. */
export const ROOM_LAYOUT_5x4x2_5: RoomLayout = {
  room: { length: 5, width: 4, height: 2.5 },
  speaker: { from_left: 1.0, from_front: 0.8, from_floor: 1.2 },
  listener: { from_left: 2.0, from_front: 3.0, from_floor: 1.2 }
};
export const ROOM_LAYOUT_4_2x3_3x2_4: RoomLayout = {
  room: { length: 4.2, width: 3.3, height: 2.4 },
  speaker: { from_left: 0.9, from_front: 0.6, from_floor: 1.1 },
  listener: { from_left: 1.65, from_front: 2.4, from_floor: 1.2 }
};
export const ROOM_LAYOUT_6x4_5x2_7: RoomLayout = {
  room: { length: 6, width: 4.5, height: 2.7 },
  speaker: { from_left: 1.3, from_front: 1.0, from_floor: 1.2 },
  listener: { from_left: 2.25, from_front: 3.4, from_floor: 1.2 }
};
export const ROOM_LAYOUT_3_6x3x2_4: RoomLayout = {
  room: { length: 3.6, width: 3.0, height: 2.4 },
  speaker: { from_left: 0.8, from_front: 0.5, from_floor: 1.0 },
  listener: { from_left: 1.5, from_front: 2.0, from_floor: 1.2 }
};
/** All four spec layouts, in the spec's table order. */
export const ROOM_LAYOUTS: readonly RoomLayout[] = [
  ROOM_LAYOUT_5x4x2_5,
  ROOM_LAYOUT_4_2x3_3x2_4,
  ROOM_LAYOUT_6x4_5x2_7,
  ROOM_LAYOUT_3_6x3x2_4
];

/**
 * The tools' `room_dimensions` argument for a layout, in metres, with the
 * speaker placed as `speakerId`.
 */
export function roomDimensionsArgument(
  layout: RoomLayout,
  speakerId = 'L'
): {
  length: number;
  width: number;
  height: number;
  unit: 'm';
  positions: { listener: RoomPositionM; speakers: Record<string, RoomPositionM> };
} {
  return {
    ...layout.room,
    unit: 'm',
    positions: { listener: { ...layout.listener }, speakers: { [speakerId]: { ...layout.speaker } } }
  };
}

const distanceM = (a: RoomPositionM, b: RoomPositionM): number =>
  Math.hypot(a.from_left - b.from_left, a.from_front - b.from_front, a.from_floor - b.from_floor);

/** The speaker mirrored in a surface. */
function imageSource(speaker: RoomPositionM, surface: RoomSurface, room: RoomDimensionsM): RoomPositionM {
  switch (surface) {
    case 'front_wall': return { ...speaker, from_front: -speaker.from_front };
    case 'rear_wall': return { ...speaker, from_front: 2 * room.length - speaker.from_front };
    case 'left_wall': return { ...speaker, from_left: -speaker.from_left };
    case 'right_wall': return { ...speaker, from_left: 2 * room.width - speaker.from_left };
    case 'floor': return { ...speaker, from_floor: -speaker.from_floor };
    case 'ceiling': return { ...speaker, from_floor: 2 * room.height - speaker.from_floor };
  }
}

/** Mode shape at a point; values within 1e-9 of zero are exactly zero (a point on a node). */
function modeShape(indices: RoomModeTruth['indices'], room: RoomDimensionsM, point: RoomPositionM): number {
  const value =
    Math.cos((indices.width * Math.PI * point.from_left) / room.width) *
    Math.cos((indices.length * Math.PI * point.from_front) / room.length) *
    Math.cos((indices.height * Math.PI * point.from_floor) / room.height);
  return Math.abs(value) < 1e-9 ? 0 : value;
}

const MODE_TYPES: Record<number, RoomModeTruth['type']> = { 1: 'axial', 2: 'tangential', 3: 'oblique' };

function enumerateModes(spec: RoomModelSpec, c: number, maxModeHz: number): RoomModeTruth[] {
  const { room } = spec;
  const max = (dimension: number): number => Math.floor((2 * dimension * maxModeHz) / c);
  const modes: RoomModeTruth[] = [];
  for (let l = 0; l <= max(room.length); l++) {
    for (let w = 0; w <= max(room.width); w++) {
      for (let h = 0; h <= max(room.height); h++) {
        const nonzero = (l > 0 ? 1 : 0) + (w > 0 ? 1 : 0) + (h > 0 ? 1 : 0);
        if (nonzero === 0) continue;
        const frequencyHz = (c / 2) * Math.hypot(l / room.length, w / room.width, h / room.height);
        if (frequencyHz > maxModeHz) continue;
        const indices = { length: l, width: w, height: h };
        modes.push({
          frequencyHz,
          type: MODE_TYPES[nonzero],
          indices,
          shapeAtSpeaker: modeShape(indices, room, spec.speaker),
          shapeAtListener: modeShape(indices, room, spec.listener)
        });
      }
    }
  }
  return modes.sort((a, b) => a.frequencyHz - b.frequencyHz);
}

function reflectionTruth(spec: RoomModelSpec, c: number, directPathM: number, includeReflections: boolean): SurfaceReflectionTruth[] {
  const selected = new Set(spec.surfaces ?? ALL_SURFACES);
  return ALL_SURFACES.map(surface => {
    const reflectedPathM = distanceM(imageSource(spec.speaker, surface, spec.room), spec.listener);
    const pathDifferenceM = reflectedPathM - directPathM;
    const coefficient = spec.reflectionCoefficients?.[surface] ?? 1;
    const amplitudeRatio = (coefficient * directPathM) / reflectedPathM;
    return {
      surface,
      included: includeReflections && selected.has(surface),
      reflectedPathM,
      pathDifferenceM,
      delayMs: (pathDifferenceM / c) * 1000,
      amplitudeRatio,
      levelDb: 20 * Math.log10(amplitudeRatio),
      firstNullHz: c / (2 * pathDifferenceM),
      deepestNullDb: -20 * Math.log10(1 - amplitudeRatio)
    };
  });
}

function validate(spec: RoomModelSpec): void {
  const { room } = spec;
  if (!(room.length > 0 && room.width > 0 && room.height > 0)) {
    throw new Error(`Room dimensions must be positive, got ${room.length} x ${room.width} x ${room.height} m`);
  }
  for (const [name, p] of [['speaker', spec.speaker], ['listener', spec.listener]] as const) {
    const inside =
      p.from_left > 0 && p.from_left < room.width &&
      p.from_front > 0 && p.from_front < room.length &&
      p.from_floor > 0 && p.from_floor < room.height;
    if (!inside) throw new Error(`The ${name} is not inside the room: ${JSON.stringify(p)}`);
  }
  if (spec.t60Seconds !== undefined && !(spec.t60Seconds > 0)) {
    throw new Error(`t60Seconds must be positive, got ${spec.t60Seconds}`);
  }
  for (const [surface, coefficient] of Object.entries(spec.reflectionCoefficients ?? {})) {
    if (!(coefficient >= 0 && coefficient < 1 + 1e-12)) {
      throw new Error(`Reflection coefficient for ${surface} must be in 0..1, got ${coefficient}`);
    }
  }
}

/**
 * Build a frequency response from a rectangular room: a damped modal sum, the
 * first-order reflections, or both. Returns the same shape as
 * `buildFrequencyResponse` (ingest it with the harness), plus `truth`.
 * `baselineAt` is the direct sound alone (`levelDb`); `levelAt` is the
 * noise-free model.
 *
 * @example
 * const fr = buildRoomResponse({ ...ROOM_LAYOUT_5x4x2_5, include: 'modes' });
 * fr.truth.modes[0];        // { frequencyHz: 34.3, type: 'axial', indices: { length: 1, ... }, ... }
 * const id = await rew.ingest(fr);
 */
export function buildRoomResponse(spec: RoomModelSpec): RoomModelFixture {
  validate(spec);
  const include = spec.include ?? DEFAULTS.include;
  const c = spec.speedOfSoundMS ?? DEFAULTS.speedOfSoundMS;
  const t60Seconds = spec.t60Seconds ?? DEFAULTS.t60Seconds;
  const startHz = spec.startHz ?? DEFAULTS.startHz;
  const endHz = spec.endHz ?? DEFAULTS.endHz;
  const levelDb = spec.levelDb ?? DEFAULTS.levelDb;
  const maxModeHz = spec.maxModeHz ?? 2 * endHz;
  const damping = (3 * Math.LN10) / t60Seconds;
  const { room } = spec;
  const volume = room.length * room.width * room.height;
  const directPathM = distanceM(spec.speaker, spec.listener);

  const modes = enumerateModes(spec, c, maxModeHz);
  const reflections = reflectionTruth(spec, c, directPathM, include !== 'modes');

  // Per-term weights: ψ(speaker)·ψ(listener)/Λ, plus the (0,0,0) term with ωₙ = 0.
  const modalTerms = [
    { omegaSquared: 0, weight: 1 },
    ...modes.map(m => ({
      omegaSquared: (2 * Math.PI * m.frequencyHz) ** 2,
      weight:
        (m.shapeAtSpeaker * m.shapeAtListener) *
        2 ** ((m.indices.length > 0 ? 1 : 0) + (m.indices.width > 0 ? 1 : 0) + (m.indices.height > 0 ? 1 : 0))
    }))
  ].filter(term => term.weight !== 0);
  // Modal pressure over direct-sound pressure: 4π·r·c²/V · Σ weight / (ωₙ² − ω² + 2jδω).
  const modalScale = (4 * Math.PI * directPathM * c * c) / volume;
  const echoes = reflections.filter(r => r.included);

  /** Complex response relative to the direct sound, with the direct arrival's delay removed. */
  const response = (frequencyHz: number): { re: number; im: number } => {
    const omega = 2 * Math.PI * frequencyHz;
    let re = 1;
    let im = 0;
    if (include !== 'reflections') {
      let sumRe = 0;
      let sumIm = 0;
      for (const term of modalTerms) {
        const dRe = term.omegaSquared - omega * omega;
        const dIm = 2 * damping * omega;
        const scale = term.weight / (dRe * dRe + dIm * dIm);
        sumRe += scale * dRe;
        sumIm -= scale * dIm;
      }
      const advance = (omega * directPathM) / c;
      re = modalScale * (sumRe * Math.cos(advance) - sumIm * Math.sin(advance));
      im = modalScale * (sumRe * Math.sin(advance) + sumIm * Math.cos(advance));
    }
    if (echoes.length > 0) {
      let combRe = 1;
      let combIm = 0;
      for (const echo of echoes) {
        const phase = (omega * echo.pathDifferenceM) / c;
        combRe += echo.amplitudeRatio * Math.cos(phase);
        combIm -= echo.amplitudeRatio * Math.sin(phase);
      }
      [re, im] = [re * combRe - im * combIm, re * combIm + im * combRe];
    }
    return { re, im };
  };
  const levelAt = (frequencyHz: number): number => {
    const h = response(frequencyHz);
    return levelDb + 10 * Math.log10(h.re * h.re + h.im * h.im);
  };

  const random = spec.noise ? createSeededRandom(spec.noise.seed ?? 1) : null;
  const frequencies_hz: number[] = [];
  const spl_db: number[] = [];
  const phase_degrees: number[] = [];
  for (const frequencyHz of logFrequencyGrid(startHz, endHz, spec.pointsPerOctave ?? DEFAULTS.pointsPerOctave)) {
    const h = response(frequencyHz);
    const noiseDb = random && spec.noise ? spec.noise.stdDb * random.gaussian() : 0;
    const phaseDeg = spec.includePhase ? (Math.atan2(h.im, h.re) * 180) / Math.PI : 0;
    const [f, spl, phase] = roundFrequencyResponsePoint(
      frequencyHz,
      levelDb + 10 * Math.log10(h.re * h.re + h.im * h.im) + noiseDb,
      phaseDeg
    );
    frequencies_hz.push(f);
    spl_db.push(spl);
    phase_degrees.push(phase);
  }

  const truth: RoomModelTruth = {
    include,
    speedOfSoundMS: c,
    t60Seconds,
    dampingPerSecond: damping,
    directPathM,
    modes,
    reflections
  };
  return {
    kind: 'frequency_response',
    spec,
    metadata: toIngestMetadata(spec),
    frequencies_hz,
    spl_db,
    phase_degrees,
    levelAt,
    baselineAt: (): number => levelDb,
    text: frequencyResponseText(spec, startHz, endHz, { frequencies_hz, spl_db, phase_degrees }),
    truth
  };
}

/**
 * The `buildImpulseResponse` spec for the same room and positions: the room's
 * T60 and each included surface's reflection at its predicted delay and level.
 * Spread it and add any other impulse-response options.
 *
 * @example
 * const ir = buildImpulseResponse({ ...roomImpulseSpec(fr.truth), tailLevelDb: -30, seed: 2 });
 */
export function roomImpulseSpec(truth: RoomModelTruth): ImpulseResponseSpec {
  return {
    t60Seconds: truth.t60Seconds,
    reflections: truth.reflections
      .filter(r => r.included)
      .map(r => ({ delayMs: r.delayMs, levelDb: r.levelDb }))
  };
}
