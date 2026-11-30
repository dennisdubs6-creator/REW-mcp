#!/usr/bin/env node

/**
 * REW MCP Server
 * 
 * Model Context Protocol server for Room EQ Wizard measurement analysis.
 * 
 * Entry point: Sets up the MCP server and connects via stdio transport.
 */

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './server.js';
import { startBridge } from './bridge/index.js';
import { runCommand } from './cli/index.js';

/**
 * Create and start the MCP server
 */
async function main(): Promise<void> {
  // doctor, init, help; no command starts the server
  const exitCode = await runCommand(process.argv.slice(2));
  if (exitCode !== undefined) {
    process.exitCode = exitCode;
    return;
  }

  // Tools, resources and prompts, with only the capabilities the server implements
  const server = createServer();

  // Log server start
  server.onerror = (error): void => {
    console.error('[MCP Error]', error);
  };

  process.on('SIGINT', async (): Promise<void> => {
    const { stopBridge } = await import('./bridge/index.js');
    await stopBridge();
    await server.close();
    process.exit(0);
  });

  // Connect via stdio transport
  const transport = new StdioServerTransport();
  await server.connect(transport);

  console.error('REW MCP Server running on stdio');

  startBridge().catch((err: Error) => {
    console.error('[TUI Bridge] Failed to start:', err.message);
  });
}

// Start the server
main().catch((error) => {
  console.error('Fatal error starting server:', error);
  process.exit(1);
});
