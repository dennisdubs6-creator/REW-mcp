/**
 * REW measurement groups management.
 */

import { z } from "zod";
import type { RewClient } from "../rew/client.js";
import { resolveUuid } from "../rew/shared.js";
import { groupInfoSchema, groupListSchema, groupMeasurementsSchema } from "../rew/types.js";
import { defineTool, rewMeasurementIdInput, ADDITIVE, DESTRUCTIVE } from "../runtime/registry.js";

const groupUuidInput = z.string().describe("Group UUID");

async function addToGroup(
  client: RewClient,
  groupUuid: string,
  measurements: string[],
): Promise<string[]> {
  const added: string[] = [];
  for (const m of measurements) {
    const uuid = await resolveUuid(client, m);
    await client.post(`/groups/${encodeURIComponent(groupUuid)}/measurements`, { uuid });
    added.push(uuid);
  }
  return added;
}

export const groupTools = [
  defineTool({
    name: "create_group",
    annotations: ADDITIVE,
    description:
      "Create a new REW measurement group, optionally placing measurements in it immediately. Returns the group including its UUID.",
    inputSchema: {
      name: z.string().describe("Group name (must not match an existing group)"),
      notes: z.string().optional(),
      measurements: z.array(rewMeasurementIdInput).default([]),
    },
    handler: async ({ client }, args) => {
      const group = groupInfoSchema.parse(
        await client.post("/groups", { name: args.name, notes: args.notes }),
      );
      try {
        const added = await addToGroup(client, group.uuid, args.measurements);
        return { ...group, addedCount: added.length, added };
      } catch (error) {
        throw new Error(
          `group '${args.name}' was created (uuid ${group.uuid}) but adding measurements failed: ${(error as Error).message}`,
        );
      }
    },
  }),
  defineTool({
    name: "add_measurements_to_group",
    annotations: ADDITIVE,
    description: "Add one or more REW measurements to an existing group.",
    inputSchema: {
      group: groupUuidInput,
      measurements: z.array(rewMeasurementIdInput).min(1),
    },
    handler: async ({ client }, args) => {
      const added = await addToGroup(client, args.group, args.measurements);
      return { addedCount: added.length, added };
    },
  }),
  defineTool({
    name: "manage_groups",
    annotations: DESTRUCTIVE,
    description:
      "List groups ('list'), update a group's name/notes ('update'), delete a group ('delete', measurements stay intact), or list a group's measurements ('get_measurements').",
    inputSchema: {
      action: z.enum(["list", "update", "delete", "get_measurements"]),
      group: groupUuidInput.optional().describe("Required for update, delete, get_measurements"),
      name: z.string().optional().describe("New name (for action='update')"),
      notes: z.string().optional().describe("New notes (for action='update')"),
    },
    handler: async ({ client }, args) => {
      if (args.action === "list") {
        return client.get("/groups", groupListSchema);
      }
      if (!args.group) {
        throw new Error(`manage_groups action='${args.action}' requires 'group' UUID`);
      }
      const id = encodeURIComponent(args.group);
      if (args.action === "update") {
        if (args.name === undefined && args.notes === undefined) {
          throw new Error("provide name, notes, or both for update");
        }
        await client.put(`/groups/${id}`, { name: args.name, notes: args.notes });
        return `Updated group ${args.group}`;
      }
      if (args.action === "delete") {
        await client.delete(`/groups/${id}`);
        return `Deleted group ${args.group}`;
      }
      return client.get(`/groups/${id}/measurements`, groupMeasurementsSchema);
    },
  }),
];
