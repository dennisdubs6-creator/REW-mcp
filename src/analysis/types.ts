/**
 * Core acoustic analysis & measurement data types.
 * All physical room dimensions are strictly in SI metres.
 */

export type Severity = "significant" | "moderate" | "minor" | "negligible";
export type ConfidenceLevel = "high" | "medium" | "low" | "uncertain";

export interface FrequencyResponseData {
  frequencies_hz: number[];
  spl_db: number[];
  phase_degrees: number[];
  smoothing?: string;
  unit?: string;
}

export interface ImpulseResponseData {
  samples: number[];
  sample_rate_hz: number;
  peak_index: number;
  start_time_s: number;
  duration_s: number;
  timing_reference?: string;
}

export interface RoomDimensionsM {
  length_m: number;
  width_m: number;
  height_m: number;
}

export interface SpectrumPoint {
  hz: number;
  db: number;
}

export interface BandStat {
  band: string;
  low_hz: number;
  high_hz: number;
  mean_db: number | null;
  min_db: number | null;
  max_db: number | null;
  range_db: number | null;
  point_count: number;
}

export interface DetectedFeature {
  kind: "peak" | "null";
  frequency_hz: number;
  level_db: number;
  /** Signed deviation from ±1-octave log-resampled median baseline (dB). */
  deviation_db: number;
  /** -3 dB (or +3 dB for null) bandwidth Q factor; null when unmeasurable. */
  q_factor: number | null;
  bandwidth_hz: number | null;
  severity: Severity;
  eq_correctable: boolean;
}

export interface SpectrumSummary {
  range_hz: [number, number];
  point_count: number;
  mean_db: number;
  std_dev_db: number;
  min: SpectrumPoint;
  max: SpectrumPoint;
  bands: BandStat[];
  peaks: DetectedFeature[];
  nulls: DetectedFeature[];
  total_peaks_found: number;
  total_nulls_found: number;
  truncated: boolean;
}

export interface StoredMeasurement {
  id: string;
  source: "offline_ingest" | "rew_live";
  title: string;
  notes?: string;
  timestamp: string;
  speaker_id?: string;
  condition?: string;
  frequency_response?: FrequencyResponseData;
  impulse_response?: ImpulseResponseData;
  metadata?: Record<string, unknown>;
}
