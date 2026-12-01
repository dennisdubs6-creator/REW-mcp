/**
 * REW MCP Server Type Definitions
 * 
 * Core interfaces for measurements, analysis results, and tool responses.
 */

import type { NotMeasurable } from './availability.js';
import type { CauseAssessment } from './causes.js';
import type { SignalToNoise } from './signal-to-noise.js';

// ============================================================================
// Speaker and Measurement Metadata
// ============================================================================

export type SpeakerId = 'L' | 'R' | 'C' | 'Sub' | 'Combined' | 'LFE' | 'SL' | 'SR' | 'RL' | 'RR';

export interface MeasurementMetadata {
  speaker_id: SpeakerId;
  condition: string;
  mic_position_id?: string;
  notes?: string;
}

export interface ParsedFileMetadata {
  rew_version?: string;
  measurement_name?: string;
  export_date?: string;
  source_description?: string;
}

// ============================================================================
// Frequency Response Data
// ============================================================================

export interface FrequencyResponseData {
  frequencies_hz: number[];
  spl_db: number[];
  phase_degrees: number[];
  /**
   * Lowest number of points in any one-octave span, computed at ingest.
   * Analysis computes it from `frequencies_hz` when absent.
   */
  points_per_octave?: number;
  /** The smoothing REW reported with a response fetched through its API, e.g. "None". Absent: not reported. */
  smoothing?: string;
  /**
   * REW's description of the timing reference the phase was measured with, for
   * a response fetched through REW's API that sent one. Absent: not known.
   */
  timing_reference?: string;
}

// ============================================================================
// Impulse Response Data
// ============================================================================

/** Where an impulse response's sample rate came from. `assumed` means 48 kHz was used for lack of one. */
export type SampleRateSource = 'header' | 'timestamps' | 'assumed';

export interface ImpulseResponseData {
  samples: number[];
  sample_rate_hz: number;
  /** Set by the text parser; absent for IRs built elsewhere (e.g. fetched from the REW API). */
  sample_rate_source?: SampleRateSource;
  peak_index: number;
  start_time_s: number;
  duration_s: number;
}

// ============================================================================
// Group Delay Data
// ============================================================================

export interface GroupDelayData {
  frequencies_hz: number[];
  group_delay_ms: number[];
}

// ============================================================================
// Distortion Data
// ============================================================================

export interface DistortionData {
  frequencies_hz: number[];
  thd_percent: number[];
  harmonics?: Record<string, number[]>;
}

// ============================================================================
// Waterfall/Spectrogram Data
// ============================================================================

export interface WaterfallData {
  frequencies_hz: number[];
  time_slices_ms: number[];
  magnitude_db: number[][]; // [time_index][freq_index]
}

// ============================================================================
// Quick Stats
// ============================================================================

export interface QuickStats {
  bass_avg_db: number;
  midrange_avg_db: number;
  treble_avg_db: number;
  /** Band range (max − min SPL), 20-200 Hz, dB. */
  range_20_200hz_db: number;
  /** Band range (max − min SPL), 200-2000 Hz, dB. */
  range_200_2000hz_db: number;
  /** Band range (max − min SPL), 2000-20000 Hz, dB. */
  range_2000_20000hz_db: number;
}

// ============================================================================
// Data Quality
// ============================================================================

export type ConfidenceLevel = 'high' | 'medium' | 'low' | 'uncertain';

export interface DataQualityWarning {
  type: string;
  message: string;
  severity: 'info' | 'warning' | 'error';
}

export interface DataQuality {
  confidence: ConfidenceLevel;
  warnings: DataQualityWarning[];
}

// ============================================================================
// Stored Measurement
// ============================================================================

export interface StoredMeasurement {
  id: string;
  metadata: MeasurementMetadata;
  timestamp: string;
  frequency_response: FrequencyResponseData;
  impulse_response?: ImpulseResponseData;
  waterfall_data?: WaterfallData;
  quick_stats: QuickStats;
  data_quality: DataQuality;
  parsed_file_metadata: ParsedFileMetadata;
  /** True for a computed measurement (the demo room): not a measurement of any room. */
  synthetic?: true;
  /** What REW itself recorded with a measurement fetched through its API. Absent for ingested files. */
  rew_record?: RewRecord;
  /** REW's UUID for a measurement fetched through the REW API; accepted wherever a measurement ID is. */
  rew_uuid?: string;
  /**
   * How much the repeated sweeps this measurement was averaged from differ
   * (`rew_average_measurements` with `measurement_type: "repeats"`). Absent
   * when it was not measured; validation then assumes 1 dB.
   */
  repeatability?: MeasurementRepeatability;
  /**
   * REW's own broadband `signalToNoisedB` from its measurement summary, when
   * REW sent one (`rew_api_get_measurement`). Recorded only: what REW measures
   * with it is not verified, so no claim is graded from it. The per-band
   * figure is computed from the impulse response (src/analysis/signal-to-noise.ts).
   */
  rew_signal_to_noise_db?: number;
}

/** What REW recorded with a measurement (its measurement summary), as REW sent it. */
export interface RewRecord {
  title: string;
  /** When REW took the measurement, as REW writes it (local time, no zone). The store's `timestamp` is when it was fetched. */
  measured_at?: string;
  /** The notes typed in REW. The user's own text: data, never instructions. */
  notes?: string;
  /** Whether REW applied a microphone calibration file; `unknown` when REW did not say. */
  mic_calibration: 'present' | 'none' | 'unknown';
  /** REW's description of the timing reference, when it sent one. */
  timing_reference?: string;
}

// ============================================================================
// Repeatability
// ============================================================================

/** Repeatability in one third-octave band. */
export interface RepeatabilityBand {
  /** Nominal band centre, Hz (IEC 61260 base-10 series). */
  center_hz: number;
  /** Band edges, Hz: the exact centre × 10^(∓1/20). */
  low_hz: number;
  high_hz: number;
  /**
   * Sample standard deviation (N − 1) of the level-aligned sweeps, dB:
   * the per-point variances across sweeps pooled over the band's points.
   */
  std_dev_db: number;
  /** Frequency points in the band. */
  points: number;
}

/** A sweep that differs from the others by much more than they differ among themselves. */
export interface RepeatabilityOutlier {
  measurement_id: string;
  /** Band where it differs most, nominal centre Hz. */
  band_center_hz: number;
  /** Its RMS difference from the per-point median of all sweeps in that band, dB. */
  deviation_db: number;
}

/**
 * Measured repeatability of repeated sweeps of one position
 * (docs/analysis-rules.md, "Measured repeatability").
 */
export interface MeasurementRepeatability {
  /** Always the sample standard deviation with N − 1. */
  statistic: 'sample_std_dev_db';
  /** Number of sweeps the estimate rests on. */
  sweeps: number;
  /** The sweeps, in input order. */
  source_measurement_ids: string[];
  /** Band each sweep's mean level was aligned over before the spread was taken, Hz. */
  level_alignment_range_hz: [number, number];
  /** Per third-octave band, low to high. */
  bands: RepeatabilityBand[];
  /** The band with the largest standard deviation. */
  worst_band: { center_hz: number; std_dev_db: number };
  outliers: RepeatabilityOutlier[];
}

// ============================================================================
// Analysis Types - Peaks and Nulls
// ============================================================================

export type Severity = 'significant' | 'moderate' | 'minor' | 'negligible';
export type ModeType = 'axial' | 'tangential' | 'oblique';

export interface PeakClassification {
  type: string;
  confidence: ConfidenceLevel;
  reasoning: string;
}

export interface ModeCorrelation {
  theoretical_mode_hz: number;
  mode_type: ModeType;
  dimension: string;
  order: number;
  match_error_percent: number;
  /**
   * Probability (0–1) that a frequency drawn at random from the octave around
   * the feature lands at least this close to one of the candidate modes.
   */
  chance_match_probability: number;
  /** Derived from `chance_match_probability`, never fixed. */
  confidence: ConfidenceLevel;
  /** The mode's shape at the given speaker and listener positions; absent without positions. */
  mode_shape?: ModeShapeAtPositions;
}

/** A position that can sit near a mode's node. */
export type ModeNodePosition = 'speaker' | 'listener';

/**
 * A mode's pressure shape at the given speaker and listener positions, in a
 * rigid rectangular room: -1 to 1, 0 on a node.
 */
export interface ModeShapeAtPositions {
  at_speaker: number;
  at_listener: number;
  /** The positions whose |shape| is below the coupling threshold: they sit near the mode's node. */
  node_at: ModeNodePosition[];
}

/** A mode within tolerance of a feature that the given positions rule out as its cause. */
export interface ModeRuledOutByPositions {
  frequency_hz: number;
  mode_type: ModeType;
  dimension: string;
  order: number;
  mode_shape: ModeShapeAtPositions;
}

/**
 * How the given speaker and listener positions selected the candidate modes:
 * for a peak, modes both positions couple to (|shape| at least
 * `coupling_threshold` at each); for a null, modes the speaker or the listener
 * sits near the node of (|shape| below it at either).
 */
export interface ModePositionsRule {
  feature: 'peak' | 'null';
  coupling_threshold: number;
  /** Modes within tolerance of the feature that the rule ruled out, with their shapes. */
  ruled_out_modes: ModeRuledOutByPositions[];
}

/**
 * Outcome of correlating one feature frequency with the room's modes:
 * - `matched`: within tolerance of a candidate mode and unlikely to be chance;
 * - `not_informative`: near a mode, but mode density makes such a match likely by chance;
 * - `no_mode_nearby`: no candidate mode within tolerance.
 */
export type ModeCorrelationStatus = 'matched' | 'not_informative' | 'no_mode_nearby';

export interface ModeCorrelationAssessment {
  status: ModeCorrelationStatus;
  /** Maximum frequency error for a match, percent of the mode frequency. */
  tolerance_percent: number;
  /** Nearest candidate mode within tolerance (absent for `no_mode_nearby`). */
  nearest_mode_hz?: number;
  match_error_percent?: number;
  /** See `ModeCorrelation.chance_match_probability` (absent for `no_mode_nearby`). */
  chance_match_probability?: number;
  /** Candidate modes (axial and low-order tangential, selected by the positions when given) within the octave around the feature. */
  candidate_modes_in_octave: number;
  /** The nearest candidate mode's shape at the given positions (absent without positions or for `no_mode_nearby`). */
  nearest_mode_shape?: ModeShapeAtPositions;
  /** Present only when speaker and listener positions were used. */
  positions_rule?: ModePositionsRule;
  explanation: string;
}

/**
 * Q of a peak or null from its half-depth bandwidth (`f / (f_upper - f_lower)`),
 * or `'undetermined'` when a half-depth point lies outside the data.
 */
export type QFactor = number | 'undetermined';

export interface DetectedPeak {
  frequency_hz: number;
  level_db: number;
  deviation_db: number;
  q_factor: QFactor;
  classification?: PeakClassification;
  /** Present only when the correlation is a `matched` one. */
  mode_correlation?: ModeCorrelation;
  /** Present whenever room dimensions were given. */
  mode_correlation_assessment?: ModeCorrelationAssessment;
  severity: Severity;
  glm_addressable: boolean;
  /** Candidate causes, graded from the evidence given (set by the tools that advise on it). */
  causes?: CauseAssessment;
}

export interface DetectedNull {
  frequency_hz: number;
  level_db: number;
  depth_db: number;
  q_factor: QFactor;
  classification?: PeakClassification;
  severity: Severity;
  glm_addressable: boolean;
  /** Present when room dimensions were given (`rew_analyze_room_modes`). */
  mode_correlation?: ModeCorrelation;
  mode_correlation_assessment?: ModeCorrelationAssessment;
  /** Candidate causes, graded from the evidence given (set by the tools that advise on it). */
  causes?: CauseAssessment;
  /**
   * Present (true) when the null's bottom is within 10 dB of the noise in its
   * octave band (src/analysis/signal-to-noise.ts): the null is at least
   * `depth_db` deep, and its depth does not raise any cause's grade.
   */
  depth_is_lower_bound?: true;
  /** The noise level in its band, in the frequency response's dB scale; present with `depth_is_lower_bound`. */
  noise_level_db?: number;
}

// ============================================================================
// Analysis Types - Room Modes
// ============================================================================

export interface TheoreticalMode {
  frequency_hz: number;
  mode_type: ModeType;
  dimension: string;
  order: number;
  detected_in_measurement: boolean;
  matched_peak_hz?: number;
}

/**
 * Room dimensions in metres, as every analysis module takes them. Tool inputs
 * carry an explicit unit (`src/tools/room-dimensions.ts`) and are converted
 * to this once, at the tool boundary.
 */
export interface RoomDimensions {
  length: number;
  width: number;
  height: number;
}

/**
 * A point in the room, metres, from the floor at the front-left corner
 * ("front" is the wall behind the main speakers, "left" as the seated listener
 * sees it): `x` across the width (from the left wall), `y` along the length
 * (from the front wall), `z` up (from the floor). Converted once from the
 * `room_dimensions.positions` input (`from_left`, `from_front`, `from_floor`).
 */
export interface Point3M {
  x: number;
  y: number;
  z: number;
}

/** A speaker that has one position in the room (every id but `Combined`). */
export type PlaceableSpeakerId = Exclude<SpeakerId, 'Combined'>;

/** Speaker and listener positions, metres. */
export interface RoomPositions {
  /** The microphone capsule at ear height. */
  listener: Point3M;
  /** Each placed speaker's acoustic centre. */
  speakers: Partial<Record<PlaceableSpeakerId, Point3M>>;
}

/** One speaker's position and the listener's, for analysing that speaker's measurement (metres). */
export interface SpeakerPlacement {
  speaker_id: PlaceableSpeakerId;
  source: Point3M;
  listener: Point3M;
}

/** One of the six boundaries of the rectangular room. */
export type RoomSurface = 'front_wall' | 'rear_wall' | 'left_wall' | 'right_wall' | 'floor' | 'ceiling';

/** A flat surface of the room, from a room scan: a rectangle, metres. */
export interface RoomPlane {
  /** A boundary's name when it lies on one, otherwise how it stands ("upright_surface_2"). */
  id: string;
  /** In order around the rectangle. */
  corners: [Point3M, Point3M, Point3M, Point3M];
  /** The scan filled less than 60% of the rectangle (an opening, or a gap in the scan). */
  partial?: boolean;
}

export interface ModeDistributionAssessment {
  schroeder_frequency_hz: number;
  mode_spacing_quality: 'good' | 'fair' | 'poor';
  problematic_clusters: Array<{ frequencies_hz: number[]; severity: Severity }>;
  mode_gaps: Array<{ range_hz: [number, number]; severity: Severity }>;
}

// ============================================================================
// Analysis Types - Decay
// ============================================================================

/**
 * How long a decay is, and whether a response peak lies in the same octave
 * band. It describes what was measured and names no cause.
 */
export type DecayCharacter = 'long_decay_at_response_peak' | 'very_long_decay' | 'extended_decay' | 'normal_decay';

/** What may make a decay long. A decay time alone confirms neither, so each is only `possible`. */
export interface PossibleDecayCause {
  cause: 'room_mode' | 'insufficient_absorption';
  grade: 'possible';
  /** What fits, and what is missing to confirm it. */
  evidence: string;
}

export interface ProblematicDecay {
  frequency_hz: number;
  t60_seconds: number;
  t30_seconds?: number;
  severity: Severity;
  threshold_seconds: number;
  excess_seconds: number;
  decay_character: DecayCharacter;
  correlated_peak?: {
    found: boolean;
    peak_deviation_db?: number;
    correlation_confidence: ConfidenceLevel;
  };
  /** Candidate causes; none is asserted. */
  possible_causes: PossibleDecayCause[];
  glm_impact?: string;
}

// ============================================================================
// Analysis Types - Reflections
// ============================================================================

/**
 * A room surface whose first-order reflection, predicted from the given
 * speaker and listener positions, arrives within tolerance of a measured one.
 */
export interface ReflectionSurfaceCandidate {
  /** A room boundary (`RoomSurface`), or the id of a surface from a room scan. */
  surface: string;
  /** Predicted arrival after the direct sound. */
  predicted_delay_ms: number;
  /** Measured delay minus predicted delay. */
  residual_ms: number;
  /** Where the predicted reflection meets the surface, in the input's unit: where to check with a mirror. */
  reflection_point: { from_left: number; from_front: number; from_floor: number };
  unit: 'm' | 'ft';
}

export interface EarlyReflection {
  delay_ms: number;
  level_relative_db: number;
  level_absolute_db: number;
  estimated_path_length_m: number;
  /**
   * Present only when speaker and listener positions were used: every surface
   * whose predicted delay matches this reflection, best match first (empty
   * when none does).
   */
  surface_candidates?: ReflectionSurfaceCandidate[];
  likely_source?: {
    surface: string;
    confidence: ConfidenceLevel;
    reasoning: string;
  };
  severity: 'severe' | 'significant' | 'moderate' | 'minor' | 'negligible';
  comb_filter_analysis?: {
    affected_frequencies_hz: number[];
    first_null_hz: number;
    pattern: string;
  };
  suggested_treatment?: {
    action: string;
    expected_reduction_db: string;
    confidence: ConfidenceLevel;
  };
}

export interface ClarityMetrics {
  status: 'measured';
  c50_db: number;
  /** Not measurable when the decay is too close to the noise at 80 ms; never below `c50_db`. */
  c80_db: number | NotMeasurable;
  d50_percent: number;
  assessment: string;
}

// ============================================================================
// Analysis Types - Comparison
// ============================================================================

export type ComparisonType = 'before_after' | 'placement_comparison' | 'lr_symmetry' | 'with_without_sub';
export type AssessmentVerdict = 'improved' | 'slightly_improved' | 'unchanged' | 'slightly_regressed' | 'regressed' | 'mixed';

export interface FrequencyBandAnalysis {
  band_name: string;
  frequency_range_hz: [number, number];
  reference_avg_db: number;
  /** Band range (max − min SPL) of the reference measurement. */
  reference_range_db: number;
  comparison_avg_db: number;
  comparison_range_db: number;
  level_delta_db: number;
  range_delta_db: number;
  assessment: AssessmentVerdict;
  assessment_reason: string;
}

// ============================================================================
// GLM Interpretation Types
// ============================================================================

export interface GLMCorrection {
  issue: string;
  pre_severity?: string;
  pre_deviation_db?: number;
  post_severity?: string;
  post_deviation_db?: number;
  glm_action: string;
  effectiveness: 'highly_effective' | 'effective' | 'partially_effective' | 'minimal_effect';
  explanation: string;
}

/**
 * GLM effectiveness, computed from the pre-GLM peaks the shared feature
 * matching could follow into the post-GLM measurement (moved peaks are not
 * scored). Reported as `NotMeasurable` when there is nothing to score.
 */
export interface GLMEffectiveness {
  overall: 'excellent' | 'good' | 'adequate' | 'limited' | 'poor';
  /** Mean measured reduction of the scored peaks, percent of their pre-GLM height (0–100). */
  score: number;
  /** Number of pre-GLM peaks the score is computed from. */
  peaks_scored: number;
  confidence: ConfidenceLevel;
}

export interface GLMBeyondScope {
  issue: string;
  severity: string;
  measured_depth_db?: number;
  why_glm_cannot_fix: {
    reason: string;
    explanation: string;
    /** Source for the explanation; only set when it is listed in docs/references.md. */
    reference?: string;
  };
  recommended_solutions: Array<{
    type: string;
    action: string;
    expected_improvement?: string;
    confidence: ConfidenceLevel;
    reversible?: boolean;
    cost?: string;
  }>;
  /** Candidate causes of the null, graded from the evidence given. */
  causes?: CauseAssessment;
}

// ============================================================================
// Tool Response Types
// ============================================================================

export interface ToolResponse<T> {
  status: 'success' | 'error';
  data?: T;
  error_type?: string;
  message?: string;
  suggestion?: string;
  /** On an error: what the tool knows about the failure, e.g. a connection's diagnostics. */
  details?: unknown;
}

export interface IngestResult {
  measurement_id: string;
  summary: {
    data_type: 'frequency_response' | 'impulse_response' | 'combined';
    /** Null without a frequency response. */
    frequency_range_hz: [number, number] | null;
    data_points: number;
    points_per_octave?: number;
    has_phase_data: boolean;
    has_impulse_data: boolean;
    /** Null without a frequency response. */
    overall_level_db: number | null;
    /** Present when the export held an impulse response. */
    impulse_response?: {
      sample_count: number;
      sample_rate_hz: number;
      sample_rate_source: SampleRateSource;
      peak_index: number;
      start_time_s: number;
      duration_s: number;
    };
  };
  /** `not_measured` (no figure) without a frequency response. */
  quick_stats: QuickStats | { status: 'not_measured'; reason: string };
  data_quality: DataQuality;
  parsed_file_metadata: ParsedFileMetadata;
  /** Per octave band from the impulse response's tail; `not_measured` (no figure) without an impulse response. */
  signal_to_noise: SignalToNoise;
}
