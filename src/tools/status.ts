/**
 * REW status, diagnostics, application lifecycle, and universal command escape hatch.
 */

import { SERVER_VERSION } from "../version.js";
import { z } from "zod";
import type { RewClient } from "../rew/client.js";
import { listMeasurements } from "../rew/shared.js";
import { unknownSchema } from "../rew/types.js";
import { defineTool, rewMeasurementIdInput, DESTRUCTIVE, READ_ONLY } from "../runtime/registry.js";

async function readDiagnostics(client: RewClient) {
  const read = (path: string) => client.get(path, unknownSchema);
  const [lastError, lastWarning, errors, warnings, inhibitGraphUpdates, apiLogging] =
    await Promise.all([
      read("/application/last-error"),
      read("/application/last-warning"),
      read("/application/errors"),
      read("/application/warnings"),
      read("/application/inhibit-graph-updates"),
      read("/application/logging"),
    ]);
  return { lastError, lastWarning, errors, warnings, inhibitGraphUpdates, apiLogging };
}

const COMMAND_AREAS = {
  application: { path: "/application/command", needsMeasurement: false },
  measurements: { path: "/measurements/command", needsMeasurement: false },
  measure: { path: "/measure/command", needsMeasurement: false },
  generator: { path: "/generator/command", needsMeasurement: false },
  measurement: { path: "/measurements/{m}/command", needsMeasurement: true },
  eq: { path: "/measurements/{m}/eq/command", needsMeasurement: true },
} as const;

export const statusTools = [
  defineTool({
    name: "status",
    annotations: READ_ONLY,
    description:
      "Check the REW API connection and report application state: reachability, measurement count, offline ingested count, and any logged REW errors or warnings. Run this first if other tools fail.",
    inputSchema: {},
    handler: async ({ client, store }) => {
      await client.get("/application/commands", unknownSchema);
      const [measurements, errors, warnings] = await Promise.all([
        listMeasurements(client),
        client.get("/application/errors", unknownSchema),
        client.get("/application/warnings", unknownSchema),
      ]);
      return {
        connected: true,
        serverVersion: SERVER_VERSION,
        apiUrl: client.baseUrl,
        measurementCount: measurements.length,
        offlineMeasurementCount: store.list().length,
        errors,
        warnings,
      };
    },
  }),
  defineTool({
    name: "get_diagnostics",
    annotations: READ_ONLY,
    description:
      "Read REW's diagnostics: last error/warning, full logs, inhibitGraphUpdates, and apiLogging flags.",
    inputSchema: {},
    handler: async ({ client }) => readDiagnostics(client),
  }),
  defineTool({
    name: "clear_command_in_progress",
    annotations: DESTRUCTIVE,
    description:
      "Clear REW's internal 'command in progress' lock — recovery for a wedged REW command.",
    inputSchema: {},
    handler: async ({ client }) => {
      const result = await client.post("/application/command", {
        command: "Clear command in progress",
      });
      return result ?? "cleared";
    },
  }),
  defineTool({
    name: "application",
    annotations: DESTRUCTIVE,
    description:
      "Application-level utilities: list_commands (discover raw REW commands for an area), configure (set inhibitGraphUpdates and/or apiLogging), or shutdown (close REW; requires confirm=true).",
    inputSchema: {
      action: z
        .enum(["list_commands", "configure", "shutdown"])
        .describe("Action to perform"),
      area: z
        .enum(["application", "measurements", "measure", "generator", "rta"])
        .optional()
        .describe("Command area for action='list_commands'"),
      inhibitGraphUpdates: z
        .boolean()
        .optional()
        .describe("Suppress graph redraws during bulk edits (action='configure')"),
      apiLogging: z
        .boolean()
        .optional()
        .describe("Log API traffic to rew_output.txt (action='configure')"),
      confirm: z
        .boolean()
        .optional()
        .describe("Must be true for action='shutdown'"),
    },
    handler: async ({ client }, args) => {
      if (args.action === "list_commands") {
        if (!args.area) {
          throw new Error("application action='list_commands' requires 'area'");
        }
        const paths = {
          application: "/application/commands",
          measurements: "/measurements/commands",
          measure: "/measure/commands",
          generator: "/generator/commands",
          rta: "/rta/commands",
        } as const;
        return client.get(paths[args.area], unknownSchema);
      }
      if (args.action === "configure") {
        if (args.inhibitGraphUpdates === undefined && args.apiLogging === undefined) {
          throw new Error("provide inhibitGraphUpdates and/or apiLogging to change");
        }
        if (args.inhibitGraphUpdates !== undefined) {
          await client.post("/application/inhibit-graph-updates", args.inhibitGraphUpdates);
        }
        if (args.apiLogging !== undefined) {
          await client.post("/application/logging", args.apiLogging);
        }
        return readDiagnostics(client);
      }
      if (args.confirm !== true) {
        throw new Error(
          "application shutdown requires confirm=true — this closes REW and makes the API unreachable",
        );
      }
      await client.post("/application/command", { command: "Shutdown" });
      return { shuttingDown: true };
    },
  }),
  defineTool({
    name: "run_rew_command",
    annotations: DESTRUCTIVE,
    description:
      "Universal escape hatch to run any REW command on an endpoint area (application, measurements, measure, generator, measurement, eq). Discover command names with application(action='list_commands') or manage_measurement(action='get_commands').",
    inputSchema: {
      area: z
        .enum(["application", "measurements", "measure", "generator", "measurement", "eq"])
        .describe("Target REW command area"),
      command: z.string().describe("Exact REW command name"),
      parameters: z
        .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
        .optional()
        .describe("Command parameters (object for named params or array for positional params)"),
      measurement: rewMeasurementIdInput
        .optional()
        .describe("Required for 'measurement' and 'eq' areas; omit for others"),
    },
    handler: async ({ client }, args) => {
      const spec = COMMAND_AREAS[args.area];
      const measurement = args.measurement?.trim();
      const hasMeasurement = measurement !== undefined && measurement.length > 0;
      if (spec.needsMeasurement !== hasMeasurement) {
        throw new Error(
          spec.needsMeasurement
            ? `area '${args.area}' requires a 'measurement' (UUID or 1-based index)`
            : `area '${args.area}' does not take a 'measurement'`,
        );
      }
      const endpoint = spec.path.replace("{m}", encodeURIComponent(measurement ?? ""));
      const body =
        args.parameters !== undefined
          ? { command: args.command, parameters: args.parameters }
          : { command: args.command };
      const result = await client.command(endpoint, body);
      return result ?? `Command '${args.command}' completed`;
    },
  }),
];
