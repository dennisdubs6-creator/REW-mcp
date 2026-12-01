/**
 * Ticket fr-02: guided manual capture (free REW) and the one-call checkup.
 *
 * A measurement is recorded only when it is new in REW and the user said which
 * speaker played. The checkup merges the shared analyses into one short list.
 *
 * HTTP is mocked with MSW, which fails on any request it does not list, so the
 * capture flow is also shown to send REW nothing but GETs.
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { encodeREWFloatArray } from '../../api/base64-decoder.js';
import {
  buildFrequencyResponse,
  buildImpulseResponse,
  nullAt,
  peakAt,
  startRewServer,
  type FrequencyResponseFixture,
  type RewTestServer,
  type ToolJson
} from '../../test-support/index.js';

const REW = 'http://127.0.0.1:4735';
const OLD = '11111111-1111-4111-8111-111111111111';
const A = '22222222-2222-4222-8222-222222222222';
const B = '33333333-3333-4333-8333-333333333333';
const C = '44444444-4444-4444-8444-444444444444';

const ir = buildImpulseResponse({ t60Seconds: 1.1, noiseFloorDb: -75, reflections: [{ delayMs: 3, levelDb: -5 }], seed: 4 }).samples;
const speaker = (seed: number, features = [peakAt(46, 9, 4), nullAt(88, 12, 6)]): FrequencyResponseFixture =>
  buildFrequencyResponse({ features, noise: { stdDb: 1, seed } });

let inRew: Array<{ uuid: string; title: string; fr: FrequencyResponseFixture; ir?: number[] }> = [];
const find = (id: unknown) => inRew.find(m => m.uuid === id);

const mockRew = setupServer(
  http.get(`${REW}/doc.json`, () => HttpResponse.json({ swagger: '2.0', info: { version: '0.9.9' }, paths: {} })),
  http.get(`${REW}/version`, () => HttpResponse.json({ message: '5.40 Beta 153 API 0.9.9' })),
  http.get(`${REW}/application/blocking`, () => HttpResponse.json(false)),
  http.get(`${REW}/measurements`, () =>
    HttpResponse.json(Object.fromEntries(inRew.map((m, i) => [String(i + 1), { uuid: m.uuid, title: m.title }])))),
  http.get(`${REW}/measurements/:id`, ({ params }) => {
    const m = find(params.id);
    return m ? HttpResponse.json({ uuid: m.uuid, title: m.title, sampleRate: 48000, notes: '5.4 x 4.2 x 2.4 m' }) : new HttpResponse(null, { status: 404 });
  }),
  http.get(`${REW}/measurements/:id/frequency-response`, ({ params }) => {
    const { fr } = find(params.id)!;
    return HttpResponse.json({ startFreq: 20, ppo: 48, magnitude: encodeREWFloatArray(fr.spl_db), phase: encodeREWFloatArray(fr.phase_degrees) });
  }),
  http.get(`${REW}/measurements/:id/impulse-response`, ({ params }) => {
    const m = find(params.id)!;
    return m.ir ? HttpResponse.json({ data: encodeREWFloatArray(m.ir), sampleRate: 48000, startTime: -1 }) : new HttpResponse(null, { status: 404 });
  })
);

let rew: RewTestServer;
beforeAll(() => mockRew.listen({ onUnhandledRequest: 'error' }));
afterAll(() => mockRew.close());
beforeEach(async () => {
  inRew = [{ uuid: OLD, title: 'Old', fr: speaker(9) }];
  rew = await startRewServer();
  await rew.callOk('rew_api_connect', {});
});
afterEach(async () => rew.close());

const capture = (args: Record<string, unknown>): Promise<ToolJson> => rew.callOk('rew_api_capture', { wait_seconds: 0, ...args });
const tryCapture = (args: Record<string, unknown>) => rew.call('rew_api_capture', { wait_seconds: 0, ...args });

/** Arm, have the user press Measure, and confirm what they say played. */
async function take(uuid: string, seed: number, played: string, session_id?: string, extra: Record<string, unknown> = {}): Promise<ToolJson> {
  const armed = await capture({ action: 'arm', session_id, ...(session_id ? {} : { profile: 'stereo' }) });
  inRew.unshift({ uuid, title: `sweep ${uuid[0]}`, fr: speaker(seed), ir });
  const seen = await capture({ action: 'wait', session_id: armed.session_id });
  expect(seen.state).toBe('candidate');
  expect(seen.candidates).toEqual([{ uuid, name: `sweep ${uuid[0]}` }]);
  return capture({ action: 'confirm', session_id: armed.session_id, measurement_uuid: uuid, speaker_played: played, ...extra });
}

describe('guided capture', () => {
  it('captures left and right from manual sweeps and completes without a sub', async () => {
    const left = await take(A, 1, 'left');
    expect(left).toMatchObject({ state: 'recorded', next_channel: 'right', recorded: { channel: 'left', has_impulse_data: true, notes: '5.4 x 4.2 x 2.4 m' } });
    const right = await take(B, 2, 'right', left.session_id);
    expect(right.next_channel).toBeNull();
    const status = await rew.callOk('rew_api_measurement_session', { action: 'get_status', session_id: left.session_id });
    expect(status.sequence_step).toBe('complete');
  });

  it('waits while nothing new appears, and finds a sweep that appears during the wait', async () => {
    const { session_id } = await capture({ action: 'arm' });
    expect((await capture({ action: 'wait', session_id })).state).toBe('waiting');
    setTimeout(() => inRew.push({ uuid: A, title: 'late', fr: speaker(1) }), 300);
    const seen = await rew.callOk('rew_api_capture', { action: 'wait', session_id, wait_seconds: 5 });
    expect(seen.state).toBe('candidate');
  });

  it('does not choose between several new measurements', async () => {
    const { session_id } = await capture({ action: 'arm' });
    inRew.push({ uuid: A, title: 'one', fr: speaker(1) }, { uuid: B, title: 'two', fr: speaker(2) });
    const seen = await capture({ action: 'wait', session_id });
    expect(seen.state).toBe('ambiguous');
    expect(seen.candidates).toHaveLength(2);
    expect(seen.measured_channels).toEqual([]);
  });

  it('never records a measurement that was there before, or without the user saying what played', async () => {
    const { session_id } = await capture({ action: 'arm' });
    const old = await tryCapture({ action: 'confirm', session_id, measurement_uuid: OLD, speaker_played: 'left' });
    expect(old.json.error_type).toBe('not_a_candidate');
    inRew.push({ uuid: A, title: 'new', fr: speaker(1) });
    const unsaid = await tryCapture({ action: 'confirm', session_id, measurement_uuid: A });
    expect(unsaid.json.error_type).toBe('validation_error');
    const unsure = await capture({ action: 'confirm', session_id, measurement_uuid: A, speaker_played: 'unsure' });
    expect(unsure).toMatchObject({ state: 'not_recorded', measured_channels: [], channel: 'left' });
    expect((await capture({ action: 'wait', session_id })).state).toBe('waiting');
  });

  it('records what the user heard, not what was asked for', async () => {
    const out = await take(A, 1, 'right');
    expect(out).toMatchObject({ measured_channels: ['right'], next_channel: 'left' });
    expect(out.message).toMatch(/asked for left/);
    const status = await rew.callOk('rew_api_measurement_session', { action: 'get_status', session_id: out.session_id });
    expect(status.sequence_step).toBe('idle');
  });

  it('stops when left and right are the same speaker measured twice', async () => {
    const left = await take(A, 1, 'left');
    await capture({ action: 'arm', session_id: left.session_id });
    inRew.push({ uuid: B, title: 'again', fr: buildFrequencyResponse({ features: [peakAt(46, 9, 4), nullAt(88, 12, 6)], noise: { stdDb: 1, seed: 1 }, levelDb: 74 }) });
    const args = { action: 'confirm', session_id: left.session_id, measurement_uuid: B, speaker_played: 'right' };
    const out = await tryCapture(args);
    expect(out.json.error_type).toBe('same_speaker_suspected');
    expect((await rew.callOk('rew_api_measurement_session', { action: 'get_status', session_id: left.session_id })).session.measurements).toHaveLength(1);
    // The rejected sweep is not offered again: the next wait finds the new one
    expect((await capture({ action: 'wait', session_id: left.session_id })).state).toBe('waiting');
    inRew.push({ uuid: C, title: 'other speaker', fr: speaker(3) });
    const next = await capture({ action: 'wait', session_id: left.session_id });
    expect(next.candidates).toEqual([{ uuid: C, name: 'other speaker' }]);
    // The user may still insist on the rejected one
    expect((await capture({ ...args, accept_similar: true })).state).toBe('recorded');
  });

  it('a channel can be measured again, replacing the first', async () => {
    const left = await take(A, 1, 'left');
    await capture({ action: 'arm', session_id: left.session_id, channel: 'left' });
    inRew.push({ uuid: C, title: 'retry', fr: speaker(3) });
    const retry = await capture({ action: 'confirm', session_id: left.session_id, measurement_uuid: C, speaker_played: 'left' });
    expect(retry.measured_channels).toEqual(['left']);
    const status = await rew.callOk('rew_api_measurement_session', { action: 'get_status', session_id: left.session_id });
    expect(status.session.measurements[0].uuid).toBe(C);
  });

  it('one speaker is a complete session', async () => {
    const { session_id } = await capture({ action: 'arm', profile: 'mono' });
    inRew.push({ uuid: A, title: 'only', fr: speaker(1), ir });
    const out = await capture({ action: 'confirm', session_id, measurement_uuid: A, speaker_played: 'mono' });
    expect(out.next_channel).toBeNull();
    const checkup = await rew.callOk('rew_checkup', { session_id });
    expect(checkup.speakers).toHaveLength(1);
    expect(checkup.not_assessed.map((n: ToolJson) => n.what)).not.toContain('Left against right');
  });

  it('is not annotated as playing sound', async () => {
    const { tools } = await rew.client.listTools();
    const annotations = tools.find(t => t.name === 'rew_api_capture')?.annotations;
    expect(annotations).toMatchObject({ openWorldHint: false, destructiveHint: false });
  });
});

describe('checkup', () => {
  async function stereo(): Promise<string> {
    const left = await take(A, 1, 'left');
    await take(B, 2, 'right', left.session_id);
    return left.session_id;
  }

  it('merges what both speakers show, with decay and reflections, in one short list', async () => {
    const out = await rew.callOk('rew_checkup', { session_id: await stereo(), max_findings: 30 });
    const at = (kind: string, hz: number) => out.findings.filter((f: ToolJson) => f.kind === kind && Math.abs(f.frequency_hz / hz - 1) < 0.06);
    expect(at('null', 88)).toHaveLength(1);
    expect(at('null', 88)[0].speakers).toEqual(['L', 'R']);
    expect(at('peak', 46)[0].speakers).toEqual(['L', 'R']);
    expect(out.findings.filter((f: ToolJson) => f.kind === 'long_decay')).toHaveLength(2);
    expect(out.findings.some((f: ToolJson) => f.kind === 'reflection' && Math.abs(f.delay_ms - 3) < 0.1)).toBe(true);
    // Most severe first
    const severities = out.findings.map((f: ToolJson) => ['significant', 'moderate', 'minor', 'negligible'].indexOf(f.severity));
    expect(severities).toEqual([...severities].sort((a, b) => a - b));
    expect(out.findings.map((f: ToolJson) => f.rank)).toEqual(out.findings.map((_: unknown, i: number) => i + 1));
  });

  it('confirms no cause it was given no evidence for, and stays short', async () => {
    const out = await rew.callOk('rew_checkup', { session_id: await stereo() });
    expect(out.findings.length).toBeLessThanOrEqual(8);
    expect(out.findings_total).toBeGreaterThanOrEqual(out.findings.length);
    expect(out.findings.flatMap((f: ToolJson) => f.causes).every((c: ToolJson) => c.grade === 'possible')).toBe(true);
    expect(out.summary).toMatch(/No cause is confirmed/);
    expect(JSON.stringify(out).length).toBeLessThan(15000);
  });

  it('says what it could not check', async () => {
    const left = await rew.ingest(buildFrequencyResponse({ features: [peakAt(46, 9, 4)] }));
    const out = await rew.callOk('rew_checkup', { left_measurement_id: left });
    expect(out.not_assessed.map((n: ToolJson) => n.what)).toEqual(['Decay and reflections of L', 'Left against right']);
  });

  it('carries the noise limitations of every speaker, and uses the positions of a Combined measurement given as one', async () => {
    const room_dimensions = {
      length: 5, width: 4, height: 2.5, unit: 'm',
      positions: { listener: { from_left: 2, from_front: 3, from_floor: 1.2 }, speakers: { L: { from_left: 1.2, from_front: 0.6, from_floor: 1.2 } } }
    };
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(88, 12, 6)], speakerId: 'Combined' }));
    const out = await rew.callOk('rew_checkup', { left_measurement_id: id, room_dimensions });
    const limits = out.confidence_limitations.map((l: ToolJson) => l.code);
    expect(limits).toContain('snr_not_measured');
    expect(limits).toContain('geometry_predicted');
    expect(out.confidence_limitations.some((l: ToolJson) => /Room positions were given but not used/.test(l.detail))).toBe(false);
  });

  it('refuses a measurement given as a speaker it is not labelled as', async () => {
    const right = await rew.ingest(buildFrequencyResponse({ speakerId: 'R' }));
    const out = await rew.call('rew_checkup', { left_measurement_id: right });
    expect(out.isError).toBe(true);
    expect(out.json.message).toMatch(/labelled R/);
  });
});
