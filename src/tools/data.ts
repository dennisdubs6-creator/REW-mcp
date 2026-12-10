/**
 * Native REW measurement data reads: frequency response, RT60, impulse response,
 * distortion, group delay, and IR window settings.
 */

import { z } from "zod";
import { decimateLog, summarizeSpectrum } from "../analysis/spectrum.js";
import { decodeFloats } from "../rew/codec.js";
import {
  distortionSchema,
  impulseResponseOrMessageSchema,
  noDataMessageSchema,
  rt60Schema,
  SMOOTHING_VALUES,
  spectrumSchema,
  unknownSchema,
} from "../rew/types.js";
import { resolveFrequencyResponse } from "../store/measurement-store.js";
import { defineTool, measurementIdInput, rewMeasurementIdInput, ADDITIVE, READ_ONLY } from "../runtime/registry.js";

const groupDelayOrMessageSchema = z.union([spectrumSchema, noDataMessageSchema]);

const smoothingInput = z
  .enum(SMOOTHING_VALUES)
  .optional()
  .describe(
    "REW smoothing: 1/1, 1/2, 1/3, 1/6, 1/12, 1/24, 1/48, Var, Psy, ERB, or None.",
  );

export const dataTools = [
  defineTool({
    name: "get_frequency_response",
    annotations: READ_ONLY,
    description:
      "Get a measurement's frequency response as a log-spaced decimated curve plus summary statistics (works on live REW UUIDs or offline ingested IDs). For peak/null detection and diagnosis prefer analyze_response or analyze_room.",
    inputSchema: {
      measurement: measurementIdInput,
      smoothing: smoothingInput,
      maxPoints: z.number().int().min(10).max(500).default(120),
    },
    handler: async ({ client, store }, args) => {
      const resolved = await resolveFrequencyResponse(client, store, args.measurement, {
        smoothing: args.smoothing,
        ppo: 96,
      });
      const summary = summarizeSpectrum(resolved.fr);
      return {
        source: resolved.source,
        unit: resolved.fr.unit,
        smoothing: resolved.smoothingApplied,
        range_hz: summary.range_hz,
        mean_db: summary.mean_db,
        std_dev_db: summary.std_dev_db,
        points: decimateLog(resolved.fr.frequencies_hz, resolved.fr.spl_db, args.maxPoints),
      };
    },
  }),
  defineTool({
    name: "get_rt60",
    annotations: ADDITIVE,
    description:
      "Generate and read REW's native ISO 3382 RT60 parameters (EDT, T20, T30, Topt) per octave ('1') or one-third-octave ('3') band. Preferred over waterfall estimation.",
    inputSchema: {
      measurement: rewMeasurementIdInput,
      octaveFraction: z
        .enum(["1", "3"])
        .default("1")
        .describe("'1' for octave bands, '3' for one-third-octave bands"),
    },
    handler: async ({ client }, args) => {
      const id = encodeURIComponent(args.measurement);
      await client.command(`/measurements/${id}/command`, {
        command: "Generate RT60",
        parameters: {
          octaveFrac: Number(args.octaveFraction),
          filterOrder: 6,
          zeroPhaseFiltered: true,
          reverseFiltered: false,
        },
      });
      return client.get(`/measurements/${id}/rt60`, rt60Schema, {
        octaveFrac: args.octaveFraction,
      });
    },
  }),
  defineTool({
    name: "get_impulse_response",
    annotations: READ_ONLY,
    description:
      "Read a REW measurement's impulse response metadata and peak sample. For reflections and clarity analysis use analyze_impulse; for local ISO 3382 decay use analyze_decay.",
    inputSchema: {
      measurement: rewMeasurementIdInput,
      windowed: z.boolean().default(false),
      normalised: z.boolean().default(true),
    },
    handler: async ({ client }, args) => {
      const ir = await client.get(
        `/measurements/${encodeURIComponent(args.measurement)}/impulse-response`,
        impulseResponseOrMessageSchema,
        { windowed: args.windowed, normalised: args.normalised },
      );
      if (typeof ir.data !== "string") {
        throw new Error(
          `Measurement has no impulse response (REW: "${String(ir.message)}")`,
        );
      }
      const samples = decodeFloats(ir.data);
      let peak = 0;
      for (const s of samples) peak = Math.max(peak, Math.abs(s));
      return {
        sampleRate: ir.sampleRate,
        sampleIntervalSeconds: ir.sampleInterval,
        startTimeSeconds: ir.startTime,
        timingReference: ir.timingReference,
        numSamples: samples.length,
        windowed: args.windowed,
        normalised: args.normalised,
        peakSample: peak,
      };
    },
  }),
  defineTool({
    name: "measurement_data",
    annotations: READ_ONLY,
    description:
      "Read additional native REW measurement data: 'distortion' (THD/harmonics table), 'group_delay' (log-decimated seconds vs Hz), or 'ir_windows' (current IR window & FDW settings). Read-only; change IR windows with process_measurement(action='set_ir_windows').",
    inputSchema: {
      action: z.enum(["distortion", "group_delay", "ir_windows"]),
      measurement: rewMeasurementIdInput,
      ppo: z.number().int().min(1).max(48).default(3).describe("Points per octave for distortion"),
      unit: z.string().optional().describe("Distortion unit, e.g. 'percent' or 'dBr'"),
      maxPoints: z.number().int().min(10).max(500).default(120).describe("Max points for group_delay"),
    },
    removedArgs: {
      settings:
        "measurement_data no longer writes IR windows, so 'settings' was not applied. Use process_measurement(action='set_ir_windows', measurement, irWindowSettings).",
    },
    handler: async ({ client }, args) => {
      const id = encodeURIComponent(args.measurement);
      if (args.action === "distortion") {
        return client.get(`/measurements/${id}/distortion`, distortionSchema, {
          ppo: args.ppo,
          unit: args.unit,
        });
      }
      if (args.action === "group_delay") {
        const gd = await client.get(`/measurements/${id}/group-delay`, groupDelayOrMessageSchema, {
          ppo: 96,
        });
        if ("message" in gd || gd.freqsHz.length === 0) {
          const reason = "message" in gd ? `REW: "${String(gd.message)}"` : "empty response";
          throw new Error(`Measurement has no group delay (${reason}) — requires an impulse response`);
        }
        return {
          unit: gd.unit ?? "seconds",
          range_hz: [
            Math.round(gd.freqsHz[0] * 10) / 10,
            Math.round(gd.freqsHz[gd.freqsHz.length - 1] * 10) / 10,
          ],
          points: decimateLog(gd.freqsHz, gd.magDb, args.maxPoints),
        };
      }
      return client.get(`/measurements/${id}/ir-windows`, unknownSchema);
    },
  }),
];
