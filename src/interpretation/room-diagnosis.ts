/**
 * Comprehensive plain-language room acoustics diagnosis.
 * Combines fixed peak/null detection, SBIR identification (with real null Q),
 * complete rectangular room modes (strictly in metres, Schroeder-gated),
 * offset-separated L/R symmetry, and sub-integration analysis into one
 * prioritized, physically honest action plan.
 */

import type {
  DetectedFeature,
  FrequencyResponseData,
  RoomDimensionsM,
  Severity,
} from "../analysis/types.js";
import { summarizeSpectrum } from "../analysis/spectrum.js";
import {
  assessRoomRatios,
  calculateRoomModes,
  calculateSchroederFrequency,
  correlateModes,
  type ModeCorrelationResult,
} from "../analysis/room-modes.js";
import { analyzeSubIntegration, type SubIntegrationResult } from "../analysis/sub-integration.js";
import { assessLRSymmetry, type LRSymmetryResult } from "./lr-symmetry.js";

const SPEED_OF_SOUND = 343;
const round = (v: number, p = 2) => Math.round(v * 10 ** p) / 10 ** p;

export type IssueCategory =
  | "modal_peak"
  | "modal_null"
  | "sbir_null"
  | "response_peak"
  | "response_null"
  | "lr_asymmetry"
  | "sub_integration";

export interface PrioritizedIssue {
  rank: number;
  category: IssueCategory;
  severity: Severity;
  frequency_hz?: number;
  magnitude_db?: number;
  q_factor?: number | null;
  eq_correctable: boolean;
  diagnosis: string;
  recommended_fix: string;
}

export interface RoomDiagnosisResult {
  overall_assessment: string;
  primary_summary: ReturnType<typeof summarizeSpectrum>;
  room_modes?: {
    dimensions_m: RoomDimensionsM;
    volume_m3: number;
    ratios: [number, number, number];
    ratio_warnings: string[];
    schroeder_hz: number | null;
    schroeder_note: string;
    axial_modes: Array<{ axis_label: string; hz: number }>;
    tangential_count: number;
    oblique_count: number;
    correlation: ModeCorrelationResult;
  };
  lr_symmetry?: LRSymmetryResult;
  sub_integration?: SubIntegrationResult;
  prioritized_issues: PrioritizedIssue[];
  eq_vs_physical_split: {
    eq_fixable_count: number;
    physical_only_count: number;
    guidance: string;
  };
}

const SEVERITY_ORDER: Record<Severity, number> = {
  significant: 0,
  moderate: 1,
  minor: 2,
  negligible: 3,
};

export function diagnoseRoom(input: {
  primary: FrequencyResponseData;
  left?: FrequencyResponseData;
  right?: FrequencyResponseData;
  sub?: FrequencyResponseData;
  mainsWithoutSub?: FrequencyResponseData;
  roomDimensionsM?: RoomDimensionsM;
  rt60Seconds?: number;
  crossoverHz?: number;
  smoothingOctaveFraction?: number;
}): RoomDiagnosisResult {
  const summary = summarizeSpectrum(input.primary, {
    minDeviationDb: 3,
    smoothingOctaveFraction: input.smoothingOctaveFraction ?? 0,
    maxFeatures: 30,
  });

  const issues: Omit<PrioritizedIssue, "rank">[] = [];
  let roomModesBlock: RoomDiagnosisResult["room_modes"];

  // Map correlated features by frequency to avoid double-diagnosing
  const modalMatchedFreqs = new Map<
    number,
    { axis: string; modeHz: number; type: string; confidence: string }
  >();

  if (input.roomDimensionsM) {
    const dims = input.roomDimensionsM;
    const ratios = assessRoomRatios(dims);
    const modes = calculateRoomModes(dims, 300);
    const schroederHz =
      input.rt60Seconds !== undefined && input.rt60Seconds > 0
        ? calculateSchroederFrequency(input.rt60Seconds, ratios.volume_m3)
        : null;

    const allFeatures = [...summary.peaks, ...summary.nulls];
    const correlation = correlateModes(modes, allFeatures, {
      schroederHz: schroederHz ?? undefined,
    });

    for (const m of correlation.matches) {
      modalMatchedFreqs.set(m.measured.frequency_hz, {
        axis: m.mode.axis_label,
        modeHz: m.mode.hz,
        type: m.mode.type,
        confidence: m.confidence,
      });
    }

    roomModesBlock = {
      dimensions_m: dims,
      volume_m3: ratios.volume_m3,
      ratios: ratios.ratios,
      ratio_warnings: ratios.warnings,
      schroeder_hz: schroederHz,
      schroeder_note:
        schroederHz !== null
          ? `Computed from RT60 = ${input.rt60Seconds} s. Mode correlation gated below ${schroederHz} Hz.`
          : `RT60 not provided — Schroeder frequency cannot be computed. Mode correlation capped conservatively at ${correlation.correlation_cutoff_hz} Hz; pass measured midband RT60 (from get_rt60 or analyze_decay) for an exact Schroeder boundary.`,
      axial_modes: modes
        .filter((m) => m.type === "axial")
        .map((m) => ({ axis_label: m.axis_label, hz: m.hz })),
      tangential_count: modes.filter((m) => m.type === "tangential").length,
      oblique_count: modes.filter((m) => m.type === "oblique").length,
      correlation,
    };
  }

  // Diagnose peaks and nulls
  const classifyFeature = (f: DetectedFeature) => {
    const modal = modalMatchedFreqs.get(f.frequency_hz);
    if (f.kind === "peak") {
      if (modal) {
        issues.push({
          category: "modal_peak",
          severity: f.severity,
          frequency_hz: f.frequency_hz,
          magnitude_db: f.deviation_db,
          q_factor: f.q_factor,
          eq_correctable: true,
          diagnosis: `+${f.deviation_db} dB peak at ${f.frequency_hz} Hz matches the ${modal.type} room mode ${modal.axis} (${modal.modeHz} Hz, ${modal.confidence} match).`,
          recommended_fix: `Apply a narrow EQ cut (or Auto-EQ) at ${f.frequency_hz} Hz${f.q_factor ? ` around Q ≈ ${f.q_factor}` : ""}, and/or add corner bass trapping if decay is also long.`,
        });
      } else {
        issues.push({
          category: "response_peak",
          severity: f.severity,
          frequency_hz: f.frequency_hz,
          magnitude_db: f.deviation_db,
          q_factor: f.q_factor,
          eq_correctable: true,
          diagnosis: `+${f.deviation_db} dB response peak at ${f.frequency_hz} Hz${f.q_factor ? ` (Q ${f.q_factor})` : ""}.`,
          recommended_fix: `Verify across multiple mic positions before EQing; if spatially consistent, cut gently with EQ (do not boost adjacent dips).`,
        });
      }
      return;
    }

    // Nulls: NEVER recommend EQ boost! Check modal vs SBIR.
    const quarterWaveM = round(SPEED_OF_SOUND / (4 * f.frequency_hz), 2);
    const isSbirCandidate =
      f.frequency_hz >= 60 &&
      f.frequency_hz <= 350 &&
      (f.q_factor === null || f.q_factor >= 1.5) &&
      (!modal || modal.type !== "axial");

    if (modal && modal.type === "axial") {
      issues.push({
        category: "modal_null",
        severity: f.severity,
        frequency_hz: f.frequency_hz,
        magnitude_db: f.deviation_db,
        q_factor: f.q_factor,
        eq_correctable: false,
        diagnosis: `${f.deviation_db} dB modal null at ${f.frequency_hz} Hz aligns with axial mode ${modal.axis} (${modal.modeHz} Hz).`,
        recommended_fix: `Move the listening position or subwoofer off the pressure node (try shifting 20–40 cm along that axis) or add broadband bass trapping. Never boost this null with EQ.`,
      });
    } else if (isSbirCandidate) {
      issues.push({
        category: "sbir_null",
        severity: f.severity,
        frequency_hz: f.frequency_hz,
        magnitude_db: f.deviation_db,
        q_factor: f.q_factor,
        eq_correctable: false,
        diagnosis: `${f.deviation_db} dB null at ${f.frequency_hz} Hz${f.q_factor ? ` (Q ${f.q_factor})` : ""} is consistent with Speaker Boundary Interference (SBIR) from a boundary ~${quarterWaveM} m from the speaker's acoustic centre.`,
        recommended_fix: `Move the speaker much closer to the boundary (raises the null frequency) or flush-mount it. Moving it farther lowers the null frequency (≈57 Hz at 1.5 m, still in band) but makes it shallower because the reflection travels farther. Thick broadband absorption on the boundary also weakens the reflection. EQ cannot fix SBIR cancellation.`,
      });
    } else {
      issues.push({
        category: "response_null",
        severity: f.severity,
        frequency_hz: f.frequency_hz,
        magnitude_db: f.deviation_db,
        q_factor: f.q_factor,
        eq_correctable: false,
        diagnosis: `${f.deviation_db} dB cancellation null at ${f.frequency_hz} Hz${modal ? ` (near ${modal.type} mode ${modal.axis})` : ""}.`,
        recommended_fix: `Investigate speaker/listening placement, sub crossover phase, or nearby reflection boundaries. Do not boost into the null with EQ.`,
      });
    }
  };

  for (const p of summary.peaks) classifyFeature(p);
  for (const n of summary.nulls) classifyFeature(n);

  // L/R symmetry
  let lrSymmetry: LRSymmetryResult | undefined;
  if (input.left && input.right) {
    lrSymmetry = assessLRSymmetry(input.left, input.right);
    if (
      lrSymmetry.status === "assessed" &&
      (lrSymmetry.severity === "significant" || lrSymmetry.severity === "moderate")
    ) {
      const worst = lrSymmetry.frequency_dependent?.worst_band;
      issues.push({
        category: "lr_asymmetry",
        severity: lrSymmetry.severity,
        magnitude_db: worst?.deviation_after_offset_db,
        eq_correctable: false,
        diagnosis: lrSymmetry.summary,
        recommended_fix:
          lrSymmetry.recommendations[0] ??
          "Check L/R speaker distances to side walls, toe-in angles, and level trim.",
      });
    }
  }

  // Sub integration
  let subIntegration: SubIntegrationResult | undefined;
  if (input.sub) {
    const mains = input.mainsWithoutSub ?? input.left ?? input.primary;
    subIntegration = analyzeSubIntegration(mains, input.sub, {
      crossoverHz: input.crossoverHz,
    });
    if (
      subIntegration.phase_alignment_quality === "poor" ||
      subIntegration.phase_alignment_quality === "fair"
    ) {
      issues.push({
        category: "sub_integration",
        severity: subIntegration.phase_alignment_quality === "poor" ? "significant" : "moderate",
        frequency_hz: subIntegration.detected_crossover_hz,
        magnitude_db:
          subIntegration.crossover_dip_db.status === "measured"
            ? -(subIntegration.crossover_dip_db.current_db ?? 0)
            : undefined,
        eq_correctable: false,
        diagnosis: `Subwoofer phase alignment at ${subIntegration.detected_crossover_hz} Hz is ${subIntegration.phase_alignment_quality} (${subIntegration.phase_difference_at_crossover_deg}° phase difference).`,
        recommended_fix: `Use align_measurements + create_aligned_sum at ${subIntegration.detected_crossover_hz} Hz (estimated delay adjustment ${subIntegration.recommended_delay_adjustment_ms} ms, polarity: ${subIntegration.recommended_polarity}), then verify by re-measuring mains+sub together.`,
      });
    }
  }

  // Prioritize: severity first, then physical issues before EQ-only peaks, then largest magnitude
  issues.sort((a, b) => {
    const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (sevDiff !== 0) return sevDiff;
    if (a.eq_correctable !== b.eq_correctable) return a.eq_correctable ? 1 : -1;
    return Math.abs(b.magnitude_db ?? 0) - Math.abs(a.magnitude_db ?? 0);
  });

  const prioritized: PrioritizedIssue[] = issues.map((issue, idx) => ({
    rank: idx + 1,
    ...issue,
  }));

  const eqFixable = prioritized.filter((i) => i.eq_correctable).length;
  const physicalOnly = prioritized.length - eqFixable;

  const sigCount = prioritized.filter((i) => i.severity === "significant").length;
  const modCount = prioritized.filter((i) => i.severity === "moderate").length;
  const overall =
    prioritized.length === 0
      ? `Well-balanced response (σ = ${summary.std_dev_db} dB across ${summary.range_hz[0]}–${summary.range_hz[1]} Hz) with no major peaks or nulls detected.`
      : `Found ${sigCount} significant and ${modCount} moderate acoustic issue(s) (overall σ = ${summary.std_dev_db} dB). Top priority: ${prioritized[0].diagnosis}`;

  return {
    overall_assessment: overall,
    primary_summary: summary,
    ...(roomModesBlock && { room_modes: roomModesBlock }),
    ...(lrSymmetry && { lr_symmetry: lrSymmetry }),
    ...(subIntegration && { sub_integration: subIntegration }),
    prioritized_issues: prioritized,
    eq_vs_physical_split: {
      eq_fixable_count: eqFixable,
      physical_only_count: physicalOnly,
      guidance:
        physicalOnly > 0
          ? `Address the ${physicalOnly} physical issue(s) (placement, SBIR, L/R symmetry, sub alignment) BEFORE applying EQ to the ${eqFixable} peak(s).`
          : eqFixable > 0
            ? `Remaining ${eqFixable} issue(s) are resonant peaks that can be cut cleanly with EQ.`
            : "No EQ or placement corrections needed.",
    },
  };
}
