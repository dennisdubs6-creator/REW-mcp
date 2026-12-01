/**
 * Response Issues
 *
 * Turns detected peaks and nulls into typed issues. rew_analyze_room and
 * rew_optimize_room both build on this, so a null is classified and worded the
 * same way whichever tool reports it.
 */

import type { DetectedPeak, DetectedNull, TheoreticalMode } from '../types/index.js';
import type { IssueInput } from './types.js';
import { describeNull, type DiagnosisContext, type NullFinding } from './peaks-nulls-interpret.js';

export type RoomAxis = 'Length' | 'Width' | 'Height';

const ROOM_AXES: RoomAxis[] = ['Length', 'Width', 'Height'];

// How close a peak must be to a theoretical mode to count as sitting on it
const MODE_MATCH_TOLERANCE = 0.05;

export interface ResponseIssue extends IssueInput {
  category: 'peak' | 'room_modes' | 'null' | 'sbir' | 'sbir_candidate';
  frequency_hz: number;
  /** For a `room_modes` issue: the axes of the room whose axial modes the peak fits (more than one when they coincide) */
  mode_axes?: RoomAxis[];
  /** How a null is explained and what to do about it */
  finding?: NullFinding;
}

/**
 * Build one issue per peak and per null.
 *
 * A peak is a `room_modes` issue when it lines up with an axial mode of the
 * room, and carries that mode's axis: only a move along that axis changes how
 * strongly the mode is heard. Where modes of two axes coincide (a room twice
 * as wide as it is high, say) the peak carries both, because one measurement
 * cannot tell which it is. Any other peak is a plain `peak`. A peak is never
 * SBIR: boundary interference produces nulls.
 */
export function buildResponseIssues(
  peaks: DetectedPeak[],
  nulls: DetectedNull[],
  context: DiagnosisContext & { theoreticalModes?: TheoreticalMode[] } = {}
): ResponseIssue[] {
  // Every axis with an axial mode within 5% of the peak
  const axialModeAxes = (peak: DetectedPeak): RoomAxis[] => {
    const fitting = (context.theoreticalModes ?? []).filter(mode =>
      mode.mode_type === 'axial' &&
      Math.abs(peak.frequency_hz - mode.frequency_hz) / mode.frequency_hz <= MODE_MATCH_TOLERANCE);
    return ROOM_AXES.filter(axis => fitting.some(mode => mode.dimension === axis));
  };

  const peakIssues: ResponseIssue[] = peaks.map(peak => {
    const axes = axialModeAxes(peak);
    return {
      category: axes.length > 0 ? 'room_modes' : 'peak',
      issue: `Peak at ${peak.frequency_hz.toFixed(0)} Hz (${peak.deviation_db.toFixed(1)} dB)`,
      severity: peak.severity,
      fixability: 'placement',
      frequency_hz: peak.frequency_hz,
      mode_axes: axes.length > 0 ? axes : undefined
    };
  });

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
