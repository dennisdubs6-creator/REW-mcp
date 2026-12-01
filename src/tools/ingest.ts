/**
 * Tool: rew_ingest_measurement
 * 
 * Parses and stores REW measurement data.
 */

import { z } from 'zod';
import { isPlausibleSampleRate, parseREWExport } from '../parser/index.js';
import { measurementStore } from '../store/measurement.js';
import { calculateQuickStats, lowResolutionWarning, pointsPerOctave } from '../analysis/index.js';
import { MIN_POINTS_PER_OCTAVE_FOR_PEAKS } from '../analysis/rules.js';
import type { StoredMeasurement, IngestResult, ToolResponse, DataQuality, FrequencyResponseData } from '../types/index.js';
import { signalToNoiseOf } from '../analysis/signal-to-noise.js';
import type { ParseResult, ParsedImpulseResponse } from '../parser/index.js';
import { tuiEventBus } from '../events/index.js';

// Input schema
export const IngestInputSchema = z.object({
  file_contents: z.string().min(1, 'File contents cannot be empty'),
  metadata: z.object({
    speaker_id: z.enum(['L', 'R', 'C', 'Sub', 'Combined', 'LFE', 'SL', 'SR', 'RL', 'RR']),
    condition: z.string().regex(/^[a-zA-Z0-9_]+$/, 'Condition must be alphanumeric with underscores'),
    mic_position_id: z.string().optional(),
    notes: z.string().max(1000).optional()
  })
});

export type IngestInput = z.infer<typeof IngestInputSchema>;

/** The quick stats of an impulse-only import. */
const NO_FREQUENCY_RESPONSE = {
  status: 'not_measured' as const,
  reason: 'The export has no frequency response, only an impulse response, so no level was measured. ' +
    'Ingest the frequency-response export (File → Export → Export measurement as text) for levels.'
};

/**
 * Execute ingest measurement tool
 */
export async function executeIngest(input: IngestInput): Promise<ToolResponse<IngestResult>> {
  try {
    // Validate input
    const validated = IngestInputSchema.parse(input);
    
    // Parse the file
    const parsed = parseREWExport(validated.file_contents);
    
    // Reject an export that yielded no usable data for its type
    const unusable = describeUnusableData(parsed);
    if (unusable) {
      return { status: 'error', error_type: 'parse_error', ...unusable };
    }
    
    // Generate ID and create stored measurement
    const id = measurementStore.generateId(validated.metadata);
    
    const hasFR = parsed.frequency_response.frequencies_hz.length > 0;

    // All zero without a frequency response: the stored record needs figures, the result reports none
    const stats = calculateQuickStats(parsed.frequency_response);
    const quick_stats: IngestResult['quick_stats'] = hasFR ? stats : NO_FREQUENCY_RESPONSE;

    // Resolution is computed once here and carried on the measurement for every analysis.
    const { data_quality, points_per_octave } = withResolutionCheck(parsed.data_quality, parsed.frequency_response);

    const measurement: StoredMeasurement = {
      id,
      metadata: validated.metadata,
      timestamp: new Date().toISOString(),
      frequency_response: hasFR
        ? { ...parsed.frequency_response, points_per_octave }
        : parsed.frequency_response,
      impulse_response: parsed.impulse_response,
      quick_stats: stats,
      data_quality,
      parsed_file_metadata: parsed.parsed_metadata
    };
    
    // Store the measurement
    measurementStore.store(measurement);
    
    // Prepare result
    const hasIR = !!parsed.impulse_response;
    
    let data_type: 'frequency_response' | 'impulse_response' | 'combined';
    if (hasFR && hasIR) data_type = 'combined';
    else if (hasIR) data_type = 'impulse_response';
    else data_type = 'frequency_response';
    
    const result: IngestResult = {
      measurement_id: id,
      summary: {
        data_type,
        frequency_range_hz: hasFR
          ? [
              parsed.frequency_response.frequencies_hz[0],
              parsed.frequency_response.frequencies_hz[parsed.frequency_response.frequencies_hz.length - 1]
            ]
          : null,
        data_points: parsed.frequency_response.frequencies_hz.length,
        points_per_octave,
        has_phase_data: parsed.frequency_response.phase_degrees.some(p => p !== 0),
        has_impulse_data: hasIR,
        overall_level_db: hasFR
          ? parsed.frequency_response.spl_db.reduce((a, b) => a + b, 0) / parsed.frequency_response.spl_db.length
          : null,
        ...(parsed.impulse_response && { impulse_response: summarizeImpulseResponse(parsed.impulse_response) })
      },
      quick_stats,
      data_quality,
      parsed_file_metadata: parsed.parsed_metadata,
      signal_to_noise: signalToNoiseOf(measurement)
    };
    
    tuiEventBus.emit('workflow:measurement_ingested', {
      measurement_id: result.measurement_id,
      summary: result.summary,
      quick_stats: result.quick_stats,
      data_quality: result.data_quality,
    });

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
    
    return {
      status: 'error',
      error_type: 'internal_error',
      message: error instanceof Error ? error.message : 'Unknown error occurred',
      suggestion: 'Check server logs for details'
    };
  }
}

/**
 * The last data-quality check, on top of the parser's: a frequency response
 * under the resolution peak detection needs gets a `peaks_may_be_missed`
 * warning. Returns the response's points per octave (0 without one). Ingest
 * and `rew_api_get_measurement` both end with it.
 */
export function withResolutionCheck(
  quality: DataQuality,
  fr: FrequencyResponseData
): { data_quality: DataQuality; points_per_octave: number } {
  if (fr.frequencies_hz.length === 0) return { data_quality: quality, points_per_octave: 0 };
  const points_per_octave = pointsPerOctave(fr.frequencies_hz);
  const data_quality = points_per_octave < MIN_POINTS_PER_OCTAVE_FOR_PEAKS
    ? {
        ...quality,
        warnings: [
          ...quality.warnings,
          { type: 'peaks_may_be_missed', message: lowResolutionWarning(points_per_octave), severity: 'warning' as const }
        ]
      }
    : quality;
  return { data_quality, points_per_octave };
}

/**
 * Why a parsed export has no usable data for its type, or null when it has some.
 */
function describeUnusableData(parsed: ParseResult): { message: string; suggestion: string } | null {
  const ir = parsed.impulse_response;
  if (ir) {
    const irSuggestion = 'Re-export from REW with File → Export → Export impulse response as text and pass the whole file, header and sample values';
    if (ir.samples.length === 0) {
      return {
        message: 'Impulse response export detected, but no impulse response samples could be read',
        suggestion: irSuggestion
      };
    }
    if (ir.samples.every(s => s === 0)) {
      return {
        message: `Impulse response samples are all zero (${ir.samples.length} samples); there is no response to analyse`,
        suggestion: irSuggestion
      };
    }
    if (!isPlausibleSampleRate(ir.sample_rate_hz)) {
      return {
        message: `Read as an impulse response, the file's time column gives a sample rate of ${Number(ir.sample_rate_hz.toPrecision(3))} Hz, which no audio measurement has: ` +
          'the first column is not time in seconds',
        suggestion: 'For a frequency response, re-export from REW with File → Export → Export measurement as text and keep its "Freq(Hz) SPL(dB)" header line; ' +
          'for an impulse response, export times in seconds'
      };
    }
    return null;
  }
  if (parsed.frequency_response.frequencies_hz.length === 0) {
    return {
      message: 'No frequency response points could be read from the file',
      suggestion: 'Re-export from REW with File → Export → Export measurement as text (frequency response) or Export impulse response as text'
    };
  }
  return null;
}

/** Sample count, rate (and where it came from), peak and timing of an ingested impulse response. */
function summarizeImpulseResponse(ir: ParsedImpulseResponse): NonNullable<IngestResult['summary']['impulse_response']> {
  return {
    sample_count: ir.samples.length,
    sample_rate_hz: ir.sample_rate_hz,
    sample_rate_source: ir.sample_rate_source,
    peak_index: ir.peak_index,
    start_time_s: ir.start_time_s,
    duration_s: ir.duration_s
  };
}
