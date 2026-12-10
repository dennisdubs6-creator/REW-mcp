/**
 * REW native Alignment Tool (subwoofer-to-mains phase/delay alignment & summed prediction).
 */

import { z } from "zod";
import type { RewClient } from "../rew/client.js";
import { measurementsCreatedBy, resolveIndex, summarize } from "../rew/shared.js";
import { unknownSchema, wireNumberSchema } from "../rew/types.js";
import { defineTool, rewMeasurementIdInput, ADDITIVE, DESTRUCTIVE } from "../runtime/registry.js";

const ALIGNMENT_ENDPOINTS = [
  "mode",
  "frequency",
  "index-a",
  "index-b",
  "gain-a",
  "gain-b",
  "delay-b",
  "invert-a",
  "invert-b",
  "max-positive-delay",
  "max-negative-delay",
] as const;

async function postSettings(client: RewClient, settings: Record<string, unknown>): Promise<void> {
  for (const [endpoint, value] of Object.entries(settings)) {
    if (value !== undefined) await client.post(`/alignment-tool/${endpoint}`, value);
  }
}

async function readState(client: RewClient): Promise<Record<string, unknown>> {
  const entries = await Promise.all(
    ALIGNMENT_ENDPOINTS.map(async (ep) => [ep, await client.get(`/alignment-tool/${ep}`, unknownSchema)] as const),
  );
  return Object.fromEntries(entries);
}

export const alignmentTools = [
  defineTool({
    name: "align_measurements",
    annotations: DESTRUCTIVE,
    description:
      "Phase-align measurement B (e.g. sub) to measurement A (e.g. mains) at crossover frequencyHz using REW's native alignment tool. Returns computed delayBMs (and equivalent phase degrees). Follow with create_aligned_sum.",
    inputSchema: {
      measurementA: rewMeasurementIdInput.describe("Reference measurement (e.g. mains)"),
      measurementB: rewMeasurementIdInput.describe("Measurement to delay (e.g. sub)"),
      frequencyHz: z.number().positive().default(80).describe("Crossover frequency, Hz"),
      invertB: z.boolean().default(false).describe("Invert B polarity before aligning"),
      maxPositiveDelayMs: z.number().optional(),
      maxNegativeDelayMs: z.number().optional(),
    },
    handler: async ({ client }, args) => {
      const [indexA, indexB] = await Promise.all([
        resolveIndex(client, args.measurementA),
        resolveIndex(client, args.measurementB),
      ]);
      await postSettings(client, {
        "index-a": indexA,
        "index-b": indexB,
        mode: "Phase",
        "invert-b": args.invertB,
        "max-positive-delay": args.maxPositiveDelayMs,
        "max-negative-delay": args.maxNegativeDelayMs,
      });
      const result = await client.command("/alignment-tool/command", {
        command: "Align phase",
        frequency: args.frequencyHz,
      });
      const delayBMs = await client.get("/alignment-tool/delay-b", wireNumberSchema);
      const phaseDeg = Math.round(360 * args.frequencyHz * (delayBMs / 1000) * 10) / 10;
      return {
        delayBMs,
        equivalentPhaseDeg: phaseDeg,
        invertB: args.invertB,
        frequencyHz: args.frequencyHz,
        result: result ?? "completed",
      };
    },
  }),
  defineTool({
    name: "create_aligned_sum",
    annotations: ADDITIVE,
    description:
      "Create a new REW measurement containing the aligned sum of slots A and B with the current alignment tool settings.",
    inputSchema: {},
    handler: async ({ client }) => {
      const { result, created } = await measurementsCreatedBy(client, () =>
        client.command("/alignment-tool/command", { command: "Aligned sum" }),
      );
      return {
        result: result ?? "completed",
        createdMeasurements: created.map(summarize),
      };
    },
  }),
  defineTool({
    name: "alignment_tool",
    annotations: DESTRUCTIVE,
    description:
      "Inspect, manually configure, or run a raw command on REW's alignment tool ('get_state', 'configure', or 'run_command').",
    inputSchema: {
      action: z.enum(["get_state", "configure", "run_command"]),
      measurementA: rewMeasurementIdInput.optional(),
      measurementB: rewMeasurementIdInput.optional(),
      mode: z.enum(["Phase", "Impulse"]).optional(),
      frequencyHz: z.number().positive().optional(),
      gainADb: z.number().optional(),
      gainBDb: z.number().optional(),
      delayBMs: z.number().optional(),
      invertA: z.boolean().optional(),
      invertB: z.boolean().optional(),
      maxPositiveDelayMs: z.number().optional(),
      maxNegativeDelayMs: z.number().optional(),
      command: z.string().optional().describe("Raw alignment command for action='run_command'"),
      parameters: z
        .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
        .optional()
        .describe("Extra top-level fields for action='run_command'"),
    },
    handler: async ({ client }, args) => {
      if (args.action === "get_state") {
        const [state, availableModes, availableCommands] = await Promise.all([
          readState(client),
          client.get("/alignment-tool/modes", unknownSchema),
          client.get("/alignment-tool/commands", unknownSchema),
        ]);
        return { ...state, availableModes, availableCommands };
      }
      if (args.action === "configure") {
        const indexA =
          args.measurementA !== undefined
            ? await resolveIndex(client, args.measurementA)
            : undefined;
        const indexB =
          args.measurementB !== undefined
            ? await resolveIndex(client, args.measurementB)
            : undefined;
        const settings = {
          "index-a": indexA,
          "index-b": indexB,
          mode: args.mode,
          frequency: args.frequencyHz,
          "gain-a": args.gainADb,
          "gain-b": args.gainBDb,
          "delay-b": args.delayBMs,
          "invert-a": args.invertA,
          "invert-b": args.invertB,
          "max-positive-delay": args.maxPositiveDelayMs,
          "max-negative-delay": args.maxNegativeDelayMs,
        };
        if (Object.values(settings).every((v) => v === undefined)) {
          throw new Error("provide at least one alignment setting to change");
        }
        await postSettings(client, settings);
        return readState(client);
      }
      if (!args.command) {
        throw new Error("alignment_tool action='run_command' requires 'command'");
      }
      const result = await client.command("/alignment-tool/command", {
        command: args.command,
        ...args.parameters,
      });
      return result ?? `Command '${args.command}' completed`;
    },
  }),
];
