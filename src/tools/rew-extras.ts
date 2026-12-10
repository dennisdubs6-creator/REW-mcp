/**
 * Consolidated REW 5.40+ power areas:
 * - import_measurement (all 6 REW /import/* endpoints)
 * - rta (all 7 REW /rta/* endpoints, auto-stripping 0 Hz linear bin)
 * - room_simulator (all 4 REW /roomsim/* endpoints for measurement-free placement what-if)
 * - stepped_measurement (all 5 REW /stepped-measurement/* endpoints for THD/IMD)
 */

import { z } from "zod";
import { decimateLog, summarizeSpectrum } from "../analysis/spectrum.js";
import type { RewClient } from "../rew/client.js";
import { encodeFloats } from "../rew/codec.js";
import {
  awaitMeasurementsCreatedBy,
  measurementsCreatedBy,
  summarize,
  writeMergedSettings,
} from "../rew/shared.js";
import {
  noDataMessageSchema,
  spectrumSchema,
  unknownSchema,
  type Spectrum,
} from "../rew/types.js";
import { defineTool, ADDITIVE, DESTRUCTIVE } from "../runtime/registry.js";

const settingsRecord = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));

function positiveFrequenciesOnly(spectrum: Spectrum): Spectrum {
  let first = 0;
  while (first < spectrum.freqsHz.length && spectrum.freqsHz[first] <= 0) first++;
  return {
    freqsHz: spectrum.freqsHz.subarray(first),
    magDb: spectrum.magDb.subarray(first),
    phaseDeg: spectrum.phaseDeg?.subarray(first),
    unit: spectrum.unit,
    smoothing: spectrum.smoothing,
    ppo: spectrum.ppo,
  };
}

const rtaCaptureSchema = z.union([
  spectrumSchema.transform(positiveFrequenciesOnly),
  noDataMessageSchema,
]);

const RTA_CONTROL = { start: "Start", stop: "Stop", reset: "Reset averaging" } as const;
const RTA_SAVE = { current: "Save current", peak: "Save peak", both: "Save both" } as const;
const STEPPED_CONTROL = {
  stop: "Stop",
  cancel: "Cancel",
  pause: "Pause",
  resume: "Resume",
  back: "Back",
} as const;

async function readRoomsimConfig(client: RewClient) {
  const read = (p: string) => client.get(p, unknownSchema);
  const [roomSize, sealed, absorptions, sources, micOffsets, options] = await Promise.all([
    read("/roomsim/room-size"),
    read("/roomsim/room-is-sealed"),
    read("/roomsim/absorptions"),
    read("/roomsim/sources"),
    read("/roomsim/mic-posn-offsets"),
    read("/roomsim/options"),
  ]);
  return { roomSize, sealed, absorptions, sources, micOffsets, options };
}

async function readSteppedConfig(client: RewClient) {
  const read = (p: string) => client.get(p, unknownSchema);
  const [types, type, frequencySpan, levelSpan, fftConfiguration, options] = await Promise.all([
    read("/stepped-measurement/types"),
    read("/stepped-measurement/type"),
    read("/stepped-measurement/frequency-span"),
    read("/stepped-measurement/level-span"),
    read("/stepped-measurement/fft-configuration"),
    read("/stepped-measurement/options"),
  ]);
  return { types, type, frequencySpan, levelSpan, fftConfiguration, options };
}

export const rewExtrasTools = [
  defineTool({
    name: "import_measurement",
    annotations: DESTRUCTIVE,
    description:
      "Import external measurement files or raw arrays into REW: 'frequency_response_file', 'impulse_response_file', 'frequency_response_data', 'impulse_response_data', 'rta_file', or 'sweep_recordings'. For native .mdat files use load_measurement_files; for offline analysis without REW use ingest_measurement.",
    inputSchema: {
      kind: z.enum([
        "frequency_response_file",
        "impulse_response_file",
        "frequency_response_data",
        "impulse_response_data",
        "rta_file",
        "sweep_recordings",
      ]),
      filePath: z.string().optional(),
      channels: z.string().optional(),
      channel: z.number().int().min(1).default(1),
      stimulusPath: z.string().optional(),
      responsePath: z.string().optional(),
      name: z.string().optional(),
      startFreqHz: z.number().positive().optional(),
      pointsPerOctave: z.number().positive().optional(),
      magnitude: z.array(z.number()).optional(),
      phaseDegrees: z.array(z.number()).optional(),
      isImpedance: z.boolean().default(false),
      sampleRate: z.number().positive().optional(),
      samples: z.array(z.number()).optional(),
      startTimeSeconds: z.number().default(0),
      splOffsetDb: z.number().default(0),
      applyCal: z.boolean().default(false),
    },
    handler: async ({ client }, args) => {
      const runImport = async (path: string, body: unknown) => {
        const { result, created } = await measurementsCreatedBy(client, () =>
          client.command(path, body),
        );
        return {
          result: result ?? "import completed",
          importedCount: created.length,
          imported: created.map(summarize),
        };
      };

      switch (args.kind) {
        case "frequency_response_file":
          if (!args.filePath) throw new Error("filePath is required");
          return runImport("/import/frequency-response", { path: args.filePath });
        case "impulse_response_file":
          if (!args.filePath) throw new Error("filePath is required");
          return runImport("/import/impulse-response", {
            path: args.filePath,
            channels: args.channels,
          });
        case "frequency_response_data": {
          if (
            !args.name ||
            args.startFreqHz === undefined ||
            args.pointsPerOctave === undefined ||
            !args.magnitude?.length
          ) {
            throw new Error(
              "frequency_response_data requires name, startFreqHz, pointsPerOctave, and magnitude",
            );
          }
          if (
            args.phaseDegrees !== undefined &&
            args.phaseDegrees.length !== args.magnitude.length
          ) {
            throw new Error(
              `phaseDegrees length ${args.phaseDegrees.length} != magnitude length ${args.magnitude.length}`,
            );
          }
          return runImport("/import/frequency-response-data", {
            identifier: args.name,
            isImpedance: args.isImpedance,
            startFreq: args.startFreqHz,
            ppo: args.pointsPerOctave,
            magnitude: encodeFloats(args.magnitude),
            phase: args.phaseDegrees !== undefined ? encodeFloats(args.phaseDegrees) : undefined,
          });
        }
        case "impulse_response_data": {
          if (!args.name || args.sampleRate === undefined || !args.samples?.length) {
            throw new Error("impulse_response_data requires name, sampleRate, and samples");
          }
          return runImport("/import/impulse-response-data", {
            identifier: args.name,
            startTime: args.startTimeSeconds,
            sampleRate: args.sampleRate,
            splOffset: args.splOffsetDb,
            applyCal: args.applyCal,
            data: encodeFloats(args.samples),
          });
        }
        case "rta_file":
          if (!args.filePath) throw new Error("filePath is required");
          return runImport("/import/rta-file", { path: args.filePath, channel: args.channel });
        case "sweep_recordings": {
          if (!args.stimulusPath || !args.responsePath) {
            throw new Error("sweep_recordings requires stimulusPath and responsePath");
          }
          const stimulus = await client.post("/import/sweep-recordings/stimulus", {
            path: args.stimulusPath,
          });
          const imported = await runImport("/import/sweep-recordings/response", {
            path: args.responsePath,
            channels: args.channels,
          });
          return { stimulus, ...imported };
        }
      }
    },
  }),
  defineTool({
    name: "rta",
    annotations: DESTRUCTIVE,
    description:
      "Control REW's Real Time Analyzer (no-sweep live spectrum capture): 'get_state', 'get_levels', 'get_capture' (0 Hz bin stripped), 'configure', 'control' (start/stop/reset), 'save_capture' (current/peak/both), or 'run_command'.",
    inputSchema: {
      action: z.enum([
        "get_state",
        "get_levels",
        "get_capture",
        "configure",
        "control",
        "save_capture",
        "run_command",
      ]),
      unit: z.string().optional(),
      peak: z.boolean().default(false).describe("Read peak-hold trace for get_capture"),
      maxPoints: z.number().int().min(10).max(500).default(120),
      settings: settingsRecord.optional().describe("Fields for action='configure'"),
      controlAction: z.enum(["start", "stop", "reset"]).optional().describe("For action='control'"),
      which: z.enum(["current", "peak", "both"]).default("current").describe("For action='save_capture'"),
      command: z.string().optional().describe("Raw RTA command for action='run_command'"),
      parameters: z.array(z.union([z.string(), z.number(), z.boolean()])).optional(),
    },
    handler: async ({ client }, args) => {
      switch (args.action) {
        case "get_state": {
          const [status, configuration, availableCommands] = await Promise.all([
            client.get("/rta/status", unknownSchema),
            client.get("/rta/configuration", unknownSchema),
            client.get("/rta/commands", unknownSchema),
          ]);
          return { status, configuration, availableCommands };
        }
        case "get_levels":
          return client.get("/rta/levels", unknownSchema, { unit: args.unit });
        case "get_capture": {
          const endpoint = args.peak ? "/rta/captured-peak-data" : "/rta/captured-data";
          const captured = await client.get(endpoint, rtaCaptureSchema, { unit: args.unit });
          if ("message" in captured || captured.freqsHz.length === 0) {
            const reason = "message" in captured ? `REW: "${captured.message}"` : "no bins above 0 Hz";
            throw new Error(
              `RTA has no captured data (${reason}) — start the RTA first with rta(action='control', controlAction='start')`,
            );
          }
          const summary = summarizeSpectrum({
            frequencies_hz: Array.from(captured.freqsHz),
            spl_db: Array.from(captured.magDb),
            phase_degrees: new Array<number>(captured.freqsHz.length).fill(0),
          });
          return {
            capture: args.peak ? "peak" : "rms",
            unit: captured.unit,
            smoothing: captured.smoothing,
            range_hz: summary.range_hz,
            mean_db: summary.mean_db,
            std_dev_db: summary.std_dev_db,
            points: decimateLog(captured.freqsHz, captured.magDb, args.maxPoints),
          };
        }
        case "configure":
          if (!args.settings || Object.keys(args.settings).length === 0) {
            throw new Error("rta action='configure' requires non-empty 'settings'");
          }
          await client.post("/rta/configuration", args.settings);
          return client.get("/rta/configuration", unknownSchema);
        case "control":
          if (!args.controlAction) {
            throw new Error("rta action='control' requires controlAction ('start'|'stop'|'reset')");
          }
          await client.post("/rta/command", { command: RTA_CONTROL[args.controlAction] });
          return client.get("/rta/status", unknownSchema);
        case "save_capture": {
          const { created } = await awaitMeasurementsCreatedBy(
            client,
            () => client.command("/rta/command", { command: RTA_SAVE[args.which] }),
            "start the RTA and verify data exists before saving",
          );
          return { savedCount: created.length, saved: created.map(summarize) };
        }
        case "run_command":
          if (!args.command) throw new Error("rta action='run_command' requires 'command'");
          return (
            (await client.post("/rta/command", {
              command: args.command,
              parameters: args.parameters ?? [],
            })) ?? `Command '${args.command}' completed`
          );
      }
    },
  }),
  defineTool({
    name: "room_simulator",
    annotations: DESTRUCTIVE,
    description:
      "Drive REW's Room Simulator for measurement-free placement what-if analysis: 'get_config', 'configure' (room dims in metres, absorptions, mic offsets, options), 'set_source' (position/config of Left/Right/Sub1...), or 'get_response' (predicted peaks/nulls & decimated curve).",
    inputSchema: {
      action: z.enum(["get_config", "configure", "set_source", "get_response"]),
      lengthM: z.number().positive().optional(),
      widthM: z.number().positive().optional(),
      heightM: z.number().positive().optional(),
      sealed: z.boolean().optional(),
      absorptions: settingsRecord.optional(),
      micOffsets: settingsRecord.optional(),
      options: settingsRecord.optional(),
      source: z.string().min(1).optional().describe("e.g. 'Sub1', 'Left', 'Right'"),
      position: settingsRecord.optional(),
      configuration: settingsRecord.optional(),
      micPosition: z.string().default("Main"),
      maxPoints: z.number().int().min(10).max(500).default(120),
    },
    handler: async ({ client }, args) => {
      switch (args.action) {
        case "get_config":
          return readRoomsimConfig(client);
        case "configure": {
          const dimMap = { lengthM: "length", widthM: "width", heightM: "height" } as const;
          const dimChanges = Object.entries(dimMap).filter(
            ([k]) => args[k as keyof typeof dimMap] !== undefined,
          );
          if (
            dimChanges.length === 0 &&
            args.sealed === undefined &&
            args.absorptions === undefined &&
            args.micOffsets === undefined &&
            args.options === undefined
          ) {
            throw new Error("provide at least one room_simulator setting to change");
          }
          if (dimChanges.length > 0) {
            const cur = await client.get("/roomsim/room-size", z.looseObject({}));
            const next: Record<string, unknown> = { ...cur };
            for (const [ak, wk] of dimChanges) next[wk] = args[ak as keyof typeof dimMap];
            await client.post("/roomsim/room-size", next);
          }
          if (args.sealed !== undefined) await client.post("/roomsim/room-is-sealed", args.sealed);
          if (args.absorptions) await writeMergedSettings(client, "/roomsim/absorptions", args.absorptions);
          if (args.micOffsets) await writeMergedSettings(client, "/roomsim/mic-posn-offsets", args.micOffsets);
          if (args.options) await writeMergedSettings(client, "/roomsim/options", args.options);
          return readRoomsimConfig(client);
        }
        case "set_source": {
          if (!args.source) throw new Error("set_source requires 'source'");
          if (!args.position && !args.configuration) {
            throw new Error("provide position and/or configuration for set_source");
          }
          const src = encodeURIComponent(args.source);
          if (args.position) await writeMergedSettings(client, `/roomsim/${src}/position`, args.position);
          if (args.configuration) {
            await writeMergedSettings(client, `/roomsim/${src}/configuration`, args.configuration);
          }
          return {
            source: args.source,
            position: await client.get(`/roomsim/${src}/position`, unknownSchema),
            configuration: await client.get(`/roomsim/${src}/configuration`, unknownSchema),
          };
        }
        case "get_response": {
          const endpoint = args.source
            ? `/roomsim/${encodeURIComponent(args.source)}/frequency-response`
            : "/roomsim/frequency-response";
          const spectrum = await client.get(endpoint, spectrumSchema, {
            micposition: args.micPosition,
          });
          const summary = summarizeSpectrum({
            frequencies_hz: Array.from(spectrum.freqsHz),
            spl_db: Array.from(spectrum.magDb),
            phase_degrees: new Array<number>(spectrum.freqsHz.length).fill(0),
          });
          return {
            source: args.source ?? "all sources summed",
            micPosition: args.micPosition,
            unit: spectrum.unit,
            range_hz: summary.range_hz,
            mean_db: summary.mean_db,
            peaks: summary.peaks,
            nulls: summary.nulls,
            points: decimateLog(spectrum.freqsHz, spectrum.magDb, args.maxPoints),
          };
        }
      }
    },
  }),
  defineTool({
    name: "stepped_measurement",
    annotations: DESTRUCTIVE,
    description:
      "Drive REW's stepped distortion measurements (THD/IMD vs frequency or level): 'get_config', 'configure', 'start', 'control' (stop/cancel/pause/resume/back), or 'get_progress'.",
    inputSchema: {
      action: z.enum(["get_config", "configure", "start", "control", "get_progress"]),
      type: z
        .enum([
          "THD vs frequency",
          "THD vs level",
          "THD vs frequency & level",
          "IMD vs level",
          "Multitone TD+N vs level",
        ])
        .optional(),
      frequencySpan: settingsRecord.optional(),
      levelSpan: settingsRecord.optional(),
      fftConfiguration: settingsRecord.optional(),
      options: settingsRecord.optional(),
      settlingTimeMs: z.number().min(0).default(100),
      frequencyHz: z.number().positive().optional(),
      levelDbfs: z.number().max(0).optional(),
      imdStimulus: z.string().optional(),
      controlAction: z.enum(["stop", "cancel", "pause", "resume", "back"]).optional(),
    },
    handler: async ({ client }, args) => {
      switch (args.action) {
        case "get_config":
          return readSteppedConfig(client);
        case "configure": {
          const recs = [args.frequencySpan, args.levelSpan, args.fftConfiguration, args.options];
          if (args.type === undefined && !recs.some((r) => r && Object.keys(r).length > 0)) {
            throw new Error("provide at least one stepped_measurement setting to change");
          }
          if (args.type !== undefined) await client.post("/stepped-measurement/type", args.type);
          await writeMergedSettings(client, "/stepped-measurement/frequency-span", args.frequencySpan);
          await writeMergedSettings(client, "/stepped-measurement/level-span", args.levelSpan);
          await writeMergedSettings(client, "/stepped-measurement/fft-configuration", args.fftConfiguration);
          await writeMergedSettings(client, "/stepped-measurement/options", args.options);
          return readSteppedConfig(client);
        }
        case "start": {
          const stimuli = [args.frequencyHz, args.levelDbfs, args.imdStimulus].filter(
            (v) => v !== undefined,
          );
          if (stimuli.length !== 1) {
            throw new Error(
              "provide exactly one stimulus: frequencyHz, levelDbfs, or imdStimulus",
            );
          }
          const body: Record<string, unknown> = {
            command: "Start",
            settlingTimems: args.settlingTimeMs,
          };
          if (args.frequencyHz !== undefined) body.frequencyHz = args.frequencyHz;
          if (args.levelDbfs !== undefined) body.leveldBFS = args.levelDbfs;
          if (args.imdStimulus !== undefined) body.imdStimulus = args.imdStimulus;
          await client.post("/stepped-measurement/command", body);
          return {
            started: true,
            progress: await client.get("/stepped-measurement/progress", unknownSchema),
          };
        }
        case "control":
          if (!args.controlAction) throw new Error("control requires controlAction");
          await client.post("/stepped-measurement/command", {
            command: STEPPED_CONTROL[args.controlAction],
          });
          return client.get("/stepped-measurement/progress", unknownSchema);
        case "get_progress":
          return client.get("/stepped-measurement/progress", unknownSchema);
      }
    },
  }),
];
