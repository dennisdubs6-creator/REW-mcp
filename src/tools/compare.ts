/**
 * Tool: rew_compare_measurements
 * 
 * Compares two or more measurements.
 */

import { z } from 'zod';
import { measurementStore, measurementNotFound } from '../store/measurement.js';
import type { ToolResponse, FrequencyBandAnalysis, ComparisonType, AssessmentVerdict, ConfidenceLevel } from '../types/index.js';
import { tuiEventBus } from '../events/index.js';
import { bandStats } from '../analysis/band-stats.js';
import { LR_DEVIATION_DB, LR_RANGE_DIFFERENCE_DB } from '../analysis/rules.js';
import type { ConfidenceLimitation, GuardrailFields } from '../types/guardrails.js';
import { guardrailFields, limitation } from '../interpretation/guardrails.js';
import { CHART_INPUT_DESCRIPTION, measurementCurve, measurementLabel, publishChart } from '../charts/measurement-chart.js';
import type { ChartReference } from '../charts/chart-store.js';
import type { StoredMeasurement } from '../types/index.js';

// Input schema
export const CompareInputSchema = z.object({
  measurement_ids: z.array(z.string()).min(2).max(10),
  comparison_type: z.enum(['before_after', 'placement_comparison', 'lr_symmetry', 'with_without_sub']),
  reference_measurement_id: z.string().optional(),
  frequency_range_hz: z.tuple([
    z.number().min(1).max(30000),
    z.number().min(1).max(30000)
  ]).optional(),
  chart: z.boolean().optional()
    .describe(`${CHART_INPUT_DESCRIPTION} Draws the reference against the comparison measurement (the pair the bands compare), with each band's average level as a short bar.`)
});

export type CompareInput = z.infer<typeof CompareInputSchema>;

export interface CompareResult extends GuardrailFields {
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
  /** The `detail` of each `confidence_limitations` entry (kept for existing clients). */
  analysis_limitations: string[];
  /** With `chart: true`: the SVG chart of reference against comparison, read with resources/read. */
  chart?: ChartReference;
}

const COMPARISON_TITLES: Record<ComparisonType, string> = {
  before_after: 'Before vs after',
  placement_comparison: 'Placement comparison',
  lr_symmetry: 'Left vs right',
  with_without_sub: 'With vs without sub'
};

/** Reference against comparison, each band's reported average drawn as a bar across the band. */
function comparisonChart(
  reference: StoredMeasurement,
  comparison: StoredMeasurement,
  comparisonType: ComparisonType,
  bands: FrequencyBandAnalysis[],
  frequencyRangeHz?: [number, number]
): ChartReference {
  const refLabel = `Reference: ${measurementLabel(reference)}`;
  const compLabel = `Comparison: ${measurementLabel(comparison)}`;
  return publishChart({
    title: `${COMPARISON_TITLES[comparisonType]}: ${reference.id} vs ${comparison.id}`,
    subtitle: 'Bars: each band\'s average level as reported in frequency_band_analysis',
    curves: [measurementCurve(reference, 'primary', refLabel), measurementCurve(comparison, 'secondary', compLabel)],
    ...(frequencyRangeHz && { frequency_range_hz: frequencyRangeHz }),
    segments: bands.flatMap(b => [
      { curve: 0, low_hz: b.frequency_range_hz[0], high_hz: b.frequency_range_hz[1], level_db: b.reference_avg_db, label: `${b.band_name} reference average ${b.reference_avg_db.toFixed(1)} dB` },
      { curve: 1, low_hz: b.frequency_range_hz[0], high_hz: b.frequency_range_hz[1], level_db: b.comparison_avg_db, label: `${b.band_name} comparison average ${b.comparison_avg_db.toFixed(1)} dB (${b.assessment})` }
    ])
  });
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
 * Assess band comparison
 */
function assessBandChange(
  levelDelta: number,
  rangeDelta: number,
  comparisonType: ComparisonType
): { verdict: AssessmentVerdict; reason: string } {
  // For L/R symmetry comparisons, both channel level balance and range matching matter
  if (comparisonType === 'lr_symmetry') {
    const absLevelDelta = Math.abs(levelDelta);
    const absRangeDelta = Math.abs(rangeDelta);

    if (absLevelDelta > LR_DEVIATION_DB.fair || absRangeDelta > LR_RANGE_DIFFERENCE_DB.moderate) {
      return {
        verdict: 'regressed',
        reason: `Significant L/R asymmetry: ${absLevelDelta.toFixed(1)} dB level difference, ${absRangeDelta.toFixed(1)} dB range difference`
      };
    }
    if (absLevelDelta > LR_DEVIATION_DB.good || absRangeDelta > LR_RANGE_DIFFERENCE_DB.minor) {
      return {
        verdict: 'slightly_regressed',
        reason: `Noticeable L/R asymmetry: ${absLevelDelta.toFixed(1)} dB level difference, ${absRangeDelta.toFixed(1)} dB range difference`
      };
    }
    return {
      verdict: 'unchanged',
      reason: `Good L/R symmetry (${absLevelDelta.toFixed(1)} dB level difference, ${absRangeDelta.toFixed(1)} dB range difference)`
    };
  }

  // Positive levelDelta means louder (could be good or bad)
  // Negative rangeDelta (band range) means smoother (always good)

  // Significant improvement in range
  if (rangeDelta < -3) {
    return {
      verdict: 'improved',
      reason: `Range reduced by ${Math.abs(rangeDelta).toFixed(1)} dB - significantly smoother response`
    };
  }

  // Modest improvement
  if (rangeDelta < -1.5) {
    return {
      verdict: 'slightly_improved',
      reason: `Range reduced by ${Math.abs(rangeDelta).toFixed(1)} dB - smoother response`
    };
  }

  // Significant regression
  if (rangeDelta > 3) {
    return {
      verdict: 'regressed',
      reason: `Range increased by ${rangeDelta.toFixed(1)} dB - rougher response`
    };
  }

  // Modest regression
  if (rangeDelta > 1.5) {
    return {
      verdict: 'slightly_regressed',
      reason: `Range increased by ${rangeDelta.toFixed(1)} dB`
    };
  }

  // No significant change
  return {
    verdict: 'unchanged',
    reason: `Minimal change in range (${rangeDelta.toFixed(1)} dB)`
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
      return measurementNotFound(missingIds.join(', '), 'Measurements');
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
    const bandsWithoutData: string[] = [];
    
    for (const band of bands) {
      // Skip if outside requested range
      if (freqRange && (band.range[1] < freqRange[0] || band.range[0] > freqRange[1])) {
        continue;
      }
      
      const refStats = bandStats(refMeasurement.frequency_response, band.range);
      const compStats = bandStats(compMeasurement.frequency_response, band.range);

      // Skip bands where either measurement has no data points
      if (refStats.count === 0 || compStats.count === 0) {
        bandsWithoutData.push(`${band.name} (${band.range[0]}-${band.range[1]} Hz)`);
        continue;
      }
      
      const levelDelta = compStats.average_db - refStats.average_db;
      const rangeDelta = compStats.range_db - refStats.range_db;
      
      const assessment = assessBandChange(levelDelta, rangeDelta, validated.comparison_type);
      
      bandAnalysis.push({
        band_name: band.name,
        frequency_range_hz: band.range,
        reference_avg_db: refStats.average_db,
        reference_range_db: refStats.range_db,
        comparison_avg_db: compStats.average_db,
        comparison_range_db: compStats.range_db,
        level_delta_db: levelDelta,
        range_delta_db: rangeDelta,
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

    const gaps: ConfidenceLimitation[] = [];
    if (validated.measurement_ids.length > 2) {
      gaps.push(limitation(
        'partial_comparison',
        `Band-by-band delta evaluated primary pair (${refMeasurement.id} vs ${compMeasurement.id}); ${validated.measurement_ids.length - 2} additional measurement(s) listed for context.`
      ));
    }
    if (bandAnalysis.length === 0) {
      gaps.push(limitation('partial_comparison', 'No overlapping frequency bands contained data in both measurements within the requested range.'));
    } else if (bandsWithoutData.length > 0) {
      gaps.push(limitation(
        'partial_range',
        `Not compared, for lack of data in both measurements: ${bandsWithoutData.join(', ')}.`
      ));
    }
    const guardrails = guardrailFields({
      frequencyResponses: [refMeasurement, compMeasurement],
      listeningPosition: compMeasurement,
      gaps
    });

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
      analysis_limitations: guardrails.confidence_limitations.map(l => l.detail),
      ...(validated.chart === true && {
        chart: comparisonChart(refMeasurement, compMeasurement, validated.comparison_type, bandAnalysis, validated.frequency_range_hz)
      }),
      ...guardrails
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
