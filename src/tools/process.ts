/**
 * REW measurement processing (averaging, SPL alignment, trace arithmetic,
 * smoothing, SPL offset, IR alignment, minimum/excess phase generation).
 * Also supports offline averaging when all measurement IDs are offline ingested.
 */

import { z } from "zod";
import { averageFrequencyResponses } from "../analysis/averaging.js";
import type { RewClient } from "../rew/client.js";
import { awaitMeasurementsCreatedBy, newestMeasurement, summarize } from "../rew/shared.js";
import { SMOOTHING_VALUES } from "../rew/types.js";
import { defineTool, measurementIdInput, rewMeasurementIdInput } from "../runtime/registry.js";

async function runProcess(
  client: RewClient,
  processName: string,
  measurements: string[],
  parameters: Record<string, unknown>,
) {
  const result = await client.command("/measurements/process-measurements", {
    processName,
    measurementUUIDs: measurements,
    parameters,
  });
  const created = await newestMeasurement(client);
  return {
    processName,
    result: result ?? "completed",
    newestMeasurement: created !== null ? summarize(created) : null,
  };
}

export const processTools = [
  defineTool({
    name: "average_measurements",
    description:
      "Average 2+ measurements into a new measurement. Uses REW's native averaging for live REW measurements (default: 'Vector average'), or computes an offline average stored locally when all IDs are offline ingested.",
    inputSchema: {
      measurements: z.array(measurementIdInput).min(2),
      method: z
        .enum([
          "Vector average",
          "RMS average",
          "dB average",
          "Magn plus phase average",
          "dB plus phase average",
          "Vector sum",
        ])
        .default("Vector average"),
      name: z.string().optional().describe("Name for offline averaged measurement"),
    },
    handler: async ({ client, store }, args) => {
      const allOffline = args.measurements.every((id) => store.has(id));
      if (allOffline) {
        const inputs = args.measurements.map((id) => {
          const m = store.get(id)!;
          if (!m.frequency_response) {
            throw new Error(`Offline measurement '${id}' has no frequency response`);
          }
          return m.frequency_response;
        });
        const offlineMethod =
          args.method === "dB average"
            ? "db"
            : args.method === "RMS average"
              ? "rms"
              : "vector";
        const avg = averageFrequencyResponses(inputs, offlineMethod);
        const saved = store.save({
          source: "offline_ingest",
          title: args.name ?? `Average (${args.measurements.join(", ")})`,
          timestamp: new Date().toISOString(),
          frequency_response: avg.averaged,
        });
        return {
          source: "offline_ingest",
          id: saved.id,
          title: saved.title,
          method_requested: avg.method_requested,
          method_used: avg.method_used,
          has_phase: avg.has_phase,
          warnings: avg.warnings,
        };
      }
      return runProcess(client, args.method, args.measurements, {});
    },
  }),
  defineTool({
    name: "process_measurement",
    description:
      "Run REW measurement processing: 'align_spl' (level-match in place), 'arithmetic' (A+B, A-B, A/B, 1/A...), 'smooth' (mutates measurement in place — prefer smoothing param on analyze_response instead), 'add_spl_offset' (mutates in place), 'align_ir' (Time align / Cross corr align / Remove IR delays — mutates timing), or 'generate_phase_version' (creates new minimum/excess phase measurement).",
    inputSchema: {
      action: z.enum([
        "align_spl",
        "arithmetic",
        "smooth",
        "add_spl_offset",
        "align_ir",
        "generate_phase_version",
      ]),
      measurement: rewMeasurementIdInput.optional().describe("Single target measurement"),
      measurements: z.array(rewMeasurementIdInput).optional().describe("Multiple measurements for align_spl/align_ir"),
      measurementA: rewMeasurementIdInput.optional().describe("A for arithmetic"),
      measurementB: rewMeasurementIdInput.optional().describe("B for arithmetic"),
      operation: z.string().optional().describe("REW arithmetic function, e.g. 'A - B', '1 / A'"),
      maxGainDb: z.number().optional(),
      lowerLimitHz: z.number().optional(),
      upperLimitHz: z.number().optional(),
      mergeFrequencyHz: z.number().optional(),
      mergeBlend: z.boolean().optional(),
      targetLevelDb: z.number().optional(),
      autoTarget: z.boolean().optional(),
      excludeNotches: z.boolean().optional(),
      targetDb: z.string().default("average").describe("Target SPL or 'average' for align_spl"),
      frequencyHz: z.number().positive().default(1000).describe("Centre frequency for align_spl"),
      spanOctaves: z.number().positive().default(2).describe("Span for align_spl"),
      smoothing: z.enum(SMOOTHING_VALUES).optional().describe("Smoothing for action='smooth'"),
      offsetDb: z.number().optional().describe("dB offset for action='add_spl_offset'"),
      irMethod: z
        .enum(["Time align", "Align IR start", "Cross corr align", "Remove IR delays"])
        .default("Time align"),
      phaseKind: z.enum(["minimum", "excess"]).default("minimum"),
      includeCal: z.boolean().default(true),
      appendLfTail: z.boolean().default(false),
      lfTailStartHz: z.number().positive().optional(),
      lfTailSlopeDbPerOctave: z.number().min(0).optional(),
      appendHfTail: z.boolean().default(false),
      hfTailStartHz: z.number().positive().optional(),
      hfTailSlopeDbPerOctave: z.number().max(0).optional(),
      frequencyWarping: z.boolean().default(false),
      replicateData: z.boolean().default(false),
    },
    handler: async ({ client }, args) => {
      switch (args.action) {
        case "align_spl": {
          if (!args.measurements || args.measurements.length === 0) {
            throw new Error("align_spl requires 'measurements'");
          }
          return runProcess(client, "Align SPL", args.measurements, {
            targetdB: args.targetDb,
            frequencyHz: String(args.frequencyHz),
            spanOctaves: args.spanOctaves,
          });
        }
        case "arithmetic": {
          if (!args.measurementA || !args.measurementB || !args.operation) {
            throw new Error("arithmetic requires measurementA, measurementB, and operation");
          }
          return runProcess(client, "Arithmetic", [args.measurementA, args.measurementB], {
            function: args.operation,
            maxGain: args.maxGainDb !== undefined ? String(args.maxGainDb) : undefined,
            lowerLimit: args.lowerLimitHz !== undefined ? String(args.lowerLimitHz) : undefined,
            upperLimit: args.upperLimitHz !== undefined ? String(args.upperLimitHz) : undefined,
            mergeFrequency:
              args.mergeFrequencyHz !== undefined ? String(args.mergeFrequencyHz) : undefined,
            mergeBlend: args.mergeBlend,
            targetLevel: args.targetLevelDb !== undefined ? String(args.targetLevelDb) : undefined,
            autoTarget: args.autoTarget,
            excludeNotches: args.excludeNotches,
          });
        }
        case "smooth": {
          if (!args.measurement || !args.smoothing) {
            throw new Error("smooth requires 'measurement' and 'smoothing'");
          }
          await client.command(`/measurements/${encodeURIComponent(args.measurement)}/command`, {
            command: "Smooth",
            parameters: { smoothing: args.smoothing },
          });
          return `Applied ${args.smoothing} smoothing to ${args.measurement}`;
        }
        case "add_spl_offset": {
          if (!args.measurement || args.offsetDb === undefined) {
            throw new Error("add_spl_offset requires 'measurement' and 'offsetDb'");
          }
          await client.command(`/measurements/${encodeURIComponent(args.measurement)}/command`, {
            command: "Add SPL offset",
            parameters: { offset: args.offsetDb },
          });
          return `Added ${args.offsetDb} dB offset to ${args.measurement}`;
        }
        case "align_ir": {
          if (!args.measurements || args.measurements.length === 0) {
            throw new Error("align_ir requires 'measurements'");
          }
          const result = await client.command("/measurements/process-measurements", {
            processName: args.irMethod,
            measurementUUIDs: args.measurements,
            parameters: {},
          });
          return { processName: args.irMethod, result: result ?? "completed", createdMeasurement: false };
        }
        case "generate_phase_version": {
          if (!args.measurement) {
            throw new Error("generate_phase_version requires 'measurement'");
          }
          const command =
            args.phaseKind === "minimum" ? "Minimum phase version" : "Excess phase version";
          const parameters = {
            "include cal": args.includeCal,
            "append lf tail": args.appendLfTail,
            "lf tail start": args.lfTailStartHz,
            "lf tail slope": args.lfTailSlopeDbPerOctave,
            "append hf tail": args.appendHfTail,
            "hf tail start": args.hfTailStartHz,
            "hf tail slope": args.hfTailSlopeDbPerOctave,
            "frequency warping": args.frequencyWarping,
            "replicate data": args.replicateData,
          };
          const { created } = await awaitMeasurementsCreatedBy(
            client,
            () =>
              client.command(`/measurements/${encodeURIComponent(args.measurement!)}/command`, {
                command,
                parameters,
              }),
            `${command} produced no measurement — source needs a valid impulse response`,
          );
          return { command, measurement: summarize(created[created.length - 1]) };
        }
      }
    },
  }),
];
