/**
 * Tool: rew_compare_measurements
 * 
 * Compares two or more measurements.
 */

import { z } from 'zod';
import { measurementStore } from '../store/measurement.js';
import type { ToolResponse, FrequencyBandAnalysis, ComparisonType, AssessmentVerdict, ConfidenceLevel } from '../types/index.js';
import { tuiEventBus } from '../events/index.js';

// Input schema
export const CompareInputSchema = z.object({
  measurement_ids: z.array(z.string()).min(2).max(10),
  comparison_type: z.enum(['before_after', 'placement_comparison', 'lr_symmetry', 'with_without_sub']),
  reference_measurement_id: z.string().optional(),
  frequency_range_hz: z.tuple([
    z.number().min(1).max(30000),
    z.number().min(1).max(30000)
  ]).optional()
});

export type CompareInput = z.infer<typeof CompareInputSchema>;

export interface CompareResult {
  comparison_id: string;
  comparison_type: ComparisonType;
  measurements_compared: Array<{
    id: string;
    role: string;
    condition: string;
  }>;
  frequency_band_analysis: FrequencyBandAnalysis[];
  overall_assessment: {
    verdict: AssessmentVerdict;
    confidence: ConfidenceLevel;
    improvement_score: number;
    summary: {
      bands_improved: number;
      bands_regressed: number;
      bands_unchanged: number;
    };
  };
  analysis_confidence: ConfidenceLevel;
  analysis_limitations: string[];
}

// In-memory store for recent comparisons so rew_interpret_with_glm_context can resolve comparison_id
export interface StoredComparison {
  comparison_id: string;
  comparison_type: ComparisonType;
  reference_measurement_id: string;
  comparison_measurement_id: string;
  all_measurement_ids: string[];
  timestamp: string;
}

const comparisonStore = new Map<string, StoredComparison>();
let comparisonSeq = 0;

export function getStoredComparison(comparisonId: string): StoredComparison | undefined {
  return comparisonStore.get(comparisonId);
}

/**
 * Calculate average SPL and range in a frequency band (without spread stack overflow)
 */
function calculateBandAverage(
  frequencies: number[],
  spl: number[],
  minFreq: number,
  maxFreq: number
): { avg: number; variance: number; count: number } {
  let sum = 0;
  let max = -Infinity;
  let min = Infinity;
  let count = 0;

  for (let i = 0; i < frequencies.length; i++) {
    if (frequencies[i] >= minFreq && frequencies[i] <= maxFreq) {
      const v = spl[i];
      sum += v;
      if (v > max) max = v;
      if (v < min) min = v;
      count++;
    }
  }

  if (count === 0) return { avg: 0, variance: 0, count: 0 };

  return { avg: sum / count, variance: max - min, count };
}

/**
 * Assess band comparison
 */
function assessBandChange(
  levelDelta: number,
  varianceDelta: number,
  comparisonType: ComparisonType
): { verdict: AssessmentVerdict; reason: string } {
  // For L/R symmetry comparisons, both channel level balance and variance matching matter
  if (comparisonType === 'lr_symmetry') {
    const absLevelDelta = Math.abs(levelDelta);
    const absVarDelta = Math.abs(varianceDelta);

    if (absLevelDelta > 3 || absVarDelta > 6) {
      return {
        verdict: 'regressed',
        reason: `Significant L/R asymmetry: ${absLevelDelta.toFixed(1)} dB level difference, ${absVarDelta.toFixed(1)} dB variance difference`
      };
    }
    if (absLevelDelta > 2 || absVarDelta > 4) {
      return {
        verdict: 'slightly_regressed',
        reason: `Noticeable L/R asymmetry: ${absLevelDelta.toFixed(1)} dB level difference, ${absVarDelta.toFixed(1)} dB variance difference`
      };
    }
    return {
      verdict: 'unchanged',
      reason: `Good L/R symmetry (${absLevelDelta.toFixed(1)} dB level difference, ${absVarDelta.toFixed(1)} dB variance difference)`
    };
  }

  // Positive levelDelta means louder (could be good or bad)
  // Negative varianceDelta means smoother (always good)

  // Significant improvement in variance
  if (varianceDelta < -3) {
    return {
      verdict: 'improved',
      reason: `Variance reduced by ${Math.abs(varianceDelta).toFixed(1)} dB - significantly smoother response`
    };
  }

  // Modest improvement
  if (varianceDelta < -1.5) {
    return {
      verdict: 'slightly_improved',
      reason: `Variance reduced by ${Math.abs(varianceDelta).toFixed(1)} dB - smoother response`
    };
  }

  // Significant regression
  if (varianceDelta > 3) {
    return {
      verdict: 'regressed',
      reason: `Variance increased by ${varianceDelta.toFixed(1)} dB - rougher response`
    };
  }

  // Modest regression
  if (varianceDelta > 1.5) {
    return {
      verdict: 'slightly_regressed',
      reason: `Variance increased by ${varianceDelta.toFixed(1)} dB`
    };
  }

  // No significant change
  return {
    verdict: 'unchanged',
    reason: `Minimal change in variance (${varianceDelta.toFixed(1)} dB)`
  };
}

/**
 * Execute compare measurements tool
 */
export async function executeCompare(input: CompareInput): Promise<ToolResponse<CompareResult>> {
  try {
    const validated = CompareInputSchema.parse(input);
    
    // Get all measurements
    const measurements = validated.measurement_ids.map(id => measurementStore.get(id));
    
    // Check all exist
    const missingIds = validated.measurement_ids.filter((_id, i) => !measurements[i]);
    if (missingIds.length > 0) {
      return {
        status: 'error',
        error_type: 'measurement_not_found',
        message: `Measurements not found: ${missingIds.join(', ')}`,
        suggestion: 'Ensure all measurements have been ingested first'
      };
    }
    
    // Determine reference measurement
    let refIndex = 0;
    if (validated.reference_measurement_id) {
      refIndex = validated.measurement_ids.indexOf(validated.reference_measurement_id);
      if (refIndex === -1) {
        return {
          status: 'error',
          error_type: 'validation_error',
          message: 'Reference measurement ID not in measurement_ids list'
        };
      }
    }
    
    const refMeasurement = measurements[refIndex]!;
    const compMeasurement = measurements[refIndex === 0 ? 1 : 0]!;
    
    // Frequency bands to analyze
    const bands: Array<{ name: string; range: [number, number] }> = [
      { name: 'Deep Bass', range: [20, 60] },
      { name: 'Bass', range: [60, 200] },
      { name: 'Lower Midrange', range: [200, 500] },
      { name: 'Midrange', range: [500, 2000] },
      { name: 'Upper Midrange', range: [2000, 6000] },
      { name: 'Treble', range: [6000, 20000] }
    ];
    
    const freqRange = validated.frequency_range_hz;
    const bandAnalysis: FrequencyBandAnalysis[] = [];
    
    for (const band of bands) {
      // Skip if outside requested range
      if (freqRange && (band.range[1] < freqRange[0] || band.range[0] > freqRange[1])) {
        continue;
      }
      
      const refStats = calculateBandAverage(
        refMeasurement.frequency_response.frequencies_hz,
        refMeasurement.frequency_response.spl_db,
        band.range[0],
        band.range[1]
      );
      
      const compStats = calculateBandAverage(
        compMeasurement.frequency_response.frequencies_hz,
        compMeasurement.frequency_response.spl_db,
        band.range[0],
        band.range[1]
      );

      // Skip bands where either measurement has no data points
      if (refStats.count === 0 || compStats.count === 0) {
        continue;
      }
      
      const levelDelta = compStats.avg - refStats.avg;
      const varianceDelta = compStats.variance - refStats.variance;
      
      const assessment = assessBandChange(levelDelta, varianceDelta, validated.comparison_type);
      
      bandAnalysis.push({
        band_name: band.name,
        frequency_range_hz: band.range,
        reference_avg_db: refStats.avg,
        reference_variance_db: refStats.variance,
        comparison_avg_db: compStats.avg,
        comparison_variance_db: compStats.variance,
        level_delta_db: levelDelta,
        variance_delta_db: varianceDelta,
        assessment: assessment.verdict,
        assessment_reason: assessment.reason
      });
    }
    
    // Overall assessment
    const improved = bandAnalysis.filter(b => b.assessment === 'improved' || b.assessment === 'slightly_improved').length;
    const regressed = bandAnalysis.filter(b => b.assessment === 'regressed' || b.assessment === 'slightly_regressed').length;
    const unchanged = bandAnalysis.filter(b => b.assessment === 'unchanged').length;
    
    let overallVerdict: AssessmentVerdict;
    if (improved > regressed * 2) overallVerdict = 'improved';
    else if (improved > regressed) overallVerdict = 'slightly_improved';
    else if (regressed > improved * 2) overallVerdict = 'regressed';
    else if (regressed > improved) overallVerdict = 'slightly_regressed';
    else if (improved > 0 && regressed > 0) overallVerdict = 'mixed';
    else overallVerdict = 'unchanged';
    
    const improvementScore = bandAnalysis.length > 0 ? (improved - regressed) / bandAnalysis.length : 0;
    const normalizedScore = Math.max(0, Math.min(1, (improvementScore + 1) / 2));
    
    // Measurement roles
    const measurementsCompared = validated.measurement_ids.map((measurementId, i) => ({
      id: measurementId,
      role: i === refIndex ? 'reference' : 'comparison',
      condition: measurements[i]!.metadata.condition
    }));

    const comparisonId = `comp_${Date.now()}_${++comparisonSeq}`;
    comparisonStore.set(comparisonId, {
      comparison_id: comparisonId,
      comparison_type: validated.comparison_type,
      reference_measurement_id: refMeasurement.id,
      comparison_measurement_id: compMeasurement.id,
      all_measurement_ids: [...validated.measurement_ids],
      timestamp: new Date().toISOString()
    });

    const limitations = [
      ...refMeasurement.data_quality.warnings.map(w => w.message),
      ...compMeasurement.data_quality.warnings.map(w => w.message)
    ];
    if (validated.measurement_ids.length > 2) {
      limitations.push(
        `Band-by-band delta evaluated primary pair (${refMeasurement.id} vs ${compMeasurement.id}); ${validated.measurement_ids.length - 2} additional measurement(s) listed for context.`
      );
    }
    if (bandAnalysis.length === 0) {
      limitations.push('No overlapping frequency bands contained data in both measurements within the requested range.');
    }

    const result: CompareResult = {
      comparison_id: comparisonId,
      comparison_type: validated.comparison_type,
      measurements_compared: measurementsCompared,
      frequency_band_analysis: bandAnalysis,
      overall_assessment: {
        verdict: overallVerdict,
        confidence: bandAnalysis.length > 0 ? 'high' : 'low',
        improvement_score: normalizedScore,
        summary: {
          bands_improved: improved,
          bands_regressed: regressed,
          bands_unchanged: unchanged
        }
      },
      analysis_confidence: refMeasurement.data_quality.confidence,
      analysis_limitations: limitations
    };
    
    tuiEventBus.emit('analysis:comparison_complete', {
      comparison_type: result.comparison_type,
      overall_assessment: result.overall_assessment,
      frequency_band_analysis: result.frequency_band_analysis,
      analysis_confidence: result.analysis_confidence,
      analysis_limitations: result.analysis_limitations,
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
        message: `Invalid input: ${error.errors.map(e => `${e.path.join('.')}: ${e.message}`).join(', ')}`
      };
    }
    
    return {
      status: 'error',
      error_type: 'internal_error',
      message: error instanceof Error ? error.message : 'Unknown error'
    };
  }
}
