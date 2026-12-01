/**
 * Tool: rew_compare_to_target
 * 
 * Compare a measurement against a target response curve.
 * Supports flat, house curves, and REW room curve with LF rise and HF fall.
 */

import { z } from 'zod';
import { measurementStore, measurementNotFound } from '../store/measurement.js';
import {
  getBuiltInCurve,
  createCustomCurve,
  calculateTargetDeviation,
  interpolateTargetLevel,
  type TargetCurve,
  type TargetDeviationResult
} from '../analysis/target-curves.js';
import type { FrequencyResponseData, ToolResponse } from '../types/index.js';
import type { ConfidenceLimitation, GuardrailFields } from '../types/guardrails.js';
import { guardrailFields, limitation } from '../interpretation/guardrails.js';
import { CHART_INPUT_DESCRIPTION, levelAt, measurementCurve, measurementLabel, publishChart } from '../charts/measurement-chart.js';
import type { ChartReference } from '../charts/chart-store.js';
import type { StoredMeasurement } from '../types/index.js';

// Input schema
export const TargetCompareInputSchema = z.object({
  measurement_id: z.string()
    .describe('ID of the measurement to compare'),
  target_type: z.enum(['flat', 'rew_room_curve', 'harman', 'bk_house', 'custom']).default('flat')
    .describe('Target curve type: flat, rew_room_curve (LF rise + HF fall), harman, bk_house, or custom'),
  custom_curve_points: z.array(
    z.object({
      frequency_hz: z.number().min(1).max(30000),
      level_db: z.number().min(-50).max(50)
    })
  ).optional()
    .describe('Custom target curve points (frequency/dB pairs). Required if target_type is "custom".'),
  alignment_range_hz: z.array(z.number().min(20).max(20000)).length(2).default([500, 2000])
    .refine(([low, high]) => low < high, { message: 'alignment_range_hz must be [min, max] with min < max' })
    .describe('Frequency band [min, max] Hz whose average level is aligned to the target. Falls back to the whole measurement if it has no points in the band.'),
  evaluation_range_hz: z.array(z.number()).length(2).default([20, 20000])
    .describe('Frequency range for evaluation [min, max]. A range holding no measurement points returns a cannot-evaluate error.'),
  chart: z.boolean().optional()
    .describe(`${CHART_INPUT_DESCRIPTION} Draws the measurement shifted by alignment_offset_db against the target over the evaluation range, with the worst deviations marked.`)
});

export type TargetCompareInput = z.infer<typeof TargetCompareInputSchema>;

export interface TargetCompareToolResult extends GuardrailFields {
  measurement_id: string;
  analysis_type: 'target_comparison';
  target_used: string;
  alignment_offset_db: number;
  deviation_statistics: {
    average_deviation_db: number;
    max_positive_deviation_db: number;
    max_negative_deviation_db: number;
    rms_deviation_db: number;
  };
  by_band: Array<{
    band_name: string;
    range_hz: [number, number];
    average_deviation_db: number;
    /** Largest absolute deviation in the band; what the assessment grades. */
    max_deviation_db: number;
    assessment: string;
  }>;
  worst_deviations: Array<{
    frequency_hz: number;
    deviation_db: number;
    type: 'peak' | 'null';
  }>;
  overall_grade: 'excellent' | 'good' | 'acceptable' | 'needs_work' | 'poor';
  recommendations: string[];
  /** With `chart: true`: the SVG chart of the aligned measurement against the target, read with resources/read. */
  chart?: ChartReference;
}

/**
 * The measurement, shifted by the reported alignment offset, against the
 * target over the evaluation range, with each worst deviation marked and a
 * stem to the target.
 */
function targetChart(
  measurement: StoredMeasurement,
  target: TargetCurve,
  result: TargetDeviationResult,
  evaluationRangeHz: [number, number]
): ChartReference {
  const measured = measurementCurve(measurement, 'primary', `${measurementLabel(measurement)}, aligned`, result.alignment_offset_db);
  const freqs = measurement.frequency_response.frequencies_hz;
  const targetCurve = {
    label: `Target: ${result.target_used}`,
    style: 'target' as const,
    frequencies_hz: freqs,
    levels_db: freqs.map(f => interpolateTargetLevel(target, f))
  };
  return publishChart({
    title: `Against target: ${measurementLabel(measurement)}`,
    subtitle: `${result.target_used}; measurement shifted ${result.alignment_offset_db >= 0 ? '+' : ''}${result.alignment_offset_db} dB to align`,
    y_label: 'Level (dB, aligned to target)',
    curves: [measured, targetCurve],
    frequency_range_hz: evaluationRangeHz,
    markers: result.worst_deviations.map(d => {
      const targetDb = levelAt(targetCurve.frequencies_hz, targetCurve.levels_db, d.frequency_hz);
      return {
        kind: 'deviation' as const,
        curve: 0,
        frequency_hz: d.frequency_hz,
        level_db: targetDb + d.deviation_db,
        reference_db: targetDb,
        label: `${d.deviation_db >= 0 ? '+' : ''}${d.deviation_db.toFixed(1)} dB from target at ${d.frequency_hz} Hz`
      };
    })
  });
}

/** A band's average this far from target (dB) is a matter of its balance, not of single peaks and nulls. */
const BAND_BALANCE_DB = 2;

/**
 * Generate recommendations based on deviation analysis
 */
function generateRecommendations(result: TargetDeviationResult): string[] {
  const recommendations: string[] = [];
  const { by_band, worst_deviations } = result;
  
  // Band-specific recommendations: the band's balance when its average is off, otherwise swings either side
  for (const band of by_band) {
    if (band.assessment === 'poor' || band.assessment === 'needs_work') {
      const label = `${band.band_name} (${band.range_hz[0]}-${band.range_hz[1]} Hz)`;
      const upTo = `deviates by up to ${band.max_deviation_db.toFixed(1)} dB from target`;
      if (band.average_deviation_db > BAND_BALANCE_DB) {
        recommendations.push(
          `${label} ${upTo} and is ${band.average_deviation_db.toFixed(1)} dB above target on average - ` +
          (band.range_hz[1] <= 200 
            ? 'consider bass trapping or repositioning' 
            : 'consider EQ cut or absorption')
        );
      } else if (band.average_deviation_db < -BAND_BALANCE_DB) {
        recommendations.push(
          `${label} ${upTo} and is ${Math.abs(band.average_deviation_db).toFixed(1)} dB below target on average - ` +
          (band.range_hz[1] <= 200 
            ? 'may indicate bass null (positioning issue)' 
            : 'investigate the cause')
        );
      } else {
        recommendations.push(`${label} ${upTo}, with its average within ${BAND_BALANCE_DB} dB of it - its peaks and nulls, not its balance, set the grade`);
      }
    }
  }
  
  // Worst deviations
  const significantDeviations = worst_deviations.filter(d => Math.abs(d.deviation_db) > 6);
  if (significantDeviations.length > 0) {
    for (const dev of significantDeviations.slice(0, 3)) {
      const freqStr = dev.frequency_hz < 1000 
        ? `${dev.frequency_hz} Hz` 
        : `${(dev.frequency_hz / 1000).toFixed(1)} kHz`;
      
      if (dev.type === 'peak') {
        recommendations.push(
          `Significant peak at ${freqStr} (${dev.deviation_db.toFixed(1)} dB above target)`
        );
      } else {
        recommendations.push(
          `Significant null at ${freqStr} (${Math.abs(dev.deviation_db).toFixed(1)} dB below target)`
        );
      }
    }
  }
  
  // Grade-based summary
  if (result.overall_grade === 'excellent') {
    recommendations.push('Response closely matches target - no significant action needed');
  } else if (result.overall_grade === 'good') {
    recommendations.push('Response is close to target with minor deviations');
  }
  
  return recommendations;
}

/** Where the alignment fell back to the whole measurement, or the evaluation range outran the data. */
function targetGaps(
  fr: FrequencyResponseData,
  alignmentRangeHz: [number, number],
  evaluationRangeHz: [number, number]
): ConfidenceLimitation[] {
  const gaps: ConfidenceLimitation[] = [];
  const freqs = fr.frequencies_hz;
  const [alignLow, alignHigh] = alignmentRangeHz;
  if (!freqs.some(f => f >= alignLow && f <= alignHigh)) {
    gaps.push(limitation(
      'alignment_fallback',
      `The measurement has no points in the alignment band ${alignLow}-${alignHigh} Hz, so its level was aligned on the ` +
        'whole measurement instead; above/below-target readings then depend on its overall balance. ' +
        'Choose an alignment_range_hz inside the measured range.'
    ));
  }
  const measuredLow = freqs[0];
  const measuredHigh = freqs[freqs.length - 1];
  const [evalLow, evalHigh] = evaluationRangeHz;
  // A sixth of an octave short of either end is an export's rounding (REW often ends just under 20 kHz), not a gap
  const tolerance = Math.pow(2, 1 / 6);
  if (measuredLow > evalLow * tolerance || measuredHigh < evalHigh / tolerance) {
    gaps.push(limitation(
      'partial_range',
      `Only ${Math.max(evalLow, measuredLow).toFixed(0)}-${Math.min(evalHigh, measuredHigh).toFixed(0)} Hz of the requested ` +
        `${evalLow}-${evalHigh} Hz evaluation range is measured; the grade covers that part only.`
    ));
  }
  return gaps;
}

/**
 * Execute target compare tool
 */
export async function executeTargetCompare(input: TargetCompareInput): Promise<ToolResponse<TargetCompareToolResult>> {
  try {
    // Validate input
    const validated = TargetCompareInputSchema.parse(input);

    // Get measurement
    const measurement = measurementStore.get(validated.measurement_id);
    if (!measurement) {
      return measurementNotFound(validated.measurement_id);
    }

    // Check for frequency response data
    if (measurement.frequency_response.frequencies_hz.length === 0) {
      return {
        status: 'error',
        error_type: 'insufficient_data',
        message: 'Measurement has no frequency response data',
        suggestion: 'Ensure the measurement contains frequency response data'
      };
    }

    // Get or create target curve
    let targetCurve;
    if (validated.target_type === 'custom') {
      if (!validated.custom_curve_points || validated.custom_curve_points.length < 2) {
        return {
          status: 'error',
          error_type: 'validation_error',
          message: 'Custom curve requires at least 2 frequency/dB points',
          suggestion: 'Provide custom_curve_points array with frequency_hz and level_db values'
        };
      }
      targetCurve = createCustomCurve('Custom', validated.custom_curve_points);
    } else {
      targetCurve = getBuiltInCurve(validated.target_type);
    }

    // Calculate deviation
    const result = calculateTargetDeviation(
      measurement.frequency_response,
      targetCurve,
      {
        alignment_range_hz: validated.alignment_range_hz as [number, number],
        evaluation_range_hz: validated.evaluation_range_hz as [number, number]
      }
    );
    if (result.status === 'cannot_evaluate') {
      return {
        status: 'error',
        error_type: 'insufficient_data',
        message: `Cannot evaluate against the target: ${result.reason}`,
        suggestion: 'Choose an evaluation_range_hz [min, max] with min < max inside the measured frequency range'
      };
    }

    // Generate recommendations
    const recommendations = generateRecommendations(result);

    // Build tool result
    const toolResult: TargetCompareToolResult = {
      measurement_id: validated.measurement_id,
      analysis_type: 'target_comparison',
      target_used: result.target_used,
      alignment_offset_db: result.alignment_offset_db,
      deviation_statistics: {
        average_deviation_db: result.deviation_statistics.average_deviation_db,
        max_positive_deviation_db: result.deviation_statistics.max_positive_deviation_db,
        max_negative_deviation_db: result.deviation_statistics.max_negative_deviation_db,
        rms_deviation_db: result.deviation_statistics.rms_deviation_db
      },
      by_band: result.by_band.map(b => ({
        band_name: b.band_name,
        range_hz: b.range_hz,
        average_deviation_db: b.average_deviation_db,
        max_deviation_db: b.max_deviation_db,
        assessment: b.assessment
      })),
      worst_deviations: result.worst_deviations,
      overall_grade: result.overall_grade,
      recommendations,
      ...(validated.chart === true && {
        chart: targetChart(measurement, targetCurve, result, validated.evaluation_range_hz as [number, number])
      }),
      ...guardrailFields({
        frequencyResponses: [measurement],
        listeningPosition: measurement,
        gaps: targetGaps(
          measurement.frequency_response,
          validated.alignment_range_hz as [number, number],
          validated.evaluation_range_hz as [number, number]
        )
      })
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
