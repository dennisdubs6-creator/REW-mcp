/**
 * The built server as an MCP client runs it: started on stdio, and gone when
 * the client is. Runs `dist/index.js`, so build first (`npm run build`).
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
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

/** A REW that takes `checkMs` over "Check levels" and notes the generator commands it was sent. */
async function fakeRew(checkMs: number): Promise<{ port: number; checking: Promise<void>; generator: string[]; server: HttpServer }> {
  const generator: string[] = [];
  let began!: () => void;
  const checking = new Promise<void>(resolve => { began = resolve; });
  const server = createHttpServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    req.on('end', () => {
      const answer = (data: unknown): void => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      const path = (req.url ?? '').split('?')[0];
      if (path === '/generator/command') generator.push((JSON.parse(body) as { command: string }).command);
      if (path === '/measure/command') {
        began();
        setTimeout(() => answer({ message: 'OK' }), checkMs);
      } else if (path === '/doc.json') answer({ info: { version: '0.9.9' } });
      else if (path === '/version') answer({ message: '5.40 API 0.9.9' });
      else if (path?.endsWith('/level')) answer({ value: -20, unit: 'dBFS' });
      else if (path === '/application/blocking') answer(true);
      else answer({});
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as AddressInfo).port, checking, generator, server };
}

describe('the server process while sound plays', () => {
  const call = (id: number, name: string, args: object): string =>
    `${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })}\n`;

  /** A server in the middle of a level check on `rew`. */
  async function checkingLevels(rew: Awaited<ReturnType<typeof fakeRew>>): Promise<Started> {
    const server = await start();
    const { stdin } = server.child;
    stdin.write(`${INITIALIZE}\n${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    stdin.write(call(2, 'rew_api_connect', { port: rew.port }));
    const deadline = Date.now() + TIMEOUT_MS / 2;
    while (!server.stdout().includes('"id":2')) {
      if (Date.now() > deadline) throw new Error(`No connection: ${server.stdout()} ${server.stderr()}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    stdin.write(call(3, 'rew_api_measure_workflow', { action: 'check_levels', measurement: { level_dbfs: -20 } }));
    await Promise.race([rew.checking, server.exited.then(() => { throw new Error('exited early'); })]);
    return server;
  }

  it('finishes the level check, stops the generator and answers when the client closes stdin', async () => {
    const rew = await fakeRew(4000);
    try {
      const server = await checkingLevels(rew);

      server.child.stdin.end();

      expect(await server.exited).toBe(0);
      expect(rew.generator).toContain('Stop');
      expect(server.stdout()).toContain('"id":3');
    } finally {
      rew.server.closeAllConnections();
      rew.server.close();
    }
  }, TIMEOUT_MS);

  it.each(['SIGTERM', 'SIGINT'] as const)('stops the generator at once on %s', async signal => {
    const rew = await fakeRew(15_000);
    try {
      const server = await checkingLevels(rew);

      const signalledAt = Date.now();
      server.child.kill(signal);

      expect(await server.exited).toBe(0);
      expect(rew.generator).toContain('Stop');
      expect(Date.now() - signalledAt).toBeLessThan(4000);
    } finally {
      rew.server.closeAllConnections();
      rew.server.close();
    }
  }, TIMEOUT_MS);

  /** A connected server that was asked to `start` noise, with REW's answer to it in. */
  async function playing(rew: Awaited<ReturnType<typeof fakeRew>>, ...calls: [string, object][]): Promise<Started> {
    const server = await start();
    const { stdin } = server.child;
    stdin.write(`${INITIALIZE}\n${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    let id = 2;
    for (const [name, args] of [['rew_api_connect', { port: rew.port }] as [string, object], ...calls]) {
      stdin.write(call(id, name, args));
      const deadline = Date.now() + TIMEOUT_MS / 2;
      while (!server.stdout().includes(`"id":${id}`)) {
        if (Date.now() > deadline) throw new Error(`No answer to ${name}: ${server.stdout()} ${server.stderr()}`);
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      id++;
    }
    return server;
  }

  it.each([
    ['rew_api_generator', 'stdin'], ['rew_api_generator', 'SIGTERM'], ['rew_api_calibrate_spl', 'stdin'], ['rew_api_calibrate_spl', 'SIGTERM']
  ] as const)('stops the noise %s started and left playing (%s)', async (tool, how) => {
    const rew = await fakeRew(0);
    try {
      const server = await playing(rew, [tool, { action: 'start' }]);
      expect(rew.generator).toEqual(['Play']);

      if (how === 'stdin') server.child.stdin.end();
      else server.child.kill(how);

      expect(await server.exited).toBe(0);
      expect(rew.generator).toEqual(['Play', 'Stop']);
    } finally {
      rew.server.closeAllConnections();
      rew.server.close();
    }
  }, TIMEOUT_MS);

  it('stops noise that was started on a connection since replaced', async () => {
    const rew = await fakeRew(0);
    try {
      const server = await playing(rew, ['rew_api_generator', { action: 'start' }], ['rew_api_connect', { port: rew.port }]);
      server.child.stdin.end();
      expect(await server.exited).toBe(0);
      expect(rew.generator).toEqual(['Play', 'Stop']);
    } finally {
      rew.server.closeAllConnections();
      rew.server.close();
    }
  }, TIMEOUT_MS);

  it('sends no second Stop for noise already stopped', async () => {
    const rew = await fakeRew(0);
    try {
      const server = await playing(rew, ['rew_api_generator', { action: 'start' }], ['rew_api_generator', { action: 'stop' }]);
      server.child.stdin.end();
      expect(await server.exited).toBe(0);
      expect(rew.generator).toEqual(['Play', 'Stop']);
    } finally {
      rew.server.closeAllConnections();
      rew.server.close();
    }
  }, TIMEOUT_MS);

  it('leaves the generator alone when nothing of its own is playing', async () => {
    const rew = await fakeRew(0);
    try {
      const server = await start();
      server.child.stdin.write(`${INITIALIZE}\n${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
      server.child.stdin.end(call(2, 'rew_api_connect', { port: rew.port }));

      expect(await server.exited).toBe(0);
      expect(rew.generator).toEqual([]);
    } finally {
      rew.server.closeAllConnections();
      rew.server.close();
    }
  }, TIMEOUT_MS);
});
