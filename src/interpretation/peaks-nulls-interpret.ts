/**
 * Peaks and Nulls Interpretation
 *
 * Wraps peaks-nulls analysis with plain language summaries and SBIR classification.
 * Provides GLM-aware recommendations for addressable issues.
 */

import type {
  DetectedPeak,
  DetectedNull,
  ConfidenceLevel,
  Severity
} from '../types/index.js';
import type { InterpretedResult, Recommendation, Fixability } from './types.js';
import { SPEED_OF_SOUND_M_S, formatDistance, type LengthUnit } from '../analysis/units.js';

// Typical speaker-to-boundary distances for SBIR (1-4 ft)
const SBIR_MIN_DISTANCE_M = 0.3048;
const SBIR_MAX_DISTANCE_M = 1.2192;

// How close a measured boundary distance must be to the null's quarter
// wavelength to count as the cause. The quarter-wave figure assumes the
// reflection travels straight back past the speaker; real paths are oblique.
const BOUNDARY_MATCH_TOLERANCE = 0.2;
const BOUNDARY_CLOSE_MATCH_TOLERANCE = 0.1;

// A reflection also cancels at 3 and 5 times its first null: there the
// boundary is 3 or 5 quarter wavelengths away
const LATER_NULL_ORDERS = [3, 5];
const ORDINALS: Record<number, string> = { 3: 'third', 5: 'fifth' };

export type BoundaryName = 'wall_behind_speaker' | 'side_wall' | 'floor' | 'ceiling';

const BOUNDARY_NAMES: BoundaryName[] = ['wall_behind_speaker', 'side_wall', 'floor', 'ceiling'];

const BOUNDARY_LABELS: Record<BoundaryName, string> = {
  wall_behind_speaker: 'wall behind the speaker',
  side_wall: 'side wall',
  floor: 'floor',
  ceiling: 'ceiling'
};

/** Measured speaker-to-boundary distances, in metres. */
export type BoundaryDistances = Partial<Record<BoundaryName, number>>;

/** What the caller told us beyond the measurement itself. */
export interface DiagnosisContext {
  /** Unit for distances in prose (see formatDistance) */
  unit?: LengthUnit;
  /** Measured speaker-to-boundary distances, in metres */
  boundaryDistances?: BoundaryDistances;
}

/**
 * - confirmed: a supplied boundary distance matches the null
 * - candidate: fits a boundary reflection, and fits a room mode dip as well
 * - ruled_out: every boundary distance was supplied and none matches
 * - not_applicable: outside the range where SBIR is a sensible explanation
 */
export type SBIRStatus = 'confirmed' | 'candidate' | 'ruled_out' | 'not_applicable';

export interface SBIRClassification {
  status: SBIRStatus;
  confidence: ConfidenceLevel;
  estimated_boundary_distance_m?: number;
  /** The measured boundary that fits: the cause when confirmed, a lead when a candidate */
  matched_boundary?: BoundaryName;
  /** Other explanations that fit the same null */
  alternatives: string[];
  explanation: string;
}

export interface PeaksNullsData {
  peaks: DetectedPeak[];
  nulls: DetectedNull[];
  /** Nulls where boundary interference is confirmed or still a candidate */
  sbir_nulls: Array<DetectedNull & { sbir_classification: SBIRClassification }>;
}

/**
 * Classify a null against SBIR (Speaker Boundary Interference Response).
 *
 * SBIR occurs when sound reflects off a nearby boundary and cancels the direct
 * sound; the first null falls where the boundary is a quarter wavelength away:
 * distance_m = 343 / (4 * frequency_hz).
 *
 * A frequency response alone cannot tell this from a room mode dip. Both land
 * in the same range, and width does not separate them: the first null of a
 * typical reflection is broad (Q 2-4), while its odd multiples and many modal
 * dips are narrow. So a null in range is only ever a candidate, until a
 * measured speaker-to-boundary distance confirms it or all of them rule it out.
 *
 * Range: 60-300 Hz, quarter-wave distance 0.30-1.22 m (1-4 ft).
 */
export function classifySBIR(null_: DetectedNull, context: DiagnosisContext = {}): SBIRClassification {
  const { unit, boundaryDistances } = context;
  const frequency = `${null_.frequency_hz.toFixed(0)} Hz`;

  if (null_.frequency_hz < 60) {
    return {
      status: 'not_applicable',
      confidence: 'high',
      alternatives: [],
      explanation: `Frequency ${frequency} is too low - likely room mode rather than boundary interference`
    };
  }

  if (null_.frequency_hz > 300) {
    return {
      status: 'not_applicable',
      confidence: 'high',
      alternatives: [],
      explanation: `Frequency ${frequency} is too high for typical SBIR`
    };
  }

  const quarterWavelength = SPEED_OF_SOUND_M_S / (4 * null_.frequency_hz);
  const distance = formatDistance(quarterWavelength, unit);

  const measured = (name: BoundaryName): number | undefined => boundaryDistances?.[name];
  const supplied = BOUNDARY_NAMES.filter(name => measured(name) !== undefined);
  const mismatch = (name: BoundaryName): number =>
    Math.abs(measured(name)! - quarterWavelength) / quarterWavelength;
  const closest = supplied.length > 0
    ? supplied.reduce((best, name) => mismatch(name) < mismatch(best) ? name : best)
    : undefined;

  if (closest && mismatch(closest) <= BOUNDARY_MATCH_TOLERANCE) {
    return {
      status: 'confirmed',
      confidence: mismatch(closest) <= BOUNDARY_CLOSE_MATCH_TOLERANCE ? 'high' : 'medium',
      estimated_boundary_distance_m: quarterWavelength,
      matched_boundary: closest,
      alternatives: [],
      explanation: `Null at ${frequency} matches boundary interference from the ${BOUNDARY_LABELS[closest]}: its quarter wavelength is ${distance} and the measured distance is ${formatDistance(measured(closest)!, unit)}`
    };
  }

  // Not a first null of any measured boundary. It can still be a later null
  // of one, which the response alone cannot confirm.
  for (const order of LATER_NULL_ORDERS) {
    const boundary = supplied.find(name =>
      Math.abs(measured(name)! - order * quarterWavelength) / (order * quarterWavelength) <= BOUNDARY_MATCH_TOLERANCE);

    if (boundary) {
      return {
        status: 'candidate',
        confidence: 'low',
        estimated_boundary_distance_m: quarterWavelength,
        matched_boundary: boundary,
        alternatives: ['room mode dip'],
        explanation: `Null at ${frequency} could be the ${ORDINALS[order]} null of the reflection from the ${BOUNDARY_LABELS[boundary]} (${formatDistance(measured(boundary)!, unit)} away, first null near ${(null_.frequency_hz / order).toFixed(0)} Hz), and fits a room mode dip equally well`
      };
    }
  }

  // Nothing measured fits. Without a measurement to go on, only a null whose
  // first-null distance is a typical speaker-to-boundary distance is a candidate.
  if (quarterWavelength < SBIR_MIN_DISTANCE_M || quarterWavelength > SBIR_MAX_DISTANCE_M) {
    return {
      status: 'not_applicable',
      confidence: 'medium',
      estimated_boundary_distance_m: quarterWavelength,
      alternatives: [],
      explanation: `Calculated distance (${distance}) is outside typical SBIR range (${formatDistance(SBIR_MIN_DISTANCE_M, unit)} to ${formatDistance(SBIR_MAX_DISTANCE_M, unit)})`
    };
  }

  const checked = supplied
    .map(name => `${BOUNDARY_LABELS[name]} ${formatDistance(measured(name)!, unit)}`)
    .join(', ');

  if (supplied.length === BOUNDARY_NAMES.length) {
    return {
      status: 'ruled_out',
      confidence: 'medium',
      estimated_boundary_distance_m: quarterWavelength,
      alternatives: ['room mode dip'],
      explanation: `Null at ${frequency} would need a boundary about ${distance} from the speaker, and none of the measured distances is close (${checked}) - more likely a room mode dip`
    };
  }

  return {
    status: 'candidate',
    confidence: 'low',
    estimated_boundary_distance_m: quarterWavelength,
    alternatives: ['room mode dip'],
    explanation: `Null at ${frequency} fits a reflection from a boundary about ${distance} from the speaker, and fits a room mode dip equally well - a frequency response cannot tell them apart` +
      (supplied.length > 0 ? `. Checked so far, no match: ${checked}` : '')
  };
}

/**
 * What to say and do about one null. This is the only place SBIR advice is
 * worded; rew_analyze_room, rew_optimize_room and the GLM comparison all use it.
 */
export interface NullFinding {
  category: 'sbir' | 'sbir_candidate' | 'null';
  confidence: 'high' | 'medium' | 'low';
  action: string;
  reason: string;
  expected_improvement: string;
  sbir: SBIRClassification;
}

export function describeNull(null_: DetectedNull, context: DiagnosisContext = {}): NullFinding {
  const sbir = classifySBIR(null_, context);
  const frequency = `${null_.frequency_hz.toFixed(0)} Hz`;

  if (sbir.status === 'confirmed') {
    const boundary = BOUNDARY_LABELS[sbir.matched_boundary!];
    return {
      category: 'sbir',
      confidence: sbir.confidence === 'high' ? 'high' : 'medium',
      action: `Change the distance between the speaker and the ${boundary}: that distance sets the ${frequency} null. Closer moves the null up in frequency, further away moves it down. Re-measure to confirm it moved`,
      reason: sbir.explanation,
      expected_improvement: 'Moves the null out of the way rather than filling it (nulls cannot be boosted with EQ); typically changes its depth at the listening position by 3-10 dB',
      sbir
    };
  }

  if (sbir.status === 'candidate' && sbir.matched_boundary) {
    // A later null of a measured boundary's reflection: the move itself is the test
    return {
      category: 'sbir_candidate',
      confidence: 'low',
      action: `As a test, change the distance between the speaker and the ${BOUNDARY_LABELS[sbir.matched_boundary]} by a known amount and re-measure. A boundary null shifts with that distance: closer moves it up in frequency, further away moves it down, by about the same proportion. A null that stays put points to a room mode dip; anything else leaves the question open`,
      reason: sbir.explanation,
      expected_improvement: 'Identifies the cause first: a boundary null responds to speaker distance, a room mode dip to listening or speaker position',
      sbir
    };
  }

  if (sbir.status === 'candidate') {
    const distance = formatDistance(sbir.estimated_boundary_distance_m!, context.unit);
    return {
      category: 'sbir_candidate',
      confidence: 'low',
      action: `Before moving anything, measure from the front of the speaker's woofer to the wall behind it, the nearest side wall, the floor and the ceiling. If one is about ${distance}, the ${frequency} null is boundary interference (SBIR) and changing that distance will move it. If none is, treat it as a room mode dip and try moving the listening position instead`,
      reason: `${sbir.explanation}. Pass the measured distances as speaker_boundary_distances to settle it`,
      expected_improvement: 'Identifies the cause first: a boundary null responds to speaker distance, a room mode dip to listening or speaker position',
      sbir
    };
  }

  return {
    category: 'null',
    confidence: 'medium',
    action: 'Reposition speakers or listening position to minimize null depth',
    reason: `Null at ${frequency} from cancellation - cannot be boosted with EQ`,
    expected_improvement: 'May reduce null depth by 3-6 dB through position changes',
    sbir
  };
}

/**
 * Interpret peaks and nulls analysis with SBIR classification
 */
export function interpretPeaksNulls(
  peaks: DetectedPeak[],
  nulls: DetectedNull[],
  context: DiagnosisContext = {}
): InterpretedResult<PeaksNullsData> {
  const findings = nulls.map(null_ => ({ null_, finding: describeNull(null_, context) }));

  // Nulls where boundary interference is confirmed or still on the table
  const sbirFindings = findings.filter(f => f.finding.category !== 'null');

  const data: PeaksNullsData = {
    peaks,
    nulls,
    sbir_nulls: sbirFindings.map(f => ({ ...f.null_, sbir_classification: f.finding.sbir }))
  };

  // Generate summary
  const summary = generateSummary(data);

  // Generate recommendations
  const recommendations = generateRecommendations(data, sbirFindings.map(f => f.finding));

  // Determine overall severity
  const severity = calculateSeverity(data);

  // Confidence is high for peak/null detection
  const confidence: ConfidenceLevel = 'high';

  return {
    data,
    summary,
    recommendations,
    severity,
    confidence
  };
}

/**
 * Generate plain language summary
 */
function generateSummary(data: PeaksNullsData): string {
  const { peaks, nulls, sbir_nulls } = data;

  const significantPeaks = peaks.filter(p => p.severity === 'significant');
  const significantNulls = nulls.filter(n => n.severity === 'significant');

  let summary = `Detected ${peaks.length} peaks and ${nulls.length} nulls in frequency response. `;

  if (significantPeaks.length > 0) {
    const glmAddressablePeaks = significantPeaks.filter(p => p.glm_addressable);
    summary += `${significantPeaks.length} significant peaks found`;
    if (glmAddressablePeaks.length > 0) {
      summary += ` (${glmAddressablePeaks.length} addressable with GLM cut filters)`;
    }
    summary += `. `;
  }

  if (significantNulls.length > 0) {
    summary += `${significantNulls.length} significant nulls found - `;
    summary += `these CANNOT be boosted with GLM (cut-only correction). `;
  }

  const confirmed = sbir_nulls.filter(n => n.sbir_classification.status === 'confirmed');
  const candidates = sbir_nulls.filter(n => n.sbir_classification.status === 'candidate');

  if (confirmed.length > 0) {
    summary += `${confirmed.length} null(s) match a measured speaker-to-boundary distance (SBIR, boundary interference). `;
  }

  if (candidates.length > 0) {
    summary += `${candidates.length} null(s) could be boundary interference (SBIR) or room mode dips - ` +
      `the response alone cannot tell which; measured speaker-to-boundary distances can. `;
  }

  if (peaks.length === 0 && nulls.length === 0) {
    summary = 'No significant peaks or nulls detected - frequency response is relatively flat.';
  }

  return summary;
}

/**
 * Generate recommendations based on peaks and nulls
 */
function generateRecommendations(data: PeaksNullsData, sbirFindings: NullFinding[]): Recommendation[] {
  const recommendations: Recommendation[] = [];
  const { peaks, nulls, sbir_nulls } = data;

  // Boundary interference first (placement, free): a confirmed null if there
  // is one, otherwise the check that settles a candidate
  const primarySBIR = sbirFindings.find(f => f.category === 'sbir') ?? sbirFindings[0];

  if (primarySBIR) {
    recommendations.push({
      action: primarySBIR.action,
      expected_impact: primarySBIR.expected_improvement,
      priority: recommendations.length + 1,
      fixability: 'placement' as Fixability,
      category: primarySBIR.category
    });
  }

  // Recommend GLM correction for significant peaks
  const glmAddressablePeaks = peaks.filter(
    p => p.severity === 'significant' && p.glm_addressable
  );

  if (glmAddressablePeaks.length > 0) {
    const peakFrequencies = glmAddressablePeaks
      .slice(0, 3) // Top 3
      .map(p => `${p.frequency_hz.toFixed(0)} Hz`)
      .join(', ');

    recommendations.push({
      action: `Apply GLM cut filters to address peaks at ${peakFrequencies}`,
      expected_impact: 'Can reduce peaks by 3-10 dB using parametric EQ cuts',
      priority: recommendations.length + 1,
      fixability: 'settings' as Fixability,
      category: 'peak'
    });
  }

  // Inform about non-SBIR nulls (likely room modes)
  const nonSBIRNulls = nulls.filter(
    n => n.severity === 'significant' && !sbir_nulls.find(s => s.frequency_hz === n.frequency_hz)
  );

  if (nonSBIRNulls.length > 0) {
    const lowFreqNulls = nonSBIRNulls.filter(n => n.frequency_hz < 200);

    if (lowFreqNulls.length > 0) {
      recommendations.push({
        action: `Reposition speakers or listening position to minimize room mode nulls`,
        expected_impact: 'Position changes may reduce modal nulls by 3-6 dB - nulls cannot be boosted',
        priority: recommendations.length + 1,
        fixability: 'placement' as Fixability,
        category: 'null'
      });
    } else {
      recommendations.push({
        action: `Note: ${nonSBIRNulls.length} nulls detected that cannot be boosted with GLM`,
        expected_impact: 'Consider repositioning or acoustic treatment - informational only',
        priority: recommendations.length + 1,
        fixability: 'unfixable' as Fixability,
        category: 'null'
      });
    }
  }

  return recommendations;
}

/**
 * Calculate overall severity from peaks and nulls
 */
function calculateSeverity(data: PeaksNullsData): Severity {
  const { peaks, nulls, sbir_nulls } = data;

  const significantPeaks = peaks.filter(p => p.severity === 'significant').length;
  const significantNulls = nulls.filter(n => n.severity === 'significant').length;

  // Confirmed boundary nulls are particularly problematic
  if (sbir_nulls.filter(n => n.sbir_classification.status === 'confirmed').length >= 2) {
    return 'significant';
  }

  if (significantPeaks + significantNulls >= 5) {
    return 'significant';
  } else if (significantPeaks + significantNulls >= 3) {
    return 'moderate';
  } else if (significantPeaks + significantNulls >= 1) {
    return 'minor';
  }

  return 'negligible';
}
