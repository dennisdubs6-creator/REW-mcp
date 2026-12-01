/**
 * Guardrail fields for advice-producing tool outputs
 *
 * The one place `human_judgment_required` and `confidence_limitations` are
 * built (docs/guardrails.md). Each limitation is derived from what this call
 * was given or could not compute: the measurements' resolution, sample rate
 * and data-quality warnings, whether room dimensions and speaker and listener
 * positions were given, how the
 * candidate causes were graded, which Q factors could not be measured,
 * whether sub phase could be assessed, plus the gaps a tool found in its own
 * results (`gaps`). Nothing is added that the call does not show.
 */

import type { ConfidenceLevel, DetectedNull, GLMEffectiveness, ImpulseResponseData, QFactor, StoredMeasurement } from '../types/index.js';
import type { SignalToNoise } from '../types/signal-to-noise.js';
import type { NotMeasurable } from '../types/availability.js';
import type { CauseAssessment } from '../types/causes.js';
import type { ConfidenceLimitation, GuardrailFields, LimitationCode } from '../types/guardrails.js';
import type { SubIntegrationAnalysis } from '../analysis/sub-integration.js';
import { lowResolutionWarning, pointsPerOctave } from '../analysis/peaks-nulls.js';
import { DEFAULT_TRANSITION_FREQUENCY_HZ, MIN_POINTS_PER_OCTAVE_FOR_PEAKS } from '../analysis/rules.js';
import { bandAt, SNR_NULL_MARGIN_DB } from '../analysis/signal-to-noise.js';

/** Sample rate below which reflection timing is uncertain (docs/guardrails.md, "Minimum Data Requirements"). */
export const MIN_IMPULSE_SAMPLE_RATE_HZ = 44100;

/** `parsed_file_metadata.source_description` prefix of a measurement stored by `rew_average_measurements`. */
const SPATIAL_AVERAGE_PREFIX = 'Spatial average of ';

/** Source description for a spatial average of `ids` (set by `rew_average_measurements`). */
export function spatialAverageDescription(ids: string[]): string {
  return `${SPATIAL_AVERAGE_PREFIX}${ids.join(', ')}`;
}

/** True for a measurement stored by `rew_average_measurements`. */
export function isSpatialAverage(measurement: StoredMeasurement): boolean {
  return measurement.parsed_file_metadata.source_description?.startsWith(SPATIAL_AVERAGE_PREFIX) === true;
}

/** Ingest warnings about frequency-response data reported as `measurement_data_quality`. */
const FREQUENCY_RESPONSE_WARNINGS = new Set(['insufficient_data', 'low_resolution', 'limited_bass_range', 'non_monotonic']);
/** Ingest warnings about impulse-response data reported as `measurement_data_quality`. */
const IMPULSE_RESPONSE_WARNINGS = new Set(['short_ir', 'response_length_mismatch', 'invalid_peak_index']);

/** What a measurement without a microphone calibration file can and cannot show. */
export const NO_MIC_CALIBRATION_DETAIL =
  'REW applied no microphone calibration file, so the microphone\'s own response is in the measured levels: overall tonal ' +
  'balance and comparison with a target are uncertain. Comparisons between measurements from the same microphone are not affected.';

/** What one advice-producing call rested on. Every field is optional; give what the tool used. */
export interface AdviceEvidence {
  /** Measurements whose frequency response the advice reads (resolution, data quality). */
  frequencyResponses?: Array<StoredMeasurement | undefined>;
  /** Measurements whose impulse response the advice reads (sample rate, data quality). */
  impulseResponses?: Array<StoredMeasurement | undefined>;
  /**
   * The measurement that stands for the listening position, when the advice
   * is about the room's response there. A single position (not a spatial
   * average) is a limitation.
   */
  listeningPosition?: StoredMeasurement;
  /** Whether room dimensions were given. Leave undefined for tools that take none. */
  roomDimensionsGiven?: boolean;
  /**
   * Whether speaker and listener positions graded the causes: `used`,
   * `not_given`, `not_used` (given, but not for the measured speaker) or
   * `combined` (given, but the measurement is Combined); the tool reports why
   * in `gaps`. Leave undefined for tools that take none.
   */
  roomPositions?: RoomPositionsEvidence;
  /** Reflections were predicted from the surfaces of a room scan, not from a box. */
  scannedSurfaces?: boolean;
  /** Candidate-cause assessments of the reported peaks and nulls. */
  causes?: Array<CauseAssessment | undefined>;
  /** The reported peaks and nulls (for undetermined Q). */
  features?: Array<{ kind: 'peak' | 'null'; frequency_hz: number; q_factor: QFactor }>;
  /** Sub integration analysis, when a sub measurement was analysed. */
  subIntegration?: SubIntegrationAnalysis | SubIntegrationAnalysis[];
  /**
   * The reported nulls of one measurement and its per-band signal-to-noise,
   * when null depths were checked against the noise (`detectIssues` with
   * `signalToNoiseOf`): noise-limited nulls give `low_snr`, nulls whose band
   * has no figure give `snr_not_measured`.
   */
  nullNoise?: NullNoiseEvidence | NullNoiseEvidence[];
  /** Gaps the tool found in its own results (not measured, not measurable, fallbacks). */
  gaps?: ConfidenceLimitation[];
}

/** One measurement's reported nulls and its per-band signal-to-noise. */
export interface NullNoiseEvidence {
  measurementId: string;
  signalToNoise: SignalToNoise;
  nulls: DetectedNull[];
}

/** How speaker and listener positions entered a call (see `AdviceEvidence.roomPositions`). */
export type RoomPositionsEvidence = 'used' | 'not_given' | 'not_used' | 'combined';

const CONFIDENCE_ORDER: ConfidenceLevel[] = ['uncertain', 'low', 'medium', 'high'];

/** The least confident of `levels`. */
export function lowestConfidence(levels: ConfidenceLevel[]): ConfidenceLevel {
  return levels.reduce((low, c) => (CONFIDENCE_ORDER.indexOf(c) < CONFIDENCE_ORDER.indexOf(low) ? c : low));
}

/** A limitation (shorthand for tools building `gaps`). */
export function limitation(code: LimitationCode, detail: string): ConfidenceLimitation {
  return { code, detail };
}

/** L/R symmetry skipped: neither channel, or only one, was given. */
export function lrNotAnalysedLimitation(leftId: string | undefined, rightId: string | undefined): ConfidenceLimitation {
  if (!leftId && !rightId) {
    return limitation('not_analysed', 'L/R symmetry was not analysed: no left_measurement_id and right_measurement_id were given.');
  }
  const given = leftId ? 'left' : 'right';
  const missing = leftId ? 'right_measurement_id' : 'left_measurement_id';
  return limitation('not_analysed', `L/R symmetry was not analysed: only the ${given} measurement was given; it also needs ${missing}.`);
}

/** Mains and sub phase were compared without knowing that they share a time reference. */
export function timingReferenceUnknownLimitation(): ConfidenceLimitation {
  return limitation(
    'timing_reference_unknown',
    'Sub integration: the measurements do not say whether they share a timing reference. Their relative phase, and so any ' +
      'polarity, delay or summed response, holds only if both were taken with the same acoustic or loopback timing reference in REW.'
  );
}

/** Sub integration skipped: no sub measurement was given. */
export function subNotAnalysedLimitation(): ConfidenceLimitation {
  return limitation('not_analysed', 'Sub integration was not analysed: no sub_measurement_id was given.');
}

/**
 * The before/after comparison assumed the 1 dB unchanged bound because the
 * measurements carry no measured repeatability (at `where`, when given).
 */
export function repeatabilityNotMeasuredLimitation(where?: string): ConfidenceLimitation {
  return limitation(
    'repeatability_not_measured',
    `Measurement repeatability was not measured${where ? ` at ${where}` : ''}: a change under 1 dB is assumed to be unchanged, ` +
      'and "more than measurement repeatability" means more than that assumed 1 dB. Average three to five repeated sweeps of the ' +
      'position with rew_average_measurements (measurement_type "repeats") and compare the averages to use the measured figure.'
  );
}

/** Changes counted as unchanged because they are under twice the measured repeatability at their frequency. */
export function withinRepeatabilityLimitation(
  features: Array<{ label: string; change_db: number; bound_db: number }>
): ConfidenceLimitation {
  const list = features
    .map(f => `${f.label} changed ${Math.abs(f.change_db).toFixed(1)} dB, under ${f.bound_db.toFixed(1)} dB`)
    .join('; ');
  return limitation(
    'feature_within_repeatability',
    `Within measured repeatability, so counted as unchanged (${list}): the bound is the larger of 1 dB and twice the standard ` +
      'deviation of the repeated sweeps at that frequency. A real change this small cannot be told from sweep-to-sweep variation.'
  );
}

/** GLM interpreted from the post-GLM measurement alone (post-only heuristics). */
export function glmPostOnlyLimitation(): ConfidenceLimitation {
  return limitation(
    'glm_post_only',
    'No pre-GLM measurement: what GLM corrected cannot be told from the post-GLM measurement alone, so no correction ' +
      'is credited to GLM and its effectiveness is not scored. Give the pre-GLM measurement for the pre/post comparison.'
  );
}

/** A GLM effectiveness score that could not be computed from a pre/post pair. */
export function glmEffectivenessLimitations(effectiveness: GLMEffectiveness | NotMeasurable): ConfidenceLimitation[] {
  return 'status' in effectiveness
    ? [limitation('not_measurable', `GLM effectiveness: ${effectiveness.reason}`)]
    : [];
}

/**
 * `human_judgment_required: true` plus the confidence limitations derived from
 * `evidence`, in a fixed order (measurement data, inputs, analysis, tool gaps)
 * with duplicates removed.
 */
export function guardrailFields(evidence: AdviceEvidence): GuardrailFields {
  const limitations: ConfidenceLimitation[] = [
    ...syntheticLimitations([...(evidence.frequencyResponses ?? []), ...(evidence.impulseResponses ?? [])]),
    ...distinct(evidence.frequencyResponses).flatMap(frequencyResponseLimitations),
    ...distinct(evidence.impulseResponses).flatMap(impulseResponseLimitations),
    ...positionLimitations(evidence.listeningPosition),
    ...roomDimensionLimitations(evidence.roomDimensionsGiven),
    ...geometryLimitations(evidence.roomPositions, evidence.scannedSurfaces),
    ...causeLimitations(evidence.causes, evidence.roomDimensionsGiven, evidence.roomPositions),
    ...qLimitations(evidence.features),
    ...[evidence.subIntegration ?? []].flat().flatMap(subIntegrationLimitations),
    ...[evidence.nullNoise ?? []].flat().flatMap(signalToNoiseLimitations),
    ...(evidence.gaps ?? [])
  ];

  const seen = new Set<string>();
  const confidence_limitations = limitations.filter(l => {
    const key = `${l.code}\u0000${l.detail}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return { human_judgment_required: true, confidence_limitations };
}

/** Says so when anything the advice rests on is the computed demo room. */
function syntheticLimitations(measurements: Array<StoredMeasurement | undefined>): ConfidenceLimitation[] {
  const ids = distinct(measurements).filter(m => m.synthetic).map(m => m.id);
  if (ids.length === 0) return [];
  return [limitation(
    'synthetic_demo',
    `${ids.join(', ')}: the computed demo room (rew_demo_room), not a measurement. Nothing here says anything about a real room.`
  )];
}

/** Measurements once each, by id, skipping absent ones. */
function distinct(measurements: Array<StoredMeasurement | undefined> | undefined): StoredMeasurement[] {
  const byId = new Map<string, StoredMeasurement>();
  for (const m of measurements ?? []) {
    if (m && !byId.has(m.id)) byId.set(m.id, m);
  }
  return [...byId.values()];
}

function frequencyResponseLimitations(m: StoredMeasurement): ConfidenceLimitation[] {
  const fr = m.frequency_response;
  if (fr.frequencies_hz.length === 0) return [];
  const out: ConfidenceLimitation[] = [];

  const ppo = fr.points_per_octave ?? pointsPerOctave(fr.frequencies_hz);
  if (ppo < MIN_POINTS_PER_OCTAVE_FOR_PEAKS) {
    out.push(limitation('low_frequency_resolution', `${m.id}: ${lowResolutionWarning(ppo)}`));
  }
  if (m.rew_record?.mic_calibration === 'none') {
    out.push(limitation('no_mic_calibration', `${m.id}: ${NO_MIC_CALIBRATION_DETAIL}`));
  }
  for (const w of m.data_quality.warnings) {
    if (FREQUENCY_RESPONSE_WARNINGS.has(w.type) && w.severity !== 'info') {
      out.push(limitation('measurement_data_quality', `${m.id}: ${w.message}`));
    }
  }
  return out;
}

function impulseResponseLimitations(m: StoredMeasurement): ConfidenceLimitation[] {
  const ir: ImpulseResponseData | undefined = m.impulse_response;
  if (!ir) return [];
  const out: ConfidenceLimitation[] = [];

  if (ir.sample_rate_source === 'assumed') {
    out.push(limitation(
      'sample_rate_assumed',
      `${m.id}: the export header gives no sample rate, so ${ir.sample_rate_hz} Hz was assumed; ` +
        'times, decay and reflection delays are wrong if the measurement used another rate. Re-export from REW with the header.'
    ));
  }
  if (ir.sample_rate_hz < MIN_IMPULSE_SAMPLE_RATE_HZ) {
    out.push(limitation(
      'low_sample_rate',
      `${m.id}: sampled at ${ir.sample_rate_hz} Hz, below ${MIN_IMPULSE_SAMPLE_RATE_HZ} Hz; reflection timing is uncertain.`
    ));
  }
  for (const w of m.data_quality.warnings) {
    if (IMPULSE_RESPONSE_WARNINGS.has(w.type) && w.severity !== 'info') {
      out.push(limitation('measurement_data_quality', `${m.id}: ${w.message}`));
    }
  }
  return out;
}

function positionLimitations(m: StoredMeasurement | undefined): ConfidenceLimitation[] {
  if (!m || isSpatialAverage(m)) return [];
  const remedy = m.frequency_response.frequencies_hz.length > 0
    ? 'A spatial average of several positions (rew_average_measurements) shows what is consistent.'
    : 'Measure a few positions around the seat to see what is consistent.';
  return [limitation(
    'single_measurement_position',
    `Based on one microphone position (${m.id}): below the transition frequency the response changes from seat to seat, ` +
      `so what holds here may not hold a short distance away. ${remedy}`
  )];
}

function roomDimensionLimitations(given: boolean | undefined): ConfidenceLimitation[] {
  if (given !== false) return [];
  return [limitation(
    'room_dimensions_not_given',
    `Room dimensions were not given: causes are graded against the default ${DEFAULT_TRANSITION_FREQUENCY_HZ} Hz transition ` +
      "frequency, not the room's Schroeder frequency, and no peak or null is checked against computed room modes. " +
      'Pass room_dimensions { length, width, height, unit } to add them.'
  )];
}

function geometryLimitations(roomPositions: AdviceEvidence['roomPositions'], scannedSurfaces = false): ConfidenceLimitation[] {
  if (roomPositions !== 'used') return [];
  if (scannedSurfaces) {
    return [limitation(
      'geometry_predicted',
      'Reflection surfaces are predicted from the surfaces of a room scan and the positions clicked in it (about ±0.1 m): ' +
        'flat rigid rectangles, first-order reflections only, point sources. Surfaces smaller than 0.3 m², curved ones, openings within ' +
        'a surface, and what the scan did not see are not modelled. Boundary nulls, where reported, are predicted from the room\'s box instead: ' +
        'rigid rectangular walls, no furniture. Each prediction is a hypothesis to confirm, with a mirror at the reflection point or by changing that distance and re-measuring.'
    )];
  }
  return [limitation(
    'geometry_predicted',
    'Boundary nulls and reflection surfaces are predicted from the given speaker and listener positions in an idealised ' +
      'room: rigid rectangular walls, first-order reflections only, point sources at the acoustic centre, and the positions ' +
      'as given (±0.1 m). Furniture, openings and wall flexing are not modelled, so each prediction is a hypothesis to ' +
      'confirm: change that distance and re-measure, or check the reflection point with a mirror.'
  )];
}

/** What is missing to confirm boundary causes, for `causes_not_confirmed`. */
function missingPositionEvidence(roomPositions: AdviceEvidence['roomPositions']): string {
  switch (roomPositions) {
    case 'used':
      return 'the given positions grade only nulls below the transition frequency, and none of these matched a predicted boundary null';
    case 'not_used':
      return 'no position was given for the measured speaker';
    case 'combined':
      return 'a Combined measurement has no single speaker position';
    case 'not_given':
      return 'speaker and listener positions were not given';
    default:
      return 'this tool does not take speaker and listener positions';
  }
}

function causeLimitations(
  causes: Array<CauseAssessment | undefined> | undefined,
  roomDimensionsGiven: boolean | undefined,
  roomPositions: AdviceEvidence['roomPositions']
): ConfidenceLimitation[] {
  const assessed = (causes ?? []).filter((c): c is CauseAssessment => c !== undefined);
  if (assessed.length === 0) return [];
  const out: ConfidenceLimitation[] = [];

  const unconfirmed = assessed.filter(c => !c.candidates.some(candidate => candidate.grade === 'likely'));
  if (unconfirmed.length > 0) {
    const missing = [missingPositionEvidence(roomPositions)];
    if (roomDimensionsGiven === false) missing.push('room dimensions were not given');
    out.push(limitation(
      'causes_not_confirmed',
      `No cause is confirmed for ${unconfirmed.length} of ${assessed.length} peak(s)/null(s): every candidate is graded only ` +
        `'possible' (${missing.join('; ')}). Treat the causes as hypotheses to test by changing one thing and re-measuring.`
    ));
  }

  const notInformative = assessed.filter(c =>
    c.candidates.some(candidate => candidate.mode?.correlation === 'not_informative')
  ).length;
  if (notInformative > 0) {
    out.push(limitation(
      'mode_correlation_not_informative',
      `Room-mode correlation is not informative for ${notInformative} peak(s)/null(s): the room's modes are so dense there ` +
        'that a match is likely by chance.'
    ));
  }
  return out;
}

function qLimitations(
  features: Array<{ kind: 'peak' | 'null'; frequency_hz: number; q_factor: QFactor }> | undefined
): ConfidenceLimitation[] {
  const undetermined = (features ?? []).filter(f => f.q_factor === 'undetermined');
  if (undetermined.length === 0) return [];
  const list = undetermined.map(f => `${f.kind} at ${f.frequency_hz.toFixed(0)} Hz`).join(', ');
  return [limitation(
    'q_undetermined',
    `Q could not be measured for ${undetermined.length} feature(s) (${list}): a half-depth point lies outside the data ` +
      "or the feature's flank, so the bandwidth is unknown."
  )];
}

function subIntegrationLimitations(analysis: SubIntegrationAnalysis): ConfidenceLimitation[] {
  const timing = analysis.timing_recommendations;
  if (timing.status === 'cannot_assess') {
    return [limitation('no_phase_data', `Sub integration: ${timing.reason}`)];
  }
  const summation = analysis.summation_prediction;
  const unknown = [
    ...(analysis.timing_reference === 'unknown' ? [timingReferenceUnknownLimitation()] : []),
    ...(summation.status === 'cannot_assess'
      ? [limitation('not_measurable', `Sub integration, dip at the crossover: ${summation.reason}`)]
      : [])
  ];
  if (timing.status === 'ambiguous') {
    return [...unknown, limitation(
      'sub_delay_ambiguous',
      `Sub integration: ${timing.reason} No single delay or polarity is recommended; verify the alternatives with a combined measurement.`
    )];
  }
  return unknown;
}

function signalToNoiseLimitations(evidence: NullNoiseEvidence): ConfidenceLimitation[] {
  const { measurementId, signalToNoise, nulls } = evidence;
  const out: ConfidenceLimitation[] = [];
  const limited = nulls.filter(n => n.depth_is_lower_bound);
  if (limited.length > 0) {
    const list = limited
      .map(n => `${n.frequency_hz.toFixed(0)} Hz: at least ${n.depth_db.toFixed(1)} dB deep, bottom ` +
        `${(n.level_db - (n.noise_level_db ?? n.level_db)).toFixed(1)} dB above the noise`)
      .join('; ');
    out.push(limitation(
      'low_snr',
      `${measurementId}: ${limited.length} null(s) reach within ${SNR_NULL_MARGIN_DB} dB of the noise in their octave band ` +
        `(${list}). Noise fills a null in, so each is at least as deep as reported and may be deeper; its depth does not ` +
        "raise any cause's grade. The noise is the impulse response's tail, not the room's ambient noise: a louder or " +
        'longer sweep, or averaging repeats, lowers it.'
    ));
  }
  if (signalToNoise.status === 'not_measured') {
    out.push(limitation(
      'snr_not_measured',
      `${measurementId}: signal-to-noise was not measured (${signalToNoise.reason}), so null depths are not checked ` +
        'against the noise: a null that reaches the noise reads shallower than it is.'
    ));
  } else {
    const unchecked = nulls.filter(n => bandAt(signalToNoise, n.frequency_hz)?.status !== 'measured');
    if (unchecked.length > 0) {
      out.push(limitation(
        'snr_not_measured',
        `${measurementId}: signal-to-noise was not measured in the octave band of ${unchecked.length} null(s) ` +
          `(${unchecked.map(n => `${n.frequency_hz.toFixed(0)} Hz`).join(', ')}), so their depth is not checked against the noise.`
      ));
    }
  }
  return out;
}
