/**
 * Deadlines and redirects, against stand-in HTTP servers on free loopback
 * ports (no mock in between, nothing here reaches a real REW).
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { REWApiClient, sweepDeadlineMs } from './rew-client.js';

const open: Server[] = [];
afterEach(async () => {
  for (const server of open.splice(0)) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

async function standIn(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<number> {
  const server = createServer((req, res) => {
    req.resume();
    handler(req, res);
  });
  open.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

function json(res: ServerResponse, body: unknown, status = 200): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const MINUTE = 60_000;

describe('a blocking sweep is waited for', () => {
  const SLOW_MS = 500;

  function slowRew(settings: Record<string, unknown>, slowMs = SLOW_MS): Promise<number> {
    return standIn((req, res) => {
      if (req.method === 'POST' && req.url === '/measure/command') {
        setTimeout(() => json(res, { message: 'OK' }), slowMs);
      } else if (req.url !== undefined && req.url in settings) {
        json(res, settings[req.url]);
      } else {
        json(res, { message: 'Not found' }, 404);
      }
    });
  }

  it.each(['SPL', 'Filtered SPL', 'Impedance'])('%s outlasts the request timeout', async (command) => {
    const port = await slowRew({
      '/measure/sweep/configuration': { startFrequency: 0, endFrequency: 20000, length: '512k' },
      '/audio/samplerate': { value: 48000, unit: 'Hz' }
    });
    const result = await new REWApiClient({ port, timeout: 200 }).executeMeasureCommand(command);
    expect(result).toMatchObject({ success: true, status: 200 });
  });

  it('is waited for too when REW tells neither its length nor its sample rate', async () => {
    const result = await new REWApiClient({ port: await slowRew({}), timeout: 200 }).executeMeasureCommand('SPL');
    expect(result).toMatchObject({ success: true, status: 200 });
  });

  it.each(['Cancel', 'Check levels'])('%s keeps the request timeout', async (command) => {
    const result = await new REWApiClient({ port: await slowRew({}), timeout: 200 }).executeMeasureCommand(command);
    expect(result).toMatchObject({ success: false, status: 408 });
  });

  it('the deadline covers every length REW offers, with room to spare', () => {
    for (const [length, k] of [['64k', 64], ['256k', 256], ['512k', 512], ['1M', 1024], ['4M', 4096]] as const) {
      for (const rate of [44100, 48000, 96000]) {
        const playsMs = (k * 1024 / rate) * 1000;
        const deadline = sweepDeadlineMs({ length, sampleRateHz: rate }, 10_000);
        expect(deadline, `${length} at ${rate}`).toBeGreaterThan(playsMs + 10_000);
        // Still a deadline: a REW that never answers is not waited for indefinitely
        expect(deadline, `${length} at ${rate}`).toBeLessThan(playsMs * 1.5 + MINUTE);
      }
    }
  });

  it('the deadline counts repetitions and the start delay', () => {
    const one = sweepDeadlineMs({ length: '512k', sampleRateHz: 48000 }, 10_000);
    const eight = sweepDeadlineMs({ length: '512k', sampleRateHz: 48000, repetitions: 8 }, 10_000);
    const delayed = sweepDeadlineMs({ length: '512k', sampleRateHz: 48000, startDelayS: 45 }, 10_000);
    expect(eight).toBeGreaterThan(one + 7 * 10_900);
    expect(delayed).toBe(one + 45_000);
  });

  it('settings REW did not give are taken as the longest sweep it offers', () => {
    const longest = sweepDeadlineMs({ length: '4M', sampleRateHz: 44100 }, 10_000);
    expect(sweepDeadlineMs({}, 10_000)).toBe(longest);
    expect(sweepDeadlineMs({ length: 262144, sampleRateHz: 0, repetitions: 'x', startDelayS: -5 }, 10_000)).toBe(longest);
  });

  it('is never shorter than the request timeout', () => {
    expect(sweepDeadlineMs({ length: '64k', sampleRateHz: 48000 }, 5 * MINUTE)).toBe(5 * MINUTE);
  });
});

describe('the deadline covers the body', () => {
  it('a body that never ends is a timeout', async () => {
    const port = await standIn((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{"1": ');
    });
    await expect(new REWApiClient({ port, timeout: 200 }).listMeasurements()).rejects.toMatchObject({ code: 'TIMEOUT' });
  }, 3000);
});

describe('a redirect is refused', () => {
  it.each([301, 302, 303, 307, 308])('HTTP %s is not followed', async (status) => {
    let reached = 0;
    const elsewhere = await standIn((_req, res) => {
      reached += 1;
      json(res, {});
    });
    const port = await standIn((_req, res) => {
      res.writeHead(status, { Location: `http://127.0.0.1:${elsewhere}/measurements` });
      res.end();
    });
    const client = new REWApiClient({ port });

    await expect(client.listMeasurements()).rejects.toThrow(/redirect/i);
    await expect(client.setMeasureNotes('x')).rejects.toThrow(/redirect/i);
    expect(await client.connect()).toMatchObject({ connected: false, error_message: expect.stringMatching(/redirect/i) });
    expect(reached).toBe(0);
  });
});
