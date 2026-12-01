/**
 * Ticket fr-01: advice and captures that claimed more than the data showed.
 *
 * Found by reading the code and by running the tools on 28 real rooms: decay
 * causes and reductions asserted, only the first pair of many compared,
 * silence read as a gain problem, a session that advanced with no new
 * measurement, uncalibrated microphones graded high, sub phase compared across
 * sweeps with no shared time reference, and data padding reported as an
 * arrival time.
 *
 * HTTP is mocked with MSW; nothing here opens a connection to a real REW.
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { encodeREWFloatArray } from '../../api/base64-decoder.js';
import {
  buildFrequencyResponse,
  buildImpulseResponse,
  peakAt,
  startRewServer,
  type FrequencyResponseFixture,
  type RewTestServer,
  type ToolJson
} from '../../test-support/index.js';

const REW = 'http://127.0.0.1:4735';
const MAINS = '3f2b8c1e-0a4d-4f6e-9b7a-1c2d3e4f5a6b';
const SUB = '7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d';

interface Fake {
  summary?: Record<string, unknown>;
  fr: FrequencyResponseFixture;
  ir?: number[];
}

let fakes: Record<string, Fake> = {};
let listed: Array<{ uuid: string; title: string }> = [];
let sweepAdds: Array<{ uuid: string; title: string }> = [];

const mockRew = setupServer(
  http.get(`${REW}/doc.json`, () => HttpResponse.json({ swagger: '2.0', info: { version: '0.9.9' }, paths: {} })),
  http.get(`${REW}/version`, () => HttpResponse.json({ message: '5.40 Beta 153 API 0.9.9' })),
  http.get(`${REW}/application/blocking`, () => HttpResponse.json(false)),
  http.post(`${REW}/application/blocking`, () => new HttpResponse(null, { status: 200 })),
  http.post(`${REW}/measure/notes`, () => new HttpResponse(null, { status: 200 })),
  http.get(`${REW}/measure/level`, () => HttpResponse.json({ value: -12, unit: 'dBFS' })),
  http.get(`${REW}/audio/driver`, () => HttpResponse.json({ driver: 'Java' })),
  http.get(`${REW}/audio/java/output-device`, () => HttpResponse.json({ device: 'Test Interface' })),
  http.get(`${REW}/audio/java/output-channel`, () => HttpResponse.json({ channel: 'L' })),
  http.get(`${REW}/measure/sweep/configuration`, () => HttpResponse.json({ startFrequency: 0, endFrequency: 20000, length: '256k' })),
  http.get(`${REW}/measure/sweep/repetitions`, () => HttpResponse.json(1)),
  http.get(`${REW}/measure/start-delay`, () => HttpResponse.json(0)),
  http.get(`${REW}/audio/samplerate`, () => HttpResponse.json({ value: 48000, unit: 'Hz' })),
  http.post(`${REW}/measure/command`, () => {
    listed.push(...sweepAdds);
    return new HttpResponse(null, { status: 200 });
  }),
  http.get(`${REW}/measurements`, () =>
    HttpResponse.json(Object.fromEntries(listed.map((m, i) => [String(i + 1), m])))
  ),
  http.get(`${REW}/measurements/:id`, ({ params }) => {
    const fake = fakes[String(params.id)];
    return fake ? HttpResponse.json({ title: 'Made-up', uuid: params.id, sampleRate: 48000, ...fake.summary }) : new HttpResponse(null, { status: 404 });
  }),
  http.get(`${REW}/measurements/:id/frequency-response`, ({ params }) => {
    const fr = fakes[String(params.id)].fr;
    return HttpResponse.json({
      startFreq: fr.frequencies_hz[0],
      ppo: fr.spec.pointsPerOctave ?? 48,
      magnitude: encodeREWFloatArray(fr.spl_db),
      phase: encodeREWFloatArray(fr.phase_degrees)
    });
  }),
  http.get(`${REW}/measurements/:id/impulse-response`, ({ params }) => {
    const ir = fakes[String(params.id)].ir;
    return ir ? HttpResponse.json({ data: encodeREWFloatArray(ir), sampleRate: 48000, startTime: -1 }) : new HttpResponse(null, { status: 404 });
  })
);

let rew: RewTestServer;
beforeAll(() => mockRew.listen({ onUnhandledRequest: 'error' }));
afterAll(() => mockRew.close());
beforeEach(async () => {
  fakes = {};
  listed = [];
  sweepAdds = [];
  rew = await startRewServer();
});
afterEach(async () => rew.close());

const codes = (out: ToolJson): string[] => (out.confidence_limitations as Array<{ code: string }>).map(l => l.code);

async function fetchMeasurement(uuid: string, fake: Fake, args: Record<string, unknown> = {}): Promise<ToolJson> {
  fakes[uuid] = fake;
  await rew.callOk('rew_api_connect', {});
  return rew.callOk('rew_api_get_measurement', { measurement_uuid: uuid, ...args });
}

describe('decay', () => {
  it('asserts no cause and promises no reduction', async () => {
    const id = await rew.ingest(buildImpulseResponse({ t60Seconds: 1.2, noiseFloorDb: -80, seed: 3 }));
    const out = await rew.callOk('rew_analyze_decay', { measurement_id: id });
    expect(out.problematic_frequencies.length).toBeGreaterThan(0);
    for (const f of out.problematic_frequencies) {
      expect(f).not.toHaveProperty('likely_cause');
      expect(f.possible_causes.every((c: ToolJson) => c.grade === 'possible')).toBe(true);
      expect(f.possible_causes.some((c: ToolJson) => c.cause === 'room_mode')).toBe(f.frequency_hz < 300);
    }
    expect(out.overall_assessment.dominant_problem).toMatch(/ s at \d+ Hz/);
    for (const r of out.recommendations) {
      expect(r.expected_improvement).toMatch(/cannot be predicted/);
      expect(r.expected_improvement).not.toMatch(/\d/);
    }
  });
});

describe('comparison', () => {
  it('compares every measurement with the reference', async () => {
    const flat = await rew.ingest(buildFrequencyResponse({ condition: 'a' }));
    const same = await rew.ingest(buildFrequencyResponse({ condition: 'b' }));
    const rough = await rew.ingest(buildFrequencyResponse({ condition: 'c', features: [peakAt(100, 12, 3)] }));
    const out = await rew.callOk('rew_compare_measurements', {
      measurement_ids: [flat, same, rough],
      comparison_type: 'placement_comparison'
    });
    expect(out.comparisons.map((c: ToolJson) => c.measurement_id)).toEqual([same, rough]);
    expect(out.comparisons[0].overall_assessment.verdict).toBe('unchanged');
    expect(out.comparisons[1].overall_assessment.verdict).toBe('regressed');
    expect(codes(out)).not.toContain('partial_comparison');
  });
});

describe('session measure', () => {
  async function measureLeft(): Promise<{ out: { isError: boolean; json: ToolJson }; step: string }> {
    await rew.callOk('rew_api_connect', {});
    const { session_id } = await rew.callOk('rew_api_measurement_session', { action: 'start_session' });
    const out = await rew.call('rew_api_measurement_session', { action: 'measure', session_id, channel: 'left' });
    const status = await rew.callOk('rew_api_measurement_session', { action: 'get_status', session_id });
    return { out, step: status.sequence_step };
  }

  it('does not advance when REW added no measurement', async () => {
    const { out, step } = await measureLeft();
    expect(out.isError).toBe(true);
    expect(out.json.error_type).toBe('no_new_measurement');
    expect(step).toBe('idle');
  });

  it('does not guess between two new measurements', async () => {
    sweepAdds = [{ uuid: MAINS, title: 'a' }, { uuid: SUB, title: 'b' }];
    const { out, step } = await measureLeft();
    expect(out.json.error_type).toBe('ambiguous_measurement');
    expect(step).toBe('idle');
  });

  it('records the new measurement even when it is not last in the list', async () => {
    listed = [{ uuid: SUB, title: 'old' }];
    sweepAdds = [];
    mockRew.use(
      http.post(`${REW}/measure/command`, () => {
        listed.unshift({ uuid: MAINS, title: 'new' });
        return new HttpResponse(null, { status: 200 });
      })
    );
    const { out, step } = await measureLeft();
    mockRew.resetHandlers();
    expect(out.json.measurements[0].uuid).toBe(MAINS);
    expect(step).toBe('measuring_left');
  });
});

describe('what REW recorded with a measurement', () => {
  const fr = buildFrequencyResponse({ startHz: 20, endHz: 20000 });
  const ir = buildImpulseResponse({ t60Seconds: 0.4, preRollSeconds: 0.5 }).samples;

  it('fetches the impulse response by default, and says when there is none', async () => {
    expect((await fetchMeasurement(MAINS, { fr, ir })).summary.has_impulse_data).toBe(true);
    const without = await fetchMeasurement(SUB, { fr });
    expect(without.summary.has_impulse_data).toBe(false);
    expect(without.data_quality.warnings.map((w: ToolJson) => w.type)).toContain('no_impulse_response');
    expect(without.signal_to_noise.status).toBe('not_measured');
    mockRew.use(http.get(`${REW}/measurements/:id/impulse-response`, () => new HttpResponse(null, { status: 204 })));
    const noContent = await fetchMeasurement(SUB, { fr });
    mockRew.resetHandlers();
    expect(noContent.summary.has_impulse_data).toBe(false);
  });

  it('a comparison is no more confident than its least confident measurement', async () => {
    const calibrated = await fetchMeasurement(MAINS, { fr, summary: { micCalPath: 'cal.txt' } });
    const none = await fetchMeasurement(SUB, { fr, summary: { micCalPath: 'No cal file' } });
    const out = await rew.callOk('rew_compare_measurements', {
      measurement_ids: [calibrated.measurement_id, none.measurement_id],
      comparison_type: 'before_after'
    });
    expect(out.analysis_confidence).toBe('medium');
  });

  it('keeps the notes, date and timing reference', async () => {
    const out = await fetchMeasurement(MAINS, {
      fr,
      ir,
      summary: { title: 'Mix room', notes: 'L/W/H: 5.4 x 2.2 x 2.4m', date: '2018-Jul-21 16:14:58', timingReference: 'No timing reference' }
    });
    expect(out.rew_record).toEqual({
      title: 'Mix room',
      notes: 'L/W/H: 5.4 x 2.2 x 2.4m',
      measured_at: '2018-Jul-21 16:14:58',
      mic_calibration: 'unknown',
      timing_reference: 'No timing reference'
    });
  });

  it('caps confidence without a mic calibration file, and only when REW says so', async () => {
    const none = await fetchMeasurement(MAINS, { fr, ir, summary: { micCalPath: 'No cal file' } });
    expect(none.data_quality.confidence).toBe('medium');
    const analysis = await rew.callOk('rew_analyze_room', { measurement_id: none.measurement_id });
    expect(codes(analysis)).toContain('no_mic_calibration');

    const calibrated = await fetchMeasurement(SUB, { fr, ir, summary: { micCalPath: '/home/someone/7012345.txt' } });
    expect(calibrated.data_quality.confidence).toBe('high');
    expect(JSON.stringify(calibrated)).not.toContain('someone');
  });

  it('reports the padding before the peak as that, not as an arrival time', async () => {
    const out = await fetchMeasurement(MAINS, { fr, ir });
    const impulse = await rew.callOk('rew_analyze_impulse', { measurement_id: out.measurement_id });
    expect(impulse.direct_sound.offset_in_data_ms).toBeCloseTo(500, 0);
    expect(impulse.direct_sound).not.toHaveProperty('arrival_time_ms');
    expect(impulse.direct_sound.arrival_time.status).toBe('not_measurable');
  });
});

describe('sub integration and the timing reference', () => {
  const common = { startHz: 20, endHz: 500, phase: { delayMs: 1 } } as const;
  const mains = buildFrequencyResponse({ ...common, highpass: { frequencyHz: 80 } });
  const sub = buildFrequencyResponse({ ...common, lowpass: { frequencyHz: 80 }, speakerId: 'Sub' });

  async function analyse(timing?: string): Promise<ToolJson> {
    const summary = timing === undefined ? {} : { timingReference: timing };
    const m = await fetchMeasurement(MAINS, { fr: mains, summary });
    const s = await fetchMeasurement(SUB, { fr: sub, summary }, { metadata: { speaker_id: 'Sub', condition: 'sub' } });
    return rew.callOk('rew_analyze_room', { measurement_id: m.measurement_id, sub_measurement_id: s.measurement_id });
  }

  it('is not assessed from sweeps taken without one', async () => {
    const out = await analyse('No timing reference');
    const { analysis } = out.analysis_sections.sub_integration.data;
    expect(analysis.polarity_recommendation.status).toBe('cannot_assess');
    expect(analysis.polarity_recommendation.reason).toMatch(/timing reference/);
    expect(codes(out)).toContain('no_phase_data');
    expect(out.overall_summary).toMatch(/timing reference/);
    expect(out.overall_summary).not.toMatch(/without phase data/);
  });

  it('is assessed, with the assumption stated, when REW does not say', async () => {
    const out = await analyse();
    expect(out.analysis_sections.sub_integration.data.analysis.timing_recommendations.status).not.toBe('cannot_assess');
    expect(codes(out)).toContain('timing_reference_unknown');
  });

  it('is assessed without that caveat when both have one', async () => {
    const out = await analyse('Acoustic reference');
    expect(out.analysis_sections.sub_integration.data.analysis.timing_recommendations.status).not.toBe('cannot_assess');
    expect(codes(out)).not.toContain('timing_reference_unknown');
  });
});
