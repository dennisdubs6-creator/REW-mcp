/**
 * Response Issues
 *
 * Turns detected peaks and nulls into typed issues. rew_analyze_room and
 * rew_optimize_room both build on this, so a null is classified and worded the
 * same way whichever tool reports it.
 */

import type { DetectedPeak, DetectedNull, TheoreticalMode } from '../types/index.js';
import type { IssueInput } from './types.js';
import { correlatePeakWithModes } from '../analysis/room-modes.js';
import { describeNull, type DiagnosisContext, type NullFinding } from './peaks-nulls-interpret.js';

export interface ResponseIssue extends IssueInput {
  kind: 'peak' | 'null';
  category: 'peak' | 'room_modes' | 'null' | 'sbir' | 'sbir_candidate';
  frequency_hz: number;
  /** Peak deviation or null depth in dB, always positive */
  magnitude_db: number;
  q_factor: number;
  /** How a null is explained and what to do about it */
  finding?: NullFinding;
}

/**
 * Build one issue per peak and per null.
 *
 * A peak is a `room_modes` issue when it lines up with a theoretical mode of
 * the room, and a plain `peak` otherwise. A peak is never SBIR: boundary
 * interference produces nulls.
 */
export function buildResponseIssues(
  peaks: DetectedPeak[],
  nulls: DetectedNull[],
  context: DiagnosisContext & { theoreticalModes?: TheoreticalMode[] } = {}
): ResponseIssue[] {
  const peakIssues: ResponseIssue[] = peaks.map(peak => ({
    kind: 'peak',
    category: context.theoreticalModes && correlatePeakWithModes(peak.frequency_hz, context.theoreticalModes)
      ? 'room_modes'
      : 'peak',
    issue: `Peak at ${peak.frequency_hz.toFixed(0)} Hz (${peak.deviation_db.toFixed(1)} dB)`,
    severity: peak.severity,
    fixability: 'placement',
    frequency_hz: peak.frequency_hz,
    magnitude_db: peak.deviation_db,
    q_factor: peak.q_factor
  }));

  const nullIssues: ResponseIssue[] = nulls.map(null_ => {
    const finding = describeNull(null_, context);
    return {
      kind: 'null',
      category: finding.category,
      issue: `Null at ${null_.frequency_hz.toFixed(0)} Hz (${null_.depth_db.toFixed(1)} dB)`,
      severity: null_.severity,
      fixability: 'placement',
      frequency_hz: null_.frequency_hz,
      magnitude_db: null_.depth_db,
      q_factor: null_.q_factor,
      finding
    };
  });

  return [...peakIssues, ...nullIssues];
}
