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

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: z.ZodRawShape;
  handler: (ctx: ToolContext, args: Record<string, unknown>) => Promise<unknown>;
}

export function defineTool<Shape extends z.ZodRawShape>(def: {
  name: string;
  description: string;
  inputSchema: Shape;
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
      { description: tool.description, inputSchema: tool.inputSchema },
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
