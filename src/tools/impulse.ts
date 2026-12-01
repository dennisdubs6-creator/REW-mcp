/**
 * Tool: rew_analyze_impulse
 *
 * Analyzes impulse response for early reflections. With speaker and listener
 * positions (`room_dimensions.positions`), each reflection is matched to the
 * room surfaces whose predicted first-order delay fits it; without them, no
 * surface is named.
 */

import { z } from 'zod';
import { measurementStore, measurementNotFound } from '../store/measurement.js';
import {
  findDirectSound,
  detectReflections,
  unidentifiedReflectionSource,
  analyzeCombFiltering,
  calculateITDGap,
  calculateClarityMetrics
} from '../analysis/index.js';
import { reflectionSearch, type ReflectionSearch } from '../analysis/reflections.js';
import { firstOrderReflections, scannedReflections, surfaceName, type PredictedReflection } from '../analysis/room-geometry.js';
import { GEOMETRY_DELAY_TOLERANCE_MS } from '../analysis/rules.js';
import type {
  ToolResponse,
  EarlyReflection,
  ClarityMetrics,
  ConfidenceLevel,
  ReflectionSurfaceCandidate,
  SpeakerId
} from '../types/index.js';
import {
  RoomDimensionsInputSchema,
  pointInUnit,
  positionsEvidence,
  resolvePlacement,
  roomDimensionsInMetres,
  roomSurfacesInMetres,
  type PlacementResolution,
  type RoomDimensionUnit,
  type RoomPositionsUsed
} from './room-dimensions.js';
import type { NotMeasurable } from '../types/availability.js';
import type { ConfidenceLimitation, GuardrailFields } from '../types/guardrails.js';
import { guardrailFields, limitation } from '../interpretation/guardrails.js';

/**
 * A reflection's expected reduction: how much treatment lowers it depends on
 * the absorber and its coverage at the reflection's frequencies, which the
 * impulse response does not give.
 */
const REFLECTION_REDUCTION_UNPREDICTABLE =
  'The reduction cannot be predicted from this measurement: it depends on the treatment\'s absorption at these frequencies; re-measure after treating';

/** The action for a reflection no surface is known for, as `rew_checkup` words it. */
const FIND_SURFACE_FIRST =
  'Find the surface with a mirror at the listening position (or a blanket over the desk, then measure again) before treating anything';

const ARRIVAL_NOT_MEASURABLE: NotMeasurable = {
  status: 'not_measurable',
  reason:
    'The time from the start of the data to the peak is how much REW kept before the peak, not how long the sound took. ' +
    'Reflection delays are relative to the direct sound and are not affected.'
};

// Input schema
export const ImpulseInputSchema = z.object({
  measurement_id: z.string().min(1),
  analysis_options: z.object({
    max_reflection_time_ms: z.number().min(10).max(200).default(50),
    reflection_threshold_db: z.number().min(-40).max(-3).default(-15)
  }).optional(),
  room_dimensions: RoomDimensionsInputSchema.optional().describe(
    'Room dimensions; with positions, each reflection is matched to the room surfaces whose predicted delay fits it'
  )
});

export type ImpulseInput = z.infer<typeof ImpulseInputSchema>;

export interface ImpulseResult extends GuardrailFields {
  measurement_id: string;
  analysis_type: 'impulse_response_analysis';
  analysis_confidence: ConfidenceLevel;
  direct_sound: {
    /** Time from the first sample of the data to the peak; where the data start, not when the sound arrived. */
    offset_in_data_ms: number;
    /** Time of flight from the speaker, which the impulse response's own time axis does not give. */
    arrival_time: NotMeasurable;
    level_db: number;
    peak_sample_index: number;
  };
  early_reflections: EarlyReflection[];
  /** The speaker and listener positions the reflections were matched with, as given. */
  room_positions_used?: RoomPositionsUsed;
  /** How reflections were searched for: on |sample| (full range) or on the envelope with bandwidth-scaled blanking (band-limited, e.g. a sub). */
  reflection_search: ReflectionSearch & { note?: string };
  initial_time_delay_gap: {
    itd_ms: number;
    assessment: 'excellent' | 'good' | 'acceptable' | 'short' | 'poor';
    note: string;
    ideal_minimum_ms: number;
    impact: string;
  };
  reflection_pattern_analysis: {
    total_early_reflections: number;
    significant_reflections: number;
    average_level_db: number;
    reflection_density: 'sparse' | 'moderate' | 'dense';
  };
  comb_filtering_risk: {
    level: 'severe' | 'moderate' | 'low' | 'minimal';
    primary_concern?: {
      source: string;
      first_null_frequency_hz: number;
      affected_range: string;
    };
    expected_audible_effect: string;
  };
  /** From the decay above the noise floor; not measurable when the response does not show enough of it. */
  clarity_metrics: ClarityMetrics | NotMeasurable;
  summary: {
    primary_issues: string[];
    reflection_quality: 'excellent' | 'good' | 'acceptable' | 'needs_improvement' | 'poor';
    recommended_priority: Array<{
      priority: number;
      issue: string;
      action: string;
      impact: string;
    }>;
  };
}

/** What the reflection analysis could not separate or confirm. */
function impulseGaps(
  bandLimitedNote: string | undefined,
  reflectionCount: number,
  placement: PlacementResolution,
  clarity: ClarityMetrics | NotMeasurable
): ConfidenceLimitation[] {
  const gaps: ConfidenceLimitation[] = [];
  if (bandLimitedNote) gaps.push(limitation('band_limited_reflection_search', bandLimitedNote));
  if (clarity.status === 'not_measurable') gaps.push(limitation('not_measurable', `Clarity (C50, C80, D50): ${clarity.reason}`));
  else if (typeof clarity.c80_db !== 'number') gaps.push(limitation('not_measurable', `C80: ${clarity.c80_db.reason}`));
  if (placement.status === 'not_used') gaps.push(placement.limitation);
  if (reflectionCount > 0 && placement.status !== 'used') {
    const why = placement.status === 'not_given'
      ? 'speaker and listener positions were not given'
      : placement.speaker_id === 'Combined'
        ? 'a Combined measurement has no single speaker position'
        : 'no position was given for the measured speaker';
    gaps.push(limitation(
      'reflection_source_unconfirmed',
      `No surface is named for a reflection (${why}): its path length alone does not tell a desk from a wall. Find it, for ` +
        'example with a mirror, before treating anything, or pass room_dimensions with positions to match reflections to the ' +
        'room surfaces.'
    ));
  }
  return gaps;
}

/** Every predicted reflection within tolerance of `delayMs`, best match first. */
function surfaceCandidates(
  delayMs: number,
  predictions: PredictedReflection<string>[],
  unit: RoomDimensionUnit
): ReflectionSurfaceCandidate[] {
  return predictions
    .map(p => ({ p, residual: delayMs - p.delay_ms }))
    .filter(({ residual }) => Math.abs(residual) <= GEOMETRY_DELAY_TOLERANCE_MS)
    .sort((a, b) => Math.abs(a.residual) - Math.abs(b.residual))
    .map(({ p, residual }) => ({
      surface: p.surface,
      predicted_delay_ms: p.delay_ms,
      residual_ms: residual,
      reflection_point: pointInUnit(p.reflection_point, unit),
      unit
    }));
}

/** likely_source from the matched surfaces: their names, or unmatched. */
function sourceFromCandidates(delayMs: number, candidates: ReflectionSurfaceCandidate[], scanned: boolean): NonNullable<EarlyReflection['likely_source']> {
  const at = `${delayMs.toFixed(2)} ms after the direct sound`;
  if (candidates.length === 0) {
    return {
      surface: 'No room surface (unmatched)',
      confidence: 'low',
      reasoning:
        `No room surface predicts a reflection ${at} with the given positions; a nearer object (desk, console, ` +
        'stand) or a second-order reflection may cause it.'
    };
  }
  const names = candidates.map(c => surfaceName(c.surface));
  const point = (c: ReflectionSurfaceCandidate): string => {
    const r = c.reflection_point;
    return `from_left ${r.from_left.toFixed(2)}, from_front ${r.from_front.toFixed(2)}, from_floor ${r.from_floor.toFixed(2)} ${c.unit}`;
  };
  const described = candidates.map(c =>
    `the ${surfaceName(c.surface)} at ${c.predicted_delay_ms.toFixed(2)} ms (reflection point ${point(c)})`
  );
  const surface = names.join(' or ');
  return {
    surface: surface.charAt(0).toUpperCase() + surface.slice(1),
    confidence: 'medium',
    reasoning:
      `Measured ${at}; the given positions predict ${described.join(' and ')}. A prediction from ` +
      `${scanned ? 'the room scan' : 'a rigid rectangular room'}: confirm with a mirror at the reflection point before treating it.`
  };
}

/**
 * Execute impulse analysis tool. `speakerId` is the speaker a caller knows the
 * measurement is of, when it is labelled Combined.
 */
export async function executeImpulse(input: ImpulseInput, speakerId?: SpeakerId): Promise<ToolResponse<ImpulseResult>> {
  try {
    const validated = ImpulseInputSchema.parse(input);
    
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
        suggestion: 'This analysis requires impulse response data. Re-export from REW with IR included.'
      };
    }
    
    const maxReflectionTimeMs = validated.analysis_options?.max_reflection_time_ms ?? 50;
    const reflectionThresholdDb = validated.analysis_options?.reflection_threshold_db ?? -15;

    // Analyze direct sound
    const directSound = findDirectSound(measurement.impulse_response);

    // Detect reflections (map schema field reflection_threshold_db -> threshold_db)
    const search = reflectionSearch(measurement.impulse_response);
    const searchNote = search.band_limited && search.upper_band_edge_hz !== null
      ? `Band-limited measurement (upper band edge ${search.upper_band_edge_hz.toFixed(0)} Hz): reflections were searched on the envelope, ` +
        `and arrivals within ${search.blanking_ms.toFixed(1)} ms of the direct sound cannot be separated from its own ringing, ` +
        'so they are not reported here; they show up as peaks and nulls in the frequency response instead.'
      : undefined;
    const reflections = detectReflections(measurement.impulse_response, {
      max_reflection_time_ms: maxReflectionTimeMs,
      threshold_db: reflectionThresholdDb
    });

    // With the measured speaker's position, the first-order reflections predicted off the scanned surfaces, or a box's six
    const scannedM = roomSurfacesInMetres(validated.room_dimensions);
    const placement = resolvePlacement(validated.room_dimensions, speakerId ?? measurement.metadata.speaker_id);
    const dimensionsM = roomDimensionsInMetres(validated.room_dimensions);
    const predictions = placement.status === 'used' && dimensionsM
      ? scannedM
        ? scannedReflections(placement.placement.source, placement.placement.listener, scannedM)
        : firstOrderReflections(placement.placement.source, placement.placement.listener, dimensionsM)
      : undefined;

    // Enhance reflections with surface estimates and comb filter analysis
    const enhancedReflections: EarlyReflection[] = reflections.map(r => {
      const candidates = predictions && validated.room_dimensions
        ? surfaceCandidates(r.delay_ms, predictions, validated.room_dimensions.unit)
        : undefined;
      const surface = candidates
        ? sourceFromCandidates(r.delay_ms, candidates, scannedM !== undefined)
        : unidentifiedReflectionSource(r.estimated_path_length_m);
      const combFilter = analyzeCombFiltering(r.delay_ms);
      const treat = candidates === undefined
        ? FIND_SURFACE_FIRST
        : candidates.length > 0
          ? `Add absorption/diffusion at the reflection point on the ${candidates.map(c => surfaceName(c.surface)).join(' or the ')}, ` +
            'after confirming it with a mirror'
          : 'Find the nearer surface (desk, console, stand) with a mirror at the listening position before treating';

      return {
        ...r,
        ...(candidates && { surface_candidates: candidates }),
        likely_source: surface,
        comb_filter_analysis: combFilter,
        suggested_treatment: {
          action: r.severity === 'severe' || r.severity === 'significant'
            ? treat
            : 'Monitor - may not require treatment',
          expected_reduction_db: REFLECTION_REDUCTION_UNPREDICTABLE,
          confidence: surface.confidence
        }
      };
    });
    
    // Calculate ITD gap (convert Infinity to analysis window ceiling for valid JSON serialization)
    const itdGap = calculateITDGap(enhancedReflections);
    const itdMsSerializable = isFinite(itdGap.itd_ms) ? itdGap.itd_ms : maxReflectionTimeMs;
    const itdAssessmentNote = !isFinite(itdGap.itd_ms)
      ? `No early reflections above ${reflectionThresholdDb} dB detected within ${maxReflectionTimeMs} ms window`
      : itdGap.assessment === 'excellent' || itdGap.assessment === 'good'
        ? 'Good separation between direct sound and first reflection'
        : itdGap.assessment === 'acceptable'
          ? 'Acceptable but could be improved with repositioning'
          : 'First reflection too close - may cause imaging issues';
    const itdNote = searchNote ? `${itdAssessmentNote}. ${searchNote}` : itdAssessmentNote;
    
    // Calculate clarity metrics
    const clarityMetrics = calculateClarityMetrics(measurement.impulse_response);
    
    // Reflection pattern analysis (sort significant/severe reflections strongest first)
    const significantReflections = enhancedReflections
      .filter(r => r.severity === 'severe' || r.severity === 'significant')
      .sort((a, b) => b.level_relative_db - a.level_relative_db);
    const avgLevel = enhancedReflections.length > 0
      ? enhancedReflections.reduce((sum, r) => sum + r.level_relative_db, 0) / enhancedReflections.length
      : 0;
    
    let density: 'sparse' | 'moderate' | 'dense';
    if (enhancedReflections.length < 3) density = 'sparse';
    else if (enhancedReflections.length < 6) density = 'moderate';
    else density = 'dense';
    
    // Comb filtering risk assessment
    const severeReflections = enhancedReflections
      .filter(r => r.severity === 'severe')
      .sort((a, b) => b.level_relative_db - a.level_relative_db);
    let combFilteringLevel: 'severe' | 'moderate' | 'low' | 'minimal';
    let primaryConcern;
    
    if (severeReflections.length > 0) {
      combFilteringLevel = 'severe';
      const worst = severeReflections[0];
      primaryConcern = {
        source: worst.likely_source?.surface ?? 'Unknown',
        first_null_frequency_hz: worst.comb_filter_analysis?.first_null_hz ?? 0,
        affected_range: `${worst.comb_filter_analysis?.affected_frequencies_hz[0]?.toFixed(0)}-${worst.comb_filter_analysis?.affected_frequencies_hz[worst.comb_filter_analysis.affected_frequencies_hz.length - 1]?.toFixed(0)} Hz`
      };
    } else if (significantReflections.length > 0) {
      combFilteringLevel = 'moderate';
    } else if (enhancedReflections.length > 0) {
      combFilteringLevel = 'low';
    } else {
      combFilteringLevel = 'minimal';
    }
    
    // Primary issues
    const primaryIssues: string[] = [];
    if (itdGap.assessment === 'poor' || itdGap.assessment === 'short') {
      primaryIssues.push(`Short ITD gap (${itdGap.itd_ms.toFixed(1)} ms)`);
    }
    if (severeReflections.length > 0) {
      primaryIssues.push(`${severeReflections.length} severe early reflection(s)`);
    }
    if (significantReflections.length > 2) {
      primaryIssues.push(`Multiple significant reflections (${significantReflections.length})`);
    }
    if (clarityMetrics.status === 'measured' && clarityMetrics.c50_db < 0) {
      primaryIssues.push('Low clarity (C50 < 0 dB)');
    }
    
    if (primaryIssues.length === 0) {
      primaryIssues.push('No significant reflection issues detected');
    }
    
    // Overall quality
    let reflectionQuality: 'excellent' | 'good' | 'acceptable' | 'needs_improvement' | 'poor';
    if (significantReflections.length === 0 && itdGap.assessment === 'excellent') {
      reflectionQuality = 'excellent';
    } else if (severeReflections.length === 0 && itdGap.assessment !== 'poor') {
      reflectionQuality = 'good';
    } else if (severeReflections.length <= 1) {
      reflectionQuality = 'acceptable';
    } else if (severeReflections.length <= 2) {
      reflectionQuality = 'needs_improvement';
    } else {
      reflectionQuality = 'poor';
    }
    
    // Recommendations
    const recommendations = significantReflections
      .slice(0, 3)
      .map((r, i) => ({
        priority: i + 1,
        issue: `Early reflection at ${r.delay_ms.toFixed(1)} ms (${r.level_relative_db.toFixed(1)} dB)`,
        action: r.suggested_treatment?.action ?? 'Add acoustic treatment',
        impact: `Reduce comb filtering and improve clarity`
      }));
    
    const result: ImpulseResult = {
      measurement_id: validated.measurement_id,
      analysis_type: 'impulse_response_analysis',
      analysis_confidence: measurement.data_quality.confidence,
      direct_sound: { ...directSound, arrival_time: ARRIVAL_NOT_MEASURABLE },
      early_reflections: enhancedReflections,
      ...(placement.status === 'used' && { room_positions_used: placement.positions_used }),
      reflection_search: searchNote ? { ...search, note: searchNote } : search,
      initial_time_delay_gap: {
        itd_ms: itdMsSerializable,
        assessment: itdGap.assessment,
        note: itdNote,
        ideal_minimum_ms: 20,
        impact: itdGap.assessment === 'poor' || itdGap.assessment === 'short'
          ? 'May cause imaging issues and coloration'
          : 'Good clarity and imaging'
      },
      reflection_pattern_analysis: {
        total_early_reflections: enhancedReflections.length,
        significant_reflections: significantReflections.length,
        average_level_db: avgLevel,
        reflection_density: density
      },
      comb_filtering_risk: {
        level: combFilteringLevel,
        primary_concern: primaryConcern,
        expected_audible_effect: combFilteringLevel === 'severe'
          ? 'Significant coloration and spectral notches'
          : combFilteringLevel === 'moderate'
            ? 'Mild coloration possible'
            : 'Minimal audible effect'
      },
      clarity_metrics: clarityMetrics,
      summary: {
        primary_issues: primaryIssues,
        reflection_quality: reflectionQuality,
        recommended_priority: recommendations
      },
      // No single-position limitation: reflections belong to the position measured, which is what the advice is about
      ...guardrailFields({
        impulseResponses: [measurement],
        roomPositions: positionsEvidence(placement),
        scannedSurfaces: scannedM !== undefined,
        gaps: impulseGaps(searchNote, enhancedReflections.length, placement, clarityMetrics)
      })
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
