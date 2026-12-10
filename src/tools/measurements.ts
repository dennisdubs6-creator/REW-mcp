/**
 * REW measurement listing, metadata, file save/load, rename, delete, and command discovery.
 */

import { z } from "zod";
import { listMeasurements, measurementsCreatedBy, summarize } from "../rew/shared.js";
import { measurementSummarySchema, unknownSchema } from "../rew/types.js";
import { defineTool, measurementIdInput, rewMeasurementIdInput, ADDITIVE, DESTRUCTIVE, READ_ONLY } from "../runtime/registry.js";

export const measurementTools = [
  defineTool({
    name: "list_measurements",
    annotations: READ_ONLY,
    description:
      "List all measurements currently loaded in REW (UUID, index, title, notes, date, range) plus any offline ingested measurements in this session.",
    inputSchema: {},
    handler: async ({ client, store }) => {
      const offline = store.list().map((m) => ({
        id: m.id,
        source: m.source,
        title: m.title,
        speaker_id: m.speaker_id,
        condition: m.condition,
        has_frequency_response: Boolean(m.frequency_response?.frequencies_hz.length),
        has_impulse_response: Boolean(m.impulse_response?.samples.length),
      }));
      try {
        const rew = (await listMeasurements(client)).map(summarize);
        return offline.length > 0 ? { rew, offline } : rew;
      } catch (err) {
        if (offline.length > 0) {
          return {
            rew_unavailable: (err as Error).message,
            offline,
          };
        }
        throw err;
      }
    },
  }),
  defineTool({
    name: "get_measurement",
    annotations: READ_ONLY,
    description:
      "Get full metadata summary for a REW measurement (or an offline ingested measurement).",
    inputSchema: { measurement: measurementIdInput },
    handler: async ({ client, store }, args) => {
      const local = store.get(args.measurement);
      if (local) {
        return {
          id: local.id,
          source: local.source,
          title: local.title,
          notes: local.notes,
          timestamp: local.timestamp,
          speaker_id: local.speaker_id,
          condition: local.condition,
          has_frequency_response: Boolean(local.frequency_response?.frequencies_hz.length),
          has_impulse_response: Boolean(local.impulse_response?.samples.length),
          metadata: local.metadata,
        };
      }
      return client.get(
        `/measurements/${encodeURIComponent(args.measurement)}`,
        measurementSummarySchema,
      );
    },
  }),
  defineTool({
    name: "save_all_measurements",
    annotations: DESTRUCTIVE,
    description:
      "Save every loaded REW measurement to a single .mdat file (overwrites existing file). Use forward slashes in path.",
    inputSchema: {
      path: z.string().describe("Destination .mdat file path, forward slashes"),
      note: z.string().optional().describe("Note stored with the .mdat file"),
    },
    handler: async ({ client }, args) => {
      await client.command("/measurements/command", {
        command: "Save all",
        parameters: args.note !== undefined ? [args.path, args.note] : [args.path],
      });
      return `Saved all measurements to ${args.path}`;
    },
  }),
  defineTool({
    name: "load_measurement_files",
    annotations: ADDITIVE,
    description:
      "Load one or more .mdat files into REW and return the measurements that appeared.",
    inputSchema: {
      paths: z.array(z.string()).min(1).describe("File paths to load, forward slashes"),
    },
    handler: async ({ client }, args) => {
      const { created } = await measurementsCreatedBy(client, () =>
        client.command("/measurements/command", { command: "Load", parameters: args.paths }),
      );
      return { loadedCount: created.length, loaded: created.map(summarize) };
    },
  }),
  defineTool({
    name: "manage_measurement",
    annotations: DESTRUCTIVE,
    description:
      "Manage a single REW measurement: 'rename' (update title/notes), 'delete' (permanent, no undo), or 'get_commands' (list available REW commands for it).",
    inputSchema: {
      action: z.enum(["rename", "delete", "get_commands"]),
      measurement: rewMeasurementIdInput,
      title: z.string().optional().describe("New title (for action='rename')"),
      notes: z.string().optional().describe("New notes (for action='rename')"),
    },
    handler: async ({ client }, args) => {
      const id = encodeURIComponent(args.measurement);
      if (args.action === "rename") {
        if (args.title === undefined && args.notes === undefined) {
          throw new Error("provide title, notes, or both for rename");
        }
        await client.put(`/measurements/${id}`, { title: args.title, notes: args.notes });
        return `Updated measurement ${args.measurement}`;
      }
      if (args.action === "delete") {
        await client.delete(`/measurements/${id}`);
        return `Deleted measurement ${args.measurement}`;
      }
      return client.get(`/measurements/${id}/commands`, unknownSchema);
    },
  }),
];
