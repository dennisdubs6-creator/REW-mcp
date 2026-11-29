/**
 * Tool: rew_interpret_with_glm_context
 * 
 * Interprets analysis results with Genelec GLM context.
 */

import { z } from 'zod';
import { measurementStore } from '../store/measurement.js';
import { getStoredComparison } from './compare.js';
import { detectIssues } from '../analysis/peaks-nulls.js';
import {
  DETECTION_THRESHOLDS,
  FREQUENCY_RANGES,
  TARGET_TOLERANCE_DB,
  classifySeverity
} from '../analysis/rules.js';
import {
  compareGLMCalibration,
  analyzePostOnly,
  type GLMComparisonResult
} from '../interpretation/glm-comparison.js';
import type {
  ToolResponse,
  GLMCorrection,
  GLMBeyondScope,
  ConfidenceLevel,
  StoredMeasurement
} from '../types/index.js';
import type { IssueList } from '../types/issues.js';

// Input schema
export const GLMInterpretInputSchema = z.object({
  comparison_id: z.string().optional(),
  measurement_id: z.string().optional(),
  pre_measurement_id: z.string().optional(),
  analysis_results: z.any().optional(),
  glm_version: z.enum(['glm3', 'glm4', 'unknown']).default('unknown')
}).refine(
  data => data.comparison_id || data.measurement_id || data.analysis_results,
  { message: 'Must provide comparison_id, measurement_id, or analysis_results' }
);

export type GLMInterpretInput = z.infer<typeof GLMInterpretInputSchema>;

export interface GLMInterpretResult {
  interpretation_type: 'pre_post_glm_comparison' | 'single_measurement' | 'analysis_interpretation';
  glm_version: 'glm3' | 'glm4' | 'unknown';
  analysis_confidence: ConfidenceLevel;
  glm_effectiveness_assessment?: {
    overall: 'excellent' | 'good' | 'adequate' | 'limited' | 'poor';
    score: number;
    confidence: ConfidenceLevel;
  };
  corrections_successfully_applied: GLMCorrection[];
  issues_beyond_glm_scope: GLMBeyondScope[];
  residual_issues_assessment: Array<{
    issue: string;
    residual_deviation_db: number;
    assessment: 'acceptable' | 'borderline' | 'concerning';
    within_target: boolean;
    explanation: string;
  }>;
  glm_behavior_notes: Array<{
    observation: string;
    explanation: string;
    is_expected: boolean;
  }>;
  /** The shared issue list of the post-GLM measurement in the GLM range (with its resolution warning). */
  detected_issues?: IssueList;
  overall_verdict: {
    glm_calibration_quality: 'excellent' | 'good' | 'adequate' | 'limited' | 'poor';
    remaining_issues_summary: string[];
    system_readiness: 'ready' | 'ready_with_caveats' | 'needs_attention' | 'not_ready';
    primary_recommendation: string;
    acceptance_note: string;
  };
}

/**
 * Execute GLM interpretation tool
 */
export async function executeGLMInterpret(input: GLMInterpretInput): Promise<ToolResponse<GLMInterpretResult>> {
  try {
    const validated = GLMInterpretInputSchema.parse(input);

    // 1. Pre/post GLM comparison via comparison_id
    if (validated.comparison_id) {
      const comparison = getStoredComparison(validated.comparison_id);
      if (!comparison) {
        return {
          status: 'error',
          error_type: 'comparison_not_found',
          message: `Comparison with ID '${validated.comparison_id}' not found`,
          suggestion: 'Run rew_compare_measurements first, or pass measurement_id and optional pre_measurement_id directly'
        };
      }

      const preMeasurement = measurementStore.get(comparison.reference_measurement_id);
      const postMeasurement = measurementStore.get(comparison.comparison_measurement_id);
      if (!preMeasurement || !postMeasurement) {
        return {
          status: 'error',
          error_type: 'measurement_not_found',
          message: 'One or both measurements referenced by comparison_id are no longer in the store'
        };
      }

      const glmComparison = compareGLMCalibration(preMeasurement, postMeasurement);
      return {
        status: 'success',
        data: buildGLMInterpretResult(glmComparison, postMeasurement, validated.glm_version, 'pre_post_glm_comparison')
      };
    }

    // 2. Measurement-based interpretation (with optional pre_measurement_id for full comparison)
    if (validated.measurement_id) {
      const measurement = measurementStore.get(validated.measurement_id);
      if (!measurement) {
        return {
          status: 'error',
          error_type: 'measurement_not_found',
          message: `Measurement with ID '${validated.measurement_id}' not found`
        };
      }

      if (validated.pre_measurement_id) {
        const preMeasurement = measurementStore.get(validated.pre_measurement_id);
        if (!preMeasurement) {
          return {
            status: 'error',
            error_type: 'measurement_not_found',
            message: `Pre-GLM measurement with ID '${validated.pre_measurement_id}' not found`
          };
        }

        const glmComparison = compareGLMCalibration(preMeasurement, measurement);
        return {
          status: 'success',
          data: buildGLMInterpretResult(glmComparison, measurement, validated.glm_version, 'pre_post_glm_comparison')
        };
      }

      const postOnly = analyzePostOnly(measurement);
      return {
        status: 'success',
        data: buildGLMInterpretResult(postOnly, measurement, validated.glm_version, 'single_measurement')
      };
    }

    // 3. Direct analysis_results interpretation
    if (validated.analysis_results) {
      const result = interpretAnalysisResults(validated.analysis_results, validated.glm_version);
      return {
        status: 'success',
        data: result
      };
    }

    return {
      status: 'error',
      error_type: 'validation_error',
      message: 'Must provide comparison_id, measurement_id, or analysis_results'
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

type ResidualAssessment = 'acceptable' | 'borderline' | 'concerning';

/**
 * Residual assessment from the shared severity bands: minor or less is
 * acceptable, moderate borderline, significant concerning.
 */
function assessResidual(deviationDb: number): ResidualAssessment {
  const severity = classifySeverity(deviationDb);
  if (severity === 'significant') return 'concerning';
  if (severity === 'moderate') return 'borderline';
  return 'acceptable';
}

/**
 * Convert GLMComparisonResult (full or post-only) into structured GLMInterpretResult
 */
function buildGLMInterpretResult(
  glmData: GLMComparisonResult,
  postMeasurement: StoredMeasurement,
  glmVersion: 'glm3' | 'glm4' | 'unknown',
  interpretationType: 'pre_post_glm_comparison' | 'single_measurement'
): GLMInterpretResult {
  // quick_stats.variance_20_200hz_db holds the 20-200 Hz band range (computed at ingest)
  const bassRange = postMeasurement.quick_stats.variance_20_200hz_db;
  const detected = detectIssues(postMeasurement.frequency_response, FREQUENCY_RANGES.glm);
  const remainingPeaks = detected.peaks;

  const residualIssues = remainingPeaks.map(peak => ({
    issue: `Residual peak at ${peak.frequency_hz.toFixed(0)} Hz`,
    residual_deviation_db: Math.round(peak.deviation_db * 10) / 10,
    assessment: assessResidual(peak.deviation_db),
    within_target: peak.deviation_db <= TARGET_TOLERANCE_DB,
    explanation: peak.glm_addressable
      ? 'Remaining peak below 500 Hz - GLM cut filter could reduce further or speaker placement may help'
      : 'Residual peak outside typical GLM correction scope'
  }));

  const behaviorNotes = [
    ...glmData.glm_observations,
    {
      observation: 'GLM uses cut-only correction',
      explanation: 'GLM can reduce peaks below ~500 Hz but cannot fill nulls - deep nulls require placement or treatment',
      is_expected: true
    }
  ];

  // Compute effectiveness assessment for pre/post comparison
  let effectivenessAssessment: GLMInterpretResult['glm_effectiveness_assessment'];
  if (interpretationType === 'pre_post_glm_comparison') {
    const successes = glmData.glm_successes;
    const avgPct = successes.length > 0
      ? successes.reduce((sum, s) => {
          const pre = s.pre_deviation_db ?? 0;
          const post = s.post_deviation_db ?? 0;
          return sum + (pre > 0 ? ((pre - post) / pre) * 100 : 0);
        }, 0) / successes.length
      : (bassRange < 6 ? 80 : bassRange < 10 ? 60 : 30);

    const score = Math.max(0, Math.min(100, Math.round(avgPct)));
    const overall: 'excellent' | 'good' | 'adequate' | 'limited' | 'poor' =
      score >= 80 ? 'excellent'
        : score >= 65 ? 'good'
          : score >= 45 ? 'adequate'
            : score >= 25 ? 'limited'
              : 'poor';

    effectivenessAssessment = {
      overall,
      score,
      confidence: glmData.confidence
    };
  }

  const remainingIssuesSummary: string[] = [];
  if (glmData.glm_persistent.length > 0) {
    remainingIssuesSummary.push(
      `${glmData.glm_persistent.length} deep null(s) beyond GLM cut-only scope`
    );
  }
  const concerningPeaks = residualIssues.filter(r => r.assessment === 'concerning');
  if (concerningPeaks.length > 0) {
    remainingIssuesSummary.push(`${concerningPeaks.length} significant residual bass peak(s) remain`);
  }
  if (bassRange > 8) {
    remainingIssuesSummary.push(`Elevated bass range (${bassRange.toFixed(1)} dB in 20-200 Hz)`);
  }

  let systemReadiness: 'ready' | 'ready_with_caveats' | 'needs_attention' | 'not_ready';
  let calibrationQuality: 'excellent' | 'good' | 'adequate' | 'limited' | 'poor';

  if (bassRange < 6 && glmData.glm_persistent.length === 0 && concerningPeaks.length === 0) {
    systemReadiness = 'ready';
    calibrationQuality = 'excellent';
  } else if (bassRange < 10 && concerningPeaks.length === 0) {
    systemReadiness = 'ready_with_caveats';
    calibrationQuality = glmData.glm_persistent.length > 0 ? 'good' : 'good';
  } else if (bassRange < 15) {
    systemReadiness = 'needs_attention';
    calibrationQuality = 'adequate';
  } else {
    systemReadiness = 'not_ready';
    calibrationQuality = glmData.glm_successes.length > 0 ? 'limited' : 'poor';
  }

  return {
    interpretation_type: interpretationType,
    glm_version: glmVersion,
    analysis_confidence: glmData.confidence === 'high' ? postMeasurement.data_quality.confidence : glmData.confidence,
    glm_effectiveness_assessment: effectivenessAssessment,
    corrections_successfully_applied: glmData.glm_successes,
    issues_beyond_glm_scope: glmData.glm_persistent,
    residual_issues_assessment: residualIssues,
    glm_behavior_notes: behaviorNotes,
    detected_issues: detected.list,
    overall_verdict: {
      glm_calibration_quality: calibrationQuality,
      remaining_issues_summary: remainingIssuesSummary,
      system_readiness: systemReadiness,
      primary_recommendation: systemReadiness === 'ready'
        ? 'System is well calibrated'
        : glmData.glm_persistent.length > 0
          ? 'Reposition speakers or listening position to reduce deep nulls that GLM cannot boost'
          : 'Consider speaker repositioning or acoustic treatment for the remaining bass range',
      acceptance_note: 'GLM performs minimum-phase cut-only correction within its capabilities; nulls require physical changes'
    }
  };
}

/**
 * Interpret arbitrary pre-computed analysis_results (e.g. from rew_analyze_room_modes)
 */
function interpretAnalysisResults(
  analysisResults: Record<string, unknown>,
  glmVersion: 'glm3' | 'glm4' | 'unknown'
): GLMInterpretResult {
  const detectedPeaks = Array.isArray(analysisResults?.detected_peaks)
    ? (analysisResults.detected_peaks as Array<{ frequency_hz: number; deviation_db: number; severity?: string; glm_addressable?: boolean }>)
    : [];
  const detectedNulls = Array.isArray(analysisResults?.detected_nulls)
    ? (analysisResults.detected_nulls as Array<{ frequency_hz: number; depth_db: number; severity?: string }>)
    : [];

  const beyondScope: GLMBeyondScope[] = detectedNulls
    .filter(n => Math.abs(n.depth_db) >= Math.abs(DETECTION_THRESHOLDS.null_db))
    .map(n => ({
      issue: `Null at ${n.frequency_hz.toFixed(0)} Hz`,
      severity: n.severity ?? classifySeverity(n.depth_db),
      measured_depth_db: n.depth_db,
      why_glm_cannot_fix: {
        reason: 'cut_only_correction',
        explanation: 'GLM applies cuts only and cannot boost acoustic cancellation nulls.'
      },
      recommended_solutions: [{
        type: 'placement',
        action: 'Reposition speakers or listening position to shift modal/SBIR null',
        confidence: 'medium'
      }]
    }));

  const residualIssues = detectedPeaks.map(p => ({
    issue: `Peak at ${p.frequency_hz.toFixed(0)} Hz`,
    residual_deviation_db: Math.round(p.deviation_db * 10) / 10,
    assessment: assessResidual(p.deviation_db),
    within_target: p.deviation_db <= TARGET_TOLERANCE_DB,
    explanation: p.glm_addressable || p.frequency_hz <= FREQUENCY_RANGES.glm[1]
      ? 'Addressable with GLM parametric cut filter'
      : 'Above typical GLM correction range - consider acoustic treatment'
  }));

  const hasSevereNulls = beyondScope.some(b => classifySeverity(b.measured_depth_db ?? 0) === 'significant');
  const hasSeverePeaks = detectedPeaks.some(p => classifySeverity(p.deviation_db) === 'significant');

  const systemReadiness: 'ready' | 'ready_with_caveats' | 'needs_attention' | 'not_ready' =
    hasSevereNulls && hasSeverePeaks ? 'not_ready'
      : hasSevereNulls || hasSeverePeaks ? 'needs_attention'
        : (beyondScope.length > 0 || residualIssues.length > 0) ? 'ready_with_caveats'
          : 'ready';

  const calibrationQuality: 'excellent' | 'good' | 'adequate' | 'limited' | 'poor' =
    systemReadiness === 'ready' ? 'excellent'
      : systemReadiness === 'ready_with_caveats' ? 'good'
        : systemReadiness === 'needs_attention' ? 'adequate'
          : 'poor';

  return {
    interpretation_type: 'analysis_interpretation',
    glm_version: glmVersion,
    analysis_confidence: 'medium',
    corrections_successfully_applied: [],
    issues_beyond_glm_scope: beyondScope,
    residual_issues_assessment: residualIssues,
    glm_behavior_notes: [
      {
        observation: 'Interpreted from pre-computed analysis results',
        explanation: 'GLM can address low-frequency peaks with cut filters; nulls require placement or acoustic treatment',
        is_expected: true
      }
    ],
    overall_verdict: {
      glm_calibration_quality: calibrationQuality,
      remaining_issues_summary: [
        ...(beyondScope.length > 0 ? [`${beyondScope.length} null(s) beyond GLM scope`] : []),
        ...(residualIssues.length > 0 ? [`${residualIssues.length} peak(s) detected`] : [])
      ],
      system_readiness: systemReadiness,
      primary_recommendation: beyondScope.length > 0
        ? 'Address deep nulls via speaker/listener placement before running GLM calibration'
        : residualIssues.length > 0
          ? 'Run GLM calibration to apply cut filters to low-frequency peaks'
          : 'Response looks clean - ready for listening',
      acceptance_note: 'Based on supplied analysis_results; provide pre and post measurements for full calibration verification'
    }
  };
}
