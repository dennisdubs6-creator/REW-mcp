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
  category: 'peak' | 'room_modes' | 'null' | 'sbir' | 'sbir_candidate';
  frequency_hz: number;
  /** How a null is explained and what to do about it */
  finding?: NullFinding;
}

/**
 * Build one issue per peak and per null.
 *
 * A peak is a `room_modes` issue when it lines up with an axial mode along the
 * room's length, the one case the listening-position advice (how far from the
 * front wall) can address; moving front to back does nothing for a width or
 * height mode. Any other peak is a plain `peak`. A peak is never SBIR:
 * boundary interference produces nulls.
 */
export function buildResponseIssues(
  peaks: DetectedPeak[],
  nulls: DetectedNull[],
  context: DiagnosisContext & { theoreticalModes?: TheoreticalMode[] } = {}
): ResponseIssue[] {
  const onLengthMode = (peak: DetectedPeak): boolean => {
    const mode = context.theoreticalModes && correlatePeakWithModes(peak.frequency_hz, context.theoreticalModes);
    return mode !== undefined && mode.mode_type === 'axial' && mode.dimension === 'Length';
  };

  const peakIssues: ResponseIssue[] = peaks.map(peak => ({
    category: onLengthMode(peak) ? 'room_modes' : 'peak',
    issue: `Peak at ${peak.frequency_hz.toFixed(0)} Hz (${peak.deviation_db.toFixed(1)} dB)`,
    severity: peak.severity,
    fixability: 'placement',
    frequency_hz: peak.frequency_hz
  }));

  const nullIssues: ResponseIssue[] = nulls.map(null_ => {
    const finding = describeNull(null_, context);
    return {
      category: finding.category,
      issue: `Null at ${null_.frequency_hz.toFixed(0)} Hz (${null_.depth_db.toFixed(1)} dB)`,
      severity: null_.severity,
      fixability: 'placement',
      frequency_hz: null_.frequency_hz,
      finding
    };
  });

  return [...peakIssues, ...nullIssues];
}
