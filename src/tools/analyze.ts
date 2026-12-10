/**
 * Upgraded core analysis tools keeping rew-wizard's exact names & ergonomics
 * (`analyze_response`, `compare_measurements`, `room_mode_analysis`), backed by
 * our fused fixed DSP engine and working on BOTH live REW UUIDs AND offline IDs.
 */

import { z } from "zod";
import { compareSpectra, summarizeSpectrum } from "../analysis/spectrum.js";
import {
  assessRoomRatios,
  calculateRoomModes,
  calculateSchroederFrequency,
  correlateModes,
} from "../analysis/room-modes.js";
import { SMOOTHING_VALUES } from "../rew/types.js";
import { resolveFrequencyResponse } from "../store/measurement-store.js";
import { defineTool, measurementIdInput, READ_ONLY } from "../runtime/registry.js";

const smoothingInput = z
  .enum(SMOOTHING_VALUES)
  .default("1/12")
  .describe(
    "Smoothing requested from REW (default '1/12'). For offline measurements, local fractional smoothing is applied if requested.",
  );

function parseSmoothingFraction(smoothing: string | undefined): number {
  if (!smoothing) return 0;
  const match = smoothing.match(/^1\/(\d+)$/);
  return match ? Number(match[1]) : 0;
}

export const analyzeTools = [
  defineTool({
    name: "analyze_response",
    annotations: READ_ONLY,
    description:
      "Analyze a measurement's frequency response: per-band statistics, median-baseline peaks & nulls with real Q factors (no 20–24 Hz low-edge artifact, no 1/3-oct axial merging, explicit truncation reporting). Works on live REW UUIDs/indices or offline ingested IDs.",
    inputSchema: {
      measurement: measurementIdInput,
      smoothing: smoothingInput,
      minDeviationDb: z.number().positive().default(3).describe("Minimum |deviation| in dB"),
      maxFeatures: z
        .number()
        .int()
        .min(0)
        .default(24)
        .describe("Max combined peaks + nulls returned (0 = unlimited)"),
    },
    handler: async ({ client, store }, args) => {
      const resolved = await resolveFrequencyResponse(client, store, args.measurement, {
        smoothing: args.smoothing,
        ppo: 96,
      });
      // For offline unsmoothed files, apply local fractional smoothing matching the request
      const localSmooth =
        resolved.source === "offline_ingest" && !resolved.smoothingApplied
          ? parseSmoothingFraction(args.smoothing)
          : 0;

      const summary = summarizeSpectrum(resolved.fr, {
        minDeviationDb: args.minDeviationDb,
        smoothingOctaveFraction: localSmooth,
        maxFeatures: args.maxFeatures,
      });

      return {
        measurement: args.measurement,
        source: resolved.source,
        smoothingRequested: args.smoothing,
        smoothingApplied:
          resolved.smoothingApplied ?? (localSmooth > 0 ? `1/${localSmooth} (local)` : "none"),
        ...summary,
      };
    },
  }),
  defineTool({
    name: "compare_measurements",
    annotations: READ_ONLY,
    description:
      "Compare two measurements as a difference curve (A − B; positive means A is louder). Separates broadband level offset from frequency-dependent shape changes, locates every distinct changed feature, handles mismatched frequency ranges cleanly, and gives a repeatability-aware verdict. Works on live REW UUIDs or offline IDs.",
    inputSchema: {
      measurementA: measurementIdInput.describe("First measurement (A — positive diff means A is louder)"),
      measurementB: measurementIdInput.describe("Second measurement (B)"),
      smoothing: z
        .enum(SMOOTHING_VALUES)
        .default("1/6")
        .describe("Smoothing for comparison (default '1/6')"),
      maxPoints: z.number().int().min(10).max(500).default(120),
    },
    handler: async ({ client, store }, args) => {
      const [a, b] = await Promise.all([
        resolveFrequencyResponse(client, store, args.measurementA, {
          smoothing: args.smoothing,
          ppo: 96,
        }),
        resolveFrequencyResponse(client, store, args.measurementB, {
          smoothing: args.smoothing,
          ppo: 96,
        }),
      ]);
      const comparison = compareSpectra(a.fr, b.fr, { maxPoints: args.maxPoints });
      return {
        measurementA: args.measurementA,
        measurementB: args.measurementB,
        smoothingRequested: args.smoothing,
        smoothingA: a.smoothingApplied,
        smoothingB: b.smoothingApplied,
        ...comparison,
      };
    },
  }),
  defineTool({
    name: "room_mode_analysis",
    annotations: READ_ONLY,
    description:
      "Predict ALL rectangular room modes (axial, tangential, oblique — strictly in metres), compute the Schroeder frequency from measured RT60 (never guesses 0.3 s), and optionally correlate measured low-frequency features strictly below the Schroeder frequency.",
    inputSchema: {
      lengthM: z.number().positive().describe("Room length in metres"),
      widthM: z.number().positive().describe("Room width in metres"),
      heightM: z.number().positive().describe("Room height in metres"),
      measurement: measurementIdInput
        .optional()
        .describe("Optional measurement to correlate low-frequency peaks/nulls against modes"),
      maxHz: z.number().min(50).max(500).default(300),
      rt60Seconds: z
        .number()
        .positive()
        .optional()
        .describe("Measured midband RT60 (500–2000 Hz) in seconds for exact Schroeder frequency"),
    },
    handler: async ({ client, store }, args) => {
      const dims = {
        length_m: args.lengthM,
        width_m: args.widthM,
        height_m: args.heightM,
      };
      const ratios = assessRoomRatios(dims);
      const modes = calculateRoomModes(dims, args.maxHz);
      const schroederHz =
        args.rt60Seconds !== undefined
          ? calculateSchroederFrequency(args.rt60Seconds, ratios.volume_m3)
          : null;

      const result: Record<string, unknown> = {
        dimensions_m: dims,
        room_volume_m3: ratios.volume_m3,
        dimension_ratios: ratios.ratios,
        ratio_warnings: ratios.warnings,
        schroeder_hz: schroederHz,
        ...(schroederHz === null && {
          schroeder_note:
            "Pass midband rt60Seconds (from get_rt60 or analyze_decay) to compute exact Schroeder frequency; mode correlation capped conservatively at 150 Hz.",
        }),
        axial_modes: modes.filter((m) => m.type === "axial"),
        tangential_modes_count: modes.filter((m) => m.type === "tangential").length,
        oblique_modes_count: modes.filter((m) => m.type === "oblique").length,
        total_modes_count: modes.length,
      };

      if (args.measurement !== undefined) {
        const resolved = await resolveFrequencyResponse(client, store, args.measurement, {
          smoothing: "1/12",
          ppo: 96,
        });
        const localSmooth =
          resolved.source === "offline_ingest" && !resolved.smoothingApplied ? 12 : 0;
        const summary = summarizeSpectrum(resolved.fr, {
          minDeviationDb: 3,
          smoothingOctaveFraction: localSmooth,
          maxFeatures: 0,
        });
        const measured = [...summary.peaks, ...summary.nulls].filter(
          (f) => f.frequency_hz <= args.maxHz,
        );
        const correlation = correlateModes(modes, measured, {
          schroederHz: schroederHz ?? undefined,
        });
        result.measured_low_frequency_features = measured;
        result.modal_correlation = correlation;
      }

      return result;
    },
  }),
];
