/**
 * rew_api_connect: a failed or overlapping attempt leaves the working
 * connection alone. HTTP is mocked with MSW; nothing here reaches a real REW.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { ApiConnectInput } from './api-connect.js';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let connectModule: typeof import('./api-connect.js');
let stopGenerator: () => Promise<{ status: string }>;
beforeEach(async () => {
  // The active connection is module state; every test starts without one
  vi.resetModules();
  connectModule = await import('./api-connect.js');
  const { executeApiGenerator } = await import('./api-generator.js');
  stopGenerator = () => executeApiGenerator({ action: 'stop' });
});

const input = (port: number): ApiConnectInput => ({ host: '127.0.0.1', port, timeout_ms: 1000 });
const connect = (port: number): ReturnType<typeof connectModule.executeApiConnect> => connectModule.executeApiConnect(input(port));
const base = (port: number): string => `http://127.0.0.1:${port}`;

/** A REW on `port`; `gate` holds its first answer back. */
function rewOn(port: number, version: string, gate: Promise<void> = Promise.resolve()): void {
  server.use(
    http.get(`${base(port)}/doc.json`, async () => {
      await gate;
      return HttpResponse.json({ info: { version: '0.9.9' } });
    }),
    http.get(`${base(port)}/measurements`, () => HttpResponse.json({})),
    http.get(`${base(port)}/version`, () => HttpResponse.json({ message: `${version} API 0.9.9` })),
    http.get(`${base(port)}/application/blocking`, () => HttpResponse.json(false)),
    http.post(`${base(port)}/generator/command`, () => HttpResponse.json({ message: 'OK' }))
  );
}

function noRewOn(port: number, gate: Promise<void> = Promise.resolve()): void {
  server.use(http.get(`${base(port)}/doc.json`, async () => {
    await gate;
    return HttpResponse.error();
  }));
}

function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { wait, open };
}

describe('a failed attempt', () => {
  it('keeps the working connection, and says so', async () => {
    rewOn(5001, 'A');
    noRewOn(5002);
    expect((await connect(5001)).status).toBe('success');
    const working = connectModule.getActiveApiClient();

    const failed = await connect(5002);

    expect(failed).toMatchObject({ status: 'error', error_type: 'connection_error' });
    expect(failed.message).toContain(base(5001));
    expect(failed.details).toMatchObject({ diagnostics: { tested_url: base(5002) } });
    expect(connectModule.getActiveApiClient()).toBe(working);
    expect(working?.isConnected()).toBe(true);
    expect((await stopGenerator()).status).toBe('success');
  });

  it('to the same REW clears the connection, which is no longer there', async () => {
    rewOn(5001, 'A');
    await connect(5001);
    const gone = connectModule.getActiveApiClient();
    noRewOn(5001);

    const failed = await connect(5001);

    expect(failed).toMatchObject({ status: 'error', error_type: 'connection_error' });
    expect(failed.message).not.toContain('left as it was');
    expect(connectModule.getActiveApiClient()).toBeNull();
    expect(gone?.isConnected()).toBe(false);
  });

  it('to the same REW leaves the connection a newer attempt made', async () => {
    const held = gate();
    noRewOn(5001, held.wait);
    const older = connect(5001);
    rewOn(5001, 'A');
    await connect(5001);
    const newer = connectModule.getActiveApiClient();
    noRewOn(5001);
    held.open();

    expect((await older).status).toBe('error');
    expect(connectModule.getActiveApiClient()).toBe(newer);
    expect(newer?.isConnected()).toBe(true);
  });

  it('keeps it while the attempt is still running', async () => {
    const held = gate();
    rewOn(5001, 'A');
    noRewOn(5002, held.wait);
    await connect(5001);

    const attempt = connect(5002);
    expect(connectModule.getActiveApiClient()?.isConnected()).toBe(true);
    expect((await stopGenerator()).status).toBe('success');
    held.open();
    await attempt;
  });

  it('keeps it when the input is refused', async () => {
    rewOn(5001, 'A');
    await connect(5001);
    expect((await connectModule.executeApiConnect({ ...input(5002), host: 'rew.example.test' })).error_type).toBe('validation_error');
    expect(connectModule.getActiveApiClient()?.isConnected()).toBe(true);
  });

  it('without an earlier connection leaves none', async () => {
    noRewOn(5002);
    expect((await connect(5002)).status).toBe('error');
    expect(connectModule.getActiveApiClient()).toBeNull();
  });
});

describe('a successful attempt', () => {
  it('replaces the connection and disconnects the earlier client', async () => {
    rewOn(5001, 'A');
    rewOn(5002, 'B');
    await connect(5001);
    const first = connectModule.getActiveApiClient();
    await connect(5002);
    expect(connectModule.getActiveApiClient()).not.toBe(first);
    expect(first?.isConnected()).toBe(false);
  });
});

describe('overlapping attempts', () => {
  it('an older attempt that finishes last neither replaces nor reports on the newer one', async () => {
    const held = gate();
    rewOn(5001, 'A', held.wait);
    rewOn(5002, 'B');

    const older = connect(5001);
    expect((await connect(5002)).data?.rew_version).toBe('B');
    const newer = connectModule.getActiveApiClient();
    held.open();
    const late = await older;

    expect(late).toMatchObject({ status: 'error', error_type: 'superseded' });
    expect(late.message).toContain(base(5002));
    expect(JSON.stringify(late)).not.toContain('"rew_version"');
    expect(connectModule.getActiveApiClient()).toBe(newer);
    expect(newer?.isConnected()).toBe(true);
  });

  it('an older attempt to the same REW succeeds on the connection already made', async () => {
    const held = gate();
    rewOn(5001, 'A', held.wait);
    const older = connect(5001);
    rewOn(5001, 'A');
    expect((await connect(5001)).status).toBe('success');
    const newer = connectModule.getActiveApiClient();
    held.open();

    expect((await older).data).toMatchObject({ status: 'connected', rew_version: 'A' });
    expect(connectModule.getActiveApiClient()).toBe(newer);
    expect(newer?.isConnected()).toBe(true);
  });

  it('an older attempt stands when the newer one fails', async () => {
    const held = gate();
    rewOn(5001, 'A', held.wait);
    noRewOn(5002);
    const older = connect(5001);
    expect((await connect(5002)).status).toBe('error');
    held.open();
    expect((await older).data).toMatchObject({ rew_version: 'A', diagnostics: { tested_url: base(5001) } });
    expect(connectModule.getActiveApiClient()?.isConnected()).toBe(true);
  });
});
