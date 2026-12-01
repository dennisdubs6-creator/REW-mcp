/**
 * Tool: rew_average_measurements
 * 
 * Create a spatial average from multiple measurement positions.
 * Implements REW's averaging methods: RMS (incoherent, ignores phase),
 * Vector (coherent, requires IR data), or hybrid methods.
 */

import { z } from 'zod';
import { measurementStore, measurementNotFound } from '../store/measurement.js';
import { averageMeasurements, AveragingMethod } from '../analysis/averaging.js';
import { calculateQuickStats } from '../analysis/peaks-nulls.js';
import { measureRepeatability, repeatabilityNotes } from '../analysis/repeatability.js';
import type { StoredMeasurement, ToolResponse, FrequencyResponseData, MeasurementRepeatability } from '../types/index.js';
import { spatialAverageDescription } from '../interpretation/guardrails.js';

// Input schema
export const AveragingInputSchema = z.object({
  measurement_ids: z.array(z.string()).min(2).max(16)
    .describe('IDs of measurements to average (2-16 measurements)'),
  method: z.enum(['rms', 'db', 'vector', 'rms_phase', 'db_phase']).default('rms')
    .describe('Averaging method. RMS recommended for spatial averaging (different positions). Vector requires phase/IR data.'),
  measurement_type: z.enum(['positions', 'repeats']).default('positions')
    .describe('"positions": different microphone positions (a spatial average). "repeats": repeated sweeps of one position; also measures their repeatability (standard deviation per third-octave band), stored on the average for validation.'),
  align_spl: z.boolean().default(true)
    .describe('Align SPL levels before averaging to compensate for distance differences'),
  alignment_range_hz: z.array(z.number()).length(2).default([200, 2000])
    .describe('Frequency range for SPL alignment [min, max] Hz'),
  weights: z.array(z.number().min(0).max(1)).optional()
    .describe('Optional per-measurement weights (0-1). If omitted, equal weighting is used.'),
  store_result: z.boolean().default(true)
    .describe('Store the averaged measurement for further analysis'),
  result_metadata: z.object({
    speaker_id: z.enum(['L', 'R', 'C', 'Sub', 'Combined', 'LFE', 'SL', 'SR', 'RL', 'RR']).default('Combined'),
    condition: z.string().regex(/^[a-zA-Z0-9_]+$/).default('averaged'),
    notes: z.string().max(1000).optional()
  }).optional()
});

export type AveragingInput = z.infer<typeof AveragingInputSchema>;

export interface AveragingToolResult {
  averaged_measurement_id: string | null;
  method_used: AveragingMethod;
  input_measurements: number;
  frequency_range_hz: [number, number];
  spl_alignment_applied: boolean;
  alignment_offsets_db: number[];
  quick_stats: {
    bass_avg_db: number;
    midrange_avg_db: number;
    treble_avg_db: number;
    range_20_200hz_db: number;
    range_200_2000hz_db: number;
    range_2000_20000hz_db: number;
  };
  source_measurements: Array<{
    id: string;
    speaker_id: string;
    condition: string;
  }>;
  /**
   * With `measurement_type: "repeats"`: how much the sweeps differ, also
   * stored on the averaged measurement. Null when it could not be measured.
   */
  repeatability?: (MeasurementRepeatability & { notes: string[] }) | null;
  warnings: string[];
}

/**
 * Execute average measurements tool
 */
export async function executeAveraging(input: AveragingInput): Promise<ToolResponse<AveragingToolResult>> {
  try {
    // Validate input
    const validated = AveragingInputSchema.parse(input);

    // Fetch all measurements
    const found: StoredMeasurement[] = [];
    const missingIds: string[] = [];

    for (const id of validated.measurement_ids) {
      const measurement = measurementStore.get(id);
      if (measurement) {
        found.push(measurement);
      } else {
        missingIds.push(id);
      }
    }

    if (missingIds.length > 0) {
      return measurementNotFound(missingIds.join(', '), 'Measurements');
    }

    if (found.length < 2) {
      return {
        status: 'error',
        error_type: 'insufficient_measurements',
        message: 'At least 2 measurements are required for averaging',
        suggestion: 'Provide at least 2 measurement IDs'
      };
    }

    // Only frequency responses can be averaged; what has none is left out, with its weight
    const hasResponse = (m: StoredMeasurement): boolean => m.frequency_response.frequencies_hz.length > 0;
    const measurements = found.filter(hasResponse);
    if (measurements.length < 2) {
      return {
        status: 'error',
        error_type: 'insufficient_data',
        message: 'At least 2 measurements with frequency response data are required',
        suggestion: 'Ensure measurements contain frequency response data, not just impulse response'
      };
    }
    const leftOut = found.filter(m => !hasResponse(m)).map(m => m.id);
    const frequencyResponses: FrequencyResponseData[] = measurements.map(m => m.frequency_response);
    const weightsMatch = validated.weights === undefined || validated.weights.length === found.length;
    const weights = weightsMatch ? validated.weights?.filter((_, i) => hasResponse(found[i])) : undefined;

    // Perform averaging
    const result = averageMeasurements(frequencyResponses, {
      method: validated.method,
      align_spl: validated.align_spl,
      alignment_frequency_range: validated.alignment_range_hz as [number, number],
      weighting: weights
    });
    if (!weightsMatch) {
      result.warnings.push('Weight count does not match measurement count - using equal weights');
    }
    if (leftOut.length > 0) {
      result.warnings.push(`Left out of the average: ${leftOut.join(', ')} (no frequency response, only an impulse response)`);
    }

    // Repeatability of repeated sweeps of one position, level-aligned over the alignment range
    const repeatability = validated.measurement_type === 'repeats'
      ? measureRepeatability(frequencyResponses, measurements.map(m => m.id), validated.alignment_range_hz as [number, number])
      : undefined;
    if (repeatability === null) {
      result.warnings.push('Repeatability could not be measured: the sweeps share no third-octave band with enough points.');
    }

    // Calculate quick stats for the averaged result
    const quick_stats = calculateQuickStats(result.averaged_frequency_response);

    // Store result if requested
    let averaged_measurement_id: string | null = null;
    if (validated.store_result && result.averaged_frequency_response.frequencies_hz.length > 0) {
      const metadata = validated.result_metadata || {
        speaker_id: 'Combined' as const,
        condition: 'averaged'
      };

      averaged_measurement_id = measurementStore.generateId(metadata);

      const storedMeasurement: StoredMeasurement = {
        id: averaged_measurement_id,
        metadata: {
          speaker_id: metadata.speaker_id,
          condition: metadata.condition,
          notes: metadata.notes || `Averaged from ${measurements.length} measurements using ${result.method_used} method`
        },
        timestamp: new Date().toISOString(),
        frequency_response: result.averaged_frequency_response,
        impulse_response: undefined, // Averaging doesn't preserve IR
        quick_stats,
        // An average that rests on the demo room is not a measurement either
        ...(measurements.some(m => m.synthetic) && { synthetic: true as const }),
        ...(repeatability && { repeatability }),
        data_quality: result.data_quality,
        parsed_file_metadata: {
          // Only different positions are a spatial average; repeats still rest on one position
          source_description: validated.measurement_type === 'repeats'
            ? `Repeated sweeps of one position: ${measurements.map(m => m.id).join(', ')}`
            : spatialAverageDescription(measurements.map(m => m.id))
        }
      };

      measurementStore.store(storedMeasurement);
    }

    // Prepare source measurement info
    const source_measurements = measurements.map(m => ({
      id: m.id,
      speaker_id: m.metadata.speaker_id,
      condition: m.metadata.condition
    }));

    const toolResult: AveragingToolResult = {
      averaged_measurement_id,
      method_used: result.method_used,
      input_measurements: result.input_measurements,
      frequency_range_hz: result.frequency_range_hz,
      spl_alignment_applied: result.spl_alignment_applied,
      alignment_offsets_db: result.alignment_offsets_db,
      quick_stats,
      source_measurements,
      ...(repeatability !== undefined && {
        repeatability: repeatability && { ...repeatability, notes: repeatabilityNotes(repeatability) }
      }),
      warnings: result.warnings
    };

    return {
      status: 'success',
      data: toolResult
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
