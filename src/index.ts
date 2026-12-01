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
import { startBridge, stopBridge } from './bridge/index.js';
import { runCommand } from './cli/index.js';
import { stopPlayingGenerators } from './api/rew-client.js';
import { callsSettled, stopSound } from './tools/in-flight.js';
import { WEB_PORT_ENV, startWebServer, webPortFromEnv, type WebServer } from './web/server.js';

/** Longest a shutdown waits for connections that do not close, and for REW to take a Stop. */
const SHUTDOWN_GRACE_MS = 2000;

/** Longest a client that is gone still has its running calls finished. */
const CALLS_GRACE_MS = 30_000;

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

  const exitAfterGrace = (): void => {
    setTimeout(() => process.exit(0), SHUTDOWN_GRACE_MS).unref();
  };
  const stopListening = async (): Promise<void> => {
    await Promise.all([stopBridge(), webApp?.close()]);
  };

  // The sound of running calls, and noise that was started and left playing
  const stopAllSound = async (): Promise<void> => {
    await Promise.all([stopSound(), stopPlayingGenerators()]);
  };

  // The client is gone. Calls already read are finished, so they stop their
  // own sound and are answered. Nothing then keeps the process alive, so it
  // ends by itself.
  let clientGone = false;
  const onClientGone = async (): Promise<void> => {
    if (clientGone) return;
    clientGone = true;
    void stopListening();
    // Calls in what was just read start before this
    await new Promise(resolve => setImmediate(resolve));
    let overdue: NodeJS.Timeout | undefined;
    await Promise.race([
      callsSettled(),
      new Promise(resolve => { overdue = setTimeout(resolve, CALLS_GRACE_MS); })
    ]);
    clearTimeout(overdue);
    exitAfterGrace();
    await stopAllSound();
  };
  process.stdin.once('end', () => void onClientGone());
  process.stdin.once('close', () => void onClientGone());

  // Told to stop now: sound is stopped without waiting for the call that plays it
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, async (): Promise<void> => {
      exitAfterGrace();
      await Promise.all([stopAllSound(), stopListening()]);
      await server.close();
      process.exit(0);
    });
  }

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
