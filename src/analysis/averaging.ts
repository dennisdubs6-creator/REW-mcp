/**
 * Offline frequency response averaging (RMS, dB, vector/complex).
 * Honest phase fallback: if vector averaging is requested when any input lacks
 * phase, falls back to RMS magnitude averaging with an explicit warning.
 */

import type { FrequencyResponseData } from "./types.js";

export type OfflineAverageMethod = "rms" | "db" | "vector";

export interface OfflineAverageResult {
  averaged: FrequencyResponseData;
  method_requested: OfflineAverageMethod;
  method_used: OfflineAverageMethod;
  has_phase: boolean;
  warnings: string[];
}

function interpolateAt(freqs: number[], vals: number[], target: number): number {
  const n = freqs.length;
  if (target <= freqs[0]) return vals[0];
  if (target >= freqs[n - 1]) return vals[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (freqs[mid] <= target) lo = mid;
    else hi = mid;
  }
  const span = freqs[hi] - freqs[lo];
  const t = span > 0 ? (target - freqs[lo]) / span : 0;
  return vals[lo] + t * (vals[hi] - vals[lo]);
}

export function averageFrequencyResponses(
  inputs: FrequencyResponseData[],
  method: OfflineAverageMethod = "rms",
): OfflineAverageResult {
  if (inputs.length < 2) {
    throw new Error("Averaging requires at least 2 frequency responses");
  }
  const warnings: string[] = [];
  const allHavePhase = inputs.every(
    (fr) => fr.phase_degrees.length === fr.frequencies_hz.length && fr.phase_degrees.some((p) => p !== 0),
  );

  let methodUsed: OfflineAverageMethod = method;
  if (method === "vector" && !allHavePhase) {
    methodUsed = "rms";
    warnings.push(
      "Vector averaging requested, but at least one input has no phase data — fell back to RMS magnitude averaging (result has no phase).",
    );
  }

  const lowHz = Math.max(...inputs.map((fr) => fr.frequencies_hz[0]));
  const highHz = Math.min(...inputs.map((fr) => fr.frequencies_hz[fr.frequencies_hz.length - 1]));
  if (highHz <= lowHz) {
    throw new Error("Input measurements have no overlapping frequency range");
  }

  // Common 48-PPO log grid
  const octaves = Math.log2(highHz / lowHz);
  const count = Math.max(8, Math.min(2000, Math.round(octaves * 48) + 1));
  const freqs = new Array<number>(count);
  const spl = new Array<number>(count);
  const phase = new Array<number>(count).fill(0);

  for (let k = 0; k < count; k++) {
    const hz = lowHz * Math.pow(highHz / lowHz, k / (count - 1));
    freqs[k] = Math.round(hz * 100) / 100;

    if (methodUsed === "db") {
      let sum = 0;
      for (const fr of inputs) sum += interpolateAt(fr.frequencies_hz, fr.spl_db, hz);
      spl[k] = sum / inputs.length;
    } else if (methodUsed === "rms") {
      let powerSum = 0;
      for (const fr of inputs) {
        const db = interpolateAt(fr.frequencies_hz, fr.spl_db, hz);
        powerSum += Math.pow(10, db / 10);
      }
      spl[k] = 10 * Math.log10(Math.max(powerSum / inputs.length, 1e-30));
    } else {
      let re = 0;
      let im = 0;
      for (const fr of inputs) {
        const db = interpolateAt(fr.frequencies_hz, fr.spl_db, hz);
        const ph = (interpolateAt(fr.frequencies_hz, fr.phase_degrees, hz) * Math.PI) / 180;
        const mag = Math.pow(10, db / 20);
        re += mag * Math.cos(ph);
        im += mag * Math.sin(ph);
      }
      re /= inputs.length;
      im /= inputs.length;
      spl[k] = 20 * Math.log10(Math.max(Math.hypot(re, im), 1e-12));
      phase[k] = (Math.atan2(im, re) * 180) / Math.PI;
    }
  }

  return {
    averaged: {
      frequencies_hz: freqs,
      spl_db: spl,
      phase_degrees: phase,
    },
    method_requested: method,
    method_used: methodUsed,
    has_phase: methodUsed === "vector",
    warnings,
  };
}
