/**
 * Optimization Validation
 *
 * Validates that placement adjustments improved response through pre/post comparison.
 * Provides actionable next steps based on improvement classification.
 */

import { detectIssues } from '../analysis/peaks-nulls.js';
import { bandRangeDb } from '../analysis/band-stats.js';
import { FREQUENCY_RANGES, getUnchangedThreshold } from '../analysis/rules.js';
import type { StoredMeasurement, FrequencyResponseData } from '../types/index.js';

export { getUnchangedThreshold };

// ============================================================================
// Types
// ============================================================================

export type ImprovementType = 'success' | 'partial' | 'unchanged' | 'worsened';

export interface ValidationResult {
  improvement_type: ImprovementType;
  metric_name: string;
  pre_value_db: number;
  post_value_db: number;
  improvement_db: number;
  improvement_percent: number;
  summary: string;
  next_action: string;
  explanation: string;
}

export interface TargetIssue {
  frequency_hz: number;
  category: string;
}

// ============================================================================
// Main Validation Function
// ============================================================================

/**
 * Validate that an adjustment improved the response.
 *
 * Classification rules:
 * - Success: 50%+ reduction in deviation (proportional threshold)
 * - Unchanged: <1/2/3 dB based on issue size (context-dependent)
 * - Partial: Between unchanged and success
 * - Worsened: improvement_percent < -10
 */
export function validateAdjustment(
  preMeasurement: StoredMeasurement,
  postMeasurement: StoredMeasurement,
  targetIssue: TargetIssue
): ValidationResult {
  // Calculate the relevant metric based on category
  const preValue = calculateMetricForCategory(
    preMeasurement,
    targetIssue.category,
    targetIssue.frequency_hz
  );
  const postValue = calculateMetricForCategory(
    postMeasurement,
    targetIssue.category,
    targetIssue.frequency_hz
  );

  // Calculate improvement
  const improvementDb = preValue - postValue;
  const improvementPercent = preValue !== 0
    ? (improvementDb / Math.abs(preValue)) * 100
    : (postValue > 0 ? -100 : 0);

  // Determine metric name for reporting
  const metricName = getMetricName(targetIssue.category, targetIssue.frequency_hz);

  // Classify improvement
  let improvementType: ImprovementType;
  let nextAction: string;
  let explanation: string;

  // Check for significant worsening first
  if (improvementPercent < -10) {
    improvementType = 'worsened';
    nextAction = 'This worsened the response. Try moving the opposite direction.';
    explanation = 'The adjustment increased the deviation, making the problem worse. Reverse the direction of your last change.';
  }
  // Check for success (50%+ improvement)
  else if (improvementPercent >= 50) {
    improvementType = 'success';
    nextAction = 'Good improvement. Ready to address next issue.';
    explanation = 'The adjustment significantly reduced the deviation. The physics of the change (speaker position relative to boundaries or listening position) created constructive interference at this frequency.';
  }
  // Check for unchanged (context-dependent threshold)
  else if (Math.abs(improvementDb) < getUnchangedThreshold(Math.abs(preValue))) {
    improvementType = 'unchanged';
    nextAction = 'No significant change detected. Try a different adjustment or element.';
    explanation = 'The change was too small to be meaningful. The adjustment may not have affected the dominant acoustic path causing this issue.';
  }
  // Partial improvement (between unchanged and success)
  else if (improvementDb > 0) {
    improvementType = 'partial';
    nextAction = 'Some improvement. Consider fine-tuning or moving to next issue.';
    explanation = 'The adjustment helped but did not fully resolve the issue. You may need to continue adjusting in the same direction or combine with other changes.';
  }
  // Any regression exceeding the unchanged threshold is worsened (never 'partial')
  else {
    improvementType = 'worsened';
    nextAction = 'This worsened the response. Try moving the opposite direction.';
    explanation = 'The adjustment worsened the response beyond the unchanged threshold. Reverse the direction of your last change.';
  }

  // Generate plain language summary
  const summary = generateSummary(metricName, preValue, postValue, improvementDb, improvementPercent);

  return {
    improvement_type: improvementType,
    metric_name: metricName,
    pre_value_db: preValue,
    post_value_db: postValue,
    improvement_db: improvementDb,
    improvement_percent: improvementPercent,
    summary,
    next_action: nextAction,
    explanation
  };
}

// ============================================================================
// Metric Calculation
// ============================================================================

/**
 * Calculate the relevant metric based on issue category.
 */
function calculateMetricForCategory(
  measurement: StoredMeasurement,
  category: string,
  frequencyHz: number
): number {
  const fr = measurement.frequency_response;

  switch (category) {
    case 'peak':
      return calculatePeakDeviation(fr, frequencyHz);

    case 'null':
    case 'sbir':
      return calculateNullDepth(fr, frequencyHz);

    case 'room_modes': {
      const peakDev = calculatePeakDeviation(fr, frequencyHz);
      const nullDep = calculateNullDepth(fr, frequencyHz);
      const modalDev = Math.max(peakDev, nullDep);
      return modalDev > 0 ? modalDev : bandRangeDb(fr, FREQUENCY_RANGES.smoothness);
    }

    case 'sub_integration':
      return bandRangeDb(fr, FREQUENCY_RANGES.crossover);

    case 'lr_symmetry':
      // For L/R symmetry, we need separate measurements
      // For now, return the 20-200 Hz band range as proxy
      return bandRangeDb(fr, FREQUENCY_RANGES.bass);

    default:
      // Default: 40-200 Hz band range
      return bandRangeDb(fr, FREQUENCY_RANGES.smoothness);
  }
}

/**
 * Calculate peak deviation at target frequency (closest match within tolerance).
 */
function calculatePeakDeviation(fr: FrequencyResponseData, targetHz: number): number {
  const { peaks } = detectIssues(fr);
  const tolerance = Math.max(5, targetHz * 0.05);

  let bestPeak = null;
  let bestDiff = tolerance;
  for (const p of peaks) {
    const diff = Math.abs(p.frequency_hz - targetHz);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestPeak = p;
    }
  }

  return bestPeak ? bestPeak.deviation_db : 0;
}

/**
 * Calculate null depth at target frequency (closest match within tolerance).
 */
function calculateNullDepth(fr: FrequencyResponseData, targetHz: number): number {
  const { nulls } = detectIssues(fr);
  const tolerance = Math.max(5, targetHz * 0.05);

  let bestNull = null;
  let bestDiff = tolerance;
  for (const n of nulls) {
    const diff = Math.abs(n.frequency_hz - targetHz);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestNull = n;
    }
  }

  return bestNull ? bestNull.depth_db : 0;
}

// ============================================================================
// Display Helpers
// ============================================================================

/**
 * Get human-readable metric name.
 */
function getMetricName(category: string, frequencyHz: number): string {
  switch (category) {
    case 'peak':
      return `Peak at ${frequencyHz.toFixed(0)} Hz`;
    case 'null':
      return `Null at ${frequencyHz.toFixed(0)} Hz`;
    case 'sbir':
      return `SBIR null at ${frequencyHz.toFixed(0)} Hz`;
    case 'room_modes':
      return `Room mode at ${frequencyHz.toFixed(0)} Hz`;
    case 'sub_integration':
      return 'Sub integration range';
    case 'lr_symmetry':
      return 'L/R symmetry';
    default:
      return 'Bass range';
  }
}

/**
 * Generate plain language summary with dB and percentage.
 */
function generateSummary(
  metricName: string,
  preValueDb: number,
  postValueDb: number,
  improvementDb: number,
  improvementPercent: number
): string {
  const direction = improvementDb > 0 ? 'improved' : improvementDb < 0 ? 'worsened' : 'unchanged';
  const absImprovement = Math.abs(improvementDb);
  const absPercent = Math.abs(improvementPercent);

  if (direction === 'unchanged') {
    return `${metricName}: No significant change (${preValueDb.toFixed(1)} dB)`;
  }

  return `${metricName} ${direction} from ${preValueDb.toFixed(1)} dB to ${postValueDb.toFixed(1)} dB (${absImprovement.toFixed(1)} dB ${direction === 'improved' ? 'reduction' : 'increase'}, ${absPercent.toFixed(0)}%)`;
}
