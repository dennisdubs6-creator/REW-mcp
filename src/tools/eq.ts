/**
 * Full REW EQ layer: Auto-EQ, filter CRUD, house curve, target/room-curve
 * settings, EQ commands, predicted response, and convolution filter IR metadata.
 */

import { z } from "zod";
import { decimateLog, summarizeSpectrum } from "../analysis/spectrum.js";
import { decodeFloats } from "../rew/codec.js";
import { measurementsCreatedBy, readMergeWriteSettings, summarize } from "../rew/shared.js";
import {
  filterListSchema,
  impulseResponseOrMessageSchema,
  spectrumSchema,
  unknownSchema,
} from "../rew/types.js";
import { defineTool, rewMeasurementIdInput } from "../runtime/registry.js";

function toFr(s: { freqsHz: Float64Array; magDb: Float64Array; phaseDeg?: Float64Array }) {
  return {
    frequencies_hz: Array.from(s.freqsHz),
    spl_db: Array.from(s.magDb),
    phase_degrees: s.phaseDeg
      ? Array.from(s.phaseDeg)
      : new Array<number>(s.freqsHz.length).fill(0),
  };
}

export const eqTools = [
  defineTool({
    name: "get_eq_filters",
    description:
      "Read the EQ filter bank REW holds for a measurement (type, frequency, gaindB, Q, enabled).",
    inputSchema: { measurement: rewMeasurementIdInput },
    handler: async ({ client }, args) =>
      client.get(`/measurements/${encodeURIComponent(args.measurement)}/filters`, filterListSchema),
  }),
  defineTool({
    name: "auto_eq",
    description:
      "Run REW's native Auto-EQ on a measurement: sets equaliser model & target, matches target, and returns active filters plus predicted response summary.",
    inputSchema: {
      measurement: rewMeasurementIdInput,
      manufacturer: z.string().default("Generic"),
      model: z.string().default("Generic"),
      targetLevelDb: z
        .number()
        .optional()
        .describe("Target level in dB SPL; omit to let REW calculate it"),
      shape: z
        .string()
        .optional()
        .describe("Target shape: 'Full range', 'Bass limited', 'Subwoofer', 'None'"),
      hpFreqHz: z.number().optional(),
      hpSlopeDbPerOctave: z.number().optional(),
    },
    handler: async ({ client }, args) => {
      const id = encodeURIComponent(args.measurement);
      await client.post(`/measurements/${id}/equaliser`, {
        manufacturer: args.manufacturer,
        model: args.model,
      });
      if (args.shape !== undefined) {
        await client.put(`/measurements/${id}/target-settings`, {
          shape: args.shape,
          lowFreqCutoffHz: args.hpFreqHz,
          lowFreqSlopedBPerOctave: args.hpSlopeDbPerOctave,
        });
      }
      if (args.targetLevelDb !== undefined) {
        await client.post(`/measurements/${id}/target-level`, args.targetLevelDb);
      } else {
        await client.command(`/measurements/${id}/eq/command`, {
          command: "Calculate target level",
        });
      }
      await client.command(`/measurements/${id}/eq/command`, { command: "Match target" });

      const [filters, predicted] = await Promise.all([
        client.get(`/measurements/${id}/filters`, filterListSchema),
        client.get(`/measurements/${id}/eq/frequency-response`, spectrumSchema, { ppo: 96 }),
      ]);
      const active = filters.filter(
        (f) => f.enabled !== false && f.type !== undefined && f.type !== "None",
      );
      return {
        filters: active,
        filterCount: active.length,
        predictedResponse: summarizeSpectrum(toFr(predicted)),
      };
    },
  }),
  defineTool({
    name: "set_eq_filters",
    description:
      "Replace or update individual EQ filters on a measurement (1-based index, REW field name 'gaindB').",
    inputSchema: {
      measurement: rewMeasurementIdInput,
      filters: z
        .array(
          z.object({
            index: z.number().int().min(1),
            type: z.string().optional(),
            frequency: z.number().positive().optional(),
            gaindB: z.number().optional(),
            q: z.number().positive().optional(),
            enabled: z.boolean().optional(),
          }),
        )
        .min(1),
    },
    handler: async ({ client }, args) => {
      const id = encodeURIComponent(args.measurement);
      for (const filter of args.filters) {
        await client.put(`/measurements/${id}/filters`, filter);
      }
      return client.get(`/measurements/${id}/filters`, filterListSchema);
    },
  }),
  defineTool({
    name: "get_predicted_response",
    description:
      "Summary of the predicted frequency response after applying the measurement's current EQ filters.",
    inputSchema: { measurement: rewMeasurementIdInput },
    handler: async ({ client }, args) => {
      const predicted = await client.get(
        `/measurements/${encodeURIComponent(args.measurement)}/eq/frequency-response`,
        spectrumSchema,
        { ppo: 96 },
      );
      return summarizeSpectrum(toFr(predicted));
    },
  }),
  defineTool({
    name: "list_equalisers",
    description: "List hardware/software equaliser models REW can generate filters for.",
    inputSchema: {
      manufacturer: z.string().optional().describe("Optional manufacturer filter"),
    },
    handler: async ({ client }, args) =>
      client.get("/eq/equalisers", unknownSchema, { manufacturer: args.manufacturer }),
  }),
  defineTool({
    name: "house_curve",
    description:
      "Read ('get'), load ('set'), or remove ('clear') REW's global house curve file.",
    inputSchema: {
      action: z.enum(["get", "set", "clear"]),
      path: z.string().optional().describe("House curve file path (forward slashes) for 'set'"),
      logInterpolation: z.boolean().optional(),
    },
    handler: async ({ client }, args) => {
      if (args.action === "set") {
        if (!args.path?.trim()) {
          throw new Error("house_curve 'set' requires a 'path'");
        }
        if (args.logInterpolation !== undefined) {
          await client.post("/eq/house-curve-log-interpolation", args.logInterpolation);
        }
        await client.post("/eq/house-curve", args.path);
      } else if (args.action === "clear") {
        await client.delete("/eq/house-curve");
      }
      const [path, logInterpolation] = await Promise.all([
        client.get("/eq/house-curve", unknownSchema),
        client.get("/eq/house-curve-log-interpolation", unknownSchema),
      ]);
      return { path, logInterpolation };
    },
  }),
  defineTool({
    name: "get_target_response",
    description: "Read a measurement's EQ target curve (decimated) and mean target level.",
    inputSchema: {
      measurement: rewMeasurementIdInput,
      maxPoints: z.number().int().min(10).max(500).default(120),
    },
    handler: async ({ client }, args) => {
      const target = await client.get(
        `/measurements/${encodeURIComponent(args.measurement)}/target-response`,
        spectrumSchema,
        { ppo: 96 },
      );
      const summary = summarizeSpectrum(toFr(target));
      return {
        unit: target.unit,
        rangeHz: summary.range_hz,
        meanDb: summary.mean_db,
        points: decimateLog(target.freqsHz, target.magDb, args.maxPoints),
      };
    },
  }),
  defineTool({
    name: "eq_match_target_settings",
    description:
      "Read or merge-update REW's global EQ match-target settings (individualMaxBoostdB, overallMaxBoostdB, startFrequency, endFrequency, flatnessTargetdB, etc.). Call with no settings to read.",
    inputSchema: {
      settings: z
        .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
        .optional(),
    },
    handler: async ({ client }, args) =>
      readMergeWriteSettings(client, "/eq/match-target-settings", args.settings),
  }),
  defineTool({
    name: "eq_room_curve_settings",
    description:
      "Read or merge-update REW's global default room-curve settings (addRoomCurve, lowFreqRiseStartHz, highFreqFallSlopedBPerOctave, etc.). Call with no settings to read.",
    inputSchema: {
      settings: z
        .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
        .optional(),
    },
    handler: async ({ client }, args) =>
      readMergeWriteSettings(client, "/eq/default-room-curve-settings", args.settings),
  }),
  defineTool({
    name: "run_eq_command",
    description:
      "Run a REW EQ command (e.g. 'Generate predicted measurement', 'Optimise gains, Qs and Fcs', 'Match target'). Returns any created measurement and resulting filters.",
    inputSchema: {
      measurement: rewMeasurementIdInput,
      command: z.enum([
        "Calculate target level",
        "Match target",
        "Optimise gains",
        "Optimise gains and Qs",
        "Optimise gains, Qs and Fcs",
        "Generate predicted measurement",
        "Generate filters measurement",
        "Generate target measurement",
      ]),
    },
    handler: async ({ client }, args) => {
      const id = encodeURIComponent(args.measurement);
      const { created } = await measurementsCreatedBy(client, () =>
        client.command(`/measurements/${id}/eq/command`, { command: args.command }),
      );
      return {
        command: args.command,
        created: created.map(summarize),
        filters: await client.get(`/measurements/${id}/filters`, filterListSchema),
      };
    },
  }),
  defineTool({
    name: "get_filters_impulse_response",
    description:
      "Render a measurement's EQ filter bank as an impulse response at a chosen sample rate and length (returns metadata + peak sample for convolution export checks).",
    inputSchema: {
      measurement: rewMeasurementIdInput,
      sampleRate: z.number().int().min(1).default(48000),
      length: z.number().int().min(1).max(4_194_304).default(65536),
    },
    handler: async ({ client }, args) => {
      const ir = await client.get(
        `/measurements/${encodeURIComponent(args.measurement)}/filters-impulse-response`,
        impulseResponseOrMessageSchema,
        { samplerate: args.sampleRate, length: args.length },
      );
      if (typeof ir.data !== "string") {
        throw new Error(
          `No filter impulse response (REW: "${String(ir.message)}") — measurement has no active EQ filters`,
        );
      }
      const samples = decodeFloats(ir.data);
      let peak = 0;
      for (const s of samples) peak = Math.max(peak, Math.abs(s));
      return {
        sampleRate: ir.sampleRate,
        sampleIntervalSeconds: ir.sampleInterval,
        startTime: ir.startTime,
        numSamples: samples.length,
        peakSample: peak,
      };
    },
  }),
];
