/**
 * Genelec GLM / DSP Room-Correction Transparency Analysis.
 * Compares pre-DSP vs post-DSP measurements to explain clearly what DSP fixed
 * (modal peaks) versus what physics prevents DSP from fixing (SBIR & modal nulls).
 */

import type { FrequencyResponseData } from "../analysis/types.js";
import { compareSpectra, detectPeaksAndNulls } from "../analysis/spectrum.js";

export interface GlmComparisonResult {
  dsp_system: string;
  comparison_summary: {
    common_range_hz: [number, number] | null;
    level_offset_db: number | null;
    verdict: string;
    verdict_reason: string;
  };
  peaks_tamed: Array<{
    frequency_hz: number;
    pre_deviation_db: number;
    post_deviation_db: number;
    reduction_db: number;
  }>;
  persistent_nulls_unfixable_by_dsp: Array<{
    frequency_hz: number;
    pre_deviation_db: number;
    post_deviation_db: number;
    q_factor: number | null;
    likely_mechanism: string;
    physical_fix: string;
  }>;
  /** Nulls found only after DSP: no pre-DSP baseline exists to compare against. */
  new_nulls_after_dsp: Array<{
    frequency_hz: number;
    post_deviation_db: number;
    q_factor: number | null;
    likely_cause: string;
  }>;
  remaining_peaks: Array<{
    frequency_hz: number;
    deviation_db: number;
    severity: string;
  }>;
  recommendations: string[];
}

const SPEED_OF_SOUND = 343;
const round = (v: number, p = 1) => Math.round(v * 10 ** p) / 10 ** p;

export function interpretGlmComparison(
  pre: FrequencyResponseData,
  post: FrequencyResponseData,
  dspSystem = "Genelec GLM",
): GlmComparisonResult {
  if (pre.frequencies_hz.length < 3 || post.frequencies_hz.length < 3) {
    throw new Error(
      "Both pre-calibration and post-calibration measurements must have frequency response data.",
    );
  }

  const preFeatures = detectPeaksAndNulls(pre, { minDeviationDb: 3, maxFeatures: 0 });
  const postFeatures = detectPeaksAndNulls(post, { minDeviationDb: 3, maxFeatures: 0 });
  const comp = compareSpectra(pre, post, { maxPoints: 80 });

  // Match peaks that existed pre-DSP and see how much they shrank
  const peaksTamed: GlmComparisonResult["peaks_tamed"] = [];
  for (const peak of preFeatures.peaks) {
    if (peak.deviation_db < 4) continue;
    const matchedPost = postFeatures.peaks.find(
      (p) => Math.abs(Math.log2(p.frequency_hz / peak.frequency_hz)) <= 1 / 12,
    );
    const postDev = matchedPost ? matchedPost.deviation_db : 0;
    const reduction = peak.deviation_db - postDev;
    if (reduction >= 2.0) {
      peaksTamed.push({
        frequency_hz: peak.frequency_hz,
        pre_deviation_db: peak.deviation_db,
        post_deviation_db: postDev,
        reduction_db: round(reduction, 1),
      });
    }
  }
  peaksTamed.sort((a, b) => b.reduction_db - a.reduction_db);

  // Nulls present both pre and post (DSP cannot fill acoustic cancellation nulls).
  // A post-only null has no baseline, so it is reported separately, never as persistent.
  const persistentNulls: GlmComparisonResult["persistent_nulls_unfixable_by_dsp"] = [];
  const newNulls: GlmComparisonResult["new_nulls_after_dsp"] = [];
  for (const postNull of postFeatures.nulls) {
    if (Math.abs(postNull.deviation_db) < 4.5) continue;
    const matchedPre = preFeatures.nulls.find(
      (n) => Math.abs(Math.log2(n.frequency_hz / postNull.frequency_hz)) <= 1 / 10,
    );
    if (!matchedPre) {
      newNulls.push({
        frequency_hz: postNull.frequency_hz,
        post_deviation_db: postNull.deviation_db,
        q_factor: postNull.q_factor,
        likely_cause:
          "Not present before DSP: check that both measurements used the same mic position, then check whether a DSP filter (e.g. a crossover or notch) created it.",
      });
      continue;
    }
    const quarterWaveM = round(SPEED_OF_SOUND / (4 * postNull.frequency_hz), 2);
    const isSbirBand = postNull.frequency_hz >= 60 && postNull.frequency_hz <= 350;
    persistentNulls.push({
      frequency_hz: postNull.frequency_hz,
      pre_deviation_db: matchedPre.deviation_db,
      post_deviation_db: postNull.deviation_db,
      q_factor: postNull.q_factor,
      likely_mechanism: isSbirBand
        ? `SBIR boundary cancellation (quarter-wavelength ≈ ${quarterWaveM} m) or room-mode pressure null`
        : "Room-mode null or acoustic cancellation",
      physical_fix: isSbirBand
        ? `Move speaker closer to (flush) or further from the boundary at ~${quarterWaveM} m, or add thick porous absorption behind the monitor. Do not boost this null with EQ: filling it costs as much headroom as it is deep and fails at nearby seats.`
        : `Reposition listening position or subwoofer / add broadband bass trapping. Do not attempt to boost this null with EQ.`,
    });
  }
  persistentNulls.sort((a, b) => Math.abs(b.post_deviation_db) - Math.abs(a.post_deviation_db));

  const remainingPeaks = postFeatures.peaks
    .filter((p) => p.deviation_db >= 4)
    .map((p) => ({
      frequency_hz: p.frequency_hz,
      deviation_db: p.deviation_db,
      severity: p.severity,
    }));

  const recommendations: string[] = [];
  if (peaksTamed.length > 0) {
    recommendations.push(
      `${dspSystem} successfully reduced ${peaksTamed.length} resonant peak(s) (largest: ${peaksTamed[0].frequency_hz} Hz cut by ${peaksTamed[0].reduction_db} dB).`,
    );
  }
  if (persistentNulls.length > 0) {
    const worst = persistentNulls[0];
    recommendations.push(
      `Top physical problem DSP cannot fix: ${worst.post_deviation_db} dB null at ${worst.frequency_hz} Hz. ${worst.physical_fix}`,
    );
  }
  if (newNulls.length > 0) {
    newNulls.sort((a, b) => a.post_deviation_db - b.post_deviation_db);
    recommendations.push(
      `${newNulls.length} null(s) appear only after ${dspSystem} (deepest: ${newNulls[0].post_deviation_db} dB at ${newNulls[0].frequency_hz} Hz). ${newNulls[0].likely_cause}`,
    );
  }
  if (remainingPeaks.length > 0) {
    recommendations.push(
      `${remainingPeaks.length} peak(s) ≥ 4 dB remain after ${dspSystem} (largest: +${remainingPeaks[0].deviation_db} dB at ${remainingPeaks[0].frequency_hz} Hz) — check filter headroom or room placement before re-calibrating.`,
    );
  }
  if (recommendations.length === 0) {
    recommendations.push(
      `Post-${dspSystem} response has no major remaining peaks, persistent nulls or new nulls above threshold.`,
    );
  }

  return {
    dsp_system: dspSystem,
    comparison_summary: {
      common_range_hz: comp.common_range_hz,
      level_offset_db: comp.level_offset_db,
      verdict: comp.verdict,
      verdict_reason: comp.verdict_reason,
    },
    peaks_tamed: peaksTamed,
    persistent_nulls_unfixable_by_dsp: persistentNulls,
    new_nulls_after_dsp: newNulls,
    remaining_peaks: remainingPeaks,
    recommendations,
  };
}
