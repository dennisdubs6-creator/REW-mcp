/**
 * The built server as an MCP client runs it: started on stdio, and gone when
 * the client is. Runs `dist/index.js`, so build first (`npm run build`).
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

const ENTRY = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const TIMEOUT_MS = 20_000;
const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } }
});

const children: ChildProcessWithoutNullStreams[] = [];

afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
});

/** A port nothing listens on; also checks that a port is free again. */
function claimPort(port = 0): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', () => {
      const claimed = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(claimed));
    });
  });
}

interface Started {
  child: ChildProcessWithoutNullStreams;
  port: number;
  stdout: () => string;
  stderr: () => string;
  exited: Promise<number | null>;
}

async function start(): Promise<Started> {
  if (!existsSync(ENTRY)) throw new Error('dist/index.js is missing: run `npm run build` first');
  const port = await claimPort();
  const child = spawn(process.execPath, [ENTRY], {
    env: { ...process.env, REW_TUI_PORT: String(port), REW_WEB_PORT: '' }
  });
  children.push(child);
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
  const exited = new Promise<number | null>(resolve => child.once('close', code => resolve(code)));
  return { child, port, stdout: () => stdout, stderr: () => stderr, exited };
}

/** Connected as the TUI is, which also shows that the bridge listens. */
async function attachTui(server: Started): Promise<WebSocket> {
  const deadline = Date.now() + TIMEOUT_MS / 2;
  for (;;) {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}`);
    const opened = await new Promise<boolean>(resolve => {
      ws.on('open', () => resolve(true));
      ws.on('error', () => resolve(false));
    });
    if (opened) return ws;
    if (Date.now() > deadline) throw new Error(`The bridge never listened: ${server.stderr()}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

describe('the server process', () => {
  it('exits, and gives up the bridge port, when the client closes stdin', async () => {
    const server = await start();
    const tui = await attachTui(server);

    server.child.stdin.end();

    expect(await server.exited).toBe(0);
    expect(await claimPort(server.port)).toBe(server.port);
    tui.terminate();
  }, TIMEOUT_MS);

  it('answers what was asked before stdin closed', async () => {
    const server = await start();

    server.child.stdin.end(`${INITIALIZE}\n`);

    expect(await server.exited).toBe(0);
    expect(JSON.parse(server.stdout())).toMatchObject({ id: 1, result: { serverInfo: { name: 'rew-mcp' } } });
  }, TIMEOUT_MS);

  it.each(['SIGTERM', 'SIGINT'] as const)('exits cleanly on %s', async signal => {
    const server = await start();
    const tui = await attachTui(server);

    server.child.kill(signal);

    expect(await server.exited).toBe(0);
    tui.terminate();
  }, TIMEOUT_MS);

  it('does not wait for a TUI that has stopped responding', async () => {
    const server = await start();
    const tui = await attachTui(server);
    tui.pause();

    const closedAt = Date.now();
    server.child.stdin.end();

    expect(await server.exited).toBe(0);
    expect(Date.now() - closedAt).toBeLessThan(10_000);
    tui.terminate();
  }, TIMEOUT_MS);
});
