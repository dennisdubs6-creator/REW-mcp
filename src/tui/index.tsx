#!/usr/bin/env node

/**
 * TUI entry point.
 *
 * Reads CLI arguments (--host, --port, --help) and renders the
 * App component using ink.
 */

import { render } from 'ink';
import { App } from './app.js';
import { parseArgs } from './args.js';

const { host, port, help } = parseArgs(process.argv);

if (help) {
  const usage = `
rew-mcp-tui - REW MCP TUI Dashboard

Usage:
  rew-mcp-tui [options]

Options:
  --host <host>   WebSocket host (default: localhost)
  --port <port>   WebSocket port (default: REW_TUI_PORT, or 52380)
  --help, -h      Show this help message
`;
  process.stdout.write(usage);
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

const instance = render(<App host={host} port={port} />);

void instance.waitUntilExit();
