/**
 * Optimization Types
 *
 * Type definitions for placement recommendations and optimization guidance.
 */

import type { Severity } from '../types/index.js';
import type { DetectedIssue } from '../types/issues.js';
import type { CauseAssessment } from '../types/causes.js';

/**
 * Element that can be optimized through placement adjustments.
 */
export type OptimizationElement = 'monitors' | 'subwoofer' | 'listening_position';

/**
 * Confidence level for recommendation.
 */
export type RecommendationConfidence = 'high' | 'medium' | 'low';

/**
 * Placement recommendation with physics-based reasoning.
 *
 * Generated from detected acoustic issues to provide actionable guidance
 * for improving frequency response through position adjustments.
 */
export interface PlacementRecommendation {
  /** What to move (monitors, subwoofer, or listening position) */
  element: OptimizationElement;
  /** Directional guidance ("Move monitors away from wall") */
  action: string;
  /** Why: the candidate causes at their grades ("Possible causes: a room mode; speaker-boundary interference ...") */
  reason: string;
  /** How certain we are about this recommendation */
  confidence: RecommendationConfidence;
  /** What to expect; any dB figure is derived from the measurement and its source stated, otherwise it says the size cannot be predicted */
  expected_improvement: string;
  /** Frequency being addressed, Hz; absent when the finding has no single frequency (e.g. L/R imbalance) */
  issue_frequency_hz?: number;
  /** Severity of the issue being addressed (the finding's own) */
  issue_severity: Severity;
  /** Category (sbir, room_modes, sub_integration, lr_symmetry) */
  issue_category: string;
  /** The detected peak or null being addressed, as detected (kind, frequency, depth, Q, severity) */
  finding?: DetectedIssue;
  /** The finding's candidate causes, each graded from the evidence given; no cause is asserted. */
  causes?: CauseAssessment;
}

/**
 * Subwoofer recommendation with additional detail.
 *
 * Extends PlacementRecommendation with subwoofer-specific guidance
 * including phase, boundary loading, and crossover context.
 */
export interface SubRecommendationDetail extends PlacementRecommendation {
  /** Phase flip guidance if applicable */
  phase_suggestion?: string;
  /** Boundary loading context: up to +6 dB low-frequency pressure per nearby boundary, up to +18 dB in a corner */
  boundary_loading?: string;
  /** Crossover-related guidance for integration */
  crossover_context?: string;
}
