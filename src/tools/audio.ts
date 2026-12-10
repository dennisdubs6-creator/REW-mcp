/**
 * Audio preflight tools: driver, sample rate, device selection, mic calibration,
 * and live input-level monitoring.
 */

import { z } from "zod";
import type { RewClient } from "../rew/client.js";
import { unknownSchema, wireNumberSchema } from "../rew/types.js";
import { defineTool, ADDITIVE, DESTRUCTIVE, READ_ONLY } from "../runtime/registry.js";

const inputCalSchema = z.looseObject({
  calDataAllInputs: z.looseObject({}).optional(),
});

async function readJavaDevices(client: RewClient): Promise<Record<string, unknown>> {
  const [inputDevice, input, inputChannel, numInputChannels, outputDevice, output] =
    await Promise.all([
      client.get("/audio/java/input-device", unknownSchema),
      client.get("/audio/java/input", unknownSchema),
      client.get("/audio/java/input-channel", unknownSchema),
      client.get("/audio/java/num-input-channels", wireNumberSchema),
      client.get("/audio/java/output-device", unknownSchema),
      client.get("/audio/java/output", unknownSchema),
    ]);
  return { inputDevice, input, inputChannel, numInputChannels, outputDevice, output };
}

async function readAudioConfig(client: RewClient): Promise<Record<string, unknown>> {
  const driver = await client.get(
    "/audio/driver",
    z.looseObject({ driver: z.string().optional() }),
  );
  const [sampleRate, inputCal, outputCal] = await Promise.all([
    client.get("/audio/samplerate", unknownSchema),
    client.get("/audio/input-cal", unknownSchema),
    client.get("/audio/output-cal", unknownSchema),
  ]);
  const devices =
    driver.driver === "Java"
      ? await readJavaDevices(client)
      : { deviceSelection: "read for the Java driver only (ASIO device paths are Windows-only)" };
  return { driver: driver.driver, sampleRate, inputCal, outputCal, ...devices };
}

export const audioTools = [
  defineTool({
    name: "get_audio_config",
    annotations: READ_ONLY,
    description:
      "Read REW's audio setup in one preflight call: driver, sample rate, input/output device and channel, and input/output calibration files. An empty inputCal.calDataAllInputs.calFilePath means no mic calibration is loaded.",
    inputSchema: {},
    handler: async ({ client }) => readAudioConfig(client),
  }),
  defineTool({
    name: "configure_audio",
    annotations: DESTRUCTIVE,
    description:
      "Set REW's audio driver, sample rate, and (under Java driver) input/output device and channel. Returns the resulting audio config.",
    inputSchema: {
      driver: z.string().optional().describe("Audio driver, e.g. 'Java' (macOS) or 'ASIO' (Windows)"),
      sampleRateHz: z.number().positive().optional().describe("Sample rate in Hz, e.g. 48000"),
      inputDevice: z.string().optional().describe("Java input device name"),
      input: z.string().optional().describe("Java input name for the selected device"),
      inputChannel: z.number().int().min(1).optional().describe("Input channel, 1-based"),
      outputDevice: z.string().optional().describe("Java output device name"),
      output: z.string().optional().describe("Java output name for the selected device"),
    },
    handler: async ({ client }, args) => {
      if (Object.values(args).every((v) => v === undefined)) {
        throw new Error("provide at least one audio setting to change (see get_audio_config)");
      }
      const javaFields = [
        args.inputDevice,
        args.input,
        args.inputChannel,
        args.outputDevice,
        args.output,
      ];
      if (
        args.driver !== undefined &&
        args.driver !== "Java" &&
        javaFields.some((v) => v !== undefined)
      ) {
        throw new Error(
          `driver '${args.driver}' is not 'Java' — switch driver first, then configure devices`,
        );
      }
      if (args.driver !== undefined) await client.post("/audio/driver", { driver: args.driver });
      if (args.sampleRateHz !== undefined) {
        await client.post("/audio/samplerate", { value: args.sampleRateHz, unit: "Hz" });
      }
      if (args.inputDevice !== undefined) {
        await client.post("/audio/java/input-device", { device: args.inputDevice });
      }
      if (args.input !== undefined) await client.post("/audio/java/input", { input: args.input });
      if (args.inputChannel !== undefined) {
        await client.post("/audio/java/input-channel", { channel: args.inputChannel });
      }
      if (args.outputDevice !== undefined) {
        await client.post("/audio/java/output-device", { device: args.outputDevice });
      }
      if (args.output !== undefined) {
        await client.post("/audio/java/output", { output: args.output });
      }
      return readAudioConfig(client);
    },
  }),
  defineTool({
    name: "set_input_calibration",
    annotations: DESTRUCTIVE,
    description:
      "Load or clear the microphone calibration file for the current input. Omit dBFSAt94dBSPL for USB mics (UMIK etc.) where REW derives sensitivity from the cal file.",
    inputSchema: {
      calFilePath: z
        .string()
        .describe("Path to mic cal file (forward slashes), or empty string to clear"),
      dBFSAt94dBSPL: z
        .number()
        .optional()
        .describe("Mic sensitivity dBFS at 94 dB SPL (omit for USB mics)"),
      fullScaleSineVrms: z.number().optional().describe("Full-scale sine Vrms for the input"),
    },
    handler: async ({ client }, args) => {
      const config = await client.get("/audio/input-cal", inputCalSchema);
      const { dBFSAt94dBSPL: _, fullScaleSineVrms: __, ...preserved } =
        config.calDataAllInputs ?? {};
      const calData = {
        ...preserved,
        calFilePath: args.calFilePath,
        ...(args.dBFSAt94dBSPL !== undefined ? { dBFSAt94dBSPL: args.dBFSAt94dBSPL } : {}),
        ...(args.fullScaleSineVrms !== undefined
          ? { fullScaleSineVrms: args.fullScaleSineVrms }
          : {}),
      };
      await client.put("/audio/input-cal", { ...config, calDataAllInputs: calData });
      return client.get("/audio/input-cal", unknownSchema);
    },
  }),
  defineTool({
    name: "input_levels",
    annotations: ADDITIVE,
    description:
      "Monitor live microphone input levels (dBFS RMS & peak per channel). Use 'start', then 'read', then 'stop'. Peak near 0 dBFS means clipping.",
    inputSchema: {
      action: z
        .enum(["start", "stop", "read"])
        .describe("'start'/'stop' toggle monitoring; 'read' returns the last RMS/peak levels"),
    },
    handler: async ({ client }, args) => {
      const commands = { start: "Start", stop: "Stop" } as const;
      if (args.action !== "read") {
        await client.post("/input-levels/command", { command: commands[args.action] });
      }
      return client.get("/input-levels/last-levels", unknownSchema);
    },
  }),
];
