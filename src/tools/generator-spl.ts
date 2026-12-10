/**
 * Signal generator & SPL meter tools.
 * - Tracks active generator playback so server shutdown always stops sound.
 * - Uses live-verified SPL meter wire keys (showSPL / splWeighting) and rejects
 *   null / -180 dB sentinel readings honestly as `no_spl_reading`.
 */

import { z } from "zod";
import { readMergeWriteSettings } from "../rew/shared.js";
import { splValuesSchema, unknownSchema } from "../rew/types.js";
import { registerSoundStop, unregisterSoundStop } from "../runtime/in-flight.js";
import { defineTool, DESTRUCTIVE } from "../runtime/registry.js";

const meterNumber = z
  .number()
  .int()
  .min(1)
  .max(4)
  .default(1)
  .describe("SPL meter number (1–4; meters 2–4 require REW Pro)");

export const generatorSplTools = [
  defineTool({
    name: "generator",
    annotations: DESTRUCTIVE,
    description:
      "Control REW's signal generator: configure signal/level/frequency/polarity, start or stop playback, list available signals ('listSignals: true'), or read/update playback protection ('protection'). Active playback is automatically stopped on MCP server shutdown.",
    inputSchema: {
      signal: z.string().optional().describe("e.g. 'Pink noise', 'Sine', 'White noise'"),
      levelDbfs: z.number().max(0).optional().describe("Output level in dBFS, e.g. -20"),
      frequencyHz: z.number().positive().optional().describe("Tone frequency in Hz"),
      invertSecondOutput: z.boolean().optional(),
      play: z.boolean().optional().describe("true to play, false to stop"),
      listSignals: z.boolean().optional().describe("If true, also return REW's available signal names"),
      protection: z
        .object({
          clippingAbort: z.boolean().optional(),
          splLimitAbort: z.boolean().optional(),
          dBSPLLimit: z.number().optional(),
        })
        .optional()
        .describe("Update generator protection limits (pass {} to read current protection)"),
    },
    handler: async ({ client }, args) => {
      if (args.signal !== undefined) {
        await client.post("/generator/signal", {
          signal: args.signal.toLowerCase().replaceAll(" ", ""),
        });
      }
      if (args.levelDbfs !== undefined) {
        await client.post("/generator/level", { value: args.levelDbfs, unit: "dBFS" });
      }
      if (args.frequencyHz !== undefined) {
        await client.post("/generator/frequency", { value: args.frequencyHz, unit: "Hz" });
      }
      if (args.invertSecondOutput !== undefined) {
        await client.post("/generator/invert-second-output", args.invertSecondOutput);
      }

      let protectionState: unknown;
      if (args.protection !== undefined) {
        const provided = Object.fromEntries(
          Object.entries(args.protection).filter(([, v]) => v !== undefined),
        );
        protectionState = await readMergeWriteSettings(
          client,
          "/generator/protection",
          Object.keys(provided).length > 0 ? provided : undefined,
        );
      }

      if (args.play === true) {
        registerSoundStop("generator", () =>
          client.post("/generator/command", { command: "Stop" }),
        );
        await client.post("/generator/command", { command: "Play" });
      } else if (args.play === false) {
        await client.post("/generator/command", { command: "Stop" });
        unregisterSoundStop("generator");
      }

      const status = await client.get("/generator/status", unknownSchema);
      const out: Record<string, unknown> = { status };
      if (args.listSignals) {
        out.signals = await client.get("/generator/signals", unknownSchema);
      }
      if (protectionState !== undefined) {
        out.protection = protectionState;
      }
      return out;
    },
  }),
  defineTool({
    name: "read_spl",
    annotations: DESTRUCTIVE,
    description:
      "Read sound pressure level from a REW SPL meter (SPL, Leq, SEL). Verifies REW accepted the requested weighting and reports no_spl_reading honestly when the meter returns null or REW's -180 dB stopped sentinel.",
    inputSchema: {
      meterNumber,
      weighting: z.enum(["A", "C", "Z"]).default("C"),
      filter: z.enum(["Fast", "Slow"]).default("Slow"),
      settleSeconds: z.number().min(0).max(30).default(2),
      stopAfter: z.boolean().default(true),
    },
    handler: async ({ client }, args) => {
      const meter = `/spl-meter/${args.meterNumber}`;
      await client.post(`${meter}/configuration`, {
        showSPL: true,
        splWeighting: args.weighting,
        filter: args.filter,
      });
      await client.post(`${meter}/command`, { command: "Start" });
      if (args.settleSeconds > 0) {
        await new Promise((resolve) => setTimeout(resolve, args.settleSeconds * 1000));
      }
      const levels = await client.get(`${meter}/levels`, splValuesSchema);
      if (args.stopAfter) {
        await client.post(`${meter}/command`, { command: "Stop" });
      }
      if (levels.splWeighting !== undefined && levels.splWeighting !== args.weighting) {
        throw new Error(
          `Asked for ${args.weighting}-weighting but REW SPL meter read ${levels.splWeighting} — configuration was not accepted.`,
        );
      }
      const rawSpl = levels.spl;
      if (rawSpl === null || rawSpl === undefined || rawSpl <= -179) {
        return {
          status: "no_spl_reading",
          reason:
            rawSpl !== null && rawSpl !== undefined && rawSpl <= -179
              ? "REW SPL meter returned its -180 dB stopped/no-signal sentinel."
              : "REW SPL meter returned no reading (NaN/null) — check microphone input and signal.",
          meterNumber: args.meterNumber,
          splWeighting: levels.splWeighting ?? args.weighting,
          filter: levels.filter ?? args.filter,
        };
      }
      // Omit leq/sel fields when null/unreported rather than echoing nulls as readings
      const clean: Record<string, unknown> = {
        status: "ok",
        meterNumber: levels.meterNumber ?? args.meterNumber,
        spl: rawSpl,
        splWeighting: levels.splWeighting ?? args.weighting,
        filter: levels.filter ?? args.filter,
      };
      if (levels.leq != null && levels.leq > -179) clean.leq = levels.leq;
      if (levels.sel != null && levels.sel > -179) clean.sel = levels.sel;
      if (levels.leq1m != null && levels.leq1m > -179) clean.leq1m = levels.leq1m;
      if (levels.leq10m != null && levels.leq10m > -179) clean.leq10m = levels.leq10m;
      if (levels.lcPeak != null && levels.lcPeak > -179) clean.lcPeak = levels.lcPeak;
      if (levels.lzPeak != null && levels.lzPeak > -179) clean.lzPeak = levels.lzPeak;
      if (levels.elapsedTime !== undefined) clean.elapsedTime = levels.elapsedTime;
      return clean;
    },
  }),
  defineTool({
    name: "spl_meter_config",
    annotations: DESTRUCTIVE,
    description:
      "Read or update a REW SPL meter's configuration (showSPL, showLeq, showSEL, weightings, filter, highPassActive, rollingLeq).",
    inputSchema: {
      meterNumber,
      showSPL: z.boolean().optional(),
      showLeq: z.boolean().optional(),
      showSEL: z.boolean().optional(),
      splWeighting: z.enum(["A", "C", "Z"]).optional(),
      leqWeighting: z.enum(["A", "C", "Z"]).optional(),
      filter: z.enum(["Fast", "Slow"]).optional(),
      highPassActive: z.boolean().optional(),
      rollingLeqActive: z.boolean().optional(),
      rollingLeqMinutes: z.number().positive().optional(),
    },
    handler: async ({ client }, args) => {
      const { meterNumber: n, ...fields } = args;
      const provided = Object.fromEntries(
        Object.entries(fields).filter(([, v]) => v !== undefined),
      );
      return readMergeWriteSettings(
        client,
        `/spl-meter/${n}/configuration`,
        Object.keys(provided).length > 0 ? provided : undefined,
      );
    },
  }),
];
