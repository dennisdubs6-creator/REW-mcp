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
import { WEB_PORT_ENV, startWebServer, webPortFromEnv, type WebServer } from './web/server.js';

/**
 * Create and start the MCP server
 */
async function main(): Promise<void> {
  // doctor, init, web, help; no command starts the server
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

  let webApp: WebServer | undefined;

  process.on('SIGINT', async (): Promise<void> => {
    const { stopBridge } = await import('./bridge/index.js');
    await stopBridge();
    await webApp?.close();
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

  // The web app beside the server, on the same measurements; off unless a port is named
  const webPort = webPortFromEnv();
  if (typeof webPort === 'object') {
    console.error(`[Web app] Not started: ${webPort.problem}`);
  } else if (webPort !== undefined) {
    startWebServer({ port: webPort, withMcpServer: true })
      .then((started) => {
        webApp = started;
        console.error(`REW MCP web app (${WEB_PORT_ENV}): ${started.url}`);
      })
      .catch((err: Error) => {
        console.error('[Web app] Failed to start:', err.message);
      });
  }
}

// Start the server
main().catch((error) => {
  console.error('Fatal error starting server:', error);
  process.exit(1);
});
