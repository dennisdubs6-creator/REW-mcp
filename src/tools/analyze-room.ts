/**
 * Tool: rew_analyze_room
 *
 * Unified room analysis combining all interpretation modules with prioritized recommendations.
 */

import { z } from 'zod';
import { measurementStore } from '../store/measurement.js';
import type { ToolResponse } from '../types/index.js';
import { tuiEventBus } from '../events/index.js';
import type { IssueInput, PrioritizedIssue, Recommendation } from '../interpretation/types.js';
import { prioritizeIssues } from '../interpretation/prioritization.js';
import {
  interpretPeaksNulls,
  type PeaksNullsData
} from '../interpretation/peaks-nulls-interpret.js';
import {
  interpretRoomModes,
  type RoomModesData
} from '../interpretation/room-modes-interpret.js';
import {
  interpretSubIntegration,
  type SubIntegrationData
} from '../interpretation/sub-integration-interpret.js';
import {
  interpretLRSymmetry,
  type LRSymmetryData
} from '../interpretation/lr-symmetry.js';
import {
  compareGLMCalibration,
  analyzePostOnly,
  generateGLMSummary,
  type GLMComparisonResult
} from '../interpretation/glm-comparison.js';
import { detectIssues } from '../analysis/peaks-nulls.js';
import { signalToNoiseOf } from '../analysis/signal-to-noise.js';
import type { SignalToNoise } from '../types/signal-to-noise.js';
import type { CauseAssessment } from '../types/causes.js';
import { causePlacement } from '../analysis/causes.js';
import type { DetectedIssue } from '../types/issues.js';
import { worstSeverity } from '../analysis/rules.js';
import { analyzeSubIntegration } from '../analysis/sub-integration.js';
import type { Severity, StoredMeasurement } from '../types/index.js';
import type { IssueList } from '../types/issues.js';
import { RoomDimensionsInputSchema, positionsEvidence, resolvePlacement, roomDimensionsInMetres } from './room-dimensions.js';
import type { RoomPositionsUsed } from './room-dimensions.js';
import { sbirSummary } from '../analysis/causes.js';
import type { CannotAssess } from '../types/availability.js';
import type { ConfidenceLimitation, GuardrailFields } from '../types/guardrails.js';
import {
  guardrailFields,
  glmEffectivenessLimitations,
  glmPostOnlyLimitation,
  limitation,
  lrNotAnalysedLimitation,
  subNotAnalysedLimitation
} from '../interpretation/guardrails.js';
import type { SubIntegrationAnalysis } from '../analysis/sub-integration.js';
import { CHART_INPUT_DESCRIPTION, featureMarker, measurementCurve, measurementLabel, publishChart } from '../charts/measurement-chart.js';
import type { ChartReference } from '../charts/chart-store.js';

// Input schema
export const AnalyzeRoomInputSchema = z.object({
  measurement_id: z.string().describe('Primary measurement for analysis (the post-GLM one when GLM is in use)'),
  glm_in_use: z.boolean().optional().describe('True when the system is calibrated with Genelec GLM. GLM interpretation runs only when this is true or pre_measurement_id is given; without a pre-GLM measurement it uses post-only heuristics'),
  pre_measurement_id: z.string().optional().describe('Pre-GLM measurement: runs the GLM pre/post calibration comparison (implies GLM is in use)'),
  left_measurement_id: z.string().optional().describe('Left channel measurement for L/R symmetry'),
  right_measurement_id: z.string().optional().describe('Right channel measurement for L/R symmetry'),
  sub_measurement_id: z.string().optional().describe('Subwoofer measurement for integration analysis'),
  room_dimensions: RoomDimensionsInputSchema.optional(),
  chart: z.boolean().optional().describe(`${CHART_INPUT_DESCRIPTION} Draws the measured response with each detected peak and null marked.`)
}).strict();

export type AnalyzeRoomInput = z.infer<typeof AnalyzeRoomInputSchema>;

export interface AnalyzeRoomResult extends GuardrailFields {
  overall_summary: string;
  overall_severity: 'significant' | 'moderate' | 'minor' | 'negligible';
  /** The shared issue list (same as every other analysis tool reports). */
  detected_issues: IssueList;
  /** The primary measurement's per-band signal-to-noise; null depths are checked against it. */
  signal_to_noise: SignalToNoise;
  /** The speaker and listener positions the causes were graded with, as given. */
  room_positions_used?: RoomPositionsUsed;
  /** With `chart: true`: the SVG chart of the measured response, read with resources/read. */
  chart?: ChartReference;
  top_recommendations: Array<{
    priority: number;
    /** What was found ("Null at 84 Hz (14.4 dB, Q 8.0)"). */
    finding: string;
    /** What to do about it. */
    action: string;
    /** The originating analysis's own expected impact (a category template only when it gave none). */
    expected_impact: string;
    /** The finding's own severity, not its section's. */
    severity: Severity;
    fixability: 'placement' | 'settings' | 'treatment' | 'unfixable';
    category: string;
    priority_score: number;
    /** The detected peak or null this recommendation is about, when it is a single one. */
    feature?: DetectedIssue;
    /** Its candidate causes, each graded from the evidence given; no cause is asserted. */
    causes?: CauseAssessment;
  }>;
  analysis_sections: {
    peaks_nulls?: {
      summary: string;
      data: PeaksNullsData;
      severity: string;
      confidence: string;
    };
    room_modes?: {
      summary: string;
      data: RoomModesData;
      severity: string;
      confidence: string;
    };
    sub_integration?: {
      summary: string;
      data: SubIntegrationData;
      severity: string;
      confidence: string;
    };
    lr_symmetry?: {
      summary: string;
      data: LRSymmetryData | CannotAssess;
      severity: string;
      confidence: string;
    };
    glm_comparison?: {
      summary: string;
      data: GLMComparisonResult;
      confidence: 'high' | 'medium' | 'low';
    };
  };
}

/**
 * Execute unified room analysis tool
 */
export async function executeAnalyzeRoom(input: AnalyzeRoomInput): Promise<ToolResponse<AnalyzeRoomResult>> {
  try {
    const validated = AnalyzeRoomInputSchema.parse(input);

    // Get primary measurement
    const primaryMeasurement = measurementStore.get(validated.measurement_id);
    if (!primaryMeasurement) {
      return {
        status: 'error',
        error_type: 'measurement_not_found',
        message: `Primary measurement '${validated.measurement_id}' not found`
      };
    }

    const analysisSections: AnalyzeRoomResult['analysis_sections'] = {};
    const allIssues: IssueInput[] = [];
    // Inputs and results the confidence limitations are derived from
    const analysedMeasurements: StoredMeasurement[] = [primaryMeasurement];
    const gaps: ConfidenceLimitation[] = [];
    let subAnalysisForLimits: SubIntegrationAnalysis | undefined;

    // 1. Peaks and Nulls Analysis (always run on primary measurement)
    const signalToNoise = signalToNoiseOf(primaryMeasurement);
    const detected = detectIssues(primaryMeasurement.frequency_response, undefined, undefined, signalToNoise);
    const { peaks, nulls } = detected;
    // Converted to metres once, here; every analysis below takes metres
    const dimensionsM = roomDimensionsInMetres(validated.room_dimensions);
    const placement = resolvePlacement(validated.room_dimensions, primaryMeasurement.metadata.speaker_id);
    if (placement.status === 'not_used') gaps.push(placement.limitation);
    // With the measurement's impulse response, the surfaces it shows reflections from
    const placed = causePlacement(
      placement.status === 'used' ? placement.placement : undefined,
      dimensionsM,
      primaryMeasurement.impulse_response
    );
    // The GLM section grades remaining deep nulls with the same room evidence
    const glmRoom = { dimensionsM, placement: placed };
    const peaksNullsInterpretation = interpretPeaksNulls(peaks, nulls, {
      dimensionsM,
      placement: placed,
      glmInUse: validated.glm_in_use === true || validated.pre_measurement_id !== undefined
    });

    analysisSections.peaks_nulls = {
      summary: peaksNullsInterpretation.summary,
      data: peaksNullsInterpretation.data,
      severity: peaksNullsInterpretation.severity,
      confidence: peaksNullsInterpretation.confidence
    };

    // Collect issues from peaks/nulls recommendations
    allIssues.push(...peaksNullsInterpretation.recommendations.map(fromInterpretation));

    // 2. Room Modes Analysis (if dimensions provided)
    if (dimensionsM) {
      const roomModesInterpretation = interpretRoomModes(peaks, dimensionsM, undefined, placed);

      analysisSections.room_modes = {
        summary: roomModesInterpretation.summary,
        data: roomModesInterpretation.data,
        severity: roomModesInterpretation.severity,
        confidence: roomModesInterpretation.confidence
      };

      // Collect issues from room modes recommendations
      allIssues.push(...roomModesInterpretation.recommendations.map(fromInterpretation));
    }

    // 3. Sub Integration Analysis (if sub measurement provided)
    if (validated.sub_measurement_id) {
      const subMeasurement = measurementStore.get(validated.sub_measurement_id);
      if (!subMeasurement) {
        return {
          status: 'error',
          error_type: 'measurement_not_found',
          message: `Sub measurement '${validated.sub_measurement_id}' not found`
        };
      }

      // Analyze sub integration
      const subAnalysis = analyzeSubIntegration(
        primaryMeasurement.frequency_response,
        subMeasurement.frequency_response
      );

      analysedMeasurements.push(subMeasurement);
      subAnalysisForLimits = subAnalysis;
      const subIntegrationInterpretation = interpretSubIntegration(subAnalysis);

      analysisSections.sub_integration = {
        summary: subIntegrationInterpretation.summary,
        data: subIntegrationInterpretation.data,
        severity: subIntegrationInterpretation.severity,
        confidence: subIntegrationInterpretation.confidence
      };

      // Collect issues from sub integration recommendations (none when phase cannot be assessed)
      allIssues.push(...subIntegrationInterpretation.recommendations.map(fromInterpretation));
    } else {
      gaps.push(subNotAnalysedLimitation());
    }

    // 4. L/R Symmetry Analysis (if both L and R measurements provided)
    if (validated.left_measurement_id && validated.right_measurement_id) {
      const leftMeasurement = measurementStore.get(validated.left_measurement_id);
      const rightMeasurement = measurementStore.get(validated.right_measurement_id);

      if (!leftMeasurement) {
        return {
          status: 'error',
          error_type: 'measurement_not_found',
          message: `Left measurement '${validated.left_measurement_id}' not found`
        };
      }

      if (!rightMeasurement) {
        return {
          status: 'error',
          error_type: 'measurement_not_found',
          message: `Right measurement '${validated.right_measurement_id}' not found`
        };
      }

      analysedMeasurements.push(leftMeasurement, rightMeasurement);
      const lrSymmetryInterpretation = interpretLRSymmetry(
        leftMeasurement.frequency_response,
        rightMeasurement.frequency_response
      );

      analysisSections.lr_symmetry = {
        summary: lrSymmetryInterpretation.summary,
        data: lrSymmetryInterpretation.data,
        severity: lrSymmetryInterpretation.severity,
        confidence: lrSymmetryInterpretation.confidence
      };

      if (lrSymmetryInterpretation.not_compared) {
        gaps.push(limitation('not_analysed', `Left against right: ${lrSymmetryInterpretation.not_compared}`));
      }

      // Collect issues from L/R symmetry recommendations
      allIssues.push(...lrSymmetryInterpretation.recommendations.map(fromInterpretation));
    } else {
      gaps.push(lrNotAnalysedLimitation(validated.left_measurement_id, validated.right_measurement_id));
    }

    // 5. GLM Comparison Analysis - only for a GLM user: full comparison given a
    //    pre-GLM measurement, post-only heuristics when GLM is declared in use
    if (validated.pre_measurement_id) {
      // Full comparison mode
      const preMeasurement = measurementStore.get(validated.pre_measurement_id);
      if (!preMeasurement) {
        return {
          status: 'error',
          error_type: 'measurement_not_found',
          message: `Pre-GLM measurement '${validated.pre_measurement_id}' not found`
        };
      }

      analysedMeasurements.push(preMeasurement);
      const glmComparison = compareGLMCalibration(preMeasurement, primaryMeasurement, glmRoom);
      gaps.push(...glmEffectivenessLimitations(glmComparison.effectiveness));

      analysisSections.glm_comparison = {
        summary: generateGLMSummary(glmComparison),
        data: glmComparison,
        confidence: 'high'
      };

      // Collect issues from GLM persistent problems for prioritization
      glmComparison.glm_persistent.forEach(persistent => {
        allIssues.push({
          issue: persistent.issue,
          severity: persistent.severity as Severity,
          fixability: 'placement', // Most GLM-unfixable issues benefit from placement
          category: 'glm_beyond_scope'
        });
      });

    } else if (validated.glm_in_use === true) {
      // Post-only heuristic mode
      const glmHeuristic = analyzePostOnly(primaryMeasurement, glmRoom);
      gaps.push(glmPostOnlyLimitation());

      analysisSections.glm_comparison = {
        summary: generateGLMSummary(glmHeuristic),
        data: glmHeuristic,
        confidence: 'medium'
      };

      // Collect issues from heuristic persistent problems
      glmHeuristic.glm_persistent.forEach(persistent => {
        allIssues.push({
          issue: persistent.issue,
          severity: persistent.severity as Severity,
          fixability: 'placement',
          category: 'glm_beyond_scope'
        });
      });
    }

    // Prioritize all collected issues
    const prioritized: PrioritizedIssue[] = prioritizeIssues(allIssues);

    // Take top 5 recommendations
    const topRecommendations = prioritized.slice(0, 5).map((issue, idx) => ({
      priority: idx + 1,
      finding: issue.recommendation.finding,
      action: issue.recommendation.action,
      expected_impact: issue.recommendation.expected_impact,
      severity: issue.recommendation.severity,
      fixability: issue.fixability,
      category: issue.category,
      priority_score: issue.priority_score,
      ...(issue.feature && { feature: issue.feature }),
      ...(issue.causes && { causes: issue.causes })
    }));

    // Generate overall summary
    const overallSummary = generateOverallSummary(analysisSections, topRecommendations.length, detected.list);

    // Determine overall severity (worst of all sections)
    const overallSeverity = determineOverallSeverity(analysisSections);

    const result: AnalyzeRoomResult = {
      overall_summary: overallSummary,
      overall_severity: overallSeverity,
      detected_issues: detected.list,
      signal_to_noise: signalToNoise,
      top_recommendations: topRecommendations,
      analysis_sections: analysisSections,
      ...(placement.status === 'used' && { room_positions_used: placement.positions_used }),
      ...(validated.chart === true && { chart: analyzeRoomChart(primaryMeasurement, detected.list) }),
      ...guardrailFields({
        frequencyResponses: analysedMeasurements,
        listeningPosition: primaryMeasurement,
        roomDimensionsGiven: dimensionsM !== undefined,
        roomPositions: positionsEvidence(placement),
        causes: [...peaksNullsInterpretation.data.peaks, ...peaksNullsInterpretation.data.nulls].map(f => f.causes),
        features: detected.list.issues,
        subIntegration: subAnalysisForLimits,
        nullNoise: { measurementId: primaryMeasurement.id, signalToNoise, nulls },
        gaps
      })
    };

    tuiEventBus.emit('analysis:room_complete', {
      overall_summary: result.overall_summary,
      overall_severity: result.overall_severity,
      top_recommendations: result.top_recommendations,
      analysis_sections: result.analysis_sections,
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

/** The measured response with each reported peak and null marked at its reported frequency and depth. */
function analyzeRoomChart(measurement: StoredMeasurement, issues: IssueList): ChartReference {
  const curve = measurementCurve(measurement, 'primary');
  return publishChart({
    title: `Frequency response: ${measurementLabel(measurement)}`,
    subtitle: `${issues.issues.length} peak/null(s) detected, ${issues.frequency_range_hz[0]}-${issues.frequency_range_hz[1]} Hz; stems run to each feature's baseline`,
    curves: [curve],
    markers: issues.issues.map(f => featureMarker(0, curve, f))
  });
}

/**
 * An interpreter's recommendation as a finding to prioritize, keeping its own
 * severity, action and expected impact.
 */
function fromInterpretation(rec: Recommendation): IssueInput {
  return {
    issue: rec.finding,
    severity: rec.severity,
    fixability: rec.fixability,
    category: rec.category,
    recommendation: { action: rec.action, expected_impact: rec.expected_impact },
    ...(rec.feature && { feature: rec.feature, frequency_hz: rec.feature.frequency_hz }),
    ...(rec.causes && { causes: rec.causes }),
    ...(rec.lr_level_offset && { lr_level_offset: rec.lr_level_offset })
  };
}

/**
 * Generate overall summary from all analysis sections
 */
function generateOverallSummary(
  sections: AnalyzeRoomResult['analysis_sections'],
  recommendationCount: number,
  issueList: IssueList
): string {
  const sectionNames: string[] = [];

  if (sections.peaks_nulls) sectionNames.push('peaks/nulls');
  if (sections.room_modes) sectionNames.push('room modes');
  if (sections.sub_integration) sectionNames.push('sub integration');
  if (sections.lr_symmetry) sectionNames.push('L/R symmetry');
  if (sections.glm_comparison) sectionNames.push('GLM calibration transparency');

  let summary = `Comprehensive room analysis completed covering: ${sectionNames.join(', ')}. `;

  const issues = issueList.issues;
  if (issues.length > 0) {
    const worst = issues.reduce((a, b) => (b.magnitude_db > a.magnitude_db ? b : a));
    summary += `${issues.length} peak/null issue(s) detected between ${issueList.frequency_range_hz[0]} Hz and ${issueList.frequency_range_hz[1]} Hz; largest: ${worst.severity} ${worst.kind} at ${worst.frequency_hz.toFixed(0)} Hz (${worst.magnitude_db.toFixed(1)} dB). `;
  }

  if (recommendationCount > 0) {
    summary += `Top ${recommendationCount} prioritized recommendations provided based on fixability-first scoring (60% fixability + 40% severity). `;
  } else if (issues.length === 0) {
    summary += `No peaks or nulls detected at the shared detection thresholds. `;
  } else {
    summary += `No prioritized recommendations generated for these issues. `;
  }

  // Add key insights from each section
  if (sections.peaks_nulls) {
    const { peaks, nulls } = sections.peaks_nulls.data;
    const onModes = [...peaks, ...nulls].filter(f => f.causes?.speaker_move_may_not_move_it).length;
    if (onModes > 0) {
      summary += `${onModes} peak/null(s) fall on a computed room mode - repositioning the speaker may not move them. `;
    }
    const sbir = sbirSummary(nulls.map(n => n.causes));
    if (sbir) summary += `${sbir} `;
  }

  if (sections.room_modes && sections.room_modes.data.dimensions_provided) {
    const correlatedCount = sections.room_modes.data.correlated_peaks?.filter(
      p => p.mode_correlation
    ).length ?? 0;
    if (correlatedCount > 0) {
      summary += `${correlatedCount} detected peaks correlate with theoretical room modes. `;
    }
  }

  if (sections.sub_integration) {
    const phaseInversion = sections.sub_integration.data.phase_inversion;
    if (sections.sub_integration.data.analysis.timing_recommendations.status === 'ambiguous') {
      summary += `Sub integration: delay is ambiguous by whole cycles at the crossover - verify the alternatives with a combined measurement. `;
    } else if (phaseInversion.status === 'cannot_assess') {
      summary += `Sub integration: cannot assess phase, polarity or delay. ${phaseInversion.reason} `;
    } else if (phaseInversion.is_inverted) {
      summary += `Phase inversion detected at subwoofer crossover - polarity flip recommended. `;
    }
  }

  const lr = sections.lr_symmetry?.data;
  if (lr && 'status' in lr) {
    summary += `L/R symmetry: cannot assess. ${lr.reason} `;
  } else if (lr) {
    const { level_offset: offset, frequency_dependent: fd } = lr;
    if (offset.trim_recommended && offset.louder !== 'neither') {
      summary += `Left/right level offset: ${offset.louder} is ${Math.abs(offset.offset_db).toFixed(1)} dB louder ${lr.bands_not_compared.length === 0 ? 'across the range' : 'in the bands compared'} - a level trim is recommended. `;
    }
    if (fd.rating === 'poor' || fd.rating === 'fair') {
      summary += `Frequency-dependent L/R asymmetry is ${fd.rating} - compare the speakers' placement. `;
    }
  }

  if (sections.glm_comparison) {
    const glmData = sections.glm_comparison.data;
    if (glmData.mode === 'full_comparison' && glmData.glm_successes.length > 0) {
      summary += `${glmData.glm_successes.length} peak(s) reduced by at least half after GLM. `;
    }
    if (glmData.glm_persistent.length > 0) {
      summary += `${glmData.glm_persistent.length} issue(s) remain beyond GLM scope - positioning recommended. `;
    }
    if (glmData.overcorrection_indicators.bass_flatness.detected) {
      summary += `Note: Very flat sub-bass detected - some prefer slight natural variation. `;
    }
  }

  return summary;
}

/**
 * Determine overall severity from all sections
 */
function determineOverallSeverity(
  sections: AnalyzeRoomResult['analysis_sections']
): Severity {
  const severities: Severity[] = [];

  if (sections.peaks_nulls) severities.push(sections.peaks_nulls.severity as Severity);
  if (sections.room_modes) severities.push(sections.room_modes.severity as Severity);
  // A sub or L/R section that could not be assessed contributes no severity
  if (sections.sub_integration && sections.sub_integration.severity !== 'cannot_assess') {
    severities.push(sections.sub_integration.severity as Severity);
  }
  if (sections.lr_symmetry && sections.lr_symmetry.severity !== 'cannot_assess') severities.push(sections.lr_symmetry.severity as Severity);

  // Issues beyond GLM scope keep their own severity (from the shared bands)
  if (sections.glm_comparison) {
    for (const persistent of sections.glm_comparison.data.glm_persistent) {
      severities.push(persistent.severity as Severity);
    }
  }

  // Worst severity drives overall
  return worstSeverity(severities);
}
