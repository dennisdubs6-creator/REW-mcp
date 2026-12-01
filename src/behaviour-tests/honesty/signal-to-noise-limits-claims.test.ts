/**
 * Comparison findings, ticket 13: signal-to-noise limits what is claimed
 * (.scratch/comparison-findings/issues/13-signal-to-noise-limits-claims.md).
 *
 * Each measurement reports its signal-to-noise per octave band from its
 * impulse response's tail; a null whose bottom is within 10 dB of the noise in
 * its band is reported as "at least" its depth with `low_snr`, and its depth
 * raises no cause's grade; without an impulse response it is not measured
 * (`snr_not_measured`, no figure); a measurement fetched from REW gets its
 * data quality from the same checks as an ingested file, and REW's own
 * broadband figure is recorded apart from the per-band one.
 *
 * At the MCP tool seam. REW's HTTP API is mocked with MSW; titles are made up.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import {
  buildFrequencyResponse,
  buildImpulseResponse,
  nullAt,
  startRewServer,
  type RewTestServer,
  type ToolJson
} from '../../test-support/index.js';
import { encodeREWFloatArray } from '../../api/base64-decoder.js';

const REW = 'http://127.0.0.1:4735';
const UUID = '11111111-2222-4333-8444-555555555555';
const SAMPLE_RATE = 48000;

// ---------------------------------------------------------------------------
// Independent truth: band energies by FFT over ideal octave bands (Parseval)
// ---------------------------------------------------------------------------

/** In-place radix-2 FFT (test-local, independent of the production filters). */
function fftInPlace(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(angle * k);
        const wi = Math.sin(angle * k);
        const ar = re[i + k + len / 2];
        const ai = im[i + k + len / 2];
        const tr = ar * wr - ai * wi;
        const ti = ar * wi + ai * wr;
        re[i + k + len / 2] = re[i + k] - tr;
        im[i + k + len / 2] = im[i + k] - ti;
        re[i + k] += tr;
        im[i + k] += ti;
      }
    }
  }
}

/** Energy of `samples` in the ideal octave band around `centerHz` (edges centre·2^∓½). */
function octaveBandEnergy(samples: number[], centerHz: number): number {
  let n = 1;
  while (n < samples.length) n <<= 1;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  samples.forEach((s, i) => (re[i] = s));
  fftInPlace(re, im);
  let sum = 0;
  for (let k = 0; k <= n / 2; k++) {
    const f = (k * SAMPLE_RATE) / n;
    if (f >= centerHz / Math.SQRT2 && f < centerHz * Math.SQRT2) sum += re[k] * re[k] + im[k] * im[k];
  }
  return sum;
}

/**
 * True signal-to-noise per band: the noise-free response's band energy over
 * the noise's, both over the whole response. The fixture adds the noise
 * after normalising, from its own random stream, so the noise-free build with
 * the same seed is the signal and the difference is the noise exactly.
 */
function trueSignalToNoise(spec: Parameters<typeof buildImpulseResponse>[0], centerHz: number): number {
  const noisy = buildImpulseResponse(spec);
  const clean = buildImpulseResponse({ ...spec, noiseFloorDb: undefined });
  const noise = noisy.samples.map((s, i) => s - clean.samples[i]);
  return 10 * Math.log10(octaveBandEnergy(clean.samples, centerHz) / octaveBandEnergy(noise, centerHz));
}

// ---------------------------------------------------------------------------
// Mocked REW
// ---------------------------------------------------------------------------

interface MockMeasurement {
  summary: Record<string, unknown>;
  fr: { frequencies_hz: number[]; spl_db: number[]; phase_degrees: number[]; ppo: number };
  ir?: number[];
}

let mocked: MockMeasurement | undefined;

const mockRew = setupServer(
  http.get(`${REW}/doc.json`, () => HttpResponse.json({ swagger: '2.0', info: { version: '0.9.9' }, paths: {} })),
  http.get(`${REW}/version`, () => HttpResponse.json({ message: '5.40 Beta 153 API 0.9.9' })),
  http.get(`${REW}/measurements`, () => HttpResponse.json({ '1': { title: 'Made-up sweep', uuid: UUID } })),
  http.get(`${REW}/application/blocking`, () => HttpResponse.json(false)),
  http.post(`${REW}/application/blocking`, () => new HttpResponse(null, { status: 200 })),
  http.get(`${REW}/measurements/:id`, () => (mocked ? HttpResponse.json(mocked.summary) : new HttpResponse(null, { status: 404 }))),
  http.get(`${REW}/measurements/:id/frequency-response`, () =>
    mocked
      ? HttpResponse.json({
          startFreq: mocked.fr.frequencies_hz[0],
          ppo: mocked.fr.ppo,
          magnitude: encodeREWFloatArray(mocked.fr.spl_db),
          phase: encodeREWFloatArray(mocked.fr.phase_degrees)
        })
      : new HttpResponse(null, { status: 404 })
  ),
  http.get(`${REW}/measurements/:id/impulse-response`, () =>
    mocked?.ir
      ? HttpResponse.json({ data: encodeREWFloatArray(mocked.ir), sampleRate: SAMPLE_RATE, startTime: 0 })
      : new HttpResponse(null, { status: 404 })
  )
);

let rew: RewTestServer;

beforeAll(async () => {
  mockRew.listen({ onUnhandledRequest: 'error' });
});
afterEach(async () => {
  mocked = undefined;
  await rew?.close();
});
afterAll(() => mockRew.close());

/** REW's summary for the mocked measurement (made-up title), plus `extra` fields. */
function summary(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { title: 'Made-up sweep', notes: '', uuid: UUID, sampleRate: SAMPLE_RATE, startFreq: 2, endFreq: 24000, ...extra };
}

/** Connect to the mocked REW and fetch the measurement; returns the tool output. */
async function fetchFromRew(measurement: MockMeasurement, includeIr: boolean): Promise<ToolJson> {
  mocked = measurement;
  rew = await startRewServer();
  await rew.callOk('rew_api_connect', {});
  return rew.callOk('rew_api_get_measurement', {
    measurement_uuid: UUID,
    include_ir: includeIr,
    metadata: { speaker_id: 'L', condition: 'cf13' }
  });
}

function codes(out: ToolJson): string[] {
  return (out.confidence_limitations as Array<{ code: string }>).map(l => l.code);
}

function limitationOf(out: ToolJson, code: string): string | undefined {
  return (out.confidence_limitations as Array<{ code: string; detail: string }>).find(l => l.code === code)?.detail;
}

// ---------------------------------------------------------------------------
// The on-axis layout of ticket 07: the front wall predicts a null at 100 Hz
// (5.0 ms reflection), and with that reflection in the impulse response an
// 8 dB null there is graded `likely` SBIR.
// ---------------------------------------------------------------------------

const ON_AXIS_DIMENSIONS = {
  length: 5,
  width: 4,
  height: 2.5,
  unit: 'm',
  positions: {
    listener: { from_left: 1, from_front: 3.857, from_floor: 1.2 },
    speakers: { L: { from_left: 1, from_front: 0.857, from_floor: 1.2 } }
  }
};
/** Front-wall reflection delay for that layout: (3.857 + 0.857 − 3.0) m / 343 m/s. */
const FRONT_WALL_DELAY_MS = (1.714 / 343) * 1000;

const NULL_HZ = 100;
const NULL_DEPTH_DB = 8;

/** A measurement with the null and an impulse response at `noiseFloorDb` re its peak, as REW returns both. */
function onAxisMeasurement(noiseFloorDb: number): MockMeasurement {
  const fr = buildFrequencyResponse({ features: [nullAt(NULL_HZ, NULL_DEPTH_DB, 8)], phase: 'minimum', pointsPerOctave: 48 });
  const ir = buildImpulseResponse({
    t60Seconds: 0.3,
    tailLevelDb: -20,
    noiseFloorDb,
    durationSeconds: 0.5,
    reflections: [{ delayMs: FRONT_WALL_DELAY_MS, levelDb: -4 }]
  });
  return { summary: summary(), fr: { ...fr, ppo: 48 }, ir: ir.samples };
}

const TOOLS = ['rew_analyze_room', 'rew_analyze_room_modes', 'rew_optimize_room'] as const;
type Tool = (typeof TOOLS)[number];

function argsFor(tool: Tool, id: string): Record<string, unknown> {
  const base = { measurement_id: id, room_dimensions: ON_AXIS_DIMENSIONS };
  return tool === 'rew_optimize_room' ? { action: 'get_recommendation', ...base } : base;
}

/** The reported null near 100 Hz (optimize: the recommendation's feature and causes). */
function reportedNull(tool: Tool, out: ToolJson): { null_: ToolJson; causes: ToolJson; text: string } {
  const near = (f: number): boolean => Math.abs(f - NULL_HZ) / NULL_HZ < 0.05;
  if (tool === 'rew_optimize_room') {
    expect(near(out.recommendation.finding.frequency_hz)).toBe(true);
    const issue = (out.detected_issues.issues as ToolJson[]).find(i => i.kind === 'null' && near(i.frequency_hz))!;
    return { null_: issue, causes: out.recommendation.causes, text: JSON.stringify(out.recommendation) };
  }
  const nulls = (tool === 'rew_analyze_room' ? out.analysis_sections.peaks_nulls.data.nulls : out.detected_nulls) as ToolJson[];
  const found = nulls.find(n => near(n.frequency_hz));
  expect(found, `${tool} detects the null near ${NULL_HZ} Hz`).toBeDefined();
  // rew_analyze_room_modes recommends only significant nulls; its null text is the cause evidence
  return {
    null_: found!,
    causes: found!.causes,
    text: tool === 'rew_analyze_room' ? JSON.stringify(out.top_recommendations) : found!.causes.explanation + JSON.stringify(found!.causes.candidates)
  };
}

function sbir(causes: ToolJson): ToolJson | undefined {
  return (causes.candidates as ToolJson[]).find(c => c.cause === 'sbir');
}

// ---------------------------------------------------------------------------

describe('cf-13: signal-to-noise per octave band from the impulse response', () => {
  const BANDS_HZ = [63, 125, 250, 500, 1000, 2000, 4000];

  it.each([1, 2])('noise 40 dB below the peak (seed %i): each band from 63 Hz to 4 kHz is within 3 dB of the truth', async seed => {
    const spec = { t60Seconds: 0.4, noiseFloorDb: -40, seed };
    rew = await startRewServer();
    const out = await rew.callOk('rew_ingest_measurement', {
      file_contents: buildImpulseResponse(spec).text,
      metadata: { speaker_id: 'L', condition: 'cf13' }
    });

    const snr = out.signal_to_noise;
    expect(snr.status).toBe('measured');
    expect(snr.method).toMatch(/tail/);
    expect(snr.method).toMatch(/not the room's ambient noise/i);
    for (const hz of BANDS_HZ) {
      const band = (snr.bands as ToolJson[]).find(b => b.center_hz === hz);
      expect(band?.status, `${hz} Hz band`).toBe('measured');
      const truth = trueSignalToNoise(spec, hz);
      expect(Math.abs(band!.snr_db - truth), `${hz} Hz: reported ${band!.snr_db.toFixed(1)} dB, truth ${truth.toFixed(1)} dB`)
        .toBeLessThanOrEqual(3);
    }
  });

  it('follows the truth where it differs by band: a response low-passed at 1.5 kHz has less signal-to-noise at 4 kHz', async () => {
    const spec = { t60Seconds: 0.4, noiseFloorDb: -60, lowpass: { frequencyHz: 1500, order: 4 } };
    rew = await startRewServer();
    const out = await rew.callOk('rew_ingest_measurement', {
      file_contents: buildImpulseResponse(spec).text,
      metadata: { speaker_id: 'L', condition: 'cf13' }
    });
    const bands = out.signal_to_noise.bands as ToolJson[];
    for (const hz of BANDS_HZ) {
      const band = bands.find(b => b.center_hz === hz)!;
      expect(band.status).toBe('measured');
      expect(Math.abs(band.snr_db - trueSignalToNoise(spec, hz)), `${hz} Hz`).toBeLessThanOrEqual(3);
    }
    const at = (hz: number): number => bands.find(b => b.center_hz === hz)!.snr_db;
    expect(at(500) - at(4000)).toBeGreaterThan(20);
  });
});

describe('cf-13: a null near the noise is at least that deep, and its depth raises no grade', () => {
  it.each(TOOLS)('%s: an 8 dB null whose bottom is within 10 dB of the noise is "at least" 8 dB, with low_snr, and not likely SBIR', async tool => {
    const fetched = await fetchFromRew(onAxisMeasurement(-45), true);
    const out = await rew.callOk(tool, argsFor(tool, fetched.measurement_id));
    const { null_, causes, text } = reportedNull(tool, out);

    expect(null_.depth_is_lower_bound).toBe(true);
    expect(text).toMatch(/at least \d+\.\d dB/);
    expect(codes(out)).toContain('low_snr');
    expect(limitationOf(out, 'low_snr')).toMatch(/100 Hz: at least \d+\.\d dB deep/);
    expect(out.signal_to_noise.status).toBe('measured');

    // The same null and reflection with a quiet impulse response is likely (ticket 07); here it is not
    const candidate = sbir(causes);
    expect(candidate?.grade).toBe('possible');
    const front = (candidate!.predicted_boundary_nulls as ToolJson[]).find(p => p.surface === 'front_wall')!;
    expect(front.confirmed_by_impulse_response).toBe(true);
    expect(front.explains_depth).toBeNull();
    expect(candidate!.evidence).toMatch(/at least \d+\.\d dB deep/);
    expect(candidate!.evidence).toMatch(/reaches the measurement's noise/);
  });

  it.each(TOOLS)('%s: the same null well above the noise is reported as before, and is likely SBIR', async tool => {
    const fetched = await fetchFromRew(onAxisMeasurement(-90), true);
    const out = await rew.callOk(tool, argsFor(tool, fetched.measurement_id));
    const { null_, causes, text } = reportedNull(tool, out);

    expect(null_.depth_is_lower_bound).toBeUndefined();
    expect(null_.noise_level_db).toBeUndefined();
    expect(text).not.toMatch(/at least/);
    expect(codes(out)).not.toContain('low_snr');
    expect(codes(out)).not.toContain('snr_not_measured');
    expect(sbir(causes)?.grade).toBe('likely');
  });

  it('the noise level reported beside a noise-limited null is within 10 dB of its bottom', async () => {
    const fetched = await fetchFromRew(onAxisMeasurement(-45), true);
    const out = await rew.callOk('rew_analyze_room_modes', { measurement_id: fetched.measurement_id });
    const null_ = (out.detected_nulls as ToolJson[]).find(n => Math.abs(n.frequency_hz - NULL_HZ) < 5)!;
    expect(null_.depth_is_lower_bound).toBe(true);
    expect(null_.level_db - null_.noise_level_db).toBeLessThan(10);
  });
});

describe('cf-13: without an impulse response, signal-to-noise is not measured and never 0 dB', () => {
  it('ingest of a frequency response reports not_measured with no figure', async () => {
    rew = await startRewServer();
    const out = await rew.callOk('rew_ingest_measurement', {
      file_contents: buildFrequencyResponse({ features: [nullAt(NULL_HZ, 15, 8)] }).text,
      metadata: { speaker_id: 'L', condition: 'cf13' }
    });
    expect(out.signal_to_noise.status).toBe('not_measured');
    expect(out.signal_to_noise.reason).toMatch(/no impulse response/);
    expect(out.signal_to_noise).not.toHaveProperty('snr_db');
    expect(out.signal_to_noise).not.toHaveProperty('bands');
  });

  it.each(TOOLS)('%s: a 15 dB null is reported as measured, with snr_not_measured and no figure anywhere', async tool => {
    rew = await startRewServer();
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(NULL_HZ, 15, 8)] }));
    const out = await rew.callOk(tool, tool === 'rew_optimize_room'
      ? { action: 'get_recommendation', measurement_id: id }
      : { measurement_id: id });

    expect(out.signal_to_noise.status).toBe('not_measured');
    expect(codes(out)).toContain('snr_not_measured');
    expect(codes(out)).not.toContain('low_snr');
    const json = JSON.stringify(out);
    expect(json).not.toMatch(/"snr_db"/);
    expect(json).not.toMatch(/"noise_level_db"/);
    // Missing is not read as 0 dB: that would put the noise at the band level and flag every null
    expect(json).not.toMatch(/"depth_is_lower_bound"/);
    expect(json).not.toMatch(/at least \d/);
  });

  it('rew_api_get_measurement without include_ir reports signal-to-noise as not measured', async () => {
    const out = await fetchFromRew(onAxisMeasurement(-90), false);
    expect(out.signal_to_noise.status).toBe('not_measured');
    expect(out.signal_to_noise.reason).toMatch(/include_ir/);
    expect(JSON.stringify(out)).not.toMatch(/"snr_db"/);
  });
});

describe('cf-13: a measurement fetched from REW gets the same data-quality checks as an ingested file', () => {
  /** 50 points at 6 per octave from 100 Hz: few points, a late start and low resolution. */
  const sparse = (): ReturnType<typeof buildFrequencyResponse> =>
    buildFrequencyResponse({ startHz: 100, endHz: 100 * Math.pow(2, 49 / 6), pointsPerOctave: 6, phase: 'minimum' });

  it('a sparse response is not stamped high, and its data_quality matches ingest of the same data', async () => {
    const fr = sparse();
    expect(fr.frequencies_hz.length).toBe(50);
    const fetched = await fetchFromRew({ summary: summary(), fr: { ...fr, ppo: 6 } }, false);
    const ingested = await rew.callOk('rew_ingest_measurement', {
      file_contents: fr.text,
      metadata: { speaker_id: 'L', condition: 'cf13' }
    });

    expect(fetched.data_quality.confidence).toBe('medium');
    expect(fetched.data_quality).toEqual(ingested.data_quality);
    const types = (fetched.data_quality.warnings as ToolJson[]).map(w => w.type);
    expect(types).toEqual(expect.arrayContaining(['low_resolution', 'limited_bass_range', 'peaks_may_be_missed']));

    // The analysis tools read the stored measurement's quality
    const modes = await rew.callOk('rew_analyze_room_modes', { measurement_id: fetched.measurement_id });
    expect(modes.analysis_confidence).toBe('medium');
    expect(codes(modes)).toContain('low_frequency_resolution');
  });

  it('a well-sampled response fetched from REW is high, as when ingested', async () => {
    const fr = buildFrequencyResponse({ phase: 'minimum', pointsPerOctave: 48 });
    const fetched = await fetchFromRew({ summary: summary(), fr: { ...fr, ppo: 48 } }, false);
    const ingested = await rew.callOk('rew_ingest_measurement', {
      file_contents: fr.text,
      metadata: { speaker_id: 'L', condition: 'cf13' }
    });
    expect(fetched.data_quality).toEqual(ingested.data_quality);
  });

  it('a short impulse response fetched from REW lowers the confidence, as when ingested', async () => {
    const fr = buildFrequencyResponse({ phase: 'minimum', pointsPerOctave: 48 });
    const fetched = await fetchFromRew({ summary: summary(), fr: { ...fr, ppo: 48 }, ir: [1, 0.5, 0.25, ...new Array(500).fill(0.001)] }, true);
    expect(fetched.data_quality.confidence).toBe('medium');
    expect((fetched.data_quality.warnings as ToolJson[]).map(w => w.type)).toContain('short_ir');
  });
});

describe("cf-13: REW's broadband figure is recorded apart from the per-band one", () => {
  it('signalToNoisedB in the summary is reported as rew_signal_to_noise.broadband_db, and is not the per-band figure', async () => {
    const out = await fetchFromRew({ ...onAxisMeasurement(-90), summary: summary({ signalToNoisedB: 52.5 }) }, true);

    expect(out.rew_signal_to_noise.broadband_db).toBe(52.5);
    expect(out.rew_signal_to_noise.note).toMatch(/recorded only/);
    expect(out.signal_to_noise.status).toBe('measured');
    expect((out.signal_to_noise.bands as ToolJson[]).some(b => b.snr_db === 52.5)).toBe(false);
  });

  it('it grades nothing: a high REW figure does not stop a noise-limited null being flagged', async () => {
    const fetched = await fetchFromRew({ ...onAxisMeasurement(-45), summary: summary({ signalToNoisedB: 90 }) }, true);
    const out = await rew.callOk('rew_analyze_room_modes', { measurement_id: fetched.measurement_id });
    expect(codes(out)).toContain('low_snr');
  });

  it('a summary without the figure, or with one that is not a number, records none (never 0)', async () => {
    const without = await fetchFromRew({ ...onAxisMeasurement(-90), summary: summary() }, false);
    expect(without).not.toHaveProperty('rew_signal_to_noise');
    await rew.close();
    const notNumber = await fetchFromRew({ ...onAxisMeasurement(-90), summary: summary({ signalToNoisedB: 'n/a' }) }, false);
    expect(notNumber).not.toHaveProperty('rew_signal_to_noise');
  });
});
