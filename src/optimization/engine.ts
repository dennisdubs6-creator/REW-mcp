/**
 * Iterative Room Placement Optimization Engine.
 *
 * Enforces one physical change at a time, honest validation before/after, and
 * strict Dec 1 honesty guarantees:
 * - Validating `lr_symmetry` with only a single channel returns `not_measurable`.
 * - A room is marked `well_optimized` ONLY when every supplied dimension (FR,
 *   L/R symmetry if L & R supplied, sub integration if sub supplied) was
 *   actually assessed and meets band-range targets.
 * - Band targets are expressed honestly as range (max - min in dB).
 */

import type { FrequencyResponseData } from "../analysis/types.js";
import { compareSpectra, computeBandStats, detectPeaksAndNulls } from "../analysis/spectrum.js";
import { diagnoseRoom, type PrioritizedIssue } from "../interpretation/room-diagnosis.js";
import { assessLRSymmetry } from "../interpretation/lr-symmetry.js";
import { analyzeSubIntegration } from "../analysis/sub-integration.js";
import type { OptimizationSession } from "../store/session-store.js";

export interface SuccessCriteriaCheck {
  well_optimized: boolean;
  reason: string;
  dimensions: {
    bass_range_20_250_hz: {
      status: "pass" | "fail" | "not_measurable";
      range_db: number | null;
      target_max_range_db: number;
    };
    mid_range_250_2000_hz: {
      status: "pass" | "fail" | "not_measurable";
      range_db: number | null;
      target_max_range_db: number;
    };
    lr_symmetry: {
      status: "pass" | "fail" | "not_supplied" | "not_measurable";
      worst_band_deviation_db?: number;
      target_max_db: number;
    };
    sub_integration: {
      status: "pass" | "fail" | "not_supplied" | "not_measurable";
      phase_quality?: string;
    };
  };
}

export interface ValidationResult {
  status: "improved" | "unchanged" | "regressed" | "not_measurable";
  reason: string;
  target_frequency_hz?: number;
  before_deviation_db?: number | null;
  after_deviation_db?: number | null;
  delta_db?: number | null;
  ready_for_next_issue: boolean;
  overall_comparison?: ReturnType<typeof compareSpectra>;
}

const BASS_TARGET_MAX_RANGE_DB = 10;
const MID_TARGET_MAX_RANGE_DB = 6;
const LR_TARGET_MAX_DB = 2.0;

function bandRange(fr: FrequencyResponseData, lowHz: number, highHz: number): number | null {
  let min = Infinity;
  let max = -Infinity;
  let count = 0;
  for (let i = 0; i < fr.frequencies_hz.length; i++) {
    const f = fr.frequencies_hz[i];
    const db = fr.spl_db[i];
    if (f >= lowHz && f <= highHz && Number.isFinite(db)) {
      if (db < min) min = db;
      if (db > max) max = db;
      count++;
    }
  }
  return count >= 3 ? Math.round((max - min) * 10) / 10 : null;
}

export function checkOptimizationProgress(input: {
  primary: FrequencyResponseData;
  left?: FrequencyResponseData;
  right?: FrequencyResponseData;
  sub?: FrequencyResponseData;
  mainsWithoutSub?: FrequencyResponseData;
}): SuccessCriteriaCheck {
  const bassRange = bandRange(input.primary, 20, 250);
  const midRange = bandRange(input.primary, 250, 2000);

  const bassDim: SuccessCriteriaCheck["dimensions"]["bass_range_20_250_hz"] = {
    status:
      bassRange === null
        ? "not_measurable"
        : bassRange <= BASS_TARGET_MAX_RANGE_DB
          ? "pass"
          : "fail",
    range_db: bassRange,
    target_max_range_db: BASS_TARGET_MAX_RANGE_DB,
  };

  const midDim: SuccessCriteriaCheck["dimensions"]["mid_range_250_2000_hz"] = {
    status:
      midRange === null
        ? "not_measurable"
        : midRange <= MID_TARGET_MAX_RANGE_DB
          ? "pass"
          : "fail",
    range_db: midRange,
    target_max_range_db: MID_TARGET_MAX_RANGE_DB,
  };

  let lrDim: SuccessCriteriaCheck["dimensions"]["lr_symmetry"] = {
    status: "not_supplied",
    target_max_db: LR_TARGET_MAX_DB,
  };
  if (input.left && input.right) {
    const lr = assessLRSymmetry(input.left, input.right);
    if (lr.status === "cannot_assess" || !lr.frequency_dependent?.worst_band) {
      lrDim = { status: "not_measurable", target_max_db: LR_TARGET_MAX_DB };
    } else {
      const worst = lr.frequency_dependent.worst_band.deviation_after_offset_db;
      lrDim = {
        status: worst <= LR_TARGET_MAX_DB ? "pass" : "fail",
        worst_band_deviation_db: worst,
        target_max_db: LR_TARGET_MAX_DB,
      };
    }
  }

  let subDim: SuccessCriteriaCheck["dimensions"]["sub_integration"] = {
    status: "not_supplied",
  };
  if (input.sub) {
    const subRes = analyzeSubIntegration(
      input.mainsWithoutSub ?? input.left ?? input.primary,
      input.sub,
    );
    if (subRes.phase_alignment_quality === "not_measurable") {
      subDim = { status: "not_measurable" };
    } else {
      const pass =
        subRes.phase_alignment_quality === "excellent" ||
        subRes.phase_alignment_quality === "good";
      subDim = {
        status: pass ? "pass" : "fail",
        phase_quality: subRes.phase_alignment_quality,
      };
    }
  }

  // Strictly honest: well_optimized ONLY if bass & mid pass AND any supplied L/R or sub was assessed and passed
  const requiredOk = bassDim.status === "pass" && midDim.status === "pass";
  const lrOk = lrDim.status === "not_supplied" || lrDim.status === "pass";
  const subOk = subDim.status === "not_supplied" || subDim.status === "pass";
  const wellOptimized = requiredOk && lrOk && subOk;

  const failing: string[] = [];
  if (bassDim.status !== "pass") {
    failing.push(`bass 20–250 Hz range (${bassDim.range_db ?? "unmeasured"} dB vs ≤ ${BASS_TARGET_MAX_RANGE_DB} dB max-minus-min)`);
  }
  if (midDim.status !== "pass") {
    failing.push(`mid 250–2000 Hz range (${midDim.range_db ?? "unmeasured"} dB vs ≤ ${MID_TARGET_MAX_RANGE_DB} dB max-minus-min)`);
  }
  if (lrDim.status === "fail" || lrDim.status === "not_measurable") {
    failing.push(`L/R symmetry (${lrDim.status})`);
  }
  if (subDim.status === "fail" || subDim.status === "not_measurable") {
    failing.push(`sub integration (${subDim.status})`);
  }

  return {
    well_optimized: wellOptimized,
    reason: wellOptimized
      ? "All measured bands and supplied L/R / sub checks meet optimization range targets."
      : `Not yet well optimized — needs attention on: ${failing.join("; ")}.`,
    dimensions: {
      bass_range_20_250_hz: bassDim,
      mid_range_250_2000_hz: midDim,
      lr_symmetry: lrDim,
      sub_integration: subDim,
    },
  };
}

export function buildNextRecommendation(
  session: OptimizationSession,
  diagnosis: ReturnType<typeof diagnoseRoom>,
): {
  recommendation: OptimizationSession["active_recommendation"] | null;
  top_issue: PrioritizedIssue | null;
  message: string;
} {
  // Prefer physical fixes before EQ fixes
  const physical = diagnosis.prioritized_issues.filter((i) => !i.eq_correctable);
  const next = physical[0] ?? diagnosis.prioritized_issues[0] ?? null;

  if (!next) {
    session.active_recommendation = undefined;
    return {
      recommendation: null,
      top_issue: null,
      message: "No remaining high-priority acoustic issues detected.",
    };
  }

  const howToVerify =
    next.category === "lr_asymmetry"
      ? "Re-measure BOTH Left and Right channels and run optimize_room validate_adjustment with both L and R measurements (or compare_measurements L vs R)."
      : next.category === "sub_integration"
        ? "Re-measure mains + sub together and compare against the aligned sum around the crossover."
        : `Re-measure the same position (one change only!) and run optimize_room validate_adjustment to check ${next.frequency_hz ?? "target"} Hz.`;

  const rec: NonNullable<OptimizationSession["active_recommendation"]> = {
    id: `rec_${session.history.length + 1}`,
    category: next.category,
    frequency_hz: next.frequency_hz,
    action: next.recommended_fix,
    expected_effect: `Reduce ${next.category} severity at ${next.frequency_hz ?? "affected band"} Hz (currently ${next.magnitude_db ?? "?"} dB).`,
    how_to_verify: howToVerify,
  };
  session.active_recommendation = rec;
  session.updated_at = new Date().toISOString();

  return {
    recommendation: rec,
    top_issue: next,
    message: `Focus on ONE change: ${rec.action}`,
  };
}

export function validateAdjustment(input: {
  category: string;
  targetFrequencyHz?: number;
  before: FrequencyResponseData;
  after: FrequencyResponseData;
  beforeRight?: FrequencyResponseData;
  afterRight?: FrequencyResponseData;
}): ValidationResult {
  // Dec 1 honesty rule: validating lr_symmetry with only one channel is ALWAYS not_measurable
  if (input.category === "lr_symmetry") {
    if (!input.beforeRight || !input.afterRight) {
      return {
        status: "not_measurable",
        reason:
          "Validating lr_symmetry requires BOTH Left and Right measurements before and after the change. A single-channel sweep cannot confirm L/R symmetry improved.",
        ready_for_next_issue: false,
      };
    }
    const beforeLr = assessLRSymmetry(input.before, input.beforeRight);
    const afterLr = assessLRSymmetry(input.after, input.afterRight);
    if (
      beforeLr.status !== "assessed" ||
      afterLr.status !== "assessed" ||
      !beforeLr.frequency_dependent?.worst_band ||
      !afterLr.frequency_dependent?.worst_band
    ) {
      return {
        status: "not_measurable",
        reason: "L/R symmetry could not be assessed on both the before and after channel pairs.",
        ready_for_next_issue: false,
      };
    }
    const beforeWorst = beforeLr.frequency_dependent.worst_band.deviation_after_offset_db;
    const afterWorst = afterLr.frequency_dependent.worst_band.deviation_after_offset_db;
    const delta = Math.round((beforeWorst - afterWorst) * 10) / 10;
    const status = delta >= 0.5 ? "improved" : delta <= -0.5 ? "regressed" : "unchanged";
    return {
      status,
      reason: `Worst-band frequency-dependent L/R mismatch went from ${beforeWorst} dB to ${afterWorst} dB (delta ${delta > 0 ? "+" : ""}${delta} dB improvement).`,
      before_deviation_db: beforeWorst,
      after_deviation_db: afterWorst,
      delta_db: delta,
      ready_for_next_issue: status === "improved" && afterWorst <= LR_TARGET_MAX_DB,
    };
  }

  const comp = compareSpectra(input.before, input.after, { maxPoints: 60 });
  if (comp.verdict === "cannot_assess") {
    return {
      status: "not_measurable",
      reason: comp.verdict_reason,
      ready_for_next_issue: false,
      overall_comparison: comp,
    };
  }

  // If targeting a specific peak/null frequency, measure its deviation before vs after
  if (input.targetFrequencyHz !== undefined) {
    const fTarget = input.targetFrequencyHz;
    const findNear = (fr: FrequencyResponseData): number | null => {
      const det = detectPeaksAndNulls(fr, { minDeviationDb: 1.5, maxFeatures: 0 });
      const all = [...det.peaks, ...det.nulls];
      const matches = all.filter(
        (x) => Math.abs(Math.log2(x.frequency_hz / fTarget)) <= 1 / 6,
      );
      if (matches.length === 0) return 0;
      matches.sort((a, b) => Math.abs(b.deviation_db) - Math.abs(a.deviation_db));
      return Math.abs(matches[0].deviation_db);
    };

    const beforeMag = findNear(input.before);
    const afterMag = findNear(input.after);
    if (beforeMag !== null && afterMag !== null) {
      const improvement = Math.round((beforeMag - afterMag) * 10) / 10;
      const status =
        improvement >= 1.0 ? "improved" : improvement <= -1.0 ? "regressed" : "unchanged";
      return {
        status,
        reason: `Target feature near ${fTarget} Hz changed from ${beforeMag} dB to ${afterMag} dB deviation (${improvement >= 0 ? "-" : "+"}${Math.abs(improvement)} dB magnitude).`,
        target_frequency_hz: fTarget,
        before_deviation_db: beforeMag,
        after_deviation_db: afterMag,
        delta_db: improvement,
        ready_for_next_issue: status === "improved" && afterMag <= 4.5,
        overall_comparison: comp,
      };
    }
  }

  // Fallback to overall bass/band range delta
  const beforeStats = computeBandStats(input.before.frequencies_hz, input.before.spl_db);
  const afterStats = computeBandStats(input.after.frequencies_hz, input.after.spl_db);
  const beforeBass = beforeStats.find((b) => b.band === "bass")?.range_db ?? null;
  const afterBass = afterStats.find((b) => b.band === "bass")?.range_db ?? null;
  const status =
    comp.verdict === "b_improved"
      ? "improved"
      : comp.verdict === "a_better"
        ? "regressed"
        : "unchanged";

  return {
    status,
    reason: comp.verdict_reason,
    before_deviation_db: beforeBass,
    after_deviation_db: afterBass,
    delta_db:
      beforeBass !== null && afterBass !== null
        ? Math.round((beforeBass - afterBass) * 10) / 10
        : null,
    ready_for_next_issue: status === "improved",
    overall_comparison: comp,
  };
}
