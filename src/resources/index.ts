/**
 * MCP Resources exposing offline ingested measurements and active optimization sessions.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { MeasurementStore } from "../store/measurement-store.js";
import type { SessionStore } from "../store/session-store.js";

export function registerResources(
  server: McpServer,
  store: MeasurementStore,
  sessions: SessionStore,
): void {
  server.registerResource(
    "offline-measurements",
    "rew://measurements/offline",
    {
      description: "Summary list of offline ingested REW text measurements (saved on disk across server restarts)",
      mimeType: "application/json",
    },
    async () => ({
      contents: [
        {
          uri: "rew://measurements/offline",
          mimeType: "application/json",
          text: JSON.stringify(
            store.list().map((m) => ({
              id: m.id,
              title: m.title,
              speaker_id: m.speaker_id,
              condition: m.condition,
              timestamp: m.timestamp,
              has_frequency_response: Boolean(m.frequency_response?.frequencies_hz.length),
              has_impulse_response: Boolean(m.impulse_response?.samples.length),
            })),
            null,
            2,
          ),
        },
      ],
    }),
  );

  server.registerResource(
    "optimization-sessions",
    "rew://optimization/sessions",
    {
      description: "Active and past room placement optimization sessions and validation history (saved on disk across server restarts)",
      mimeType: "application/json",
    },
    async () => ({
      contents: [
        {
          uri: "rew://optimization/sessions",
          mimeType: "application/json",
          text: JSON.stringify(sessions.list(), null, 2),
        },
      ],
    }),
  );
}
