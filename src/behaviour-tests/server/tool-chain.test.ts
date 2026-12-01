/**
 * Ticket 16: the documented tool chain runs without identifier errors.
 *
 * A measurement taken through the session tool is identified by its REW UUID
 * (that is all `get_status` returns). After it is fetched with
 * `rew_api_get_measurement`, that UUID must be accepted by the optimisation
 * tools, and a missing identifier must point at tools that list or load valid
 * identifiers. The REW API is mocked with MSW at the HTTP level.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { encodeREWFloatArray } from '../../api/base64-decoder.js';
import {
  buildFrequencyResponse,
  peakAt,
  nullAt,
  startRewServer,
  type RewTestServer
} from '../../test-support/index.js';

const REW = 'http://127.0.0.1:4735';

const LEFT_UUID = '3f2b8c1e-0a4d-4f6e-9b7a-1c2d3e4f5a6b';
const RIGHT_UUID = '7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d';
const UNKNOWN_UUID = '00000000-1111-4222-8333-444444444444';

/** What the fake REW returns for each measurement it has taken. */
const responses: Record<string, ReturnType<typeof buildFrequencyResponse>> = {
  [LEFT_UUID]: buildFrequencyResponse({
    startHz: 20,
    endHz: 500,
    pointsPerOctave: 48,
    features: [peakAt(50, 10, 4), nullAt(120, 12, 6)],
    speakerId: 'L'
  }),
  [RIGHT_UUID]: buildFrequencyResponse({
    startHz: 20,
    endHz: 500,
    pointsPerOctave: 48,
    features: [peakAt(50, 9, 4)],
    speakerId: 'R'
  })
};

/** REW's measurement list grows by one each time Measure is triggered. */
const queue = [LEFT_UUID, RIGHT_UUID];
let taken: string[] = [];

const mockRew = setupServer(
  http.get(`${REW}/doc.json`, () => HttpResponse.json({ swagger: '2.0', info: { version: '0.9.9' }, paths: {} })),
  http.get(`${REW}/version`, () => HttpResponse.json({ message: '5.40 Beta 153 API 0.9.9' })),
  http.get(`${REW}/application/blocking`, () => HttpResponse.json(false)),
  http.post(`${REW}/application/blocking`, () => new HttpResponse(null, { status: 200 })),
  http.post(`${REW}/measure/notes`, () => new HttpResponse(null, { status: 200 })),
  // A session sweep reads back the level against the cap first (ticket cf-17)
  http.get(`${REW}/measure/level`, () => HttpResponse.json({ value: -12, unit: 'dBFS' })),
  http.get(`${REW}/audio/driver`, () => HttpResponse.json({ driver: 'Java' })),
  http.get(`${REW}/audio/java/output-device`, () => HttpResponse.json({ device: 'Test Interface' })),
  http.get(`${REW}/audio/java/output-channel`, () => HttpResponse.json({ channel: 'L' })),
  http.get(`${REW}/measure/sweep/configuration`, () => HttpResponse.json({ startFrequency: 0, endFrequency: 20000, length: '256k' })),
  http.get(`${REW}/measure/sweep/repetitions`, () => HttpResponse.json(1)),
  http.get(`${REW}/measure/start-delay`, () => HttpResponse.json(0)),
  http.get(`${REW}/audio/samplerate`, () => HttpResponse.json({ value: 48000, unit: 'Hz' })),
  http.post(`${REW}/measure/command`, () => {
    const next = queue[taken.length];
    if (next) taken.push(next);
    return new HttpResponse(null, { status: 200 });
  }),
  http.get(`${REW}/measurements`, () =>
    HttpResponse.json(taken.map((uuid, index) => ({ uuid, name: `m${index}`, type: 'SPL' })))
  ),
  http.get(`${REW}/measurements/:uuid`, ({ params }) => {
    const uuid = String(params.uuid);
    if (!taken.includes(uuid)) return new HttpResponse(null, { status: 404 });
    return HttpResponse.json({ uuid, name: uuid === LEFT_UUID ? 'Left' : 'Right', sampleRate: 48000 });
  }),
  http.get(`${REW}/measurements/:uuid/frequency-response`, ({ params }) => {
    const fixture = responses[String(params.uuid)];
    if (!fixture) return new HttpResponse(null, { status: 404 });
    return HttpResponse.json({
      startFreq: fixture.frequencies_hz[0],
      ppo: 48,
      magnitude: encodeREWFloatArray(fixture.spl_db)
    });
  }),
  // These measurements have no impulse response; the fetch asks for one by default and goes on without it
  http.get(`${REW}/measurements/:uuid/impulse-response`, () => new HttpResponse(null, { status: 404 }))
);

beforeAll(() => mockRew.listen({ onUnhandledRequest: 'error' }));
afterAll(() => mockRew.close());

describe('ticket 16: identifiers from the session status tool reach the optimisation tools', () => {
  let rew: RewTestServer;

  afterEach(async () => {
    taken = [];
    await rew.close();
  });

  /** Connect, measure left and right in a session, and return the UUIDs get_status reports. */
  async function measureSession(): Promise<{ left: string; right: string }> {
    await rew.callOk('rew_api_connect', {});
    const started = await rew.callOk('rew_api_measurement_session', { action: 'start_session' });
    const sessionId = started.session_id as string;
    await rew.callOk('rew_api_measurement_session', { action: 'measure', session_id: sessionId, channel: 'left' });
    await rew.callOk('rew_api_measurement_session', { action: 'measure', session_id: sessionId, channel: 'right' });

    const status = await rew.callOk('rew_api_measurement_session', { action: 'get_status', session_id: sessionId });
    const measurements = status.session.measurements as Array<{ uuid: string; channel: string }>;
    const left = measurements.find(m => m.channel === 'left')?.uuid;
    const right = measurements.find(m => m.channel === 'right')?.uuid;
    expect(left).toBe(LEFT_UUID);
    expect(right).toBe(RIGHT_UUID);
    return { left: left as string, right: right as string };
  }

  async function fetchFromRew(uuid: string, speakerId: 'L' | 'R'): Promise<string> {
    const fetched = await rew.callOk('rew_api_get_measurement', {
      measurement_uuid: uuid,
      metadata: { speaker_id: speakerId, condition: 'session' }
    });
    expect(fetched.stored).toBe(true);
    return fetched.measurement_id as string;
  }

  it('get_recommendation accepts the REW UUIDs from get_status once fetched', async () => {
    rew = await startRewServer();
    const { left, right } = await measureSession();
    await fetchFromRew(left, 'L');
    await fetchFromRew(right, 'R');

    const result = await rew.call('rew_optimize_room', {
      action: 'get_recommendation',
      measurement_id: left,
      left_measurement_id: left,
      right_measurement_id: right
    });

    expect(result.isError).toBe(false);
    expect(result.json.recommendation).toBeDefined();
    // The analysis ran on REW's data: the 50 Hz peak in the left response is found
    const issues = result.json.detected_issues.issues as Array<{ kind: string; frequency_hz: number }>;
    expect(issues.some(f => f.kind === 'peak' && Math.abs(f.frequency_hz - 50) < 5)).toBe(true);
  });

  it('check_progress and validate_adjustment accept the same UUIDs', async () => {
    rew = await startRewServer();
    const { left, right } = await measureSession();
    await fetchFromRew(left, 'L');
    await fetchFromRew(right, 'R');

    const progress = await rew.call('rew_optimize_room', {
      action: 'check_progress',
      measurement_id: left,
      left_measurement_id: left,
      right_measurement_id: right
    });
    expect(progress.isError).toBe(false);
    expect(progress.json.overall_zone).toBeDefined();

    const validated = await rew.call('rew_optimize_room', {
      action: 'validate_adjustment',
      measurement_id: right,
      pre_measurement_id: left,
      target_frequency_hz: 50,
      target_category: 'peak'
    });
    expect(validated.isError).toBe(false);
    expect(validated.json.improvement_type).toBeDefined();
  });

  it('the store ID returned by rew_api_get_measurement is accepted too', async () => {
    rew = await startRewServer();
    const { left } = await measureSession();
    const storedId = await fetchFromRew(left, 'L');
    expect(storedId).not.toBe(left);

    const result = await rew.call('rew_optimize_room', { action: 'get_recommendation', measurement_id: storedId });
    expect(result.isError).toBe(false);
  });

  it('a UUID that was never fetched is not found, and the error says how to load it and where IDs are listed', async () => {
    rew = await startRewServer();
    const { left } = await measureSession();
    const storedId = await fetchFromRew(left, 'L');

    const result = await rew.call('rew_optimize_room', { action: 'get_recommendation', measurement_id: UNKNOWN_UUID });

    expect(result.isError).toBe(true);
    expect(result.json.error_type).toBe('measurement_not_found');
    const text = `${result.json.message} ${result.json.suggestion}`;
    // Lists the identifiers that are valid right now
    expect(text).toContain(storedId);
    expect(text).toContain(LEFT_UUID);
    // Names the tools that list and load identifiers
    expect(text).toContain('rew_api_list_measurements');
    expect(text).toContain('rew_api_get_measurement');
    // No longer points at a tool that only returns unloaded UUIDs
    expect(text).not.toMatch(/get_status to list available measurements/);
  });

  it('every missing identifier in an optimisation call gets the same recoverable error', async () => {
    rew = await startRewServer();
    const id = await rew.ingest(buildFrequencyResponse({ features: [peakAt(50, 10, 4)] }));

    const calls: Array<Record<string, unknown>> = [
      { action: 'get_recommendation', measurement_id: id, left_measurement_id: id, right_measurement_id: 'nope_r' },
      { action: 'get_recommendation', measurement_id: id, sub_measurement_id: 'nope_sub' },
      { action: 'validate_adjustment', measurement_id: id, pre_measurement_id: 'nope_pre', target_frequency_hz: 50, target_category: 'peak' },
      { action: 'check_progress', measurement_id: 'nope_main' }
    ];
    for (const args of calls) {
      const result = await rew.call('rew_optimize_room', args);
      expect(result.isError).toBe(true);
      expect(result.json.error_type).toBe('measurement_not_found');
      expect(result.json.message).toMatch(/nope_/);
      expect(result.json.message).toContain(id);
      expect(`${result.json.message} ${result.json.suggestion}`).toContain('rew_api_list_measurements');
    }
  });
});
