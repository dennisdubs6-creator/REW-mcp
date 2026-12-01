/**
 * L/R Symmetry Interpretation
 *
 * Analyzes stereo channel symmetry with tiered deviation ratings
 * and imaging impact assessment (ANLZ-03).
 */

import type { FrequencyResponseData, ConfidenceLevel, Severity } from '../types/index.js';
import { bandStats, broadbandLevelOffset, sharedBand } from '../analysis/band-stats.js';
import {
  DEFAULT_TRANSITION_FREQUENCY_HZ,
  FREQUENCY_RANGES,
  LR_DEVIATION_DB,
  LR_LEVEL_TRIM_MIN_DB,
  LR_RANGE_DIFFERENCE_DB,
  type FrequencyRange,
  worstSeverity
} from '../analysis/rules.js';
import type { CannotAssess } from '../types/availability.js';
import type { InterpretedResult, LRLevelOffset, Recommendation } from './types.js';

export type SymmetryRating = 'excellent' | 'good' | 'fair' | 'poor';
export type ImagingImpact = 'none' | 'minor' | 'moderate' | 'significant';

export interface BandSymmetry {
  band_name: string;
  /** The part of the band both channels cover, which the figures are for. */
  frequency_range_hz: [number, number];
  left_avg_db: number;
  /** Band range (max − min SPL) of the left channel. */
  left_range_db: number;
  right_avg_db: number;
  right_range_db: number;
  level_deviation_db: number;
  /** |mean(left) − mean(right) − broadband offset|: the band's deviation once the level offset is taken out. */
  deviation_after_offset_db: number;
  /** |left range − right range|. */
  range_deviation_db: number;
  rating: SymmetryRating;
  imaging_impact: ImagingImpact;
}


export interface LRSymmetryData {
  overall_rating: SymmetryRating;
  overall_imaging_impact: ImagingImpact;
  /** The bands both channels cover enough of to compare (`BAND_COVERAGE`). */
  band_symmetry: BandSymmetry[];
  /** The bands left out because the channels share too little data in them. */
  bands_not_compared: Array<{ band_name: string; frequency_range_hz: [number, number] }>;
  worst_band: BandSymmetry | null;
  /**
   * The broadband level offset (median of left − right over 60 Hz–20 kHz),
   * which a level trim corrects.
   */
  level_offset: {
    /** Left − right, dB: positive when left is louder. */
    offset_db: number;
    louder: 'left' | 'right' | 'neither';
    /** True at and above 1 dB: the recommendations include a level trim. */
    trim_recommended: boolean;
  };
  /**
   * What remains once the level offset is taken out: the frequency-dependent
   * asymmetry, which placement or the room produces and a trim does not correct.
   */
  frequency_dependent: {
    rating: SymmetryRating;
    imaging_impact: ImagingImpact;
    worst_band: BandSymmetry | null;
  };
}

/** The symmetry interpretation of a pair, or why it could not be assessed. */
export type LRSymmetryInterpretation =
  | (InterpretedResult<LRSymmetryData> & {
      /** Which bands were left out and why; absent when every band was compared. */
      not_compared?: string;
    })
  | (Omit<InterpretedResult<CannotAssess>, 'severity'> & { severity: 'cannot_assess'; not_compared: string });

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

/** "Midrange (200-2000 Hz), Treble (6000-20000 Hz)" */
function listBands(bands: Array<{ band_name: string; frequency_range_hz: [number, number] }>): string {
  return bands.map(b => `${b.band_name} (${b.frequency_range_hz[0]}-${b.frequency_range_hz[1]} Hz)`).join(', ');
}

/** Where an offset was seen: only a pair compared in every band has one across the range. */
function acrossCompared(data: LRSymmetryData): string {
  return data.bands_not_compared.length === 0
    ? 'across the range'
    : `across the part compared (${data.band_symmetry.map(b => b.band_name).join(', ')})`;
}

/**
 * Generate plain language summary for L/R symmetry
 */
function generateSummary(data: LRSymmetryData): string {
  const ratingDescription = {
    excellent: 'an excellent L/R level match',
    good: 'a good L/R level match with minor deviations',
    fair: 'a fair L/R level match with noticeable deviations',
    poor: 'a poor L/R level match with significant deviations'
  }[data.overall_rating];

  const imagingDescription = {
    none: 'minimal impact on stereo imaging',
    minor: 'minor impact on stereo imaging',
    moderate: 'moderate impact on stereo imaging - image may shift or blur',
    significant: 'significant impact on stereo imaging - image will be noticeably skewed'
  }[data.overall_imaging_impact];

  let summary = `Stereo measurements show ${ratingDescription}, with ${imagingDescription}.`;

  if (data.worst_band) {
    summary += ` Largest level deviation in ${data.worst_band.band_name} band (${data.worst_band.level_deviation_db.toFixed(1)} dB deviation).`;
  }

  const offset = data.level_offset;
  if (offset.trim_recommended && offset.louder !== 'neither') {
    summary += ` Most of the level deviation is a broadband offset (${offset.louder} ${Math.abs(offset.offset_db).toFixed(1)} dB louder ${acrossCompared(data)}), which a level trim corrects;` +
      ` the level match that remains is ${data.frequency_dependent.rating}.`;
  }

  // Said whatever the level rating is: a level trim does not change a band range
  const widest = data.band_symmetry.reduce((a, b) => (b.range_deviation_db > a.range_deviation_db ? b : a));
  const rangeImpact = assessImagingImpact(0, widest.range_deviation_db);
  if (rangeImpact !== 'none' && rangeImpact === data.overall_imaging_impact) {
    summary += ` Band-range differences alone give this imaging impact; they are largest in ${widest.band_name} (${widest.range_deviation_db.toFixed(1)} dB).`;
  }

  if (data.bands_not_compared.length > 0) {
    summary += ` ${notComparedReason(data.bands_not_compared)}`;
  }

  return summary;
}

function notComparedReason(bands: LRSymmetryData['bands_not_compared']): string {
  return `Not compared in ${listBands(bands)}: the left and right measurements have too little data in common there.`;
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

/** "the left channel" */
function otherChannel(channel: 'left' | 'right'): 'left' | 'right' {
  return channel === 'left' ? 'right' : 'left';
}

/** Candidate causes of a band's frequency-dependent asymmetry, worded as possibilities. */
function bandAsymmetryCauses(band: BandSymmetry): string {
  return band.frequency_range_hz[1] <= DEFAULT_TRANSITION_FREQUENCY_HZ
    ? "possibly the speakers' different distances to nearby walls, or a room mode that reaches one speaker's position more than the other's"
    : 'possibly a toe-in difference or a reflection on one side only';
}

/**
 * Recommendations: a level trim for a broadband level offset; placement checks
 * only for the asymmetry that remains once the offset is taken out.
 */
function generateRecommendations(data: LRSymmetryData): Recommendation[] {
  const recommendations: Recommendation[] = [];
  const { level_offset: offset, frequency_dependent: fd } = data;
  const offsetDb = Math.abs(offset.offset_db);
  const afterOffset = offset.trim_recommended ? ` after taking out the ${offsetDb.toFixed(1)} dB level offset` : '';

  // A broadband level offset: trim it
  if (offset.trim_recommended && offset.louder !== 'neither') {
    const louder = offset.louder;
    const lrLevelOffset: LRLevelOffset = { offset_db: offset.offset_db, louder };
    recommendations.push({
      finding: `Broadband L/R level offset: ${louder} is ${offsetDb.toFixed(1)} dB louder ${acrossCompared(data)}`,
      action:
        `Trim the ${louder} channel's level down by ${offsetDb.toFixed(1)} dB (or raise the ${otherChannel(louder)} channel by the same) ` +
        'and re-measure. A difference that is the same at all frequencies is a level difference, from the speakers\' gain settings ' +
        'or unequal speaker-to-microphone distances (check both are the same distance from the listening position).',
      expected_impact: `Brings the channels' broadband level within ${LR_LEVEL_TRIM_MIN_DB} dB, centring the stereo image`,
      severity: RATING_SEVERITY[rateSymmetry(offsetDb)],
      priority: recommendations.length + 1,
      fixability: 'settings',
      category: 'lr_symmetry',
      lr_level_offset: lrLevelOffset
    });
  }

  // Significant frequency-dependent asymmetry requiring a placement check. A range
  // difference alone is the band-range finding below.
  if (fd.rating === 'poor') {
    recommendations.push({
      finding: `Significant frequency-dependent L/R asymmetry (${fd.rating} symmetry${afterOffset})`,
      action:
        "Compare the two speakers' placement (distance to the side and front walls, height, toe-in) and re-measure: " +
        `the left/right difference varies with frequency${afterOffset}, which a level trim cannot correct.`,
      expected_impact: 'Symmetric placement can reduce deviation to <2 dB, improving stereo imaging',
      severity: 'significant',
      priority: recommendations.length + 1,
      fixability: 'placement',
      category: 'lr_symmetry'
    });
  }

  // The worst band once the offset is taken out
  const band = fd.worst_band;
  if (band && band.deviation_after_offset_db > LR_DEVIATION_DB.good) {
    const deviation = band.deviation_after_offset_db.toFixed(1);
    recommendations.push({
      finding: `${band.band_name} L/R deviation of ${deviation} dB${afterOffset}`,
      action: `Check the ${band.band_name} asymmetry (${deviation} dB${afterOffset}): ${bandAsymmetryCauses(band)}`,
      expected_impact: `Improving ${band.band_name} symmetry will center stereo image`,
      severity: RATING_SEVERITY[rateSymmetry(band.deviation_after_offset_db)],
      priority: recommendations.length + 1,
      fixability: 'placement',
      category: 'lr_symmetry'
    });
  }

  // Fair frequency-dependent symmetry suggesting fine-tuning
  if (fd.rating === 'fair' && fd.imaging_impact === 'moderate') {
    recommendations.push({
      finding: `Moderate frequency-dependent L/R asymmetry${afterOffset}`,
      action: 'Fine-tune speaker positioning - the frequency-dependent asymmetry is moderate',
      expected_impact: 'Symmetric placement can improve imaging clarity',
      severity: 'moderate',
      priority: recommendations.length + 1,
      fixability: 'placement',
      category: 'lr_symmetry'
    });
  }

  // Range differences: the shape differs between channels
  const highRangeBands = data.band_symmetry.filter(
    b => b.range_deviation_db > LR_RANGE_DIFFERENCE_DB.minor && b.imaging_impact !== 'none'
  );

  if (highRangeBands.length > 0) {
    const bandNames = highRangeBands.map(b => b.band_name).join(', ');
    recommendations.push({
      finding: `L/R band-range asymmetry in ${bandNames}`,
      action:
        `Compare the left and right responses in ${bandNames}: their band ranges differ, so the asymmetry varies with frequency. ` +
        'Possible causes are asymmetric placement or a reflection on one side; symmetric placement or treatment may reduce it',
      expected_impact: 'Symmetric placement or treatment can reduce the left/right range difference',
      severity: worstSeverity(highRangeBands.map(b => IMPACT_SEVERITY[b.imaging_impact])),
      priority: recommendations.length + 1,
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
 * A band is compared over the part of it both channels cover, and left out
 * when that is too little of it; with none left the pair is not assessed.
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
): LRSymmetryInterpretation {
  // Frequency bands per RESEARCH.md
  const bands = [
    { name: 'Bass', range: [60, 200] as [number, number] },
    { name: 'Midrange', range: [200, 2000] as [number, number] },
    { name: 'Upper Midrange', range: [2000, 6000] as [number, number] },
    { name: 'Treble', range: [6000, 20000] as [number, number] }
  ];

  const compared: Array<{ name: string; range: FrequencyRange }> = [];
  const bandsNotCompared: LRSymmetryData['bands_not_compared'] = [];
  for (const { name, range } of bands) {
    const shared = sharedBand(left, right, range);
    if (shared) compared.push({ name, range: shared });
    else bandsNotCompared.push({ band_name: name, frequency_range_hz: range });
  }
  if (compared.length === 0) {
    const reason = `The left and right measurements have too little data in common in every band: ${listBands(bandsNotCompared)}.`;
    return {
      data: { status: 'cannot_assess', reason },
      summary: `L/R symmetry cannot be assessed. ${reason}`,
      recommendations: [],
      severity: 'cannot_assess',
      confidence: 'uncertain',
      not_compared: reason
    };
  }

  const offsetDb = broadbandLevelOffset(left, right, FREQUENCY_RANGES.lr_level_offset) ?? 0;

  const bandSymmetry: BandSymmetry[] = compared.map(band => {
    const leftStats = bandStats(left, band.range);
    const rightStats = bandStats(right, band.range);

    const levelDeviation = Math.abs(leftStats.average_db - rightStats.average_db);
    const deviationAfterOffset = Math.abs(leftStats.average_db - rightStats.average_db - offsetDb);
    const rangeDeviation = Math.abs(leftStats.range_db - rightStats.range_db);

    const rating = rateSymmetry(levelDeviation);
    const imagingImpact = assessImagingImpact(levelDeviation, rangeDeviation);

    return {
      band_name: band.name,
      frequency_range_hz: [band.range[0], band.range[1]],
      left_avg_db: leftStats.average_db,
      left_range_db: leftStats.range_db,
      right_avg_db: rightStats.average_db,
      right_range_db: rightStats.range_db,
      level_deviation_db: levelDeviation,
      deviation_after_offset_db: deviationAfterOffset,
      range_deviation_db: rangeDeviation,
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

  // The same ratings once the broadband offset is taken out
  const fdWorstBand = bandSymmetry.reduce<BandSymmetry | null>(
    (worst, band) => (!worst || band.deviation_after_offset_db > worst.deviation_after_offset_db ? band : worst),
    null
  );
  const fdRating = worstOf(ratings, bandSymmetry.map(b => rateSymmetry(b.deviation_after_offset_db)));
  const fdImpact = worstOf(
    impacts,
    bandSymmetry.map(b => assessImagingImpact(b.deviation_after_offset_db, b.range_deviation_db))
  );

  const data: LRSymmetryData = {
    overall_rating: worstRating,
    overall_imaging_impact: worstImpact,
    band_symmetry: bandSymmetry,
    bands_not_compared: bandsNotCompared,
    worst_band: worstBand,
    level_offset: {
      offset_db: offsetDb,
      louder: offsetDb > 0 ? 'left' : offsetDb < 0 ? 'right' : 'neither',
      trim_recommended: Math.abs(offsetDb) >= LR_LEVEL_TRIM_MIN_DB
    },
    frequency_dependent: {
      rating: fdRating,
      imaging_impact: fdImpact,
      worst_band: fdWorstBand
    }
  };

  const summary = generateSummary(data);
  const recommendations = generateRecommendations(data);
  const severity = determineSeverity(data);

  // Confidence is high if we have sufficient data points in all bands
  const hasGoodCoverage = bandsNotCompared.length === 0 && bandSymmetry.every(
    b => left.frequencies_hz.filter(f => f >= b.frequency_range_hz[0] && f <= b.frequency_range_hz[1]).length > 10
  );
  const confidence: ConfidenceLevel = hasGoodCoverage ? 'high' : 'medium';

  return {
    data,
    summary,
    recommendations,
    severity,
    confidence,
    ...(bandsNotCompared.length > 0 && { not_compared: notComparedReason(bandsNotCompared) })
  };
}

/** The worst of `values` in an order from best to worst. */
function worstOf<T>(order: readonly T[], values: T[]): T {
  return values.reduce((worst, v) => (order.indexOf(v) > order.indexOf(worst) ? v : worst), order[0]);
}
