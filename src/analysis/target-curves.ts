/**
 * Target curve comparison (flat, Harman, B&K, studio monitor, custom).
 * Grades by largest deviation per band and overall (so opposing swings never
 * cancel out in an average, and uneven frequency grids don't bias RMS).
 * Never recommends level adjustments or EQ boosts into nulls.
 */

import type { FrequencyResponseData } from "./types.js";

export type BuiltinTargetType = "flat" | "harman" | "bk_house" | "studio_monitor";

export interface TargetPoint {
  frequency_hz: number;
  level_db: number;
}

export interface TargetCurve {
  name: string;
  description: string;
  points: TargetPoint[];
}

export const BUILTIN_TARGETS: Record<BuiltinTargetType, TargetCurve> = {
  flat: {
    name: "Flat",
    description: "Flat 0 dB reference from 20 Hz to 20 kHz",
    points: [
      { frequency_hz: 20, level_db: 0 },
      { frequency_hz: 20000, level_db: 0 },
    ],
  },
  studio_monitor: {
    name: "Studio Monitor (Nearfield)",
    description: "Flat 20 Hz–10 kHz with gentle -1.5 dB rolloff to 20 kHz",
    points: [
      { frequency_hz: 20, level_db: 0 },
      { frequency_hz: 10000, level_db: 0 },
      { frequency_hz: 20000, level_db: -1.5 },
    ],
  },
  bk_house: {
    name: "B&K House Curve",
    description: "Brüel & Kjær in-room listening curve (+3 dB bass to -3 dB treble)",
    points: [
      { frequency_hz: 20, level_db: 3.0 },
      { frequency_hz: 100, level_db: 2.0 },
      { frequency_hz: 1000, level_db: 0.0 },
      { frequency_hz: 10000, level_db: -2.0 },
      { frequency_hz: 20000, level_db: -3.0 },
    ],
  },
  harman: {
    name: "Harman Target",
    description: "Harman in-room preference curve (+5 dB sub-bass shelving down to -3 dB treble)",
    points: [
      { frequency_hz: 20, level_db: 5.0 },
      { frequency_hz: 50, level_db: 4.5 },
      { frequency_hz: 100, level_db: 3.0 },
      { frequency_hz: 200, level_db: 1.5 },
      { frequency_hz: 1000, level_db: 0.0 },
      { frequency_hz: 10000, level_db: -2.0 },
      { frequency_hz: 20000, level_db: -3.0 },
    ],
  },
};

export type DeviationGrade = "excellent" | "good" | "acceptable" | "needs_work" | "poor";

export interface TargetBandDeviation {
  band: string;
  range_hz: [number, number];
  mean_deviation_db: number;
  max_deviation_db: number;
  grade: DeviationGrade;
}

export interface WorstTargetDeviation {
  frequency_hz: number;
  deviation_db: number;
  type: "peak" | "null";
}

export interface TargetComparisonResult {
  status: "evaluated" | "cannot_evaluate";
  reason?: string;
  target_name: string;
  alignment_offset_db?: number;
  evaluation_range_hz?: [number, number];
  overall_max_deviation_db?: number;
  overall_grade?: DeviationGrade;
  by_band?: TargetBandDeviation[];
  bands_not_evaluated?: string[];
  worst_deviations?: WorstTargetDeviation[];
}

const EVAL_BANDS: ReadonlyArray<readonly [string, number, number]> = [
  ["sub-bass", 20, 60],
  ["bass", 60, 250],
  ["low-mid", 250, 500],
  ["mid", 500, 2000],
  ["high-mid", 2000, 6000],
  ["treble", 6000, 20000],
];

const round = (v: number, p = 1) => Math.round(v * 10 ** p) / 10 ** p;

function gradeDeviation(absMaxDb: number): DeviationGrade {
  if (absMaxDb <= 2) return "excellent";
  if (absMaxDb <= 4) return "good";
  if (absMaxDb <= 6) return "acceptable";
  if (absMaxDb <= 10) return "needs_work";
  return "poor";
}

export function interpolateTarget(target: TargetCurve, freqHz: number): number {
  const pts = target.points;
  if (pts.length === 0) return 0;
  if (freqHz <= pts[0].frequency_hz) return pts[0].level_db;
  if (freqHz >= pts[pts.length - 1].frequency_hz) return pts[pts.length - 1].level_db;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    if (freqHz >= p0.frequency_hz && freqHz <= p1.frequency_hz) {
      const span = Math.log10(p1.frequency_hz / p0.frequency_hz);
      const t = span > 0 ? Math.log10(freqHz / p0.frequency_hz) / span : 0;
      return p0.level_db + t * (p1.level_db - p0.level_db);
    }
  }
  return pts[pts.length - 1].level_db;
}

export function compareToTargetCurve(
  fr: FrequencyResponseData,
  target: TargetCurve,
  options: {
    alignmentRangeHz?: [number, number];
    evaluationRangeHz?: [number, number];
  } = {},
): TargetComparisonResult {
  const alignRange = options.alignmentRangeHz ?? [500, 2000];
  const evalRange = options.evaluationRangeHz ?? [20, 20000];

  const valid: Array<{ f: number; db: number }> = [];
  for (let i = 0; i < Math.min(fr.frequencies_hz.length, fr.spl_db.length); i++) {
    const f = fr.frequencies_hz[i];
    const db = fr.spl_db[i];
    if (Number.isFinite(f) && f > 0 && Number.isFinite(db)) {
      valid.push({ f, db });
    }
  }
  if (valid.length === 0) {
    return {
      status: "cannot_evaluate",
      reason: "Measurement contains no valid frequency response points.",
      target_name: target.name,
    };
  }

  // Alignment offset: average (target - measured) in alignment band, fallback to all points
  const inAlign = valid.filter((p) => p.f >= alignRange[0] && p.f <= alignRange[1]);
  const refPts = inAlign.length > 0 ? inAlign : valid;
  let offsetSum = 0;
  for (const p of refPts) offsetSum += interpolateTarget(target, p.f) - p.db;
  const alignmentOffset = offsetSum / refPts.length;

  const evalPts = valid.filter((p) => p.f >= evalRange[0] && p.f <= evalRange[1]);
  if (evalPts.length === 0) {
    return {
      status: "cannot_evaluate",
      reason: `No measurement points inside evaluation range ${evalRange[0]}–${evalRange[1]} Hz.`,
      target_name: target.name,
    };
  }

  const deviations = evalPts.map((p) => ({
    frequency: p.f,
    deviation: p.db + alignmentOffset - interpolateTarget(target, p.f),
  }));

  let overallMaxAbs = 0;
  for (const d of deviations) {
    if (Math.abs(d.deviation) > overallMaxAbs) overallMaxAbs = Math.abs(d.deviation);
  }

  const byBand: TargetBandDeviation[] = [];
  const bandsNotEvaluated: string[] = [];

  for (const [band, low, high] of EVAL_BANDS) {
    const pts = deviations.filter((d) => d.frequency >= low && d.frequency < high);
    if (pts.length === 0) {
      bandsNotEvaluated.push(band);
      continue;
    }
    let sum = 0;
    let maxSigned = 0;
    for (const d of pts) {
      sum += d.deviation;
      if (Math.abs(d.deviation) > Math.abs(maxSigned)) maxSigned = d.deviation;
    }
    byBand.push({
      band,
      range_hz: [low, high],
      mean_deviation_db: round(sum / pts.length, 1),
      max_deviation_db: round(maxSigned, 1),
      grade: gradeDeviation(Math.abs(maxSigned)),
    });
  }

  // Contiguous worst features (≥ 1 dB from target)
  const features: Array<{ frequency: number; deviation: number }> = [];
  let current: { frequency: number; deviation: number } | null = null;
  for (const pt of deviations) {
    if (Math.abs(pt.deviation) < 1) {
      current = null;
      continue;
    }
    if (current && Math.sign(current.deviation) === Math.sign(pt.deviation)) {
      if (Math.abs(pt.deviation) > Math.abs(current.deviation)) {
        current.frequency = pt.frequency;
        current.deviation = pt.deviation;
      }
    } else {
      current = { ...pt };
      features.push(current);
    }
  }
  const worstDeviations: WorstTargetDeviation[] = features
    .sort((a, b) => Math.abs(b.deviation) - Math.abs(a.deviation))
    .slice(0, 5)
    .map((d) => ({
      frequency_hz: Math.round(d.frequency),
      deviation_db: round(d.deviation, 1),
      type: d.deviation > 0 ? "peak" : "null",
    }));

  return {
    status: "evaluated",
    target_name: target.name,
    alignment_offset_db: round(alignmentOffset, 2),
    evaluation_range_hz: evalRange,
    overall_max_deviation_db: round(overallMaxAbs, 1),
    overall_grade: gradeDeviation(overallMaxAbs),
    by_band: byBand,
    bands_not_evaluated: bandsNotEvaluated,
    worst_deviations: worstDeviations,
  };
}
