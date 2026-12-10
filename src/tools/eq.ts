/**
 * Full REW EQ layer: Auto-EQ, filter CRUD, house curve, target/room-curve
 * settings, EQ commands, predicted response, and convolution filter IR metadata.
 */

import { z } from "zod";
import { decimateLog, summarizeSpectrum } from "../analysis/spectrum.js";
import type { RewClient } from "../rew/client.js";
import { decodeFloats } from "../rew/codec.js";
import { measurementsCreatedBy, readMergeWriteSettings, summarize } from "../rew/shared.js";
import {
  filterListSchema,
  impulseResponseOrMessageSchema,
  spectrumSchema,
  unknownSchema,
} from "../rew/types.js";
import { defineTool, rewMeasurementIdInput, DESTRUCTIVE, READ_ONLY } from "../runtime/registry.js";

function toFr(s: { freqsHz: Float64Array; magDb: Float64Array; phaseDeg?: Float64Array }) {
  return {
    frequencies_hz: Array.from(s.freqsHz),
    spl_db: Array.from(s.magDb),
    phase_degrees: s.phaseDeg
      ? Array.from(s.phaseDeg)
      : new Array<number>(s.freqsHz.length).fill(0),
  };
}


const settingsRecord = z.record(z.string(), z.unknown());

/** Everything auto_eq, eq_match_target_settings, eq_room_curve_settings, house_curve and set_eq_filters can change. */
async function readEqState(client: RewClient, id: string) {
  const [equaliser, targetSettings, targetLevelDb, filters, matchTargetSettings, roomCurveSettings, path, logInterpolation] =
    await Promise.all([
      client.get(`/measurements/${id}/equaliser`, settingsRecord),
      client.get(`/measurements/${id}/target-settings`, settingsRecord),
      client.get(`/measurements/${id}/target-level`, z.coerce.number()),
      client.get(`/measurements/${id}/filters`, filterListSchema),
      client.get("/eq/match-target-settings", settingsRecord),
      client.get("/eq/default-room-curve-settings", settingsRecord),
      client.get("/eq/house-curve", z.string()),
      client.get("/eq/house-curve-log-interpolation", z.boolean()),
    ]);
  return {
    equaliser,
    targetSettings,
    targetLevelDb,
    filters,
    matchTargetSettings,
    roomCurveSettings,
    houseCurve: { path, logInterpolation },
  };
}

const FILTER_KEYS = ["index", "type", "enabled", "frequency", "gaindB", "q"] as const;

function diffState(want: unknown, got: unknown, path: string, out: string[]): void {
  if (typeof want === "number" && typeof got === "number") {
    if (Math.abs(want - got) > 1e-6 * Math.max(1, Math.abs(want))) out.push(`${path}: wanted ${want}, got ${got}`);
  } else if (want !== null && typeof want === "object") {
    if (got === null || typeof got !== "object") {
      out.push(`${path}: missing`);
      return;
    }
    for (const [k, v] of Object.entries(want)) diffState(v, (got as Record<string, unknown>)[k], `${path}.${k}`, out);
  } else if (want !== got) {
    out.push(`${path}: wanted ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
  }
}

export const eqTools = [
  defineTool({
    name: "get_eq_filters",
    annotations: READ_ONLY,
    description:
      "Read the EQ filter bank REW holds for a measurement (type, frequency, gaindB, Q, enabled).",
    inputSchema: { measurement: rewMeasurementIdInput },
    handler: async ({ client }, args) =>
      client.get(`/measurements/${encodeURIComponent(args.measurement)}/filters`, filterListSchema),
  }),
  defineTool({
    name: "auto_eq",
    annotations: DESTRUCTIVE,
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
    annotations: DESTRUCTIVE,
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
    annotations: READ_ONLY,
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
    annotations: READ_ONLY,
    description: "List hardware/software equaliser models REW can generate filters for.",
    inputSchema: {
      manufacturer: z.string().optional().describe("Optional manufacturer filter"),
    },
    handler: async ({ client }, args) =>
      client.get("/eq/equalisers", unknownSchema, { manufacturer: args.manufacturer }),
  }),
  defineTool({
    name: "house_curve",
    annotations: DESTRUCTIVE,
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
    name: "eq_state",
    annotations: DESTRUCTIVE,
    description:
      "Snapshot ('get') or restore ('restore') every EQ setting the EQ tools can change: the measurement's equaliser, target settings, target level and filters, plus REW's global match-target settings, room-curve settings and house curve. 'get' only reads. 'restore' writes a snapshot from 'get' back, reads it again and returns any mismatches.",
    inputSchema: {
      action: z.enum(["get", "restore"]),
      measurement: rewMeasurementIdInput,
      state: z
        .object({
          equaliser: settingsRecord,
          targetSettings: settingsRecord,
          targetLevelDb: z.number(),
          filters: z.array(settingsRecord),
          matchTargetSettings: settingsRecord,
          roomCurveSettings: settingsRecord,
          houseCurve: z.object({ path: z.string(), logInterpolation: z.boolean() }),
        })
        .optional()
        .describe("The object eq_state(action='get') returned; required for 'restore'"),
    },
    handler: async ({ client }, args) => {
      const id = encodeURIComponent(args.measurement);
      if (args.action === "get") return readEqState(client, id);
      const state = args.state;
      if (!state) throw new Error("restore requires 'state' from eq_state(action='get')");
      await client.post("/eq/match-target-settings", state.matchTargetSettings);
      await client.post("/eq/default-room-curve-settings", state.roomCurveSettings);
      if (state.houseCurve.path === "") {
        await client.delete("/eq/house-curve");
      } else {
        await client.post("/eq/house-curve-log-interpolation", state.houseCurve.logInterpolation);
        await client.post("/eq/house-curve", state.houseCurve.path);
      }
      await client.post(`/measurements/${id}/equaliser`, state.equaliser);
      await client.put(`/measurements/${id}/target-settings`, state.targetSettings);
      await client.post(`/measurements/${id}/target-level`, state.targetLevelDb);
      const filters = state.filters.map((f) =>
        Object.fromEntries(FILTER_KEYS.filter((k) => f[k] !== undefined).map((k) => [k, f[k]])),
      );
      for (const filter of filters) await client.put(`/measurements/${id}/filters`, filter);

      const after = await readEqState(client, id);
      const mismatches: string[] = [];
      diffState({ ...state, filters, houseCurve: { path: state.houseCurve.path } }, after, "state", mismatches);
      return { restored: mismatches.length === 0, mismatches };
    },
  }),
  defineTool({
    name: "get_target_response",
    annotations: READ_ONLY,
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
    annotations: DESTRUCTIVE,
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
    annotations: DESTRUCTIVE,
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
    annotations: DESTRUCTIVE,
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
    annotations: READ_ONLY,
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
