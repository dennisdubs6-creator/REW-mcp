/**
 * L/R Symmetry Interpretation
 *
 * Analyzes stereo channel symmetry with tiered deviation ratings
 * and imaging impact assessment (ANLZ-03).
 */

import type { FrequencyResponseData, ConfidenceLevel, Severity } from '../types/index.js';
import { bandStats, channelDeviation } from '../analysis/band-stats.js';
import { LR_DEVIATION_DB, LR_RANGE_DIFFERENCE_DB, worstSeverity } from '../analysis/rules.js';
import type { InterpretedResult, Recommendation } from './types.js';

export type SymmetryRating = 'excellent' | 'good' | 'fair' | 'poor';
export type ImagingImpact = 'none' | 'minor' | 'moderate' | 'significant';

export interface BandSymmetry {
  band_name: string;
  frequency_range_hz: [number, number];
  left_avg_db: number;
  /** Band range (max − min SPL) of the left channel. */
  left_range_db: number;
  right_avg_db: number;
  right_range_db: number;
  level_deviation_db: number;
  /** |left range − right range|. */
  range_deviation_db: number;
  deviation_percentage: number;
  rating: SymmetryRating;
  imaging_impact: ImagingImpact;
}


export interface LRSymmetryData {
  overall_rating: SymmetryRating;
  overall_imaging_impact: ImagingImpact;
  asymmetry_score: number; // 0-1, lower is better
  band_symmetry: BandSymmetry[];
  worst_band: BandSymmetry | null;
}

/**
 * Rate symmetry based on level deviation
 *
 * Thresholds per RESEARCH.md:
 * - <1 dB = excellent
 * - 1-2 dB = good
 * - 2-3 dB = fair
 * - >3 dB = poor
 */
function rateSymmetry(levelDeviationDb: number): SymmetryRating {
  if (levelDeviationDb < LR_DEVIATION_DB.excellent) {
    return 'excellent';
  } else if (levelDeviationDb < LR_DEVIATION_DB.good) {
    return 'good';
  } else if (levelDeviationDb < LR_DEVIATION_DB.fair) {
    return 'fair';
  } else {
    return 'poor';
  }
}

/**
 * Assess imaging impact from level and range deviations
 *
 * Thresholds (shared rules):
 * - <1 dB level AND <2 dB range difference = none
 * - <2 dB level AND <4 dB range difference = minor
 * - <3 dB level AND <6 dB range difference = moderate
 * - otherwise = significant
 */
function assessImagingImpact(
  levelDeviationDb: number,
  rangeDeviationDb: number
): ImagingImpact {
  if (levelDeviationDb < LR_DEVIATION_DB.excellent && rangeDeviationDb < LR_RANGE_DIFFERENCE_DB.none) {
    return 'none';
  } else if (levelDeviationDb < LR_DEVIATION_DB.good && rangeDeviationDb < LR_RANGE_DIFFERENCE_DB.minor) {
    return 'minor';
  } else if (levelDeviationDb < LR_DEVIATION_DB.fair && rangeDeviationDb < LR_RANGE_DIFFERENCE_DB.moderate) {
    return 'moderate';
  } else {
    return 'significant';
  }
}

/**
 * Calculate deviation percentage
 */
function calculateDeviationPercentage(
  leftAvg: number,
  rightAvg: number
): number {
  const avgLevel = (Math.abs(leftAvg) + Math.abs(rightAvg)) / 2;
  if (avgLevel === 0) return 0;

  const deviation = Math.abs(leftAvg - rightAvg);
  return (deviation / avgLevel) * 100;
}

/**
 * Generate plain language summary for L/R symmetry
 */
function generateSummary(data: LRSymmetryData): string {
  const ratingDescription = {
    excellent: 'excellent L/R symmetry',
    good: 'good L/R symmetry with minor deviations',
    fair: 'fair L/R symmetry with noticeable deviations',
    poor: 'poor L/R symmetry with significant deviations'
  }[data.overall_rating];

  const imagingDescription = {
    none: 'minimal impact on stereo imaging',
    minor: 'minor impact on stereo imaging',
    moderate: 'moderate impact on stereo imaging - image may shift or blur',
    significant: 'significant impact on stereo imaging - image will be noticeably skewed'
  }[data.overall_imaging_impact];

  let summary = `Stereo measurements show ${ratingDescription}, with ${imagingDescription}.`;

  if (data.worst_band) {
    summary += ` Worst asymmetry in ${data.worst_band.band_name} band (${data.worst_band.level_deviation_db.toFixed(1)} dB deviation, ${data.worst_band.deviation_percentage.toFixed(1)}%).`;
  }

  return summary;
}

/** Severity of a band's symmetry rating. */
const RATING_SEVERITY: Record<SymmetryRating, Severity> = {
  excellent: 'negligible',
  good: 'minor',
  fair: 'moderate',
  poor: 'significant'
};

/** Severity of a band's imaging impact. */
const IMPACT_SEVERITY: Record<ImagingImpact, Severity> = {
  none: 'negligible',
  minor: 'minor',
  moderate: 'moderate',
  significant: 'significant'
};

/**
 * Generate recommendations based on symmetry analysis
 */
function generateRecommendations(data: LRSymmetryData): Recommendation[] {
  const recommendations: Recommendation[] = [];

  // Priority 1: Significant asymmetry requiring placement fix
  if (data.overall_rating === 'poor' || data.overall_imaging_impact === 'significant') {
    recommendations.push({
      finding: `Significant L/R asymmetry (${data.overall_rating} symmetry, ${data.overall_imaging_impact} imaging impact)`,
      action: 'Check speaker positioning and room boundaries - significant L/R asymmetry detected',
      expected_impact: 'Symmetric placement can reduce deviation to <2 dB, improving stereo imaging',
      severity: 'significant',
      priority: 1,
      fixability: 'placement',
      category: 'lr_symmetry'
    });
  }

  // Priority 2: Specific band issues
  if (data.worst_band && data.worst_band.level_deviation_db > LR_DEVIATION_DB.good) {
    const band = data.worst_band;
    recommendations.push({
      finding: `${band.band_name} L/R level deviation of ${band.level_deviation_db.toFixed(1)} dB`,
      action: `Check the ${band.band_name} asymmetry (${band.level_deviation_db.toFixed(1)} dB) for boundary reflections or speaker toe-in differences`,
      expected_impact: `Improving ${band.band_name} symmetry will center stereo image`,
      severity: RATING_SEVERITY[band.rating],
      priority: 2,
      fixability: 'placement',
      category: 'lr_symmetry'
    });
  }

  // Priority 3: Fair symmetry suggesting fine-tuning
  if (data.overall_rating === 'fair' && data.overall_imaging_impact === 'moderate') {
    recommendations.push({
      finding: 'Moderate L/R asymmetry',
      action: 'Fine-tune speaker positioning - asymmetry is moderate but correctable',
      expected_impact: 'Symmetric placement can improve imaging clarity',
      severity: 'moderate',
      priority: 3,
      fixability: 'placement',
      category: 'lr_symmetry'
    });
  }

  // Priority 4: Range differences suggesting room treatment
  const highRangeBands = data.band_symmetry.filter(
    b => b.range_deviation_db > LR_RANGE_DIFFERENCE_DB.minor && b.imaging_impact !== 'none'
  );

  if (highRangeBands.length > 0) {
    const bandNames = highRangeBands.map(b => b.band_name).join(', ');
    recommendations.push({
      finding: `L/R band-range asymmetry in ${bandNames}`,
      action: `Consider room treatment to reduce reflections - band-range asymmetry in ${bandNames}`,
      expected_impact: 'Symmetric room treatment can reduce the left/right range difference by 3-6 dB',
      severity: worstSeverity(highRangeBands.map(b => IMPACT_SEVERITY[b.imaging_impact])),
      priority: 4,
      fixability: 'treatment',
      category: 'lr_symmetry'
    });
  }

  return recommendations;
}

/**
 * Determine overall severity from symmetry analysis
 */
function determineSeverity(data: LRSymmetryData): Severity {
  if (data.overall_rating === 'poor' || data.overall_imaging_impact === 'significant') {
    return 'significant';
  }

  if (data.overall_rating === 'fair' || data.overall_imaging_impact === 'moderate') {
    return 'moderate';
  }

  if (data.overall_rating === 'good' || data.overall_imaging_impact === 'minor') {
    return 'minor';
  }

  return 'negligible';
}

/**
 * Interpret L/R symmetry with tiered deviation ratings
 *
 * Analyzes stereo channel symmetry across frequency bands:
 * - Bass: 60-200 Hz
 * - Midrange: 200-2000 Hz
 * - Upper Midrange: 2000-6000 Hz
 * - Treble: 6000-20000 Hz
 *
 * Rating thresholds:
 * - <1 dB deviation = excellent
 * - 1-2 dB = good
 * - 2-3 dB = fair
 * - >3 dB = poor
 *
 * Imaging impact thresholds:
 * - <1 dB level AND <2 dB range difference = none
 * - <2 dB level AND <4 dB range difference = minor
 * - <3 dB level AND <6 dB range difference = moderate
 * - otherwise = significant
 */
export function interpretLRSymmetry(
  left: FrequencyResponseData,
  right: FrequencyResponseData
): InterpretedResult<LRSymmetryData> {
  // Frequency bands per RESEARCH.md
  const bands = [
    { name: 'Bass', range: [60, 200] as [number, number] },
    { name: 'Midrange', range: [200, 2000] as [number, number] },
    { name: 'Upper Midrange', range: [2000, 6000] as [number, number] },
    { name: 'Treble', range: [6000, 20000] as [number, number] }
  ];

  const bandSymmetry: BandSymmetry[] = bands.map(band => {
    const leftStats = bandStats(left, band.range);
    const rightStats = bandStats(right, band.range);

    const levelDeviation = channelDeviation(left, right, band.range).level_offset_db;
    const rangeDeviation = Math.abs(leftStats.range_db - rightStats.range_db);
    const deviationPercentage = calculateDeviationPercentage(leftStats.average_db, rightStats.average_db);

    const rating = rateSymmetry(levelDeviation);
    const imagingImpact = assessImagingImpact(levelDeviation, rangeDeviation);

    return {
      band_name: band.name,
      frequency_range_hz: band.range,
      left_avg_db: leftStats.average_db,
      left_range_db: leftStats.range_db,
      right_avg_db: rightStats.average_db,
      right_range_db: rightStats.range_db,
      level_deviation_db: levelDeviation,
      range_deviation_db: rangeDeviation,
      deviation_percentage: deviationPercentage,
      rating,
      imaging_impact: imagingImpact
    };
  });

  // Calculate overall rating (worst band drives overall)
  const ratings: SymmetryRating[] = ['excellent', 'good', 'fair', 'poor'];
  const worstRating = bandSymmetry.reduce((worst, band) => {
    const worstIndex = ratings.indexOf(worst);
    const bandIndex = ratings.indexOf(band.rating);
    return bandIndex > worstIndex ? band.rating : worst;
  }, 'excellent' as SymmetryRating);

  // Calculate overall imaging impact (worst band drives overall)
  const impacts: ImagingImpact[] = ['none', 'minor', 'moderate', 'significant'];
  const worstImpact = bandSymmetry.reduce((worst, band) => {
    const worstIndex = impacts.indexOf(worst);
    const bandIndex = impacts.indexOf(band.imaging_impact);
    return bandIndex > worstIndex ? band.imaging_impact : worst;
  }, 'none' as ImagingImpact);

  // Find worst band
  const worstBand = bandSymmetry.reduce((worst, band) => {
    if (!worst) return band;
    return band.level_deviation_db > worst.level_deviation_db ? band : worst;
  }, null as BandSymmetry | null);

  // Calculate asymmetry score (0-1, normalized from deviation percentage)
  const avgDeviationPercentage =
    bandSymmetry.reduce((sum, b) => sum + b.deviation_percentage, 0) / bandSymmetry.length;
  const asymmetryScore = Math.min(1, avgDeviationPercentage / 100);

  const data: LRSymmetryData = {
    overall_rating: worstRating,
    overall_imaging_impact: worstImpact,
    asymmetry_score: asymmetryScore,
    band_symmetry: bandSymmetry,
    worst_band: worstBand
  };

  const summary = generateSummary(data);
  const recommendations = generateRecommendations(data);
  const severity = determineSeverity(data);

  // Confidence is high if we have sufficient data points in all bands
  const hasGoodCoverage = bandSymmetry.every(
    b => left.frequencies_hz.filter(f => f >= b.frequency_range_hz[0] && f <= b.frequency_range_hz[1]).length > 10
  );
  const confidence: ConfidenceLevel = hasGoodCoverage ? 'high' : 'medium';

  return {
    data,
    summary,
    recommendations,
    severity,
    confidence
  };
}
