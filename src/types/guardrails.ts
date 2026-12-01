/**
 * Guardrail fields every advice-producing tool output carries
 * (docs/guardrails.md, "Human-in-the-Loop Principle" and "Required Disclosures").
 */

/**
 * What was missing or weak for one call. Stable identifiers, so a client can
 * act on them; the `detail` says what it means for this result.
 *
 * - `low_frequency_resolution`: fewer than 24 points per octave, peaks may be missed;
 * - `measurement_data_quality`: a data-quality warning raised at ingest;
 * - `no_mic_calibration`: REW applied no microphone calibration file;
 * - `timing_reference_unknown`: not known whether mains and sub share a time reference, which their relative phase needs;
 * - `sample_rate_assumed`: no sample rate in the IR export header, 48 kHz assumed;
 * - `low_sample_rate`: IR sampled below 44.1 kHz, reflection timing uncertain;
 * - `single_measurement_position`: one microphone position, not a spatial average;
 * - `room_dimensions_not_given`: default transition frequency, no room-mode candidates;
 * - `causes_not_confirmed`: every candidate cause of a feature is graded only `possible`;
 * - `mode_correlation_not_informative`: modes so dense that a match is likely by chance;
 * - `q_undetermined`: a feature's half-depth points lie outside the data;
 * - `not_analysed`: a section was skipped because its input was not given;
 * - `no_phase_data`: phase, polarity and delay statements cannot be made;
 * - `sub_delay_ambiguous`: the sub delay could be off by whole cycles;
 * - `criterion_not_measured`: a progress criterion had no measurement;
 * - `features_not_compared`: a before-feature could not be read in the after-measurement;
 * - `not_measurable`: a requested value could not be computed;
 * - `decay_not_measurable`: no decay time at some analysed frequencies;
 * - `decay_low_confidence`: decay times resting on T20 / little usable decay;
 * - `decay_band_scatter`: decay times in bands too narrow for one IR to read reliably (ISO 3382-2 Annex A);
 * - `reflection_repeatability_assumed`: a reflection's unchanged bound is assumed, not measured;
 * - `change_not_attributed`: a before/after change was not tested by undoing it, so something else may have made it;
 * - `experiment_assumptions`: what an experiment's predictions assume and how often they were wrong on synthetic rooms;
 * - `synthetic_demo`: the input is the computed demo room, not a measurement;
 * - `noise_floor_not_found`: no stationary noise floor at the end of the IR;
 * - `no_frequency_response`: the measurement has no frequency response to correlate with;
 * - `glm_post_only`: GLM interpreted from the post-GLM measurement alone;
 * - `band_limited_reflection_search`: early arrivals of a band-limited IR cannot be separated;
 * - `reflection_source_unconfirmed`: reflecting surfaces not identified, since path length alone cannot;
 * - `geometry_predicted`: causes graded from speaker and listener positions in an idealised rectangular room;
 * - `proxy_metric`: the change was validated on a stand-in metric;
 * - `partial_comparison`: only part of what was given was compared;
 * - `alignment_fallback`: the target alignment band held no measurement points;
 * - `partial_range`: the requested range extends beyond the measured data;
 * - `feature_within_repeatability`: a change is under twice the measured repeatability, so it counts as unchanged;
 * - `repeatability_not_measured`: no measured repeatability, the 1 dB unchanged bound is assumed;
 * - `low_snr`: a null's bottom is within 10 dB of the noise in its band, so it is at least that deep;
 * - `snr_not_measured`: no per-band signal-to-noise (no impulse response, or no noise floor in a null's band), so null depths are not checked against the noise.
 */
export type LimitationCode =
  | 'low_frequency_resolution'
  | 'measurement_data_quality'
  | 'no_mic_calibration'
  | 'timing_reference_unknown'
  | 'sample_rate_assumed'
  | 'low_sample_rate'
  | 'single_measurement_position'
  | 'room_dimensions_not_given'
  | 'causes_not_confirmed'
  | 'mode_correlation_not_informative'
  | 'q_undetermined'
  | 'not_analysed'
  | 'no_phase_data'
  | 'sub_delay_ambiguous'
  | 'criterion_not_measured'
  | 'features_not_compared'
  | 'not_measurable'
  | 'decay_not_measurable'
  | 'decay_low_confidence'
  | 'decay_band_scatter'
  | 'reflection_repeatability_assumed'
  | 'change_not_attributed'
  | 'experiment_assumptions'
  | 'synthetic_demo'
  | 'noise_floor_not_found'
  | 'no_frequency_response'
  | 'glm_post_only'
  | 'band_limited_reflection_search'
  | 'reflection_source_unconfirmed'
  | 'geometry_predicted'
  | 'proxy_metric'
  | 'partial_comparison'
  | 'alignment_fallback'
  | 'partial_range'
  | 'feature_within_repeatability'
  | 'repeatability_not_measured'
  | 'low_snr'
  | 'snr_not_measured';

export interface ConfidenceLimitation {
  code: LimitationCode;
  /** What was missing or weak, and what it means for this result. */
  detail: string;
}

/**
 * The two fields on every advice-producing tool output. The limitations are
 * derived from this call's inputs and results, never a fixed list: a fully
 * specified call has few, a sparse one more.
 */
export interface GuardrailFields {
  human_judgment_required: true;
  confidence_limitations: ConfidenceLimitation[];
}
