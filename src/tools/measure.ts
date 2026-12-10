/**
 * REW measurement-session configuration, protection, SPL sweeps, and impedance measurements.
 */

import { z } from "zod";
import type { RewClient } from "../rew/client.js";
import { awaitMeasurementsCreatedBy, summarize } from "../rew/shared.js";
import { unknownSchema } from "../rew/types.js";
import { whilePlaying } from "../runtime/in-flight.js";
import { defineTool, DESTRUCTIVE, READ_ONLY } from "../runtime/registry.js";

async function readMeasureConfig(client: RewClient): Promise<Record<string, unknown>> {
  const read = (path: string) => client.get(path, unknownSchema);
  const [
    measurementMode,
    numberOfRepetitions,
    sweepRepetitions,
    timingReference,
    playbackMode,
    filePlaybackStimulus,
    captureNoiseFloor,
    startDelaySeconds,
    fillSilenceWithDither,
    invertSecondOutput,
    sequentialChannels,
    startLevel,
    endLevel,
    protectionOptions,
  ] = await Promise.all([
    read("/measure/measurement-mode"),
    read("/measure/number-of-repetitions"),
    read("/measure/sweep/repetitions"),
    read("/measure/timing/reference"),
    read("/measure/playback-mode"),
    read("/measure/file-playback-stimulus"),
    read("/measure/capture-noise-floor"),
    read("/measure/start-delay"),
    read("/measure/fill-silence-with-dither"),
    read("/measure/invert-second-output"),
    read("/measure/sequential-channels"),
    read("/measure/start-level"),
    read("/measure/end-level"),
    read("/measure/protection-options"),
  ]);
  return {
    measurementMode,
    numberOfRepetitions,
    sweepRepetitions,
    timingReference,
    playbackMode,
    filePlaybackStimulus,
    captureNoiseFloor,
    startDelaySeconds,
    fillSilenceWithDither,
    invertSecondOutput,
    sequentialChannels,
    startLevel,
    endLevel,
    protectionOptions,
  };
}

const IMPEDANCE_COMMANDS = {
  measure: "Impedance",
  "open-cal": "Impedance open cal",
  "short-cal": "Impedance short cal",
  "ref-cal": "Impedance ref cal",
} as const;

export const measureTools = [
  defineTool({
    name: "run_sweep",
    annotations: DESTRUCTIVE,
    description:
      "Configure and run a swept-sine SPL measurement (requires REW Pro license). Waits until a new measurement actually appears (handles REW's async 202 Accepted). In Sequential/Repeated mode, returns as soon as the first new measurement lands — call list_measurements if you need all channels.",
    inputSchema: {
      startFreqHz: z.number().min(1).default(20).describe("Sweep start frequency, Hz"),
      endFreqHz: z.number().min(10).default(20000).describe("Sweep end frequency, Hz"),
      length: z
        .enum(["128k", "256k", "512k", "1M"])
        .default("256k")
        .describe("Sweep length in samples"),
      name: z.string().optional().describe("Name for the new measurement"),
      notes: z.string().optional().describe("Notes stored with the new measurement"),
      levelDbfs: z
        .number()
        .max(0)
        .optional()
        .describe("Output level in dBFS (e.g. -12). Left unchanged when omitted."),
    },
    handler: async ({ client }, args) => {
      if (args.endFreqHz <= args.startFreqHz) {
        throw new Error(
          `endFreqHz (${args.endFreqHz}) must be above startFreqHz (${args.startFreqHz})`,
        );
      }
      await client.post("/measure/sweep/configuration", {
        startFrequency: args.startFreqHz,
        endFrequency: args.endFreqHz,
        length: args.length,
      });
      if (args.name !== undefined) {
        await client.post("/measure/naming", {
          title: args.name,
          namingOption: "Use as entered",
        });
      }
      if (args.notes !== undefined) {
        await client.post("/measure/notes", args.notes);
      }
      if (args.levelDbfs !== undefined) {
        await client.post("/measure/level", { value: args.levelDbfs, unit: "dBFS" });
      }
      return whilePlaying(
        "measure-sweep",
        () => client.post("/measure/command", { command: "Cancel" }),
        async () => {
          const { created } = await awaitMeasurementsCreatedBy(
            client,
            () => client.command("/measure/command", { command: "SPL" }),
            "sweep may still be playing or failed — check mic/input (get_audio_config) and get_diagnostics",
          );
          return { measurements: created.map(summarize) };
        },
      );
    },
  }),
  defineTool({
    name: "get_measure_config",
    annotations: READ_ONLY,
    description:
      "Read REW's measurement-session settings in one call: mode, repetitions, timing reference, playback mode, noise-floor capture, start delay, dither, sequential channels, ramp levels, and protection options.",
    inputSchema: {},
    handler: async ({ client }) => readMeasureConfig(client),
  }),
  defineTool({
    name: "configure_measurement",
    annotations: DESTRUCTIVE,
    description:
      "Configure REW measurement session settings (mode, repetitions, timing reference, playback, start delay, dither, sequential channels, ramp levels). Returns updated config. Requires REW Pro.",
    inputSchema: {
      measurementMode: z
        .enum(["Single", "Repeated", "Sequential", "Ramped"])
        .optional()
        .describe("Measurement mode"),
      sweepRepetitions: z.number().int().min(1).optional().describe("Sweep repetitions per measurement"),
      numberOfRepetitions: z.number().int().min(1).optional().describe("Measurements in Repeated/Ramped mode"),
      timingReference: z.string().optional().describe("e.g. 'None', 'Acoustic', 'Loopback'"),
      timingOffsetSeconds: z.number().optional().describe("Timing offset in seconds"),
      playbackMode: z.string().optional().describe("e.g. 'From REW' or 'From file'"),
      filePlaybackStimulus: z.string().optional().describe("Stimulus file path (forward slashes)"),
      captureNoiseFloor: z.boolean().optional().describe("Capture noise floor before SPL measurement"),
      startDelaySeconds: z.number().min(0).optional().describe("Delay before sweep starts, seconds"),
      fillSilenceWithDither: z.boolean().optional().describe("Fill silence with 16-bit dither"),
      invertSecondOutput: z.boolean().optional().describe("Invert second output"),
      sequentialChannels: z.array(z.string()).min(1).optional().describe("Channels for Sequential mode"),
      rampStartLevelDbfs: z.number().max(0).optional().describe("Start level for Ramped mode, dBFS"),
      rampEndLevelDbfs: z.number().max(0).optional().describe("End level for Ramped mode, dBFS"),
    },
    handler: async ({ client }, args) => {
      const writes: Array<[unknown, string, unknown]> = [
        [args.measurementMode, "/measure/measurement-mode", args.measurementMode],
        [args.sweepRepetitions, "/measure/sweep/repetitions", args.sweepRepetitions],
        [args.numberOfRepetitions, "/measure/number-of-repetitions", args.numberOfRepetitions],
        [args.timingReference, "/measure/timing/reference", args.timingReference],
        [args.timingOffsetSeconds, "/measure/timing-offset", args.timingOffsetSeconds],
        [args.playbackMode, "/measure/playback-mode", args.playbackMode],
        [args.filePlaybackStimulus, "/measure/file-playback-stimulus", args.filePlaybackStimulus],
        [args.captureNoiseFloor, "/measure/capture-noise-floor", args.captureNoiseFloor],
        [args.startDelaySeconds, "/measure/start-delay", args.startDelaySeconds],
        [args.fillSilenceWithDither, "/measure/fill-silence-with-dither", args.fillSilenceWithDither],
        [args.invertSecondOutput, "/measure/invert-second-output", args.invertSecondOutput],
        [args.sequentialChannels, "/measure/sequential-channels", args.sequentialChannels],
        [args.rampStartLevelDbfs, "/measure/start-level", { value: args.rampStartLevelDbfs, unit: "dBFS" }],
        [args.rampEndLevelDbfs, "/measure/end-level", { value: args.rampEndLevelDbfs, unit: "dBFS" }],
      ];
      const applied = writes.filter(([value]) => value !== undefined);
      if (applied.length === 0) {
        throw new Error("provide at least one measurement setting to change (see get_measure_config)");
      }
      for (const [, endpoint, body] of applied) await client.post(endpoint, body);
      return readMeasureConfig(client);
    },
  }),
  defineTool({
    name: "set_measurement_protection",
    annotations: DESTRUCTIVE,
    description:
      "Update REW measurement protection options (clippingAbort, splLimitAbort, dBSPLLimit, warnings). Merges over current options. Requires REW Pro.",
    inputSchema: {
      clippingAbort: z.boolean().optional(),
      splLimitAbort: z.boolean().optional(),
      dBSPLLimit: z.number().optional(),
      warnForLowLevels: z.boolean().optional(),
      warnForHighDistortion: z.boolean().optional(),
      warnForLowSNR: z.boolean().optional(),
    },
    handler: async ({ client }, args) => {
      const provided = Object.fromEntries(
        Object.entries(args).filter(([, v]) => v !== undefined),
      );
      if (Object.keys(provided).length === 0) {
        throw new Error("provide at least one protection option to change");
      }
      const current = (await client.get("/measure/protection-options", unknownSchema)) as Record<
        string,
        unknown
      >;
      await client.post("/measure/protection-options", { ...current, ...provided });
      return client.get("/measure/protection-options", unknownSchema);
    },
  }),
  defineTool({
    name: "measure_impedance",
    annotations: DESTRUCTIVE,
    description:
      "Run an impedance sweep ('measure') or jig calibration step ('open-cal', 'short-cal', 'ref-cal'). Requires REW Pro.",
    inputSchema: {
      step: z.enum(["measure", "open-cal", "short-cal", "ref-cal"]).default("measure"),
    },
    handler: async ({ client }, args) => {
      const command = IMPEDANCE_COMMANDS[args.step];
      if (args.step !== "measure") {
        const result = await client.command("/measure/command", { command });
        return { step: args.step, result: result ?? `${command} completed` };
      }
      const { created } = await awaitMeasurementsCreatedBy(
        client,
        () => client.command("/measure/command", { command }),
        "check the impedance jig and calibration",
      );
      return { step: "measure", measurement: summarize(created[created.length - 1]) };
    },
  }),
];
