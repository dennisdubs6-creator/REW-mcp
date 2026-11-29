/**
 * Tool: rew_analyze_decay
 * 
 * Analyzes decay characteristics from impulse response.
 */

import { z } from 'zod';
import { measurementStore } from '../store/measurement.js';
import {
  estimateDecayAtFrequency,
  classifyDecayCharacter,
  classifyDecaySeverity
} from '../analysis/index.js';
import type { ToolResponse, ProblematicDecay, ConfidenceLevel } from '../types/index.js';
import { tuiEventBus } from '../events/index.js';

// Input schema
export const DecayInputSchema = z.object({
  measurement_id: z.string().min(1),
  frequency_range_hz: z.tuple([
    z.number().min(1).max(2000),
    z.number().min(1).max(2000)
  ]).default([20, 500]),
  decay_threshold_seconds: z.number().min(0.1).max(2.0).default(0.4)
});

export type DecayInput = z.infer<typeof DecayInputSchema>;

export interface DecayResult {
  measurement_id: string;
  analysis_type: 'decay_analysis';
  analysis_confidence: ConfidenceLevel;
  frequency_range_analyzed_hz: [number, number];
  decay_data: {
    source: 'impulse_response' | 'waterfall' | 'computed';
    mode: string;
  };
  problematic_frequencies: ProblematicDecay[];
  acceptable_frequencies: Array<{
    frequency_hz: number;
    t60_seconds: number;
    assessment: string;
  }>;
  /** Frequencies where no decay time could be measured, each with the reason. */
  not_measurable_frequencies: Array<{
    frequency_hz: number;
    reason: string;
  }>;
  frequency_band_summary: Array<{
    band: string;
    range_hz: [number, number];
    /** Mean of the measured decay times in the band; null when none was measurable. */
    avg_t60_seconds: number | null;
    assessment: string;
    target_t60_seconds: number;
  }>;
  overall_assessment: {
    /** 'not_measurable' when no analysed frequency gave a decay time. */
    quality: 'good' | 'acceptable' | 'needs_improvement' | 'poor' | 'not_measurable';
    primary_issue_hz?: number;
    dominant_problem?: string;
    /** Null when no decay time was measurable. */
    average_bass_t60_seconds: number | null;
  };
  recommendations: Array<{
    priority: number;
    target_frequency_hz: number;
    action: string;
    type: string;
    expected_improvement: string;
    confidence: ConfidenceLevel;
    note?: string;
  }>;
}

/**
 * Execute decay analysis tool
 */
export async function executeDecay(input: DecayInput): Promise<ToolResponse<DecayResult>> {
  try {
    const validated = DecayInputSchema.parse(input);
    
    // Get measurement
    const measurement = measurementStore.get(validated.measurement_id);
    if (!measurement) {
      return {
        status: 'error',
        error_type: 'measurement_not_found',
        message: `Measurement with ID '${validated.measurement_id}' not found`
      };
    }
    
    // Check for impulse response data
    if (!measurement.impulse_response) {
      return {
        status: 'error',
        error_type: 'insufficient_data',
        message: 'Measurement does not contain impulse response data',
        suggestion: 'Decay analysis requires impulse response data. Re-export from REW with IR included.'
      };
    }
    
    const freqRange: [number, number] = validated.frequency_range_hz[0] <= validated.frequency_range_hz[1]
      ? validated.frequency_range_hz
      : [validated.frequency_range_hz[1], validated.frequency_range_hz[0]];
    const threshold = validated.decay_threshold_seconds;

    // Analyze frequencies at key points in the range
    const testFrequencies = freqRange[0] === freqRange[1]
      ? [freqRange[0]]
      : [
          freqRange[0],
          ...generateLogSpacedFrequencies(freqRange[0], freqRange[1], 10),
          freqRange[1]
        ];

    const problematic: ProblematicDecay[] = [];
    const acceptable: Array<{ frequency_hz: number; t60_seconds: number; assessment: string }> = [];
    const notMeasurable: DecayResult['not_measurable_frequencies'] = [];
    const t60ByFreq = new Map<number, number>();

    for (const freq of testFrequencies) {
      const decay = estimateDecayAtFrequency(measurement.impulse_response, freq);
      if (decay.status === 'not_measurable') {
        notMeasurable.push({ frequency_hz: freq, reason: decay.reason });
        continue;
      }
      const t60 = decay.t60_seconds;
      t60ByFreq.set(freq, t60);
      const severity = classifyDecaySeverity(t60, threshold);

      if (t60 > threshold && severity !== 'negligible') {
        const character = classifyDecayCharacter(t60, freq, false);

        problematic.push({
          frequency_hz: freq,
          t60_seconds: t60,
          severity,
          threshold_seconds: threshold,
          excess_seconds: t60 - threshold,
          decay_character: character,
          likely_cause: freq < 200
            ? 'Room mode resonance'
            : 'Acoustic treatment insufficient or absent',
          glm_impact: 'GLM cannot address decay time - requires physical room treatment'
        });
      } else {
        acceptable.push({
          frequency_hz: freq,
          t60_seconds: t60,
          assessment: t60 < threshold * 0.8 ? 'Well controlled' : 'Acceptable'
        });
      }
    }

    // Sort problematic frequencies by worst decay time first
    problematic.sort((a, b) => b.t60_seconds - a.t60_seconds);

    // Band summary (only bands that contain analyzed frequencies; measured values only)
    const bands = [
      { name: 'Deep Bass', range: [20, 60] as [number, number], target: 0.35 },
      { name: 'Bass', range: [60, 200] as [number, number], target: 0.3 },
      { name: 'Low-Mid', range: [200, 500] as [number, number], target: 0.25 }
    ];

    const bandSummary = bands
      .map(band => {
        const freqsInBand = testFrequencies.filter(f => f >= band.range[0] && f <= band.range[1]);
        if (freqsInBand.length === 0) return null;
        const t60Values = freqsInBand
          .map(f => t60ByFreq.get(f))
          .filter((t): t is number => t !== undefined);
        if (t60Values.length === 0) {
          return {
            band: band.name,
            range_hz: band.range,
            avg_t60_seconds: null,
            assessment: 'Not measurable',
            target_t60_seconds: band.target
          };
        }
        const avgT60 = t60Values.reduce((a, b) => a + b, 0) / t60Values.length;

        return {
          band: band.name,
          range_hz: band.range,
          avg_t60_seconds: avgT60,
          assessment: avgT60 > band.target * 1.3 ? 'Needs improvement' : 'Acceptable',
          target_t60_seconds: band.target
        };
      })
      .filter((b): b is NonNullable<typeof b> => b !== null);

    // Overall assessment from measured values only (null when nothing was measurable)
    const bassAverages = bandSummary
      .filter(b => b.band.includes('Bass'))
      .map(b => b.avg_t60_seconds)
      .filter((t): t is number => t !== null);
    const allT60s = Array.from(t60ByFreq.values());
    const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / values.length;
    const avgBassT60 = bassAverages.length > 0
      ? mean(bassAverages)
      : (allT60s.length > 0 ? mean(allT60s) : null);

    let quality: DecayResult['overall_assessment']['quality'];
    if (allT60s.length === 0) quality = 'not_measurable';
    else if (problematic.length === 0) quality = 'good';
    else if (problematic.filter(p => p.severity === 'significant').length === 0) quality = 'acceptable';
    else if (problematic.filter(p => p.severity === 'significant').length <= 2) quality = 'needs_improvement';
    else quality = 'poor';

    // Generate recommendations
    const recommendations = problematic
      .slice(0, 5)
      .map((p, i) => ({
        priority: i + 1,
        target_frequency_hz: p.frequency_hz,
        action: p.frequency_hz < 200
          ? 'Add bass trapping or repositioning'
          : 'Add broadband absorption',
        type: 'acoustic_treatment',
        expected_improvement: `Reduce T60 from ${p.t60_seconds.toFixed(2)}s to ~${threshold.toFixed(2)}s`,
        confidence: 'medium' as ConfidenceLevel,
        note: p.likely_cause
      }));
    
    const result: DecayResult = {
      measurement_id: validated.measurement_id,
      analysis_type: 'decay_analysis',
      analysis_confidence: measurement.data_quality.confidence,
      frequency_range_analyzed_hz: freqRange,
      decay_data: {
        source: 'impulse_response',
        mode: 'schroeder_integration'
      },
      problematic_frequencies: problematic,
      acceptable_frequencies: acceptable,
      not_measurable_frequencies: notMeasurable,
      frequency_band_summary: bandSummary,
      overall_assessment: {
        quality,
        primary_issue_hz: problematic.length > 0 ? problematic[0].frequency_hz : undefined,
        dominant_problem: problematic.length > 0 ? problematic[0].likely_cause : undefined,
        average_bass_t60_seconds: avgBassT60
      },
      recommendations
    };
    
    tuiEventBus.emit('analysis:decay_complete', {
      frequency_band_summary: result.frequency_band_summary,
      problematic_frequencies: result.problematic_frequencies,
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

/**
 * Generate logarithmically spaced frequencies
 */
function generateLogSpacedFrequencies(min: number, max: number, count: number): number[] {
  const logMin = Math.log10(min);
  const logMax = Math.log10(max);
  const step = (logMax - logMin) / (count + 1);
  
  const frequencies: number[] = [];
  for (let i = 1; i <= count; i++) {
    frequencies.push(Math.pow(10, logMin + i * step));
  }
  
  return frequencies;
}
