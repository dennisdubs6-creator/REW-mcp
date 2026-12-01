/**
 * Ticket 03: impulse-response ingest reads REW's standard export.
 *
 * At the MCP tool seam: an IR exported in either documented text format
 * (docs/file-formats.md section 2) is ingested at its real sample rate, header
 * fields are honoured, and an export that yields no usable data is rejected.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildImpulseResponse, ingestArguments, startRewServer } from '../../test-support/index.js';
import type { RewTestServer } from '../../test-support/index.js';
import { measurementStore } from '../../store/measurement.js';

/** Drop the Format A header line whose `//` comment matches `label`. */
function withoutHeaderLine(text: string, label: RegExp): string {
  return text
    .split('\n')
    .filter(line => !(line.includes('//') && label.test(line)))
    .join('\n');
}

describe('Ticket 03: impulse-response ingest of REW standard export', () => {
  let rew: RewTestServer;

  beforeEach(async () => {
    rew = await startRewServer();
  });

  afterEach(async () => {
    await rew.close();
  });

  it('parses the un-starred header format with trailing // comments to the full sample count', async () => {
    const ir = buildImpulseResponse({ t60Seconds: 0.5, format: 'one-column' });

    const ingest = await rew.callOk('rew_ingest_measurement', ingestArguments(ir));

    expect(ingest.summary.data_type).toBe('impulse_response');
    expect(ingest.summary.has_impulse_data).toBe(true);
    expect(ingest.summary.impulse_response.sample_count).toBe(ir.truth.sampleCount);
    expect(ingest.parsed_file_metadata.measurement_name).toBe('Synthetic IR fixture');
    expect(ingest.parsed_file_metadata.rew_version).toBe('5.19');
  });

  it.each([44100, 48000, 96000])('takes a %i Hz sample rate from the Sample interval header', async sampleRateHz => {
    const ir = buildImpulseResponse({ t60Seconds: 0.3, sampleRateHz, durationSeconds: 0.5 });

    const ingest = await rew.callOk('rew_ingest_measurement', ingestArguments(ir));

    expect(ingest.summary.impulse_response.sample_rate_hz).toBe(sampleRateHz);
    expect(ingest.summary.impulse_response.sample_rate_source).toBe('header');
    expect(ingest.data_quality.warnings.map((w: { type: string }) => w.type)).not.toContain('assumed_sample_rate');
  });

  it('takes peak index and start time from the header', async () => {
    const ir = buildImpulseResponse({ t60Seconds: 0.3, durationSeconds: 0.5 });
    // REW's peak index is its time reference; it need not be the largest |sample|.
    const headerPeakIndex = ir.truth.peakIndex + 7;
    const text = ir.text.replace(`${ir.truth.peakIndex} // Peak index`, `${headerPeakIndex} // Peak index`);

    const ingest = await rew.callOk('rew_ingest_measurement', ingestArguments(text));

    expect(ingest.summary.impulse_response.peak_index).toBe(headerPeakIndex);
    expect(ingest.summary.impulse_response.start_time_s).toBeCloseTo(ir.truth.startTimeSeconds, 9);
  });

  it('assumes 48 kHz and says so when the header gives no sample rate', async () => {
    const ir = buildImpulseResponse({ t60Seconds: 0.3, sampleRateHz: 44100, durationSeconds: 0.5 });
    const text = withoutHeaderLine(ir.text, /sample interval/i);

    const ingest = await rew.callOk('rew_ingest_measurement', ingestArguments(text));

    expect(ingest.summary.impulse_response.sample_rate_hz).toBe(48000);
    expect(ingest.summary.impulse_response.sample_rate_source).toBe('assumed');
    const warning = ingest.data_quality.warnings.find((w: { type: string }) => w.type === 'assumed_sample_rate');
    expect(warning?.message).toMatch(/48000 Hz/);
  });

  it('derives the two-column sample rate from its timestamps, not an assumption', async () => {
    const ir = buildImpulseResponse({ t60Seconds: 0.3, sampleRateHz: 44100, durationSeconds: 0.5 });
    const text = ir.toText('two-column').replace('* Sample Rate: 44100\n', '');

    const ingest = await rew.callOk('rew_ingest_measurement', ingestArguments(text));

    expect(ingest.summary.impulse_response.sample_rate_hz).toBe(44100);
    expect(ingest.summary.impulse_response.sample_rate_source).toBe('timestamps');
  });

  it('warns when fewer samples are read than the header Response length', async () => {
    const ir = buildImpulseResponse({ t60Seconds: 0.3, durationSeconds: 0.5 });
    const lines = ir.text.trimEnd().split('\n');
    const truncated = lines.slice(0, lines.length - 1000).join('\n') + '\n';

    const ingest = await rew.callOk('rew_ingest_measurement', ingestArguments(truncated));

    expect(ingest.summary.impulse_response.sample_count).toBe(ir.truth.sampleCount - 1000);
    expect(ingest.data_quality.warnings.map((w: { type: string }) => w.type)).toContain('response_length_mismatch');
  });

  it('rejects an impulse-response export with zero samples, with a reason', async () => {
    const ir = buildImpulseResponse({ t60Seconds: 0.3, durationSeconds: 0.5 });
    const headerOnly = ir.text.split('\n\n')[0] + '\n\n';

    const outcome = await rew.call('rew_ingest_measurement', ingestArguments(headerOnly));

    expect(outcome.isError).toBe(true);
    expect(outcome.json.error_type).toBe('parse_error');
    expect(outcome.json.message).toMatch(/no impulse response samples/i);
    expect(outcome.json.suggestion).toMatch(/re-export/i);
    expect(measurementStore.getAll()).toHaveLength(0);
  });

  it('rejects an all-zero impulse response', async () => {
    const text = ['* Sample Rate: 48000', ...Array.from({ length: 2000 }, () => '0.0')].join('\n');

    const outcome = await rew.call('rew_ingest_measurement', ingestArguments(text));

    expect(outcome.isError).toBe(true);
    expect(outcome.json.error_type).toBe('parse_error');
    expect(outcome.json.message).toMatch(/all zero/i);
  });

  it('rejects a frequency-response export with zero response points, with a reason', async () => {
    const outcome = await rew.call(
      'rew_ingest_measurement',
      ingestArguments('* Measurement data measured by REW V5.31\n* Freq(Hz) SPL(dB) Phase(degrees)\n')
    );

    expect(outcome.isError).toBe(true);
    expect(outcome.json.error_type).toBe('parse_error');
    expect(outcome.json.message).toMatch(/no frequency response points/i);
  });

  it('reports a standard-format IR with a true 1.2 s decay as 1.2 s, not 0.3 s well controlled', async () => {
    const ir = buildImpulseResponse({ t60Seconds: 1.2, noiseFloorDb: -90, format: 'one-column' });

    const id = await rew.ingest(ir);
    const decay = await rew.callOk('rew_analyze_decay', { measurement_id: id });

    expect(Math.abs(decay.overall_assessment.average_bass_t60_seconds / 1.2 - 1)).toBeLessThan(0.1);
    expect(decay.overall_assessment.quality).not.toBe('good');
    expect(decay.problematic_frequencies.length).toBeGreaterThan(0);
  });
});
