/**
 * The shared issue list every analysis tool reports.
 */

import type { DetectedNull, DetectedPeak, Severity } from './index.js';

/** One detected peak or null in structured form. */
export interface DetectedIssue {
  kind: 'peak' | 'null';
  frequency_hz: number;
  /** Deviation from the local baseline, always positive (peak height or null depth). */
  magnitude_db: number;
  q_factor: number;
  severity: Severity;
}

/** The issue list for one measurement, with the rules it was detected under. */
export interface IssueList {
  /** Frequency range the list covers, Hz. */
  frequency_range_hz: [number, number];
  /** Detection thresholds against the local baseline, dB. */
  thresholds: { peak_db: number; null_db: number };
  /** Peaks and nulls, sorted by frequency. */
  issues: DetectedIssue[];
}

/** Raw detector output plus the structured list built from it. */
export interface DetectedIssues {
  peaks: DetectedPeak[];
  nulls: DetectedNull[];
  list: IssueList;
}
