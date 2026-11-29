/**
 * Types for the ground-truth measurement fixtures.
 *
 * Specs are plain data so they can be shared, spread and combined (see
 * `combineSpecs`). Fixtures are what the builders return: the REW text export
 * to ingest, plus the ground truth that was used to make it.
 */

import type { IngestInput } from '../tools/ingest.js';
import type { RoomSurface } from '../types/index.js';

/** Speaker identifiers accepted by `rew_ingest_measurement`. */
export type SpeakerId = IngestInput['metadata']['speaker_id'];

/** The `metadata` argument passed to `rew_ingest_measurement`. */
export type IngestMetadata = IngestInput['metadata'];

/** Labels shared by every fixture; they become the ingest metadata. */
export interface MeasurementLabel {
  /** Ingest `speaker_id`. Default `'L'`. */
  speakerId?: SpeakerId;
  /** Ingest `condition` (letters, digits, underscores). Default `'fixture'`. */
  condition?: string;
  /** Ingest `mic_position_id`. */
  micPositionId?: string;
  /** Ingest `notes`, also written as the export's `Note:` line. */
  notes?: string;
  /** `Measurement:` name written into the export header. */
  name?: string;
}

/**
 * A peak or null shaped as an analog parametric (peaking) EQ biquad:
 * `H(s) = (s² + s·A/Q + 1) / (s² + s/(A·Q) + 1)`, `A = 10^(±depth/40)`.
 *
 * Ground truth this guarantees, relative to the response without the feature:
 * - the level at `frequencyHz` is exactly `+depthDb` (peak) or `-depthDb` (null);
 * - the two half-depth points (`±depthDb/2`) are `frequencyHz/q` apart, so
 *   `frequencyHz / (f_upper - f_lower) === q`;
 * - the phase is the filter's minimum phase.
 */
export interface FeatureSpec {
  kind: 'peak' | 'null';
  /** Centre frequency in Hz. */
  frequencyHz: number;
  /** Depth in dB, as a positive number for both kinds. */
  depthDb: number;
  /** Quality factor measured at the half-depth points. */
  q: number;
}

/** An analog high-pass or low-pass crossover filter. */
export interface CrossoverFilterSpec {
  /** Corner frequency in Hz (-3 dB for Butterworth, -6 dB for Linkwitz-Riley). */
  frequencyHz: number;
  /** Filter order. Default 4. Linkwitz-Riley needs an even order. */
  order?: number;
  /** Default `'linkwitz-riley'`. */
  alignment?: 'butterworth' | 'linkwitz-riley';
}

/** Deterministic sinusoidal ripple along a log-frequency axis. */
export interface RippleSpec {
  /** Peak amplitude of the ripple in dB (so peak-to-peak is twice this). */
  amplitudeDb: number;
  /** Ripple cycles per octave. Default 3. */
  cyclesPerOctave?: number;
  /** Ripple phase at 1 kHz, in degrees. Default 0. */
  phaseDeg?: number;
}

/** Seeded random per-point level noise (independent Gaussian per point). */
export interface LevelNoiseSpec {
  /** Standard deviation in dB. */
  stdDb: number;
  /** PRNG seed. Default 1. */
  seed?: number;
}

/**
 * Phase written into the export.
 * - `'none'`: every phase value is `0.0`, as REW writes when there is no phase data.
 * - `'minimum'`: the minimum phase of the features and crossover filters.
 * - `{ delayMs }`: minimum phase plus a pure delay of `delayMs` milliseconds.
 */
export type PhaseSpec = 'none' | 'minimum' | { delayMs: number };

/** Specification of a synthetic frequency-response measurement. */
export interface FrequencyResponseSpec extends MeasurementLabel {
  /** First frequency in Hz. Default 20. */
  startHz?: number;
  /** Last frequency in Hz (inclusive when on the grid). Default 20000. */
  endHz?: number;
  /** Log-spaced resolution: frequency i is `startHz · 2^(i/pointsPerOctave)`. Default 48. */
  pointsPerOctave?: number;
  /** Baseline level in dB SPL. Default 75. */
  levelDb?: number;
  /** Broadband tilt in dB per octave, pivoting at 1 kHz. Default 0. */
  tiltDbPerOctave?: number;
  /** Peaks and nulls, applied multiplicatively (they stack like EQ filters). */
  features?: FeatureSpec[];
  /** High-pass crossover (e.g. bass-managed mains). */
  highpass?: CrossoverFilterSpec;
  /** Low-pass crossover (e.g. a subwoofer). */
  lowpass?: CrossoverFilterSpec;
  /** Deterministic ripple; part of the noise-free model. */
  ripple?: RippleSpec;
  /** Random level noise; not part of the noise-free model. */
  noise?: LevelNoiseSpec;
  /** Default `'none'`. */
  phase?: PhaseSpec;
  /** Add 180° to the phase (polarity inverted). Default false. */
  invertPolarity?: boolean;
}

/** A built frequency-response measurement and its ground truth. */
export interface FrequencyResponseFixture {
  kind: 'frequency_response';
  /** The spec as given (defaults not filled in). */
  spec: FrequencyResponseSpec;
  /** Ingest metadata derived from the labels. */
  metadata: IngestMetadata;
  /** Values exactly as written in `text` (rounded to the written precision). */
  frequencies_hz: number[];
  spl_db: number[];
  phase_degrees: number[];
  /** Noise-free model level in dB at any frequency (features, filters, tilt, ripple). */
  levelAt(frequencyHz: number): number;
  /** Model level without the features: the reference a feature's depth is measured from. */
  baselineAt(frequencyHz: number): number;
  /** REW "Export measurement as text" content, ready for `rew_ingest_measurement`. */
  text: string;
}

/**
 * The two impulse-response text formats in docs/file-formats.md.
 * - `'one-column'`: Format A, REW's standard export. Un-starred header lines,
 *   numeric header values with trailing `// comment`, a blank line, then one
 *   amplitude per line.
 * - `'two-column'`: Format B. `*` comment header with `Sample Rate:`, then
 *   tab-separated `time amplitude` lines.
 */
export type ImpulseResponseFormat = 'one-column' | 'two-column';

/** A discrete reflection: a delayed, scaled copy of the direct sound. */
export interface ReflectionSpec {
  /** Delay after the direct sound in ms. */
  delayMs: number;
  /** Amplitude relative to the direct sound in dB (e.g. -6). */
  levelDb: number;
}

/** A ringing room mode: an exponentially damped sinusoid starting at the direct sound. */
export interface ModeSpec {
  frequencyHz: number;
  /** The mode's own 60 dB decay time in seconds. */
  t60Seconds: number;
  /** Initial sinusoid amplitude relative to the direct sound in dB. */
  levelDb: number;
}

/** Specification of a synthetic impulse-response measurement. */
export interface ImpulseResponseSpec extends MeasurementLabel {
  /**
   * 60 dB decay time of the diffuse tail in seconds. The tail is white
   * Gaussian noise under an envelope falling exactly 60 dB in this time, so its
   * Schroeder decay slope is -60/t60Seconds dB/s in every frequency band.
   */
  t60Seconds: number;
  /** Default 48000. */
  sampleRateHz?: number;
  /** Total length in seconds. Default `preRollSeconds + max(1, 1.5 × longest T60)`. */
  durationSeconds?: number;
  /** Time before the direct sound. Default 0.01 s. */
  preRollSeconds?: number;
  /** Include a unit spike as the direct sound. Default true. */
  directSound?: boolean;
  /** Initial RMS level of the diffuse tail relative to the direct sound, in dB. Default -20. */
  tailLevelDb?: number;
  /** Gap between the direct sound and the start of the tail in ms. Default 0. */
  tailOnsetMs?: number;
  reflections?: ReflectionSpec[];
  modes?: ModeSpec[];
  /** Digital Butterworth low-pass applied to everything except the noise floor (e.g. a sub). */
  lowpass?: { frequencyHz: number; order?: number };
  /**
   * Stationary white noise added after normalisation, as an RMS level in dB
   * relative to the IR peak (the peak is normalised to 1.0). Omit for none.
   */
  noiseFloorDb?: number;
  /** PRNG seed. Default 1. The tail and the noise floor use independent streams. */
  seed?: number;
  /** Format of `text`. Default `'one-column'` (REW's standard export). */
  format?: ImpulseResponseFormat;
}

/** Ground truth of a built impulse response. */
export interface ImpulseResponseTruth {
  t60Seconds: number;
  sampleRateHz: number;
  /** Index of the largest |sample|. */
  peakIndex: number;
  /** Time of the first sample relative to the peak, in seconds (≤ 0). */
  startTimeSeconds: number;
  sampleCount: number;
  /** Energy-equivalent initial RMS level of the tail relative to the peak, in dB. */
  tailStartDb: number;
  /** As specified, or null when there is no noise floor. */
  noiseFloorDb: number | null;
  /** `tailStartDb - noiseFloorDb`: the decay range available above the floor (broadband, white). */
  decayDynamicRangeDb: number | null;
}

/** A built impulse-response measurement and its ground truth. */
export interface ImpulseResponseFixture {
  kind: 'impulse_response';
  spec: ImpulseResponseSpec;
  metadata: IngestMetadata;
  /** Normalised samples (peak 1.0) before text formatting. */
  samples: number[];
  truth: ImpulseResponseTruth;
  /** Export in `spec.format` (default `'one-column'`). */
  text: string;
  /** The same IR in either documented format. */
  toText(format: ImpulseResponseFormat): string;
}

/** Anything the MCP harness can ingest. */
export type MeasurementFixture = FrequencyResponseFixture | ImpulseResponseFixture;

// ---------------------------------------------------------------------------
// Room model (comparison-findings ticket 05)
// ---------------------------------------------------------------------------

/** A boundary of the rectangular room (the production type, so names match tool output). */
export type { RoomSurface };

/** Inside dimensions of a rectangular room, in metres. */
export interface RoomDimensionsM {
  /** Front wall to rear wall (the axis `from_front` runs along), m. */
  length: number;
  /** Left wall to right wall (the axis `from_left` runs along), m. */
  width: number;
  /** Floor to ceiling, m. */
  height: number;
}

/**
 * A point in the room, in metres, measured from the floor at the front-left
 * corner: the same keys and convention as the tools' `room_dimensions.positions`.
 */
export interface RoomPositionM {
  /** Distance from the left wall, across the width, m. */
  from_left: number;
  /** Distance from the front wall, along the length, m. */
  from_front: number;
  /** Height above the floor, m. */
  from_floor: number;
}

/** A room with one speaker and one listener, in metres. Spread into a `RoomModelSpec`. */
export interface RoomLayout {
  room: RoomDimensionsM;
  speaker: RoomPositionM;
  listener: RoomPositionM;
}

/**
 * Which parts of the room model make the response.
 * - `'modes'`: the damped modal sum alone.
 * - `'reflections'`: the direct sound plus the first-order (image-source) reflections.
 * - `'both'`: the modal sum multiplied by the reflections' comb filter.
 */
export type RoomModelInclude = 'modes' | 'reflections' | 'both';

/** Specification of a frequency response computed from a rectangular room. */
export interface RoomModelSpec extends RoomLayout, MeasurementLabel {
  /** Default `'both'`. */
  include?: RoomModelInclude;
  /** 60 dB decay time of every mode in seconds (sets the damping). Default 0.4. */
  t60Seconds?: number;
  /** Modes up to this frequency (Hz) are summed. Default twice `endHz`. */
  maxModeHz?: number;
  /** Surfaces whose first-order reflection is included. Default all six. */
  surfaces?: RoomSurface[];
  /** Pressure reflection coefficient per surface, 0..1. Default 1 (rigid). */
  reflectionCoefficients?: Partial<Record<RoomSurface, number>>;
  /** Default 343 m/s. */
  speedOfSoundMS?: number;
  /** First frequency in Hz. Default 20. */
  startHz?: number;
  /** Last frequency in Hz. Default 500. */
  endHz?: number;
  /** Log-spaced resolution. Default 96. */
  pointsPerOctave?: number;
  /** Level of the direct sound alone at the listener (the baseline), dB SPL. Default 75. */
  levelDb?: number;
  /** Seeded random level noise added to the written SPL. */
  noise?: LevelNoiseSpec;
  /** Write the model's phase (relative to the direct arrival). Default false: phase is 0.0. */
  includePhase?: boolean;
}

/** One room mode, with its pressure shape at the speaker and the listener. */
export interface RoomModeTruth {
  /** `c/2 · √((l/L)² + (w/W)² + (h/H)²)`, Hz. */
  frequencyHz: number;
  type: 'axial' | 'tangential' | 'oblique';
  /** Half-wavelengths along each dimension. */
  indices: { length: number; width: number; height: number };
  /**
   * `cos(w·π·from_left/W) · cos(l·π·from_front/L) · cos(h·π·from_floor/H)` at the
   * speaker, unitless in [-1, 1]; values within 1e-9 of 0 are exactly 0.
   */
  shapeAtSpeaker: number;
  /** The same at the listener. */
  shapeAtListener: number;
}

/** One surface's first-order reflection, as a single reflection alone would behave. */
export interface SurfaceReflectionTruth {
  surface: RoomSurface;
  /** Whether this reflection is in the response (`include` and `surfaces`). */
  included: boolean;
  /** Image source to listener, m. */
  reflectedPathM: number;
  /** Reflected path minus direct path, m. */
  pathDifferenceM: number;
  /** Arrival after the direct sound, `pathDifferenceM / c`, ms. */
  delayMs: number;
  /** Reflected over direct pressure: `coefficient · directPathM / reflectedPathM`, unitless. */
  amplitudeRatio: number;
  /** `20·log10(amplitudeRatio)`, dB (negative). */
  levelDb: number;
  /** First cancellation, `c / (2 · pathDifferenceM)`, Hz. Further nulls at odd multiples. */
  firstNullHz: number;
  /** Deepest null this reflection alone can cut, `-20·log10(1 - amplitudeRatio)`, dB (positive). */
  deepestNullDb: number;
}

/** Ground truth of a room-model response. */
export interface RoomModelTruth {
  include: RoomModelInclude;
  /** m/s. */
  speedOfSoundMS: number;
  /** Decay time of every mode, s. */
  t60Seconds: number;
  /** Modal damping constant δ = 3·ln(10) / t60Seconds, 1/s. */
  dampingPerSecond: number;
  /** Speaker to listener, m. */
  directPathM: number;
  /** Every mode in the sum (up to `maxModeHz`), ascending; the (0,0,0) term is not listed. Listed even when `include` is `'reflections'`. */
  modes: RoomModeTruth[];
  /** All six surfaces in the order front, rear, left, right, floor, ceiling. */
  reflections: SurfaceReflectionTruth[];
}

/** A room-model frequency response: the same shape as `buildFrequencyResponse`, plus `truth`. */
export interface RoomModelFixture extends FrequencyResponseFixture {
  spec: RoomModelSpec;
  truth: RoomModelTruth;
}
