#!/usr/bin/env node
/**
 * dubs-rew-mcp — Unified Room EQ Wizard MCP server.
 * Combines live-verified REW 5.40+ API control (from room-eq-wizard-mcp)
 * with ISO 3382 acoustic analysis, plain-language diagnosis, and iterative
 * optimization (from rew-mcp).
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { RewClient } from "./rew/client.js";
import { MeasurementStore } from "./store/measurement-store.js";
import { SessionStore } from "./store/session-store.js";
import { registerTools } from "./runtime/registry.js";
import { callsSettled, stopAllSound } from "./runtime/in-flight.js";
import { allTools } from "./tools/index.js";
import { registerPrompts } from "./prompts/index.js";
import { registerResources } from "./resources/index.js";

export function createServer(options?: { baseUrl?: string }) {
  const client = new RewClient({
    baseUrl: options?.baseUrl ?? process.env.REW_API_URL ?? "http://127.0.0.1:4735",
  });
  const store = new MeasurementStore();
  const sessions = new SessionStore();

  const server = new McpServer({
    name: "dubs-rew-mcp",
    version: "1.0.0",
  });

  registerTools(server, { client, store, sessions }, allTools);
  registerPrompts(server);
  registerResources(server, store, sessions);

  return { server, client, store, sessions };
}

async function main() {
  const { server } = createServer();
  const transport = new StdioServerTransport();

  let shuttingDown = false;
  const shutdown = async (signal?: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    await stopAllSound();
    if (signal) {
      // Explicit termination signal: silence immediately and exit cleanly
      await server.close().catch(() => undefined);
      process.exit(0);
    } else {
      // Client closed transport: wait briefly for running calls to finish
      await callsSettled(30_000);
      await server.close().catch(() => undefined);
    }
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  transport.onclose = () => void shutdown();

  await server.connect(transport);
}

const isMain =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("/index.js") || process.argv[1].endsWith("\\index.js"));

if (isMain) {
  main().catch((err) => {
    console.error("dubs-rew-mcp fatal error:", err);
    process.exit(1);
  });
}
