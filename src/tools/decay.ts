/**
 * Tool: rew_analyze_decay
 * 
 * Analyzes decay characteristics from impulse response.
 */

import { z } from 'zod';
import { measurementStore, measurementNotFound } from '../store/measurement.js';
import {
  analyzeDecayCurve,
  estimateDecayAtFrequency,
  classifyDecayCharacter,
  classifyDecaySeverity,
  detectIssues
} from '../analysis/index.js';
import { DECAY_CONFIDENCE_RANGE_DB, DECAY_UNCERTAINTY_FOR_CONFIDENCE } from '../analysis/decay.js';
import type { DecayMethod, NoiseFloorEstimate } from '../analysis/index.js';
import type { ToolResponse, ProblematicDecay, ConfidenceLevel, DetectedPeak, PossibleDecayCause } from '../types/index.js';
import type { CannotAssess } from '../types/availability.js';
import { tuiEventBus } from '../events/index.js';
import type { ConfidenceLimitation, GuardrailFields } from '../types/guardrails.js';
import { guardrailFields, limitation } from '../interpretation/guardrails.js';
import { DEFAULT_TRANSITION_FREQUENCY_HZ } from '../analysis/rules.js';

/**
 * How far treatment shortens a decay depends on the absorber, its coverage and
 * where the modes put pressure: none of that is in the impulse response.
 */
const DECAY_REDUCTION_UNPREDICTABLE =
  'The reduction cannot be predicted from this measurement: it depends on the absorber, its size and where it goes; re-measure after treating';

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

/** How a measured decay time was obtained and how far to trust it. */
interface DecayQuality {
  /** Metric the decay time came from: T30 (>= 35 dB usable decay) or T20 (>= 25 dB). */
  method: DecayMethod;
  /** Decay range above the band's noise floor, dB. */
  usable_decay_db: number;
  /**
   * Expected scatter of this one impulse response's reading in the octave
   * band, as a fraction of the decay time (1σ, ISO 3382-2 Annex A).
   */
  relative_uncertainty: number;
  /**
   * The lower of: from the usable decay range (high >= 45 dB, medium >= 35 dB,
   * low >= 25 dB) and from the relative uncertainty (high <= 7.5 %, medium <= 10 %, else low).
   */
  confidence: ConfidenceLevel;
}

/** A frequency-response peak inside the band whose decay is being assessed. */
interface CorrelatedPeak {
  frequency_hz: number;
  deviation_db: number;
  /** High when the peak lies within a sixth of an octave of the analysed frequency, else medium. */
  correlation_confidence: ConfidenceLevel;
}

/** A frequency whose decay exceeds the threshold. */
export type DecayFinding = Omit<ProblematicDecay, 'correlated_peak'> & DecayQuality & {
  /** The largest frequency-response peak in the analysed band, when one exists. */
  correlated_peak?: CorrelatedPeak;
};

export interface DecayResult extends GuardrailFields {
  measurement_id: string;
  analysis_type: 'decay_analysis';
  analysis_confidence: ConfidenceLevel;
  frequency_range_analyzed_hz: [number, number];
  decay_data: {
    source: 'impulse_response' | 'waterfall' | 'computed';
    mode: string;
  };
  /**
   * Broadband noise floor measured at the end of the impulse response (noise
   * RMS re IR peak, dB), or why none was found.
   */
  noise_floor: NoiseFloorEstimate;
  /**
   * Whether long decays could be checked against frequency-response peaks
   * (modal ringing). Needs a frequency response with the measurement.
   */
  peak_correlation: { status: 'assessed'; peaks_considered: number } | CannotAssess;
  problematic_frequencies: DecayFinding[];
  acceptable_frequencies: Array<{
    frequency_hz: number;
    t60_seconds: number;
    assessment: string;
  } & DecayQuality>;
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
    /** The longest decay found, as measured; names no cause. */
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
      return measurementNotFound(validated.measurement_id);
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

    const problematic: DecayFinding[] = [];
    const acceptable: DecayResult['acceptable_frequencies'] = [];
    const notMeasurable: DecayResult['not_measurable_frequencies'] = [];
    const t60ByFreq = new Map<number, number>();
    const confidences: ConfidenceLevel[] = [];

    // Peaks for modal-ringing correlation, from the measurement's own frequency response
    const fr = measurement.frequency_response;
    const peaks: DetectedPeak[] | null = fr.frequencies_hz.length > 0 ? detectIssues(fr).peaks : null;
    const peakCorrelation: DecayResult['peak_correlation'] = peaks !== null
      ? { status: 'assessed', peaks_considered: peaks.length }
      : {
          status: 'cannot_assess',
          reason: 'The measurement has no frequency response, so long decays cannot be checked against ' +
            'response peaks; modal ringing is not reported'
        };

    for (const freq of testFrequencies) {
      const decay = estimateDecayAtFrequency(measurement.impulse_response, freq);
      if (decay.status === 'not_measurable') {
        notMeasurable.push({ frequency_hz: freq, reason: decay.reason });
        continue;
      }
      const t60 = decay.t60_seconds;
      t60ByFreq.set(freq, t60);
      confidences.push(decay.confidence);
      const quality: DecayQuality = {
        method: decay.method,
        usable_decay_db: round1(decay.usable_decay_db),
        relative_uncertainty: Math.round(decay.relative_uncertainty * 1000) / 1000,
        confidence: decay.confidence
      };
      const severity = classifyDecaySeverity(t60, threshold);

      if (t60 > threshold && severity !== 'negligible') {
        const peak = peaks !== null ? correlatedPeak(peaks, freq) : undefined;
        const character = classifyDecayCharacter(t60, freq, peak !== undefined);

        problematic.push({
          frequency_hz: freq,
          t60_seconds: t60,
          ...quality,
          ...(peak && { correlated_peak: peak }),
          severity,
          threshold_seconds: threshold,
          excess_seconds: t60 - threshold,
          decay_character: character,
          possible_causes: possibleDecayCauses(freq, peak, peaks !== null),
          glm_impact: 'GLM cannot address decay time - requires physical room treatment'
        });
      } else {
        acceptable.push({
          frequency_hz: freq,
          t60_seconds: t60,
          assessment: t60 < threshold * 0.8 ? 'Well controlled' : 'Acceptable',
          ...quality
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
          ? `Add absorption that works at ${p.frequency_hz.toFixed(0)} Hz (thick or tuned bass traps), then re-measure`
          : 'Add broadband absorption, then re-measure',
        type: 'acoustic_treatment',
        expected_improvement: DECAY_REDUCTION_UNPREDICTABLE,
        confidence: p.confidence,
        note: p.possible_causes.map(c => c.evidence).join(' ')
      }));
    
    const noiseFloor = roundNoiseFloor(analyzeDecayCurve(measurement.impulse_response).noise_floor);

    const result: DecayResult = {
      measurement_id: validated.measurement_id,
      analysis_type: 'decay_analysis',
      analysis_confidence: lowestConfidence([measurement.data_quality.confidence, ...confidences]),
      frequency_range_analyzed_hz: freqRange,
      decay_data: {
        source: 'impulse_response',
        mode: 'schroeder_integration_truncated_at_noise_floor'
      },
      noise_floor: noiseFloor,
      peak_correlation: peakCorrelation,
      problematic_frequencies: problematic,
      acceptable_frequencies: acceptable,
      not_measurable_frequencies: notMeasurable,
      frequency_band_summary: bandSummary,
      overall_assessment: {
        quality,
        primary_issue_hz: problematic.length > 0 ? problematic[0].frequency_hz : undefined,
        dominant_problem: problematic.length > 0
          ? `${problematic[0].t60_seconds.toFixed(2)} s at ${problematic[0].frequency_hz.toFixed(0)} Hz, over the ${threshold.toFixed(2)} s threshold`
          : undefined,
        average_bass_t60_seconds: avgBassT60
      },
      recommendations,
      ...guardrailFields({
        impulseResponses: [measurement],
        listeningPosition: measurement,
        gaps: decayGaps(testFrequencies.length, notMeasurable, [...problematic, ...acceptable], noiseFloor, peakCorrelation)
      })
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

/** What the decay analysis could not measure, or measured with little decay above the noise floor. */
function decayGaps(
  analysedCount: number,
  notMeasurable: DecayResult['not_measurable_frequencies'],
  measured: Array<{ frequency_hz: number } & DecayQuality>,
  noiseFloor: NoiseFloorEstimate,
  peakCorrelation: DecayResult['peak_correlation']
): ConfidenceLimitation[] {
  const gaps: ConfidenceLimitation[] = [];
  const hzList = (freqs: number[]): string => freqs.map(f => `${f.toFixed(0)} Hz`).join(', ');

  if (notMeasurable.length > 0) {
    gaps.push(limitation(
      'decay_not_measurable',
      `No decay time at ${notMeasurable.length} of ${analysedCount} analysed frequencies ` +
        `(${hzList(notMeasurable.map(n => n.frequency_hz))}); for example: ${notMeasurable[0].reason}`
    ));
  }
  const weak = measured
    .filter(m => m.confidence === 'low' || m.confidence === 'uncertain')
    .sort((a, b) => a.frequency_hz - b.frequency_hz);
  const shortRange = weak.filter(w => w.usable_decay_db < DECAY_CONFIDENCE_RANGE_DB.medium);
  const scattered = weak.filter(w => w.relative_uncertainty > DECAY_UNCERTAINTY_FOR_CONFIDENCE.medium);
  if (shortRange.length > 0) {
    gaps.push(limitation(
      'decay_low_confidence',
      `Decay at ${hzList(shortRange.map(w => w.frequency_hz))} rests on less than ${DECAY_CONFIDENCE_RANGE_DB.medium} dB of usable ` +
        'decay above the noise floor (T20, low confidence); a louder sweep or a quieter room gives more usable range.'
    ));
  }
  if (scattered.length > 0) {
    gaps.push(limitation(
      'decay_band_scatter',
      `Decay at ${hzList(scattered.map(w => w.frequency_hz))} is low confidence: one impulse response's reading in so narrow ` +
        `a band scatters by more than ${DECAY_UNCERTAINTY_FOR_CONFIDENCE.medium * 100} % (1σ, ISO 3382-2 Annex A); ` +
        'averaging decays from several measurements narrows it.'
    ));
  }
  if (noiseFloor.status === 'not_measurable') {
    gaps.push(limitation('noise_floor_not_found', `Noise floor: ${noiseFloor.reason}`));
  }
  if (peakCorrelation.status === 'cannot_assess') {
    gaps.push(limitation('no_frequency_response', peakCorrelation.reason));
  }
  return gaps;
}

const CONFIDENCE_ORDER: ConfidenceLevel[] = ['uncertain', 'low', 'medium', 'high'];

/** The least confident of `levels`. */
function lowestConfidence(levels: ConfidenceLevel[]): ConfidenceLevel {
  return levels.reduce((low, c) => (CONFIDENCE_ORDER.indexOf(c) < CONFIDENCE_ORDER.indexOf(low) ? c : low));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function roundNoiseFloor(floor: NoiseFloorEstimate): NoiseFloorEstimate {
  return floor.status === 'measured'
    ? { ...floor, level_db: round1(floor.level_db), truncation_time_ms: round1(floor.truncation_time_ms) }
    : floor;
}

/**
 * The largest frequency-response peak inside the octave band analysed at
 * `frequencyHz` (the band whose decay was measured), if any.
 */
function correlatedPeak(peaks: DetectedPeak[], frequencyHz: number): CorrelatedPeak | undefined {
  const inBand = peaks.filter(p => Math.abs(Math.log2(p.frequency_hz / frequencyHz)) <= 0.5);
  if (inBand.length === 0) return undefined;
  const largest = inBand.reduce((a, b) => (b.deviation_db > a.deviation_db ? b : a));
  return {
    frequency_hz: largest.frequency_hz,
    deviation_db: largest.deviation_db,
    correlation_confidence: Math.abs(Math.log2(largest.frequency_hz / frequencyHz)) <= 1 / 6 ? 'high' : 'medium'
  };
}

/**
 * What may make the decay at `frequencyHz` long. Below the default transition
 * frequency a room mode is possible, with or without a response peak in the
 * band; too little absorption is possible anywhere. Neither is confirmed by a
 * decay time, so neither is graded above `possible`.
 */
function possibleDecayCauses(
  frequencyHz: number,
  peak: CorrelatedPeak | undefined,
  hasFrequencyResponse: boolean
): PossibleDecayCause[] {
  const causes: PossibleDecayCause[] = [];
  if (frequencyHz < DEFAULT_TRANSITION_FREQUENCY_HZ) {
    const peakEvidence = peak
      ? `the response has a ${peak.deviation_db.toFixed(1)} dB peak at ${peak.frequency_hz.toFixed(0)} Hz in this octave band, which fits a room mode but does not confirm one`
      : hasFrequencyResponse
        ? 'the response has no peak in this octave band to support it'
        : 'the measurement has no frequency response to check for a peak';
    causes.push({ cause: 'room_mode', grade: 'possible', evidence: `A room mode is possible at this frequency; ${peakEvidence}.` });
  }
  causes.push({
    cause: 'insufficient_absorption',
    grade: 'possible',
    evidence: 'Too little absorption at this frequency is possible; the measurement does not show what treatment the room has.'
  });
  return causes;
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
