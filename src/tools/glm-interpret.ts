/**
 * Tool: rew_interpret_with_glm_context
 * 
 * Interprets analysis results with Genelec GLM context.
 */

import { z } from 'zod';
import { measurementStore, measurementNotFound } from '../store/measurement.js';
import { getStoredComparison } from './compare.js';
import { detectIssues } from '../analysis/peaks-nulls.js';
import {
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
  GLMEffectiveness,
  ConfidenceLevel,
  StoredMeasurement
} from '../types/index.js';
import type { NotMeasurable } from '../types/availability.js';
import type { IssueList } from '../types/issues.js';
import type { GuardrailFields } from '../types/guardrails.js';
import {
  glmEffectivenessLimitations,
  glmPostOnlyLimitation,
  guardrailFields
} from '../interpretation/guardrails.js';

// Input schema. The tool computes everything from stored measurements, so it
// takes measurement IDs only; unknown keys (such as the removed
// `analysis_results`) are a validation error.
export const GLMInterpretInputSchema = z.object({
  comparison_id: z.string().optional()
    .describe('ID from rew_compare_measurements: its reference is the pre-GLM measurement, its comparison the post-GLM one'),
  measurement_id: z.string().optional()
    .describe('Post-GLM measurement to interpret'),
  pre_measurement_id: z.string().optional()
    .describe('Pre-GLM measurement; with measurement_id, runs the pre/post comparison'),
  glm_version: z.enum(['glm3', 'glm4', 'unknown']).default('unknown')
}).strict().refine(
  data => data.comparison_id || data.measurement_id,
  { message: 'Must provide comparison_id or measurement_id' }
).refine(
  data => !data.pre_measurement_id || data.measurement_id,
  { message: 'pre_measurement_id needs measurement_id (the post-GLM measurement)', path: ['pre_measurement_id'] }
);

export type GLMInterpretInput = z.input<typeof GLMInterpretInputSchema>;

export interface GLMInterpretResult extends GuardrailFields {
  interpretation_type: 'pre_post_glm_comparison' | 'single_measurement';
  glm_version: 'glm3' | 'glm4' | 'unknown';
  analysis_confidence: ConfidenceLevel;
  /** Computed from the matched pre/post peaks; not measurable without a pre-GLM measurement or with nothing to score. */
  glm_effectiveness_assessment: GLMEffectiveness | NotMeasurable;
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
      const unreadable = noFrequencyResponse(preMeasurement, 'Pre-GLM measurement') ?? noFrequencyResponse(postMeasurement);
      if (unreadable) return unreadable;

      const glmComparison = compareGLMCalibration(preMeasurement, postMeasurement);
      return {
        status: 'success',
        data: buildGLMInterpretResult(glmComparison, postMeasurement, validated.glm_version, 'pre_post_glm_comparison', preMeasurement)
      };
    }

    // 2. Measurement-based interpretation (with optional pre_measurement_id for full comparison)
    if (validated.measurement_id) {
      const measurement = measurementStore.get(validated.measurement_id);
      if (!measurement) {
        return measurementNotFound(validated.measurement_id);
      }
      const unreadable = noFrequencyResponse(measurement);
      if (unreadable) return unreadable;

      if (validated.pre_measurement_id) {
        const preMeasurement = measurementStore.get(validated.pre_measurement_id);
        if (!preMeasurement) {
          return measurementNotFound(validated.pre_measurement_id, 'Pre-GLM measurement');
        }
        const preUnreadable = noFrequencyResponse(preMeasurement, 'Pre-GLM measurement');
        if (preUnreadable) return preUnreadable;

        const glmComparison = compareGLMCalibration(preMeasurement, measurement);
        return {
          status: 'success',
          data: buildGLMInterpretResult(glmComparison, measurement, validated.glm_version, 'pre_post_glm_comparison', preMeasurement)
        };
      }

      const postOnly = analyzePostOnly(measurement);
      return {
        status: 'success',
        data: buildGLMInterpretResult(postOnly, measurement, validated.glm_version, 'single_measurement')
      };
    }

    return {
      status: 'error',
      error_type: 'validation_error',
      message: 'Must provide comparison_id or measurement_id'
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
 * The error for a measurement without a frequency response (an impulse-only
 * import), or null. Its stored level figures are zeros, which would read as a
 * flat, well-calibrated system.
 */
function noFrequencyResponse(measurement: StoredMeasurement, role = 'Measurement'): ToolResponse<never> | null {
  if (measurement.frequency_response.frequencies_hz.length > 0) return null;
  return {
    status: 'error',
    error_type: 'insufficient_data',
    message: `${role} '${measurement.id}' has no frequency response, only an impulse response, so there are no levels to interpret`,
    suggestion: 'Use a measurement with a frequency response: fetch it with rew_api_get_measurement, or load a frequency-response export with rew_ingest_measurement'
  };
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
  interpretationType: 'pre_post_glm_comparison' | 'single_measurement',
  preMeasurement?: StoredMeasurement
): GLMInterpretResult {
  // quick_stats.range_20_200hz_db holds the 20-200 Hz band range (computed at ingest)
  const bassRange = postMeasurement.quick_stats.range_20_200hz_db;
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
      observation: 'GLM corrects mainly with cuts',
      explanation: 'GLM reduces peaks below ~500 Hz and may apply a slight boost to mild dips, but does not boost deep nulls - deep nulls require placement or treatment',
      is_expected: true
    }
  ];

  const remainingIssuesSummary: string[] = [];
  if (glmData.glm_persistent.length > 0) {
    remainingIssuesSummary.push(
      `${glmData.glm_persistent.length} deep null(s) beyond GLM scope (GLM does not boost deep nulls)`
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
    calibrationQuality = 'good';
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
    glm_effectiveness_assessment: glmData.effectiveness,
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
          ? 'Reposition speakers or listening position to reduce deep nulls, which GLM does not boost'
          : 'Consider speaker repositioning or acoustic treatment for the remaining bass range',
      acceptance_note: 'GLM applies minimum-phase correction, mainly cuts, within its capabilities; deep nulls and time-domain problems require physical changes'
    },
    ...guardrailFields({
      frequencyResponses: [postMeasurement, preMeasurement],
      listeningPosition: postMeasurement,
      causes: glmData.glm_persistent.map(p => p.causes),
      features: detected.list.issues,
      gaps: glmData.mode === 'post_only_heuristic'
        ? [glmPostOnlyLimitation()]
        : glmEffectivenessLimitations(glmData.effectiveness)
    })
  };
}
