/**
 * Subwoofer-to-mains integration analysis.
 * Uses smoothed bass responses for crossover rolloff detection, flags mains
 * measurements that don't roll off (e.g. still include sub), and only claims
 * summation results inside the shared frequency range of both measurements.
 */

import type { ConfidenceLevel, FrequencyResponseData } from "./types.js";
import { smoothFractionalOctave } from "./smoothing.js";

export interface SubIntegrationResult {
  detected_crossover_hz: number;
  crossover_source: "user_supplied" | "detected_both" | "estimated_sub_only";
  phase_difference_at_crossover_deg: number | null;
  phase_alignment_quality: "excellent" | "good" | "fair" | "poor" | "not_measurable";
  recommended_polarity: "normal" | "inverted";
  recommended_delay_adjustment_ms: number | null;
  crossover_dip_db: {
    status: "measured" | "not_measurable";
    current_db?: number;
    predicted_after_alignment_db?: number;
    improvement_db?: number;
    reason?: string;
  };
  shared_range_hz: [number, number] | null;
  confidence: ConfidenceLevel;
  warnings: string[];
}

function interpolateAt(freqs: number[], vals: number[], hz: number): number | null {
  if (freqs.length === 0 || hz < freqs[0] || hz > freqs[freqs.length - 1]) return null;
  let lo = 0;
  let hi = freqs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (freqs[mid] <= hz) lo = mid;
    else hi = mid;
  }
  const span = freqs[hi] - freqs[lo];
  const t = span > 0 ? (hz - freqs[lo]) / span : 0;
  return vals[lo] + t * (vals[hi] - vals[lo]);
}

function medianInBand(fr: FrequencyResponseData, lowHz: number, highHz: number): number | null {
  const vals: number[] = [];
  for (let i = 0; i < fr.frequencies_hz.length; i++) {
    if (fr.frequencies_hz[i] >= lowHz && fr.frequencies_hz[i] <= highHz && Number.isFinite(fr.spl_db[i])) {
      vals.push(fr.spl_db[i]);
    }
  }
  if (vals.length === 0) return null;
  vals.sort((a, b) => a - b);
  return vals[vals.length >> 1];
}

function findMainsLowRolloff(mains: FrequencyResponseData, dropDb = 6): number | undefined {
  const smoothed = smoothFractionalOctave(mains, 6);
  const ref = medianInBand(smoothed, 150, 500);
  if (ref === null) return undefined;
  const target = ref - dropDb;
  for (let i = smoothed.frequencies_hz.length - 1; i >= 0; i--) {
    const f = smoothed.frequencies_hz[i];
    if (f > 200) continue;
    if (f < 25) break;
    if (smoothed.spl_db[i] <= target) return f;
  }
  return undefined;
}

function findSubHighRolloff(sub: FrequencyResponseData, dropDb = 6): number | undefined {
  const smoothed = smoothFractionalOctave(sub, 6);
  const ref = medianInBand(smoothed, 30, 80);
  if (ref === null) return undefined;
  const target = ref - dropDb;
  for (let i = 0; i < smoothed.frequencies_hz.length; i++) {
    const f = smoothed.frequencies_hz[i];
    if (f < 50) continue;
    if (f > 300) break;
    if (smoothed.spl_db[i] <= target) return f;
  }
  return undefined;
}

function wrapPhase180(deg: number): number {
  let d = ((deg + 180) % 360 + 360) % 360 - 180;
  if (d === -180) d = 180;
  return d;
}

function complexSumDb(
  magADb: number,
  phaseADeg: number,
  magBDb: number,
  phaseBDeg: number,
): number {
  const a = Math.pow(10, magADb / 20);
  const b = Math.pow(10, magBDb / 20);
  const pa = (phaseADeg * Math.PI) / 180;
  const pb = (phaseBDeg * Math.PI) / 180;
  const re = a * Math.cos(pa) + b * Math.cos(pb);
  const im = a * Math.sin(pa) + b * Math.sin(pb);
  return 20 * Math.log10(Math.max(Math.hypot(re, im), 1e-12));
}

export function analyzeSubIntegration(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData,
  options: {
    crossoverHz?: number;
    currentSubPolarity?: "normal" | "inverted";
  } = {},
): SubIntegrationResult {
  const warnings: string[] = [];
  let confidence: ConfidenceLevel = "high";

  if (mains.frequencies_hz.length === 0 || sub.frequencies_hz.length === 0) {
    return {
      detected_crossover_hz: options.crossoverHz ?? 80,
      crossover_source: options.crossoverHz ? "user_supplied" : "estimated_sub_only",
      phase_difference_at_crossover_deg: null,
      phase_alignment_quality: "not_measurable",
      recommended_polarity: options.currentSubPolarity ?? "normal",
      recommended_delay_adjustment_ms: null,
      crossover_dip_db: {
        status: "not_measurable",
        reason: "Mains or subwoofer frequency response is empty.",
      },
      shared_range_hz: null,
      confidence: "low",
      warnings: ["Missing frequency response data in mains or subwoofer measurement."],
    };
  }

  const sharedLow = Math.max(mains.frequencies_hz[0], sub.frequencies_hz[0]);
  const sharedHigh = Math.min(
    mains.frequencies_hz[mains.frequencies_hz.length - 1],
    sub.frequencies_hz[sub.frequencies_hz.length - 1],
  );
  const sharedRange: [number, number] | null =
    sharedHigh > sharedLow ? [Math.round(sharedLow * 10) / 10, Math.round(sharedHigh * 10) / 10] : null;

  const mainsRolloff = findMainsLowRolloff(mains, 6);
  const subRolloff = findSubHighRolloff(sub, 6);

  let crossoverHz: number;
  let crossoverSource: SubIntegrationResult["crossover_source"];

  if (options.crossoverHz !== undefined) {
    crossoverHz = options.crossoverHz;
    crossoverSource = "user_supplied";
  } else if (mainsRolloff !== undefined && subRolloff !== undefined) {
    crossoverHz = Math.round(Math.sqrt(mainsRolloff * subRolloff));
    crossoverSource = "detected_both";
  } else {
    crossoverHz = Math.round(subRolloff ?? mainsRolloff ?? 80);
    crossoverSource = "estimated_sub_only";
    if (mainsRolloff === undefined) {
      warnings.push(
        "Mains measurement does not roll off in the bass (it may include the sub) — measure mains solo without the sub for reliable crossover and phase analysis.",
      );
      confidence = "low";
    }
  }

  const mainsHasPhase = mains.phase_degrees.some((p) => p !== 0);
  const subHasPhase = sub.phase_degrees.some((p) => p !== 0);
  if (!mainsHasPhase || !subHasPhase) {
    warnings.push(
      "Phase data is missing in one or both measurements — use REW's align_measurements tool with an acoustic/loopback timing reference for accurate delay.",
    );
    return {
      detected_crossover_hz: crossoverHz,
      crossover_source: crossoverSource,
      phase_difference_at_crossover_deg: null,
      phase_alignment_quality: "not_measurable",
      recommended_polarity: options.currentSubPolarity ?? "normal",
      recommended_delay_adjustment_ms: null,
      crossover_dip_db: {
        status: "not_measurable",
        reason: "Phase data required to predict acoustic summation.",
      },
      shared_range_hz: sharedRange,
      confidence: "low",
      warnings,
    };
  }

  const phaseM = interpolateAt(mains.frequencies_hz, mains.phase_degrees, crossoverHz);
  const phaseS = interpolateAt(sub.frequencies_hz, sub.phase_degrees, crossoverHz);
  if (phaseM === null || phaseS === null) {
    warnings.push(
      `Crossover frequency ${crossoverHz} Hz lies outside the shared range of mains and sub.`,
    );
    return {
      detected_crossover_hz: crossoverHz,
      crossover_source: crossoverSource,
      phase_difference_at_crossover_deg: null,
      phase_alignment_quality: "not_measurable",
      recommended_polarity: options.currentSubPolarity ?? "normal",
      recommended_delay_adjustment_ms: null,
      crossover_dip_db: {
        status: "not_measurable",
        reason: `Both measurements must cover the crossover frequency (${crossoverHz} Hz).`,
      },
      shared_range_hz: sharedRange,
      confidence: "low",
      warnings,
    };
  }

  const phaseDiff = wrapPhase180(phaseM - phaseS);
  const absPhaseDiff = Math.abs(phaseDiff);
  const quality: SubIntegrationResult["phase_alignment_quality"] =
    absPhaseDiff <= 30
      ? "excellent"
      : absPhaseDiff <= 60
        ? "good"
        : absPhaseDiff <= 105
          ? "fair"
          : "poor";

  const shouldInvert = absPhaseDiff > 120;
  const effectivePhaseError = shouldInvert ? wrapPhase180(phaseDiff + 180) : phaseDiff;
  // Phase lag of deltaDeg at f Hz corresponds to delay = deltaDeg / (360 * f) seconds
  const delayMs = Math.round((effectivePhaseError / (360 * crossoverHz)) * 1000 * 100) / 100;

  // Evaluate summation dip only if both curves cover [0.75 * xo, 1.25 * xo] (with 1-grid-point tolerance)
  const zoneLow = crossoverHz * 0.75;
  const zoneHigh = crossoverHz * 1.25;
  const coversZone =
    sharedRange !== null && sharedRange[0] <= zoneLow * 1.05 && sharedRange[1] >= zoneHigh * 0.95;

  let dipBlock: SubIntegrationResult["crossover_dip_db"];
  if (!coversZone) {
    dipBlock = {
      status: "not_measurable",
      reason: `Shared range (${sharedRange ? `${sharedRange[0]}–${sharedRange[1]} Hz` : "none"}) does not cover the full crossover zone (${Math.round(zoneLow)}–${Math.round(zoneHigh)} Hz). Delay and polarity recommendations still apply.`,
    };
  } else {
    const sampleFreqs: number[] = [];
    for (let k = 0; k <= 24; k++) {
      sampleFreqs.push(zoneLow * Math.pow(zoneHigh / zoneLow, k / 24));
    }
    const evalDip = (addDelayMs: number, invert: boolean): number => {
      let minSum = Infinity;
      let maxIncoherent = -Infinity;
      for (const f of sampleFreqs) {
        const mDb = interpolateAt(mains.frequencies_hz, mains.spl_db, f);
        const sDb = interpolateAt(sub.frequencies_hz, sub.spl_db, f);
        const mPh = interpolateAt(mains.frequencies_hz, mains.phase_degrees, f);
        const sPh = interpolateAt(sub.frequencies_hz, sub.phase_degrees, f);
        if (mDb === null || sDb === null || mPh === null || sPh === null) continue;
        const shiftedSubPh = sPh - 360 * f * (addDelayMs / 1000) + (invert ? 180 : 0);
        const sumDb = complexSumDb(mDb, mPh, sDb, shiftedSubPh);
        const maxSide = Math.max(mDb, sDb);
        if (maxSide > maxIncoherent) maxIncoherent = maxSide;
        if (sumDb < minSum) minSum = sumDb;
      }
      return Math.max(0, maxIncoherent - minSum);
    };
    const currentDip = evalDip(0, false);
    const alignedDip = evalDip(delayMs, shouldInvert);
    dipBlock = {
      status: "measured",
      current_db: Math.round(currentDip * 10) / 10,
      predicted_after_alignment_db: Math.round(alignedDip * 10) / 10,
      improvement_db: Math.round((currentDip - alignedDip) * 10) / 10,
    };
  }

  return {
    detected_crossover_hz: crossoverHz,
    crossover_source: crossoverSource,
    phase_difference_at_crossover_deg: Math.round(phaseDiff * 10) / 10,
    phase_alignment_quality: quality,
    recommended_polarity: shouldInvert
      ? options.currentSubPolarity === "inverted"
        ? "normal"
        : "inverted"
      : options.currentSubPolarity ?? "normal",
    recommended_delay_adjustment_ms: delayMs,
    crossover_dip_db: dipBlock,
    shared_range_hz: sharedRange,
    confidence,
    warnings,
  };
}
