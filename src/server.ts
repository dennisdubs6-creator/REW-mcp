/**
 * The MCP server: identity, declared capabilities and every handler.
 *
 * `src/index.ts` connects it to stdio; tests connect the same server to an
 * in-memory transport, so what tests exercise is what clients get.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { ServerCapabilities } from '@modelcontextprotocol/sdk/types.js';
import { registerTools } from './tools/index.js';
import { registerResources } from './resources/index.js';
import { registerPrompts } from './prompts/index.js';

/** The server's name and version, as sent in `initialize`. */
export const SERVER_INFO = { name: 'rew-mcp', version: '2.0.0' } as const;

/**
 * Only what the server implements (MCP 2025-11-25, "Capabilities"). The tool,
 * prompt and resource lists are fixed apart from chart resources, and the
 * server sends no `list_changed` notification for them, so `listChanged` is
 * not declared; there is no `resources/subscribe` handler and no log
 * messages are sent, so neither `subscribe` nor `logging` is declared.
 */
export const SERVER_CAPABILITIES: ServerCapabilities = {
  tools: {},
  prompts: {},
  resources: {}
};

/** A server with every tool, resource and prompt registered, not yet connected. */
export function createServer(): Server {
  const server = new Server(SERVER_INFO, { capabilities: SERVER_CAPABILITIES });
  registerTools(server);
  registerResources(server);
  registerPrompts(server);
  return server;
}
