/**
 * Left/Right Symmetry Assessment.
 * Separates broadband level offset (fixable with monitor gain trim) from
 * frequency-dependent acoustic asymmetry (placement/boundary mismatch).
 * Reports bands not shared by both channels under `bands_not_compared` and
 * never invents meaningless percentage asymmetry scores.
 */

import type { ConfidenceLevel, FrequencyResponseData, Severity } from "../analysis/types.js";

export type SymmetryRating = "excellent" | "good" | "fair" | "poor";
export type ImagingImpact = "none" | "minor" | "moderate" | "significant";

export interface BandSymmetry {
  band: string;
  range_hz: [number, number];
  left_mean_db: number;
  right_mean_db: number;
  level_deviation_db: number;
  deviation_after_offset_db: number;
  max_point_diff_after_offset_db: number;
  rating_after_offset: SymmetryRating;
  imaging_impact: ImagingImpact;
}

export interface LRSymmetryResult {
  status: "assessed" | "cannot_assess";
  reason?: string;
  overall_rating?: SymmetryRating;
  overall_imaging_impact?: ImagingImpact;
  level_offset?: {
    /** Left minus Right in dB (positive = Left louder). */
    offset_db: number;
    louder: "left" | "right" | "neither";
    trim_recommended: boolean;
  };
  frequency_dependent?: {
    rating: SymmetryRating;
    imaging_impact: ImagingImpact;
    worst_band: BandSymmetry | null;
  };
  band_symmetry: BandSymmetry[];
  bands_not_compared: string[];
  severity: Severity;
  confidence: ConfidenceLevel;
  summary: string;
  recommendations: string[];
}

const SYMMETRY_BANDS: ReadonlyArray<readonly [string, number, number]> = [
  ["sub-bass", 20, 60],
  ["bass", 60, 250],
  ["low-mid", 250, 500],
  ["mid", 500, 2000],
  ["high-mid", 2000, 6000],
  ["treble", 6000, 20000],
];

const round = (v: number, p = 2) => Math.round(v * 10 ** p) / 10 ** p;

function rateSymmetry(absDb: number): SymmetryRating {
  if (absDb <= 1.0) return "excellent";
  if (absDb <= 2.0) return "good";
  if (absDb <= 3.5) return "fair";
  return "poor";
}

function assessImaging(absDb: number, maxPointDb: number): ImagingImpact {
  if (absDb <= 1.0 && maxPointDb <= 2.5) return "none";
  if (absDb <= 2.0 && maxPointDb <= 4.0) return "minor";
  if (absDb <= 3.5) return "moderate";
  return "significant";
}

function interpolate(freqs: number[], spl: number[], hz: number): number | null {
  if (freqs.length < 2 || hz < freqs[0] || hz > freqs[freqs.length - 1]) return null;
  let lo = 0;
  let hi = freqs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (freqs[mid] <= hz) lo = mid;
    else hi = mid;
  }
  const span = Math.log2(freqs[hi] / freqs[lo]);
  const t = span > 0 ? Math.log2(hz / freqs[lo]) / span : 0;
  return spl[lo] + t * (spl[hi] - spl[lo]);
}

function worstOf<T>(order: readonly T[], values: T[]): T {
  return values.reduce((w, v) => (order.indexOf(v) > order.indexOf(w) ? v : w), order[0]);
}

export function assessLRSymmetry(
  left: FrequencyResponseData,
  right: FrequencyResponseData,
): LRSymmetryResult {
  if (left.frequencies_hz.length < 2 || right.frequencies_hz.length < 2) {
    return {
      status: "cannot_assess",
      reason: "Left or right measurement has insufficient frequency data.",
      band_symmetry: [],
      bands_not_compared: SYMMETRY_BANDS.map(([b]) => b),
      severity: "negligible",
      confidence: "uncertain",
      summary: "L/R symmetry could not be assessed because frequency response data is missing.",
      recommendations: [],
    };
  }

  const commonLow = Math.max(left.frequencies_hz[0], right.frequencies_hz[0]);
  const commonHigh = Math.min(
    left.frequencies_hz[left.frequencies_hz.length - 1],
    right.frequencies_hz[right.frequencies_hz.length - 1],
  );
  if (commonHigh <= commonLow) {
    return {
      status: "cannot_assess",
      reason: "Left and right measurements have no overlapping frequency range.",
      band_symmetry: [],
      bands_not_compared: SYMMETRY_BANDS.map(([b]) => b),
      severity: "negligible",
      confidence: "uncertain",
      summary: "L/R symmetry could not be assessed — no frequency overlap between L and R.",
      recommendations: [],
    };
  }

  // Evaluate on shared 24-PPO log grid
  const octaves = Math.log2(commonHigh / commonLow);
  const gridN = Math.max(8, Math.min(1000, Math.round(octaves * 24) + 1));
  const freqs: number[] = [];
  const lVals: number[] = [];
  const rVals: number[] = [];
  const diffs: number[] = [];

  for (let k = 0; k < gridN; k++) {
    const hz = commonLow * Math.pow(commonHigh / commonLow, k / (gridN - 1));
    const lv = interpolate(left.frequencies_hz, left.spl_db, hz);
    const rv = interpolate(right.frequencies_hz, right.spl_db, hz);
    if (lv !== null && rv !== null && Number.isFinite(lv) && Number.isFinite(rv)) {
      freqs.push(hz);
      lVals.push(lv);
      rVals.push(rv);
      diffs.push(lv - rv);
    }
  }

  // Broadband offset: median diff in 500–2000 Hz if covered, else overall median
  const midDiffs = diffs.filter((_, i) => freqs[i] >= 500 && freqs[i] <= 2000);
  const offsetSource = midDiffs.length >= 6 ? midDiffs : diffs;
  const sortedOff = [...offsetSource].sort((a, b) => a - b);
  const offsetDb =
    sortedOff.length > 0
      ? sortedOff[sortedOff.length >> 1]
      : 0;

  const bandSymmetry: BandSymmetry[] = [];
  const bandsNotCompared: string[] = [];

  for (const [band, bLow, bHigh] of SYMMETRY_BANDS) {
    // Require at least half the band's log span covered
    const covLow = Math.max(commonLow, bLow);
    const covHigh = Math.min(commonHigh, bHigh);
    const bandOct = Math.log2(bHigh / bLow);
    const covOct = covHigh > covLow ? Math.log2(covHigh / covLow) : 0;
    const idxs: number[] = [];
    for (let i = 0; i < freqs.length; i++) {
      if (freqs[i] >= bLow && freqs[i] < bHigh) idxs.push(i);
    }
    if (idxs.length < 3 || covOct < bandOct * 0.5) {
      bandsNotCompared.push(band);
      continue;
    }

    let sumL = 0;
    let sumR = 0;
    let maxPtAfter = 0;
    for (const i of idxs) {
      sumL += lVals[i];
      sumR += rVals[i];
      maxPtAfter = Math.max(maxPtAfter, Math.abs(diffs[i] - offsetDb));
    }
    const meanL = sumL / idxs.length;
    const meanR = sumR / idxs.length;
    const levelDev = Math.abs(meanL - meanR);
    const devAfter = Math.abs(meanL - meanR - offsetDb);

    bandSymmetry.push({
      band,
      range_hz: [bLow, bHigh],
      left_mean_db: round(meanL, 2),
      right_mean_db: round(meanR, 2),
      level_deviation_db: round(levelDev, 2),
      deviation_after_offset_db: round(devAfter, 2),
      max_point_diff_after_offset_db: round(maxPtAfter, 2),
      rating_after_offset: rateSymmetry(devAfter),
      imaging_impact: assessImaging(devAfter, maxPtAfter),
    });
  }

  if (bandSymmetry.length === 0) {
    return {
      status: "cannot_assess",
      reason: "Left and right do not share sufficient coverage in any standard band.",
      band_symmetry: [],
      bands_not_compared: bandsNotCompared,
      severity: "negligible",
      confidence: "low",
      summary: "L/R symmetry could not be assessed across standard frequency bands.",
      recommendations: [],
    };
  }

  const ratingOrder: SymmetryRating[] = ["excellent", "good", "fair", "poor"];
  const impactOrder: ImagingImpact[] = ["none", "minor", "moderate", "significant"];

  const rawWorstRating = worstOf(
    ratingOrder,
    bandSymmetry.map((b) => rateSymmetry(b.level_deviation_db)),
  );
  const fdRating = worstOf(
    ratingOrder,
    bandSymmetry.map((b) => b.rating_after_offset),
  );
  const fdImpact = worstOf(
    impactOrder,
    bandSymmetry.map((b) => b.imaging_impact),
  );
  const worstBand = bandSymmetry.reduce((w, b) =>
    b.deviation_after_offset_db > w.deviation_after_offset_db ? b : w,
  );

  const trimRecommended = Math.abs(offsetDb) >= 0.8;
  const recommendations: string[] = [];
  if (trimRecommended) {
    const louder = offsetDb > 0 ? "Left" : "Right";
    recommendations.push(
      `${louder} monitor is ${Math.abs(round(offsetDb, 1))} dB louder broadband — level-match L and R gain trim before evaluating room asymmetry.`,
    );
  }
  if (fdRating === "poor" || fdRating === "fair") {
    recommendations.push(
      `Frequency-dependent L/R mismatch is largest in ${worstBand.band} (${worstBand.deviation_after_offset_db} dB mean, ${worstBand.max_point_diff_after_offset_db} dB peak after level offset). Check symmetric speaker-to-side-wall distances, toe-in angles, and nearby reflective/absorptive asymmetries.`,
    );
  }

  const severity: Severity =
    fdRating === "poor" || Math.abs(offsetDb) >= 3
      ? "significant"
      : fdRating === "fair" || trimRecommended
        ? "moderate"
        : fdRating === "good"
          ? "minor"
          : "negligible";

  const summary =
    `L/R symmetry after level offset (${round(offsetDb, 1)} dB): ${fdRating} ` +
    `(worst band: ${worstBand.band} at ${worstBand.deviation_after_offset_db} dB mean / ${worstBand.max_point_diff_after_offset_db} dB peak).` +
    (bandsNotCompared.length > 0
      ? ` Bands not compared: ${bandsNotCompared.join(", ")}.`
      : "");

  return {
    status: "assessed",
    overall_rating: rawWorstRating,
    overall_imaging_impact: fdImpact,
    level_offset: {
      offset_db: round(offsetDb, 2),
      louder: offsetDb > 0.1 ? "left" : offsetDb < -0.1 ? "right" : "neither",
      trim_recommended: trimRecommended,
    },
    frequency_dependent: {
      rating: fdRating,
      imaging_impact: fdImpact,
      worst_band: worstBand,
    },
    band_symmetry: bandSymmetry,
    bands_not_compared: bandsNotCompared,
    severity,
    confidence: bandsNotCompared.length === 0 ? "high" : "medium",
    summary,
    recommendations,
  };
}
