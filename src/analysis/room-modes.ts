/**
 * Rectangular room modal acoustics.
 * Computes ALL axial, tangential, and oblique modes up to maxHz (no 200 Hz
 * oblique cutoff), computes Schroeder frequency ONLY from supplied/measured RT60,
 * and gates mode correlation at the Schroeder frequency to avoid >100 Hz false matches.
 */

import type { DetectedFeature, RoomDimensionsM } from "./types.js";

const SPEED_OF_SOUND_M_S = 343;

export interface RoomMode {
  type: "axial" | "tangential" | "oblique";
  order: [number, number, number];
  axis_label: string;
  hz: number;
}

export interface ModeMatch {
  mode: RoomMode;
  measured: DetectedFeature;
  error_hz: number;
  error_percent: number;
  confidence: "high" | "medium" | "low";
}

const MODE_TYPES = [undefined, "axial", "tangential", "oblique"] as const;
const TYPE_PRIORITY: Record<RoomMode["type"], number> = {
  axial: 0,
  tangential: 1,
  oblique: 2,
};

function labelAxis(order: [number, number, number]): string {
  const parts: string[] = [];
  if (order[0] > 0) parts.push(`${order[0]}L`);
  if (order[1] > 0) parts.push(`${order[1]}W`);
  if (order[2] > 0) parts.push(`${order[2]}H`);
  return parts.join("+");
}

export function calculateRoomModes(dims: RoomDimensionsM, maxHz = 300): RoomMode[] {
  const { length_m, width_m, height_m } = dims;
  if (!(length_m > 0) || !(width_m > 0) || !(height_m > 0)) {
    throw new Error(
      `Room dimensions must be positive metres (got ${length_m} × ${width_m} × ${height_m} m)`,
    );
  }
  const half = SPEED_OF_SOUND_M_S / 2;
  const maxOrder = (d: number) => Math.floor((maxHz * d) / half);
  const modes: RoomMode[] = [];

  for (let nl = 0; nl <= maxOrder(length_m); nl++) {
    for (let nw = 0; nw <= maxOrder(width_m); nw++) {
      for (let nh = 0; nh <= maxOrder(height_m); nh++) {
        const nonZero = (nl > 0 ? 1 : 0) + (nw > 0 ? 1 : 0) + (nh > 0 ? 1 : 0);
        if (nonZero === 0) continue;
        const hz = half * Math.hypot(nl / length_m, nw / width_m, nh / height_m);
        if (hz > maxHz) continue;
        const order: [number, number, number] = [nl, nw, nh];
        modes.push({
          type: MODE_TYPES[nonZero] as RoomMode["type"],
          order,
          axis_label: labelAxis(order),
          hz: Math.round(hz * 10) / 10,
        });
      }
    }
  }

  return modes.sort((a, b) => a.hz - b.hz);
}

/**
 * Schroeder frequency: f_s = 2000 * sqrt(RT60 / V).
 * Above f_s, modes overlap densely and behave statistically — individual mode
 * correlation is physically meaningless there.
 */
export function calculateSchroederFrequency(rt60Seconds: number, volumeM3: number): number {
  if (!(rt60Seconds > 0) || !(volumeM3 > 0)) {
    throw new Error("RT60 and room volume must be positive");
  }
  return Math.round(2000 * Math.sqrt(rt60Seconds / volumeM3) * 10) / 10;
}

export interface ModeCorrelationResult {
  matches: ModeMatch[];
  unmatched_below_cutoff: DetectedFeature[];
  features_above_schroeder_ignored: number;
  correlation_cutoff_hz: number;
  schroeder_source: "measured_or_supplied_rt60" | "unverified_default_cap";
}

/**
 * Correlate measured low-frequency peaks/nulls against predicted room modes.
 * Strictly gated at schroederHz (or a conservative 150 Hz cap if RT60 is unknown)
 * and prefers stronger axial modes over dense oblique modes within tolerance.
 */
export function correlateModes(
  modes: RoomMode[],
  measured: DetectedFeature[],
  options: { schroederHz?: number; tolerancePercent?: number } = {},
): ModeCorrelationResult {
  const hasSchroeder = options.schroederHz !== undefined && options.schroederHz > 0;
  const cutoffHz = hasSchroeder ? options.schroederHz! : 150;
  const tolPct = options.tolerancePercent ?? 3.5;

  const matches: ModeMatch[] = [];
  const unmatched: DetectedFeature[] = [];
  let ignoredAbove = 0;

  for (const feature of measured) {
    if (feature.frequency_hz > cutoffHz) {
      ignoredAbove++;
      continue;
    }

    const candidates: Array<{ mode: RoomMode; errorHz: number; errorPct: number }> = [];
    for (const mode of modes) {
      if (mode.hz > cutoffHz * 1.05) continue;
      const errorHz = mode.hz - feature.frequency_hz;
      const toleranceHz = Math.max(1.8, (mode.hz * tolPct) / 100);
      if (Math.abs(errorHz) <= toleranceHz) {
        candidates.push({
          mode,
          errorHz,
          errorPct: (Math.abs(errorHz) / mode.hz) * 100,
        });
      }
    }

    if (candidates.length === 0) {
      unmatched.push(feature);
      continue;
    }

    // Prefer axial > tangential > oblique when error is close; otherwise closest match
    candidates.sort((a, b) => {
      const prioDiff = TYPE_PRIORITY[a.mode.type] - TYPE_PRIORITY[b.mode.type];
      if (prioDiff !== 0 && Math.abs(a.errorPct - b.errorPct) < 2.0) return prioDiff;
      return Math.abs(a.errorHz) - Math.abs(b.errorHz);
    });

    const best = candidates[0];
    const confidence: ModeMatch["confidence"] =
      best.mode.type === "axial" && best.errorPct <= 2.5
        ? "high"
        : best.errorPct <= 3.0
          ? "medium"
          : "low";

    matches.push({
      mode: best.mode,
      measured: feature,
      error_hz: Math.round(best.errorHz * 10) / 10,
      error_percent: Math.round(best.errorPct * 10) / 10,
      confidence,
    });
  }

  return {
    matches,
    unmatched_below_cutoff: unmatched,
    features_above_schroeder_ignored: ignoredAbove,
    correlation_cutoff_hz: Math.round(cutoffHz * 10) / 10,
    schroeder_source: hasSchroeder ? "measured_or_supplied_rt60" : "unverified_default_cap",
  };
}

/**
 * Assess room dimension ratios (Bolt / Bonello / Louden heuristic).
 */
export function assessRoomRatios(dims: RoomDimensionsM): {
  ratios: [number, number, number];
  volume_m3: number;
  warnings: string[];
} {
  const sorted = [dims.height_m, dims.width_m, dims.length_m].sort((a, b) => a - b);
  const base = sorted[0];
  const r1 = Math.round((sorted[1] / base) * 100) / 100;
  const r2 = Math.round((sorted[2] / base) * 100) / 100;
  const warnings: string[] = [];

  if (Math.abs(r1 - 1) < 0.08) {
    warnings.push("Two room dimensions are nearly identical — coincident axial modes will stack.");
  }
  if (Math.abs(r2 - r1) < 0.08) {
    warnings.push("Length and width are nearly identical — expect strong coincident bass modes.");
  }
  if (Math.abs(r2 - 2) < 0.08 || Math.abs(r1 - 2) < 0.08) {
    warnings.push("A near 2:1 dimension ratio causes 1st and 2nd axial harmonics to coincide.");
  }

  return {
    ratios: [1, r1, r2],
    volume_m3: Math.round(dims.length_m * dims.width_m * dims.height_m * 100) / 100,
    warnings,
  };
}
