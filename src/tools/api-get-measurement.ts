/**
 * Tool: rew_api_get_measurement
 * 
 * Fetch a measurement directly from REW via API.
 * Measurement is identified by UUID, not index (per REW docs:
 * "use UUIDs as indices shift when measurements are added/removed").
 */

import { z } from 'zod';
import { getActiveApiClient } from './api-connect.js';
import { MeasurementIdSchema, REW_UUID_PATTERN } from '../api/schemas.js';
import { measurementStore } from '../store/measurement.js';
import { calculateQuickStats } from '../analysis/peaks-nulls.js';
import type { MeasurementData, REWApiClient } from '../api/rew-client.js';
import { REWApiError } from '../api/rew-api-error.js';
import { combineDataQuality, frequencyResponseQuality, impulseResponseQuality } from '../parser/index.js';
import { withResolutionCheck } from './ingest.js';
import { impulseSignalToNoise } from '../analysis/signal-to-noise.js';
import { NO_MIC_CALIBRATION_DETAIL } from '../interpretation/guardrails.js';
import type { DataQuality, ImpulseResponseData, RewRecord, StoredMeasurement, ToolResponse } from '../types/index.js';
import type { SignalToNoise } from '../types/signal-to-noise.js';

/** Why `rew_signal_to_noise` is recorded and not graded from. */
const REW_SNR_NOTE =
  "REW's own broadband figure from its measurement summary (signalToNoisedB). What REW measures with it is not " +
  'documented here, so it is recorded only: no claim is graded from it. signal_to_noise is the per-band figure.';

/** Per-band signal-to-noise when the impulse response was not fetched. */
const IR_NOT_FETCHED: SignalToNoise = {
  status: 'not_measured',
  reason: 'The impulse response was not fetched, so there is no tail to read the noise from. Fetch with include_ir: true to measure it.'
};

/** Most of REW's notes kept with a measurement, characters. */
const MAX_NOTES_LENGTH = 2000;

// Input schema
export const ApiGetMeasurementInputSchema = z.object({
  measurement_uuid: MeasurementIdSchema
    .describe('UUID of the measurement in REW (8-4-4-4-12 hex), or its positive integer index'),
  include_ir: z.boolean().default(true)
    .describe('Fetch the impulse response too (default true). Decay, reflections and signal-to-noise need it; a measurement that has none is fetched without it and the result says so'),
  smoothing: z.enum(['none', '1/48', '1/24', '1/12', '1/6', '1/3', '1/1']).default('none')
    .describe('Frequency response smoothing'),
  store_measurement: z.boolean().default(true)
    .describe('Store the fetched measurement for further analysis'),
  metadata: z.object({
    speaker_id: z.enum(['L', 'R', 'C', 'Sub', 'Combined', 'LFE', 'SL', 'SR', 'RL', 'RR']).default('Combined'),
    condition: z.string().regex(/^[a-zA-Z0-9_]+$/).default('api_fetch'),
    notes: z.string().max(1000).optional()
  }).optional()
});

export type ApiGetMeasurementInput = z.infer<typeof ApiGetMeasurementInputSchema>;

export interface ApiGetMeasurementResult {
  measurement_id?: string;
  /** REW's UUID of the measurement, also when it was fetched by index; absent when REW gave none. */
  measurement_uuid?: string;
  measurement_name: string;
  summary: {
    data_type: 'frequency_response' | 'impulse_response' | 'combined';
    frequency_range_hz: [number, number];
    data_points: number;
    has_phase_data: boolean;
    has_impulse_data: boolean;
    overall_level_db: number;
  };
  /** The smoothing asked of REW, and the one REW said it applied (absent when it did not say). */
  smoothing: { requested: ApiGetMeasurementInput['smoothing']; reported_by_rew?: string };
  /** What REW recorded with the measurement: its title, date, notes, mic calibration and timing reference. */
  rew_record: RewRecord;
  /** The same checks an ingested file gets, and medium at most without a mic calibration file; not a fixed `high`. */
  data_quality: DataQuality;
  /** Per octave band from the impulse response's tail; `not_measured` (no figure) without one. */
  signal_to_noise: SignalToNoise;
  /** REW's broadband figure, only when its measurement summary carries one. */
  rew_signal_to_noise?: { broadband_db: number; note: string };
  quick_stats?: {
    bass_avg_db: number;
    midrange_avg_db: number;
    treble_avg_db: number;
    range_20_200hz_db: number;
    range_200_2000hz_db: number;
    range_2000_20000hz_db: number;
  };
  stored: boolean;
}

type ImpulseFetch =
  | { status: 'fetched'; impulse_response: ImpulseResponseData }
  | { status: 'unavailable'; reason: string }
  | { status: 'not_requested' };

/**
 * The impulse response, or why REW gave none. A measurement without one (an
 * imported response, an RTA capture) is still worth its frequency response; a
 * REW that stopped answering is an error.
 */
async function fetchImpulseResponse(client: REWApiClient, uuid: string): Promise<ImpulseFetch> {
  try {
    const impulse_response = await client.getImpulseResponse(uuid);
    return impulse_response.samples.length > 0
      ? { status: 'fetched', impulse_response }
      : { status: 'unavailable', reason: 'REW returned an empty impulse response for this measurement.' };
  } catch (error) {
    if (error instanceof REWApiError && ['NOT_FOUND', 'BAD_REQUEST', 'INVALID_RESPONSE'].includes(error.code)) {
      return { status: 'unavailable', reason: `REW gave no impulse response for this measurement (${error.message}).` };
    }
    throw error;
  }
}

function rewRecordOf(data: MeasurementData): RewRecord {
  const { measured_at, notes, mic_calibration, timing_reference } = data.metadata;
  return {
    title: data.name,
    ...(measured_at !== undefined && { measured_at }),
    ...(notes !== undefined && { notes: notes.slice(0, MAX_NOTES_LENGTH) }),
    mic_calibration,
    ...(timing_reference !== undefined && { timing_reference })
  };
}

/** The data quality with what REW's own record adds: no mic calibration file caps it at medium; a missing impulse response is stated. */
function withCaptureChecks(quality: DataQuality, record: RewRecord, noImpulseResponse: string | undefined): DataQuality {
  const warnings = [...quality.warnings];
  let { confidence } = quality;
  if (record.mic_calibration === 'none') {
    warnings.push({ type: 'no_mic_calibration', message: NO_MIC_CALIBRATION_DETAIL, severity: 'warning' });
    if (confidence === 'high') confidence = 'medium';
  }
  if (noImpulseResponse !== undefined) {
    warnings.push({
      type: 'no_impulse_response',
      message: `${noImpulseResponse} Decay, reflections and signal-to-noise cannot be analysed.`,
      severity: 'warning'
    });
  }
  return { confidence, warnings };
}

/** One of REW's smoothing choices at the start of `text`, in lower case; undefined for anything else. */
function smoothingChoice(text: string): string | undefined {
  return /^(?:1\/\d+|var|psy|erb|none)(?![\w/])/i.exec(text.trim())?.[0].toLowerCase();
}

/** The data quality with a warning when REW's answer names another smoothing than the one asked for. */
function withSmoothingCheck(quality: DataQuality, requested: ApiGetMeasurementInput['smoothing'], reported: string | undefined): DataQuality {
  const applied = reported === undefined ? undefined : smoothingChoice(reported);
  if (applied === undefined || applied === requested) return quality;
  return {
    ...quality,
    warnings: [...quality.warnings, {
      type: 'smoothing_not_as_requested',
      message: `REW was asked for smoothing ${requested} and answered with ${reported}. Smoothing lowers peaks and fills nulls in.`,
      severity: 'warning'
    }]
  };
}

/**
 * Execute API get measurement tool
 */
export async function executeApiGetMeasurement(input: ApiGetMeasurementInput): Promise<ToolResponse<ApiGetMeasurementResult>> {
  try {
    // Validate input
    const validated = ApiGetMeasurementInputSchema.parse(input);

    // Get active API client
    const client = getActiveApiClient();
    if (!client || !client.isConnected()) {
      return {
        status: 'error',
        error_type: 'not_connected',
        message: 'Not connected to REW API',
        suggestion: 'Use rew_api_connect to establish a connection first'
      };
    }

    // Get measurement info
    const measurementData = await client.getMeasurement(validated.measurement_uuid);

    // REW's own UUID: an index moves to another measurement when REW's list changes
    const rewUuid = [measurementData.uuid, validated.measurement_uuid].find(id => REW_UUID_PATTERN.test(id));
    const rewId = rewUuid ?? validated.measurement_uuid;

    // Get frequency response; left out, REW would apply the measurement's current smoothing
    const frequencyResponse = await client.getFrequencyResponse(rewId, {
      smoothing: validated.smoothing === 'none' ? 'None' : validated.smoothing
    });

    if (frequencyResponse.frequencies_hz.length === 0) {
      return {
        status: 'error',
        error_type: 'no_data',
        message: 'Could not retrieve frequency response data from REW',
        suggestion: 'Ensure the measurement contains frequency response data'
      };
    }

    // Get impulse response if requested
    const ir = validated.include_ir ? await fetchImpulseResponse(client, rewId) : { status: 'not_requested' as const };
    const impulseResponse = ir.status === 'fetched' ? ir.impulse_response : undefined;

    // Calculate quick stats
    const quick_stats = calculateQuickStats(frequencyResponse);

    // The same data-quality checks an ingested export gets
    const checked = combineDataQuality(
      // REW's frequency-response endpoint always offers a phase array; the client fills zeros when it sends none
      frequencyResponseQuality(frequencyResponse.frequencies_hz, frequencyResponse.phase_degrees, true),
      ...(impulseResponse ? [impulseResponseQuality(impulseResponse.samples.length)] : [])
    );
    const { data_quality: checkedQuality, points_per_octave } = withResolutionCheck(checked, frequencyResponse);
    const rewRecord = rewRecordOf(measurementData);
    const data_quality = withSmoothingCheck(
      withCaptureChecks(checkedQuality, rewRecord, ir.status === 'unavailable' ? ir.reason : undefined),
      validated.smoothing,
      frequencyResponse.smoothing
    );
    const signal_to_noise: SignalToNoise = impulseResponse
      ? impulseSignalToNoise(impulseResponse)
      : ir.status === 'unavailable'
        ? { status: 'not_measured', reason: `There is no impulse response to read the noise from. ${ir.reason}` }
        : IR_NOT_FETCHED;
    const rewSnr = measurementData.signal_to_noise_db;

    // Determine data type
    let data_type: 'frequency_response' | 'impulse_response' | 'combined';
    if (frequencyResponse.frequencies_hz.length > 0 && impulseResponse) {
      data_type = 'combined';
    } else if (impulseResponse) {
      data_type = 'impulse_response';
    } else {
      data_type = 'frequency_response';
    }

    // Store measurement if requested
    let measurement_id: string | undefined;
    if (validated.store_measurement) {
      const metadata = validated.metadata || {
        speaker_id: 'Combined' as const,
        condition: 'api_fetch'
      };

      measurement_id = measurementStore.generateId(metadata);

      const storedMeasurement: StoredMeasurement = {
        id: measurement_id,
        metadata: {
          speaker_id: metadata.speaker_id,
          condition: metadata.condition,
          notes: metadata.notes || `Fetched from REW API: ${measurementData.name}`
        },
        timestamp: new Date().toISOString(),
        frequency_response: {
          ...frequencyResponse,
          points_per_octave,
          ...(rewRecord.timing_reference !== undefined && { timing_reference: rewRecord.timing_reference })
        },
        impulse_response: impulseResponse || undefined,
        quick_stats,
        data_quality,
        parsed_file_metadata: {
          source_description: `REW API: ${measurementData.name}`,
          measurement_name: measurementData.name
        },
        rew_record: rewRecord,
        ...(rewUuid !== undefined && { rew_uuid: rewUuid }),
        ...(rewSnr !== undefined && { rew_signal_to_noise_db: rewSnr })
      };

      measurementStore.store(storedMeasurement);
    }

    // Build result
    const result: ApiGetMeasurementResult = {
      measurement_id,
      ...(rewUuid !== undefined && { measurement_uuid: rewUuid }),
      measurement_name: measurementData.name,
      summary: {
        data_type,
        frequency_range_hz: [
          frequencyResponse.frequencies_hz[0],
          frequencyResponse.frequencies_hz[frequencyResponse.frequencies_hz.length - 1]
        ],
        data_points: frequencyResponse.frequencies_hz.length,
        has_phase_data: frequencyResponse.phase_degrees.some(p => p !== 0),
        has_impulse_data: !!impulseResponse,
        overall_level_db: frequencyResponse.spl_db.reduce((a, b) => a + b, 0) / frequencyResponse.spl_db.length
      },
      quick_stats,
      smoothing: {
        requested: validated.smoothing,
        ...(frequencyResponse.smoothing !== undefined && { reported_by_rew: frequencyResponse.smoothing })
      },
      rew_record: rewRecord,
      data_quality,
      signal_to_noise,
      ...(rewSnr !== undefined && { rew_signal_to_noise: { broadband_db: rewSnr, note: REW_SNR_NOTE } }),
      stored: validated.store_measurement
    };

    return {
      status: 'success',
      data: result
    };

  } catch (error) {
    if (error instanceof z.ZodError) {
      return {
        status: 'error',
        error_type: 'validation_error',
        message: `Invalid input: ${error.errors.map(e => e.message).join(', ')}`,
        suggestion: 'Check that all required fields are provided and valid'
      };
    }

    if (error instanceof REWApiError) {
      const suggestionMap: Record<string, string> = {
        'NOT_FOUND': 'Use rew_api_list_measurements to see available measurements',
        'CONNECTION_REFUSED': 'Ensure REW is running with API enabled. Check Preferences → API → Start',
        'TIMEOUT': 'REW took too long to respond. Check if REW is busy or frozen',
        'INTERNAL_ERROR': 'Check REW application for errors',
        'INVALID_RESPONSE': 'Check REW application for errors'
      };

      return {
        status: 'error',
        error_type: error.code.toLowerCase(),
        message: error.message,
        suggestion: suggestionMap[error.code] || 'Check REW application for errors'
      };
    }

    return {
      status: 'error',
      error_type: 'internal_error',
      message: error instanceof Error ? error.message : 'Unknown error occurred',
      suggestion: 'Check server logs for details'
    };
  }
}
