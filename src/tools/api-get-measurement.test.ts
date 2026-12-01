/**
 * rew_api_get_measurement: which measurement it fetched and how REW smoothed
 * it. HTTP is mocked with MSW; nothing here reaches a real REW. Response
 * bodies are shaped like REW 0.9.9's, with made-up values.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { encodeREWFloatArray } from '../api/base64-decoder.js';
import { measurementStore } from '../store/measurement.js';
import { executeApiConnect } from './api-connect.js';
import { ApiGetMeasurementInputSchema, executeApiGetMeasurement, type ApiGetMeasurementResult } from './api-get-measurement.js';

const REW = 'http://127.0.0.1:4735';
const FIRST = '11111111-2222-4333-8444-555555555555';
const SECOND = '66666666-7777-4888-9999-000000000000';

/** What REW holds, in index order; a test may change it between requests. */
let held: Array<{ uuid?: string; title: string; level: number }> = [];
/** The measurement's own smoothing in REW, used when the request names none. */
let currentSmoothing = '1/6';
/** What REW reports as the smoothing: by default the one it applied. */
let reportSmoothing: (applied: string) => string | undefined = applied => applied;
let afterSummary: () => void = () => undefined;
let frRequests: URL[] = [];

const server = setupServer(
  http.get(`${REW}/doc.json`, () => HttpResponse.json({ info: { version: '0.9.9' } })),
  http.get(`${REW}/version`, () => HttpResponse.json({ message: '5.40 Beta 153 API 0.9.9' })),
  http.get(`${REW}/application/blocking`, () => HttpResponse.json(false)),
  http.get(`${REW}/measurements`, () => HttpResponse.json({})),
  http.get(`${REW}/measurements/:id`, ({ params }) => {
    const found = find(String(params.id));
    if (!found) return new HttpResponse(null, { status: 404 });
    const body = { title: found.title, ...(found.uuid && { uuid: found.uuid }) };
    afterSummary();
    return HttpResponse.json(body);
  }),
  http.get(`${REW}/measurements/:id/frequency-response`, ({ params, request }) => {
    const url = new URL(request.url);
    frRequests.push(url);
    const found = find(String(params.id));
    if (!found) return new HttpResponse(null, { status: 404 });
    const smoothing = reportSmoothing(url.searchParams.get('smoothing') ?? currentSmoothing);
    const points = 480;
    return HttpResponse.json({
      unit: 'SPL', startFreq: 20, ppo: 48, ...(smoothing !== undefined && { smoothing }),
      magnitude: encodeREWFloatArray(Array.from({ length: points }, () => found.level)),
      phase: encodeREWFloatArray(Array.from({ length: points }, (_, i) => i % 90))
    });
  })
);

function find(id: string): (typeof held)[number] | undefined {
  return /^\d+$/.test(id) ? held[Number(id) - 1] : held.find(m => m.uuid === id);
}

beforeAll(async () => {
  server.listen({ onUnhandledRequest: 'error' });
  expect((await executeApiConnect({ host: '127.0.0.1', port: 4735, timeout_ms: 1000 })).status).toBe('success');
});
afterAll(() => server.close());
beforeEach(() => {
  held = [{ uuid: FIRST, title: 'First', level: 70 }, { uuid: SECOND, title: 'Second', level: 80 }];
  currentSmoothing = '1/6';
  reportSmoothing = applied => applied;
  afterSummary = () => undefined;
  frRequests = [];
});
afterEach(() => measurementStore.clear());

async function fetchOk(args: Record<string, unknown>): Promise<ApiGetMeasurementResult> {
  const out = await executeApiGetMeasurement(ApiGetMeasurementInputSchema.parse({ include_ir: false, ...args }));
  expect(out.status, out.message).toBe('success');
  return out.data!;
}

describe('a measurement fetched by index', () => {
  it("is stored and reported under REW's UUID", async () => {
    const out = await fetchOk({ measurement_uuid: '2' });
    expect(out.measurement_uuid).toBe(SECOND);
    const stored = measurementStore.get(out.measurement_id!);
    expect(stored?.rew_uuid).toBe(SECOND);
    expect(measurementStore.get(SECOND)?.id).toBe(out.measurement_id);
    expect(measurementStore.get('2')).toBeUndefined();
  });

  it('is one measurement when the indices shift during the fetch', async () => {
    afterSummary = () => { held = held.slice(1); };
    const out = await fetchOk({ measurement_uuid: '2' });
    expect(out).toMatchObject({ measurement_name: 'Second', measurement_uuid: SECOND });
    expect(out.summary.overall_level_db).toBeCloseTo(80);
  });

  it('claims no UUID when REW gives none', async () => {
    held = [{ title: 'No UUID', level: 70 }];
    const out = await fetchOk({ measurement_uuid: '1' });
    expect(out).not.toHaveProperty('measurement_uuid');
    expect(measurementStore.get(out.measurement_id!)).not.toHaveProperty('rew_uuid');
  });

  it('a UUID is kept as given when REW does not repeat it', async () => {
    server.use(http.get(`${REW}/measurements/:id`, () => HttpResponse.json({ title: 'First' })));
    const out = await fetchOk({ measurement_uuid: FIRST });
    server.resetHandlers();
    expect(out.measurement_uuid).toBe(FIRST);
    expect(measurementStore.get(FIRST)?.id).toBe(out.measurement_id);
  });
});

describe('smoothing', () => {
  // /doc.json: "default is the measurement's current smoothing"; "None" is one of its smoothing-choices
  it.each([
    [undefined, 'None'],
    ['none', 'None'],
    ['1/12', '1/12']
  ])('%s asks REW for %s, whatever the measurement is set to in REW', async (smoothing, sent) => {
    const out = await fetchOk({ measurement_uuid: FIRST, ...(smoothing && { smoothing }) });
    expect(frRequests.map(u => u.searchParams.get('smoothing'))).toEqual([sent]);
    expect(out.smoothing).toEqual({ requested: smoothing ?? 'none', reported_by_rew: sent });
    expect(measurementStore.get(out.measurement_id!)?.frequency_response.smoothing).toBe(sent);
    expect(out.data_quality.warnings.map(w => w.type)).not.toContain('smoothing_not_as_requested');
  });

  it('a different smoothing in REW\'s answer is kept and warned about', async () => {
    reportSmoothing = () => '1/6';
    const out = await fetchOk({ measurement_uuid: FIRST });
    expect(out.smoothing).toEqual({ requested: 'none', reported_by_rew: '1/6' });
    expect(out.data_quality.warnings).toContainEqual(expect.objectContaining({
      type: 'smoothing_not_as_requested', message: expect.stringContaining('1/6')
    }));
    expect(measurementStore.get(out.measurement_id!)?.frequency_response.smoothing).toBe('1/6');
  });

  it('an answer without a smoothing claims none', async () => {
    reportSmoothing = () => undefined;
    const out = await fetchOk({ measurement_uuid: FIRST });
    expect(out.smoothing).toEqual({ requested: 'none' });
    expect(measurementStore.get(out.measurement_id!)?.frequency_response).not.toHaveProperty('smoothing');
  });
});
