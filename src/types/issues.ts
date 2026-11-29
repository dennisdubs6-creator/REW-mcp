/**
 * The shared issue list every analysis tool reports.
 */

import type { DetectedNull, DetectedPeak, QFactor, Severity } from './index.js';

/** One detected peak or null in structured form. */
export interface DetectedIssue {
  kind: 'peak' | 'null';
  frequency_hz: number;
  /** Deviation from the local baseline, always positive (peak height or null depth). */
  magnitude_db: number;
  q_factor: QFactor;
  severity: Severity;
  /** A null whose bottom is within 10 dB of the noise in its band: at least `magnitude_db` deep. */
  depth_is_lower_bound?: true;
}

/** The issue list for one measurement, with the rules it was detected under. */
export interface IssueList {
  /** Frequency range the list covers, Hz. */
  frequency_range_hz: [number, number];
  /** Detection thresholds against the local baseline, dB. */
  thresholds: { peak_db: number; null_db: number };
  /** Lowest number of points in any one-octave span of the measurement. */
  points_per_octave: number;
  /**
   * True below 24 points per octave (docs/guardrails.md): narrow features can
   * fall between points, so the list may be incomplete and depths understated.
   */
  peaks_may_be_missed: boolean;
  /** Present when `peaks_may_be_missed`: what to tell the user and how to fix it. */
  resolution_warning?: string;
  /** Peaks and nulls, sorted by frequency. */
  issues: DetectedIssue[];
}

/** Raw detector output plus the structured list built from it. */
export interface DetectedIssues {
  peaks: DetectedPeak[];
  nulls: DetectedNull[];
  list: IssueList;
}
