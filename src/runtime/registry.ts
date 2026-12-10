/**
 * Unified tool definition & MCP registration loop.
 * Every tool is a data entry (ToolDef); error mapping and shutdown call-tracking
 * live once here.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { RewApiError, type RewClient } from "../rew/client.js";
import type { MeasurementStore } from "../store/measurement-store.js";
import type { SessionStore } from "../store/session-store.js";
import { trackCall } from "./in-flight.js";

export interface ToolContext {
  client: RewClient;
  store: MeasurementStore;
  sessions: SessionStore;
}

/**
 * MCP tool annotations, required on every tool.
 * readOnlyHint: true only if the tool issues nothing but GET requests to REW and
 *   changes no local server state (enforced by a test that runs every read-only
 *   tool against a stubbed REW and fails on any non-GET request).
 * destructiveHint: true if the tool can overwrite, reset, or delete existing REW
 *   state or data, or play audio; false if it only adds new things.
 */
export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
}

export interface ToolDef {
  name: string;
  description: string;
  annotations: ToolAnnotations;
  inputSchema: z.ZodRawShape;
  /** Arguments a previous version accepted, mapped to a migration hint shown when a caller still sends them. */
  removedArgs?: Record<string, string>;
  handler: (ctx: ToolContext, args: Record<string, unknown>) => Promise<unknown>;
}

export function defineTool<Shape extends z.ZodRawShape>(def: {
  name: string;
  description: string;
  annotations: ToolAnnotations;
  inputSchema: Shape;
  removedArgs?: Record<string, string>;
  handler: (ctx: ToolContext, args: z.output<z.ZodObject<Shape>>) => Promise<unknown>;
}): ToolDef {
  return def as unknown as ToolDef;
}

export const measurementIdInput = z
  .string()
  .describe(
    "Measurement UUID (preferred — stable), 1-based REW index, or offline ingested measurement ID",
  );

export const rewMeasurementIdInput = z
  .string()
  .describe(
    "REW measurement UUID (preferred — stable) or 1-based index (shifts when measurements are added/removed)",
  );

export function registerTools(
  server: McpServer,
  ctx: ToolContext,
  tools: ToolDef[],
): void {
  const names = new Set<string>();
  for (const tool of tools) {
    if (names.has(tool.name)) {
      throw new Error(`duplicate tool name: ${tool.name}`);
    }
    names.add(tool.name);
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        // Strict: an unknown argument is an error, never silently dropped (a dropped
        // write argument would turn an intended update into a read that "succeeds").
        inputSchema: z.strictObject(tool.inputSchema, {
          error: (issue) =>
            issue.code === "unrecognized_keys"
              ? issue.keys
                  .map((key) => tool.removedArgs?.[key] ?? `Unknown argument '${key}' for ${tool.name}.`)
                  .join(" ")
              : undefined,
        }),
        annotations: tool.annotations,
      },
      async (args: Record<string, unknown>) => {
        return trackCall(
          (async () => {
            try {
              const result = await tool.handler(ctx, args);
              return {
                content: [
                  {
                    type: "text" as const,
                    text:
                      typeof result === "string"
                        ? result
                        : JSON.stringify(result, null, 1),
                  },
                ],
              };
            } catch (error) {
              const text =
                error instanceof RewApiError || error instanceof Error
                  ? error.message
                  : String(error);
              return { content: [{ type: "text" as const, text }], isError: true };
            }
          })(),
        );
      },
    );
  }
}

/** GET-only, no REW or local state change. */
export const READ_ONLY: ToolAnnotations = { readOnlyHint: true, destructiveHint: false };
/** Changes state, but only by adding (new measurements, groups, sessions, live monitoring). */
export const ADDITIVE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false };
/** Can overwrite settings or data, delete, run arbitrary commands, or play audio. */
export const DESTRUCTIVE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true };
