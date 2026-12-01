/**
 * Subwoofer Integration Interpretation
 *
 * Wraps sub-integration analysis with plain language summaries and
 * explicit phase inversion detection (ANLZ-04, ANLZ-05).
 */

import type {
  SubIntegrationAnalysis,
  CrossoverAnalysis,
  PolarityRecommendation,
  TimingRecommendation,
  AmbiguousTiming
} from '../analysis/sub-integration.js';
import type { ConfidenceLevel, Severity } from '../types/index.js';
import type { CannotAssess } from '../types/availability.js';
import type { Recommendation } from './types.js';
import { UNPREDICTABLE_IMPROVEMENT } from './feature-advice.js';

export interface PhaseInversionDetection {
  status: 'assessed';
  is_inverted: boolean;
  phase_difference_deg: number;
  confidence: ConfidenceLevel;
  explanation: string;
  expected_improvement_db?: number;
}

export interface InterpretedResult<T> {
  data: T;
  summary: string;
  recommendations: Recommendation[];
  /** 'cannot_assess' without phase data, or when nothing was found but the crossover dip could not be assessed. */
  severity: Severity | 'cannot_assess';
  confidence: ConfidenceLevel;
}

export interface SubIntegrationData {
  analysis: SubIntegrationAnalysis;
  phase_inversion: PhaseInversionDetection | CannotAssess;
}

/**
 * Detect phase inversion at the crossover.
 *
 * The sub is called inverted only when the polarity recommendation (which
 * comes from the delay chosen by the phase slope across the overlap band) says
 * to flip it: a 180° difference at one frequency can equally be a half-cycle
 * delay. The 150-210° band only sets the confidence and wording.
 */
export function detectPhaseInversion(
  crossover: CrossoverAnalysis,
  polarity: PolarityRecommendation | CannotAssess
): PhaseInversionDetection | CannotAssess {
  if (crossover.phase_difference_deg === null || polarity.status === 'cannot_assess') {
    return {
      status: 'cannot_assess',
      reason: crossover.phase_unavailable_reason ??
        (polarity.status === 'cannot_assess' ? polarity.reason : 'Phase data is unavailable')
    };
  }
  const phaseDifferenceDeg = crossover.phase_difference_deg;
  const phaseDiff = Math.abs(phaseDifferenceDeg);

  const isInverted = polarity.invert_recommended;

  let confidence: ConfidenceLevel;
  if (phaseDiff >= 165 && phaseDiff <= 195) {
    // Very close to 180 degrees
    confidence = 'high';
  } else if (phaseDiff >= 150 && phaseDiff <= 210) {
    // Within range but not perfect
    confidence = 'medium';
  } else {
    // Outside inversion range
    confidence = phaseDiff > 90 ? 'medium' : 'high';
  }

  let explanation: string;
  if (isInverted) {
    explanation = `Phase difference of ${phaseDifferenceDeg.toFixed(1)}° at crossover (${crossover.detected_crossover_hz.toFixed(0)} Hz), with the delay that matches the phase slope, indicates polarity inversion. Sub and mains are out of phase.`;
  } else if (phaseDiff > 90) {
    explanation = `Phase difference of ${phaseDifferenceDeg.toFixed(1)}° at crossover suggests timing misalignment, not polarity inversion.`;
  } else {
    explanation = `Phase difference of ${phaseDifferenceDeg.toFixed(1)}° at crossover is within normal range.`;
  }

  return {
    status: 'assessed',
    is_inverted: isInverted,
    phase_difference_deg: phaseDifferenceDeg,
    confidence,
    explanation,
    expected_improvement_db: isInverted ? polarity.expected_improvement_db : undefined
  };
}

/**
 * Generate plain language summary for crossover analysis
 */
function summarizeCrossover(crossover: CrossoverAnalysis): string {
  const freq = crossover.detected_crossover_hz.toFixed(0);
  if (crossover.phase_alignment_quality === 'cannot_assess' || crossover.phase_difference_deg === null) {
    return `Crossover estimated at ${freq} Hz from the magnitude responses.`;
  }
  const phaseDiff = Math.abs(crossover.phase_difference_deg).toFixed(1);

  const qualityDescription = {
    excellent: 'excellent phase alignment',
    good: 'good phase alignment',
    fair: 'fair phase alignment with minor issues',
    poor: 'poor phase alignment requiring attention'
  }[crossover.phase_alignment_quality];

  return `Crossover detected at ${freq} Hz with ${qualityDescription}. Phase difference: ${phaseDiff}°.`;
}

/**
 * Generate plain language summary for timing recommendations
 */
function summarizeTiming(
  timing: TimingRecommendation
): string {
  const adjustment = timing.adjustment_needed_ms;

  if (Math.abs(adjustment) < 0.5) {
    return 'Timing is well aligned - no adjustment needed.';
  }

  const direction = adjustment > 0 ? 'delay' : 'advance';
  const amount = Math.abs(adjustment).toFixed(1);

  return `Sub needs ${amount} ms ${direction} for optimal alignment at crossover.`;
}

/** One delay alternative in words, e.g. "-4.0 ms (sub delay 0.0 → -4.0 ms)" or "+2.3 ms with polarity flipped". */
function describeAlternative(alternative: AmbiguousTiming['alternatives'][number]): string {
  const sign = alternative.adjustment_needed_ms >= 0 ? '+' : '';
  return `${sign}${alternative.adjustment_needed_ms.toFixed(1)} ms${alternative.invert_polarity ? ' with polarity flipped' : ''}`;
}

/** Summary sentence for a delay the phase slope could not pin to one cycle. */
function summarizeAmbiguousTiming(timing: AmbiguousTiming): string {
  const options = timing.alternatives.map(describeAlternative).join(', ');
  return `Sub delay is ambiguous: ${timing.reason} Candidate sub delay changes: ${options}.`;
}

/**
 * Generate recommendations from sub integration analysis
 */
function generateRecommendations(
  analysis: AssessedSubIntegration,
  phaseInversion: PhaseInversionDetection
): Recommendation[] {
  const recommendations: Recommendation[] = [];
  const crossoverHz = analysis.crossover_analysis.detected_crossover_hz.toFixed(0);
  const alignment = analysis.crossover_analysis.phase_alignment_quality;

  // Priority 1: Phase inversion (settings fix)
  if (phaseInversion.is_inverted && analysis.polarity_recommendation.invert_recommended) {
    recommendations.push({
      finding: `Sub polarity inverted at the ${crossoverHz} Hz crossover (${phaseInversion.phase_difference_deg.toFixed(0)}° phase difference)`,
      action: `Invert subwoofer polarity (flip phase switch from ${analysis.polarity_recommendation.current_polarity} to ${analysis.polarity_recommendation.recommended_polarity})`,
      expected_impact: phaseInversion.expected_improvement_db !== undefined
        ? `Expected improvement: ${phaseInversion.expected_improvement_db.toFixed(1)} dB at crossover, computed from these measurements' summed response with and without the flip`
        : `${UNPREDICTABLE_IMPROVEMENT}; re-measure to see`,
      severity: 'significant',
      priority: 1,
      fixability: 'settings',
      category: 'sub_integration'
    });
  }

  // Priority 2: Timing adjustment (settings fix)
  if (Math.abs(analysis.timing_recommendations.adjustment_needed_ms) >= 0.5) {
    const timing = analysis.timing_recommendations;
    const adjustment = timing.adjustment_needed_ms;
    const direction = adjustment > 0 ? 'add' : 'reduce';
    const amount = Math.abs(adjustment).toFixed(1);
    const mainsNote = timing.optimal_delay_ms < 0
      ? `; a negative setting means delay the mains by ${Math.abs(timing.optimal_delay_ms).toFixed(1)} ms instead`
      : '';

    recommendations.push({
      finding: `Sub timing off by ${amount} ms at the ${crossoverHz} Hz crossover (${alignment} phase alignment)`,
      action: `${direction === 'add' ? 'Add' : 'Reduce'} subwoofer delay by ${amount} ms (from ${timing.current_delay_ms.toFixed(1)} ms to ${timing.optimal_delay_ms.toFixed(1)} ms${mainsNote})`,
      expected_impact: `Improved phase alignment at ${crossoverHz} Hz crossover`,
      severity: timingSeverity(alignment, adjustment),
      priority: phaseInversion.is_inverted ? 2 : 1,
      fixability: 'settings',
      category: 'sub_integration'
    });
  }

  // Priority 3: Poor phase alignment (placement fix)
  if (alignment === 'poor' && !phaseInversion.is_inverted) {
    recommendations.push({
      finding: `Poor phase alignment at the ${crossoverHz} Hz crossover`,
      action: 'Consider repositioning subwoofer - phase alignment cannot be fully corrected with timing alone',
      expected_impact: `May improve summation in the crossover region. ${UNPREDICTABLE_IMPROVEMENT}; re-measure to see`,
      severity: 'moderate',
      priority: 3,
      fixability: 'placement',
      category: 'sub_integration'
    });
  }

  // Priority 4: Significant dip warning (informational)
  const summation = analysis.summation_prediction;
  if (summation.status === 'assessed' && summation.current_dip_at_crossover_db > 6) {
    recommendations.push({
      finding: `Crossover dip of ${summation.current_dip_at_crossover_db.toFixed(1)} dB at ${crossoverHz} Hz`,
      action: `Apply the timing and polarity adjustments before considering placement changes - significant crossover dip (${summation.current_dip_at_crossover_db.toFixed(1)} dB)`,
      expected_impact: `Predicted improvement: ${(summation.improvement_db ?? 0).toFixed(1)} dB reduction in dip`,
      severity: 'significant',
      priority: 4,
      fixability: 'settings',
      category: 'sub_integration'
    });
  }

  return recommendations;
}

/** Severity of a sub timing offset: from the phase alignment it leaves, or its size when alignment is good. */
function timingSeverity(alignment: CrossoverAnalysis['phase_alignment_quality'], adjustmentMs: number): Severity {
  if (alignment === 'poor') return 'moderate';
  if (alignment === 'fair' || Math.abs(adjustmentMs) > 5) return 'minor';
  return 'negligible';
}

/**
 * Determine severity from sub integration analysis
 */
function determineSeverity(
  analysis: AssessedSubIntegration,
  phaseInversion: PhaseInversionDetection
): Severity | 'cannot_assess' {
  // Phase inversion is always significant
  if (phaseInversion.is_inverted) {
    return 'significant';
  }

  // Large crossover dip is significant
  const dip = analysis.summation_prediction;
  if (dip.status === 'assessed' && dip.current_dip_at_crossover_db > 6) {
    return 'significant';
  }

  // Poor phase alignment is moderate
  if (analysis.crossover_analysis.phase_alignment_quality === 'poor') {
    return 'moderate';
  }

  // Fair alignment or minor timing issues
  if (
    analysis.crossover_analysis.phase_alignment_quality === 'fair' ||
    Math.abs(analysis.timing_recommendations.adjustment_needed_ms) > 5
  ) {
    return 'minor';
  }

  // Nothing found, but a dip that was not assessed may be there
  return dip.status === 'assessed' ? 'negligible' : 'cannot_assess';
}

/**
 * Interpret sub integration analysis with plain language summary
 *
 * Wraps existing SubIntegrationAnalysis with:
 * - Explicit phase inversion detection (150-210 degree range)
 * - Plain language summaries for crossover, timing, and polarity
 * - Prioritized recommendations (settings fixes before placement)
 */
export function interpretSubIntegration(
  analysis: SubIntegrationAnalysis
): InterpretedResult<SubIntegrationData> {
  // Detect phase inversion
  const phaseInversion = detectPhaseInversion(
    analysis.crossover_analysis,
    analysis.polarity_recommendation
  );

  if (analysis.timing_recommendations.status === 'ambiguous') {
    return interpretAmbiguousTiming(analysis, analysis.timing_recommendations, phaseInversion);
  }

  const assessed = asAssessed(analysis);
  if (assessed === null || phaseInversion.status === 'cannot_assess') {
    const reason = phaseInversion.status === 'cannot_assess'
      ? phaseInversion.reason
      : analysis.timing_recommendations.status === 'cannot_assess' ? analysis.timing_recommendations.reason : 'Phase data is unavailable';
    return {
      data: { analysis, phase_inversion: phaseInversion },
      summary: `${summarizeCrossover(analysis.crossover_analysis)} Cannot assess phase alignment, polarity or delay: ${reason}`,
      recommendations: [],
      severity: 'cannot_assess',
      confidence: 'low'
    };
  }

  // Build plain language summary
  const crossoverSummary = summarizeCrossover(assessed.crossover_analysis);
  const timingSummary = summarizeTiming(assessed.timing_recommendations);

  let summary = `${crossoverSummary} ${timingSummary}`;

  if (phaseInversion.is_inverted) {
    summary += ` ${phaseInversion.explanation}`;
  }

  const summation = assessed.summation_prediction;
  if (summation.status === 'cannot_assess') {
    summary += ` ${dipNotAssessed(summation)}`;
  } else if (summation.improvement_db !== null && summation.improvement_db > 1) {
    const improvementDb = summation.improvement_db;
    summary += ` Optimizing timing and polarity can improve summation by ${improvementDb.toFixed(1)} dB.`;
  }

  // Generate recommendations
  const recommendations = generateRecommendations(assessed, phaseInversion);

  // Determine severity
  const severity = determineSeverity(assessed, phaseInversion);

  return {
    data: {
      analysis,
      phase_inversion: phaseInversion
    },
    summary,
    recommendations,
    severity,
    confidence: analysis.confidence
  };
}

/**
 * Interpret a sub integration whose delay is ambiguous by whole cycles: say so,
 * list the alternatives, and recommend verifying them rather than one setting.
 */
function interpretAmbiguousTiming(
  analysis: SubIntegrationAnalysis,
  timing: AmbiguousTiming,
  phaseInversion: PhaseInversionDetection | CannotAssess
): InterpretedResult<SubIntegrationData> {
  const crossover = analysis.crossover_analysis;
  const crossoverHz = crossover.detected_crossover_hz.toFixed(0);
  const summation = analysis.summation_prediction;
  const summary = `${summarizeCrossover(crossover)} ${summarizeAmbiguousTiming(timing)}` +
    (summation.status === 'cannot_assess' ? ` ${dipNotAssessed(summation)}` : '');
  const options = timing.alternatives.slice(0, 2).map(describeAlternative).join(' or ');

  let severity: Severity | 'cannot_assess' = summation.status === 'assessed' ? 'negligible' : 'cannot_assess';
  if (summation.status === 'assessed' && summation.current_dip_at_crossover_db > 6) severity = 'significant';
  else if (crossover.phase_alignment_quality === 'poor') severity = 'moderate';
  else if (crossover.phase_alignment_quality === 'fair') severity = 'minor';

  const recommendations: Recommendation[] = severity === 'negligible' ? [] : [{
    finding: `Sub delay ambiguous by whole cycles at the ${crossoverHz} Hz crossover`,
    action: `Sub delay is ambiguous by whole cycles at ${crossoverHz} Hz: try ${options}, re-measure mains and sub together after each, and keep the setting with the smoothest response through the crossover`,
    expected_impact: `Each alternative aligns phase at ${crossoverHz} Hz; only a combined measurement shows which one also aligns the rest of the crossover region`,
    severity: severity === 'cannot_assess' ? 'minor' : severity,
    priority: 1,
    fixability: 'settings',
    category: 'sub_integration'
  }];

  return {
    data: { analysis, phase_inversion: phaseInversion },
    summary,
    recommendations,
    severity,
    confidence: 'low'
  };
}

/** The sentence for a crossover dip that could not be assessed. */
function dipNotAssessed(summation: CannotAssess): string {
  return `The dip at the crossover was not assessed: ${summation.reason}`;
}

/** A sub-integration analysis whose delay and polarity were assessed; the dip may not be. */
interface AssessedSubIntegration extends SubIntegrationAnalysis {
  timing_recommendations: TimingRecommendation;
  polarity_recommendation: PolarityRecommendation;
}

/** The analysis narrowed to its assessed form, or null when the delay or polarity could not be assessed. */
function asAssessed(analysis: SubIntegrationAnalysis): AssessedSubIntegration | null {
  const { timing_recommendations: t, polarity_recommendation: p } = analysis;
  if (t.status !== 'assessed' || p.status !== 'assessed') return null;
  return { ...analysis, timing_recommendations: t, polarity_recommendation: p };
}
