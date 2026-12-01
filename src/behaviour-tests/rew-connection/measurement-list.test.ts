/**
 * Ticket cf-01: the measurement list and connect work on current REW.
 *
 * REW 0.9.9 returns `GET /measurements` as an object keyed by measurement
 * index and has no `GET /application`; the version comes from `GET /version`.
 * HTTP is mocked with MSW; titles and notes are made up.
 */

import { describe, it, expect, beforeAll, afterEach, afterAll } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { startRewServer, type RewTestServer } from '../../test-support/index.js';

const BASE = 'http://127.0.0.1:4735';

/** Trimmed `GET /measurements` body in the shape REW 0.9.9 returns. */
const KEYED_LIST = {
  '1': {
    title: 'Test sweep A',
    notes: 'made-up note',
    date: '2026-01-02T10:00:00Z',
    uuid: '11111111-2222-4333-8444-555555555555',
    startFreq: 2,
    endFreq: 24000,
    sampleRate: 48000
  },
  '2': {
    title: 'Test sweep B',
    notes: '',
    date: '2026-01-02T10:05:00Z',
    uuid: '66666666-7777-4888-9999-000000000000',
    startFreq: 2,
    endFreq: 24000,
    sampleRate: 48000
  }
};

const server = setupServer();
const applicationCalls: string[] = [];

function rewHandlers(measurementsBody: unknown) {
  return [
    http.get(`${BASE}/doc.json`, () =>
      HttpResponse.json({ swagger: '2.0', info: { version: '0.9.9', title: 'REW REST API' }, paths: {} })
    ),
    http.get(`${BASE}/measurements`, () => HttpResponse.json(measurementsBody)),
    http.get(`${BASE}/version`, () => HttpResponse.json({ message: '5.40 Beta 153 API 0.9.9' })),
    http.get(`${BASE}/application`, ({ request }) => {
      applicationCalls.push(request.url);
      return new HttpResponse(null, { status: 404 });
    }),
    http.get(`${BASE}/application/blocking`, () => new HttpResponse(null, { status: 200 }))
  ];
}

let rew: RewTestServer | undefined;

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(async () => {
  server.resetHandlers();
  applicationCalls.length = 0;
  await rew?.close();
  rew = undefined;
});
afterAll(() => server.close());

async function connectOutcome(measurementsBody: unknown) {
  server.use(...rewHandlers(measurementsBody));
  const started = await startRewServer();
  rew = started;
  return started.call('rew_api_connect', {});
}

async function connectWith(measurementsBody: unknown) {
  const { isError, json } = await connectOutcome(measurementsBody);
  if (isError) throw new Error(`rew_api_connect failed: ${JSON.stringify(json)}`);
  return json;
}

describe('rew_api_connect on REW 0.9.9', () => {
  it('counts measurements from the keyed object', async () => {
    const out = await connectWith(KEYED_LIST);
    expect(out.status).toBe('connected');
    expect(out.measurements_available).toBe(2);
  });

  it('counts measurements from the array older REW returns', async () => {
    const out = await connectWith([{ uuid: 'a', name: 'Left' }, { uuid: 'b', name: 'Right' }, { uuid: 'c', name: 'Sub' }]);
    expect(out.measurements_available).toBe(3);
  });

  it('takes the REW version from GET /version and never calls GET /application', async () => {
    const out = await connectWith(KEYED_LIST);
    expect(out.rew_version).toBe('5.40 Beta 153');
    expect(applicationCalls).toEqual([]);
  });

  it('reports an unrecognised measurement list instead of zero measurements', async () => {
    const { isError, json: out } = await connectOutcome({ measurements: 'unexpected' });
    expect(isError).toBe(true);
    expect(out.status).toBe('error');
    expect(out.error_type).toBe('connection_error');
    expect(out.message).toMatch(/GET \/measurements/);
    expect(out.message).toMatch(/measurements/);
  });
});

describe('rew_api_list_measurements on REW 0.9.9', () => {
  it('lists each keyed measurement with its uuid, its index from the key and its title as the name', async () => {
    await connectWith(KEYED_LIST);
    const out = await rew!.callOk('rew_api_list_measurements', {});
    expect(out.measurement_count).toBe(2);
    expect(out.measurements.map((m: { uuid: string; index: number; name: string }) => [m.uuid, m.index, m.name])).toEqual([
      ['11111111-2222-4333-8444-555555555555', 1, 'Test sweep A'],
      ['66666666-7777-4888-9999-000000000000', 2, 'Test sweep B']
    ]);
  });

  it('orders keyed measurements by index, not by key text', async () => {
    const keys = ['10', '2', '1'];
    const body = Object.fromEntries(keys.map(k => [k, { title: `Sweep ${k}`, uuid: `uuid-${k}` }]));
    await connectWith(body);
    const out = await rew!.callOk('rew_api_list_measurements', {});
    expect(out.measurements.map((m: { index: number }) => m.index)).toEqual([1, 2, 10]);
  });

  it('treats an empty object as no measurements', async () => {
    await connectWith({});
    const out = await rew!.callOk('rew_api_list_measurements', {});
    expect(out.measurement_count).toBe(0);
  });

  it('still accepts the array form older REW versions return', async () => {
    await connectWith([
      { uuid: 'uuid-1', name: 'Left Main', type: 'SPL', index: 0 },
      { uuid: 'uuid-2', name: 'Right Main', type: 'SPL', index: 1 }
    ]);
    const out = await rew!.callOk('rew_api_list_measurements', {});
    expect(out.measurements.map((m: { uuid: string; name: string }) => [m.uuid, m.name])).toEqual([
      ['uuid-1', 'Left Main'],
      ['uuid-2', 'Right Main']
    ]);
  });

  it('is an error that says what was received when a 200 body is neither form', async () => {
    await connectWith(KEYED_LIST);
    server.use(http.get(`${BASE}/measurements`, () => HttpResponse.json('no measurements here')));
    const out = await rew!.call('rew_api_list_measurements', {});
    expect(out.isError).toBe(true);
    expect(out.json.message).toMatch(/GET \/measurements/);
    expect(out.json.message).toContain('no measurements here');
  });
});

describe('rew_api_get_measurement name on REW 0.9.9', () => {
  it('uses the title when REW gives no name', async () => {
    const { REWApiClient } = await import('../../api/rew-client.js');
    server.use(
      http.get(`${BASE}/measurements/:id`, () => HttpResponse.json(KEYED_LIST['1']))
    );
    const measurement = await new REWApiClient().getMeasurement('1');
    expect(measurement.name).toBe('Test sweep A');
  });
});
