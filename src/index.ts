#!/usr/bin/env node
/**
 * dubs-rew-mcp — Unified Room EQ Wizard MCP server.
 * Combines live-verified REW 5.40+ API control (from room-eq-wizard-mcp)
 * with ISO 3382 acoustic analysis, plain-language diagnosis, and iterative
 * optimization (from rew-mcp).
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { SERVER_VERSION } from "./version.js";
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

const SERVER_INSTRUCTIONS = [
  "Rules for working with REW via dubs-rew-mcp:",
  "- Prefer measurement UUIDs (or offline IDs) over 1-based REW indices, which shift when measurements are added, deleted, or reordered.",
  "- Identify the latest measurement by `date`, never by highest REW `index` (REW orders measurements by group, not chronologically).",
  "- Match `get_diagnostics` warnings/errors by their `time` against the measurement's `date` (from `get_measurement` or `list_measurements`) — diagnostics are session-wide.",
  "- Never boost acoustic cancellation nulls (SBIR or modal nulls) with EQ; snapshot with `eq_state(action='get')`, set conservative boost limits via `eq_match_target_settings` before `auto_eq`, and restore with `eq_state(action='restore')` unless the user keeps the EQ.",
  "- Pass measured midband `rt60Seconds` (from `get_rt60` or `analyze_decay`) to `room_mode_analysis` / `analyze_room` for exact Schroeder frequency.",
  "- Always stop any signal or live capture you start (`calibrate_spl(action='stop')`, `generator(play=false)`, `rta(action='control', controlAction='stop')`, `input_levels(action='stop')`).",
  "- Confirm with the user before destructive actions (`manage_measurement(action='delete')`, overwriting `.mdat` via `save_all_measurements`, `application(action='shutdown')`).",
].join("\n");

/** `dataDir` set: offline measurements and optimization sessions persist there. Unset: memory only. */
export function createServer(options?: { baseUrl?: string; dataDir?: string }) {
  const client = new RewClient({
    baseUrl: options?.baseUrl ?? process.env.REW_API_URL ?? "http://127.0.0.1:4735",
  });
  const dataDir = options?.dataDir;
  const store = new MeasurementStore(dataDir && join(dataDir, "offline-measurements.json"));
  const sessions = new SessionStore(dataDir && join(dataDir, "optimization-sessions.json"));

  const server = new McpServer(
    {
      name: "dubs-rew-mcp",
      version: SERVER_VERSION,
    },
    {
      instructions: SERVER_INSTRUCTIONS,
    },
  );

  registerTools(server, { client, store, sessions }, allTools);
  registerPrompts(server);
  registerResources(server, store, sessions);

  return { server, client, store, sessions };
}

async function main() {
  const { server } = createServer({
    dataDir: process.env.DUBS_REW_MCP_DATA_DIR || join(homedir(), ".dubs-rew-mcp"),
  });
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
