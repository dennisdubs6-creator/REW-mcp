/**
 * Comparison-findings ticket 19: a chart of the response with the analysis.
 *
 * `rew_analyze_room`, `rew_compare_to_target`, `rew_compare_measurements` and
 * `rew_optimize_room` validate_adjustment draw an SVG chart when called with
 * `chart: true`. The result names it (`chart.uri`, plus a `resource_link`
 * content block) and the client reads it with `resources/read`. The tests read
 * the chart back, recover the axes from its labelled ticks, and check that each
 * marked feature sits at the frequency and level the tool reported.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildBeforeAfter, buildFrequencyResponse, nullAt, peakAt, startRewServer } from '../../test-support/index.js';
import type { RewTestServer, ToolJson } from '../../test-support/index.js';
import { escapeXml, renderResponseChart } from '../../charts/response-chart.js';
import { MAX_CHARTS } from '../../charts/chart-store.js';

let rew: RewTestServer;

beforeEach(async () => {
  rew = await startRewServer();
});

afterEach(async () => {
  await rew.close();
});

// ----------------------------------------------------------------------------
// Reading a chart back
// ----------------------------------------------------------------------------

interface ChartAxes {
  hz(x: number): number;
  db(y: number): number;
}

function attr(tag: string, name: string): number {
  const m = tag.match(new RegExp(`\\s${name}="([^"]+)"`));
  if (!m) throw new Error(`no ${name} in ${tag}`);
  return Number(m[1]);
}

/** The axes, from the chart's own labelled ticks (log frequency, linear dB). */
function axesOf(svg: string): ChartAxes {
  const xTicks = [...svg.matchAll(/<line class="grid x-tick"[^>]*>/g)].map(m => ({ hz: attr(m[0], 'data-hz'), x: attr(m[0], 'x1') }));
  const yTicks = [...svg.matchAll(/<line class="grid y-tick"[^>]*>/g)].map(m => ({ db: attr(m[0], 'data-db'), y: attr(m[0], 'y1') }));
  expect(xTicks.length).toBeGreaterThanOrEqual(2);
  expect(yTicks.length).toBeGreaterThanOrEqual(2);
  const [a, b] = [xTicks[0], xTicks[xTicks.length - 1]];
  const [c, d] = [yTicks[0], yTicks[yTicks.length - 1]];
  return {
    hz: x => Math.pow(10, Math.log10(a.hz) + ((x - a.x) / (b.x - a.x)) * (Math.log10(b.hz) - Math.log10(a.hz))),
    db: y => c.db + ((y - c.y) / (d.y - c.y)) * (d.db - c.db)
  };
}

interface DrawnMarker {
  kind: string;
  curve: number;
  hz: number;
  db: number;
  /** Where the stem ends: the baseline or target, dB. */
  referenceDb?: number;
}

function markersOf(svg: string): DrawnMarker[] {
  const axes = axesOf(svg);
  return [...svg.matchAll(/<g class="marker marker-(\w+)" data-curve="(\d+)">([\s\S]*?)<\/g>/g)].map(m => {
    const dot = m[3].match(/<circle[^>]*>/)![0];
    const stem = m[3].match(/<line class="stem[^>]*>/)?.[0];
    return {
      kind: m[1],
      curve: Number(m[2]),
      hz: axes.hz(attr(dot, 'cx')),
      db: axes.db(attr(dot, 'cy')),
      ...(stem && { referenceDb: axes.db(attr(stem, 'y2')) })
    };
  });
}

async function readChart(out: ToolJson): Promise<string> {
  expect(out.chart.uri).toMatch(/^chart:\/\//);
  expect(out.chart.mime_type).toBe('image/svg+xml');
  const read = await rew.client.readResource({ uri: out.chart.uri });
  const content = read.contents[0] as { uri: string; mimeType?: string; text?: string };
  expect(content.mimeType).toBe('image/svg+xml');
  expect(content.text).toBeDefined();
  expect(Buffer.byteLength(content.text!, 'utf8')).toBe(out.chart.size_bytes);
  return content.text!;
}

/**
 * The stored measurement's level at a frequency, read through its resource:
 * the curve between its two neighbouring points, in log frequency (a reported
 * frequency is the centre of a feature's top, which need not be a point).
 */
async function storedLevelAt(id: string, hz: number): Promise<number> {
  const read = await rew.client.readResource({ uri: `measurement://${id}` });
  const data = JSON.parse((read.contents[0] as { text: string }).text);
  const freqs: number[] = data.frequency_response.frequencies_hz;
  const spl: number[] = data.frequency_response.spl_db;
  const hi = freqs.findIndex(f => f >= hz);
  if (hi <= 0) return spl[Math.max(hi, 0)];
  const t = Math.log(hz / freqs[hi - 1]) / Math.log(freqs[hi] / freqs[hi - 1]);
  return spl[hi - 1] + t * (spl[hi] - spl[hi - 1]);
}

/** Within this many dB of a reported level: the chart rounds coordinates to 0.1 px. */
const DB_TOLERANCE = 0.1;
/** Within this fraction of a reported frequency. */
const HZ_TOLERANCE = 0.005;

function expectHz(actual: number, expected: number): void {
  expect(Math.abs(actual / expected - 1), `${actual} Hz vs ${expected} Hz`).toBeLessThan(HZ_TOLERANCE);
}

function expectDb(actual: number, expected: number): void {
  expect(Math.abs(actual - expected), `${actual} dB vs ${expected} dB`).toBeLessThan(DB_TOLERANCE);
}

function expectSelfContained(svg: string): void {
  expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
  expect(svg).not.toMatch(/<script/i);
  expect(svg).not.toMatch(/\son\w+=/i);
  expect(svg).not.toMatch(/href=/i);
  expect(svg).not.toMatch(/@import|@font-face|url\((?!#)/i);
  // Draws its own opaque background, with a dark palette for dark clients
  expect(svg).toMatch(/<rect class="bg" x="0" y="0" width="\d+" height="\d+"\/>/);
  expect(svg).toMatch(/\.rew-chart \.bg\{fill:#ffffff\}/);
  expect(svg).toMatch(/@media \(prefers-color-scheme: dark\)\{[^}]*\.rew-chart \.bg\{fill:#0d1117\}/);
  // Axes labelled with units
  expect(svg).toContain('>Frequency (Hz)</text>');
  expect(svg).toMatch(/>Level \(dB[^<]*\)<\/text>/);
}

// ----------------------------------------------------------------------------
// rew_analyze_room
// ----------------------------------------------------------------------------

describe('CF ticket 19: rew_analyze_room chart', () => {
  it('adds no chart unless asked', async () => {
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(84, 15, 8)] }));
    const response = await rew.client.callTool({ name: 'rew_analyze_room', arguments: { measurement_id: id } });
    const out = JSON.parse((response.content as Array<{ text: string }>)[0].text);

    expect(out.chart).toBeUndefined();
    expect(response.content).toHaveLength(1);
    const listed = await rew.client.listResources();
    expect(listed.resources.filter(r => r.uri.startsWith('chart://'))).toEqual([]);
  });

  it('marks each reported peak and null at its reported frequency and depth on the measured curve', async () => {
    const id = await rew.ingest(buildFrequencyResponse({
      features: [peakAt(45, 9, 4), nullAt(84, 15, 8), peakAt(160, 7, 5)],
      speakerId: 'L',
      condition: 'baseline'
    }));
    const response = await rew.client.callTool({ name: 'rew_analyze_room', arguments: { measurement_id: id, chart: true } });
    const content = response.content as Array<{ type: string; text?: string; uri?: string; mimeType?: string }>;
    const out = JSON.parse(content[0].text!);

    // The result names the resource, also as a resource link
    expect(content[1]).toMatchObject({ type: 'resource_link', uri: out.chart.uri, mimeType: 'image/svg+xml' });
    const svg = await readChart(out);
    expectSelfContained(svg);
    expect(svg).toContain(`[${id}]`);

    const issues = out.detected_issues.issues as Array<{ kind: string; frequency_hz: number; magnitude_db: number }>;
    expect(issues.map(i => i.kind)).toEqual(['peak', 'null', 'peak']);
    const drawn = markersOf(svg);
    expect(drawn).toHaveLength(issues.length);
    for (const [i, issue] of issues.entries()) {
      const marker = drawn[i];
      const level = await storedLevelAt(id, issue.frequency_hz);
      expect(marker.kind).toBe(issue.kind);
      expectHz(marker.hz, issue.frequency_hz);
      expectDb(marker.db, level);
      // The stem runs to the baseline: below a peak, above a null, by the reported magnitude
      const baseline = issue.kind === 'peak' ? level - issue.magnitude_db : level + issue.magnitude_db;
      expectDb(marker.referenceDb!, baseline);
    }
  });

  it('escapes measurement names before they reach the SVG', async () => {
    const hostile = '<script>alert(1)</script> & "x"';
    const text = buildFrequencyResponse({ features: [nullAt(84, 15, 8)] }).text
      .replace(/^\* Measurement: .*$/m, `* Measurement: ${hostile}`);
    const id = await rew.ingest(text);
    const svg = await readChart(await rew.callOk('rew_analyze_room', { measurement_id: id, chart: true }));

    expect(svg).not.toMatch(/<script/i);
    expect(svg).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;');
  });

  it('decimates a dense curve to what the chart width can show', async () => {
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(84, 15, 8)], pointsPerOctave: 960, endHz: 20000 }));
    const svg = await readChart(await rew.callOk('rew_analyze_room', { measurement_id: id, chart: true }));
    const curve = svg.match(/<path class="curve[^"]*" data-curve="0" d="([^"]+)"/)![1];
    const points = curve.split(/[ML]/).filter(Boolean).length;

    expect(points).toBeLessThan(4 * 800);
    expect(Buffer.byteLength(svg)).toBeLessThan(60_000);
  });

  it('draws a ±1 standard deviation band when the measurement carries repeatability', async () => {
    const ids: string[] = [];
    for (const seed of [1, 2, 3, 4, 5]) {
      ids.push(await rew.ingest(buildFrequencyResponse({ features: [nullAt(84, 15, 8)], noise: { stdDb: 0.5, seed } }).text));
    }
    const avg = await rew.callOk('rew_average_measurements', { measurement_ids: ids, measurement_type: 'repeats' });
    const svg = await readChart(await rew.callOk('rew_analyze_room', { measurement_id: avg.averaged_measurement_id, chart: true }));
    const axes = axesOf(svg);

    const band = svg.match(/<path class="band[^"]*" d="([^"]+)"/);
    expect(band).not.toBeNull();
    expect(svg).toContain('±1 std dev');
    // The band's first point is the curve + 1 SD at the lowest frequency; its last is the curve − 1 SD there
    const pts = band![1].replace(/Z$/, '').split(/[ML]/).filter(Boolean).map(p => p.split(' ').map(Number));
    const [first, last] = [pts[0], pts[pts.length - 1]];
    expect(first[0]).toBeCloseTo(last[0], 1);
    const firstHz = axes.hz(first[0]);
    const rep = avg.repeatability.bands.find((b: { low_hz: number; high_hz: number }) => firstHz >= b.low_hz * 0.999 && firstHz < b.high_hz);
    expectDb((axes.db(first[1]) - axes.db(last[1])) / 2, rep.std_dev_db);
  });

  it('draws no band for a single measurement', async () => {
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(84, 15, 8)] }));
    const svg = await readChart(await rew.callOk('rew_analyze_room', { measurement_id: id, chart: true }));
    expect(svg).not.toMatch(/<path class="band/);
    expect(svg).not.toContain('class="legend"');
  });
});

// ----------------------------------------------------------------------------
// rew_compare_to_target
// ----------------------------------------------------------------------------

describe('CF ticket 19: rew_compare_to_target chart', () => {
  it('draws the measurement aligned as the comparison aligns it, with the worst deviations at their reported size', async () => {
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(84, 12, 6), peakAt(5000, 6, 4)], levelDb: 80 }));
    const out = await rew.callOk('rew_compare_to_target', { measurement_id: id, target_type: 'flat', chart: true });
    const svg = await readChart(out);
    expectSelfContained(svg);

    expect(out.alignment_offset_db).toBeCloseTo(-80, 0);
    expect(svg).toContain('Target: ');
    expect(svg).toContain('class="legend"');
    const drawn = markersOf(svg);
    expect(drawn).toHaveLength(out.worst_deviations.length);
    out.worst_deviations.forEach((d: { frequency_hz: number; deviation_db: number }, i: number) => {
      expectHz(drawn[i].hz, d.frequency_hz);
      // A flat target is 0 dB everywhere, so the marker sits at the reported deviation and its stem ends at 0
      expectDb(drawn[i].db, d.deviation_db);
      expectDb(drawn[i].referenceDb!, 0);
    });
    // The deepest marker is on the aligned curve: the stored level plus the reported offset
    // (within 0.2 dB: the offset is reported to 0.1 dB and the deviation frequency to 1 Hz)
    const deepest = out.worst_deviations.reduce((a: { deviation_db: number }, b: { deviation_db: number }) => (b.deviation_db < a.deviation_db ? b : a));
    expect(Math.abs((await storedLevelAt(id, deepest.frequency_hz)) + out.alignment_offset_db - deepest.deviation_db)).toBeLessThan(0.2);
  });
});

// ----------------------------------------------------------------------------
// rew_compare_measurements
// ----------------------------------------------------------------------------

describe('CF ticket 19: rew_compare_measurements chart', () => {
  it('draws before against after with each band average as reported', async () => {
    const pair = buildBeforeAfter({}, { features: [nullAt(84, 15, 6)] }, { features: [nullAt(84, 5, 6)] });
    const ids = await rew.ingestAll({ before: pair.before, after: pair.after });
    const out = await rew.callOk('rew_compare_measurements', {
      measurement_ids: [ids.before, ids.after],
      comparison_type: 'before_after',
      chart: true
    });
    const svg = await readChart(out);
    expectSelfContained(svg);
    const axes = axesOf(svg);

    expect(svg).toMatch(/<path class="curve s-primary" data-curve="0"/);
    expect(svg).toMatch(/<path class="curve s-secondary" data-curve="1"/);
    expect(svg).toMatch(new RegExp(`Reference: [^<]*\\[${ids.before}\\]`));
    expect(svg).toMatch(new RegExp(`Comparison: [^<]*\\[${ids.after}\\]`));

    const segments = [...svg.matchAll(/<line class="segment[^"]*" data-curve="(\d)"[^>]*>/g)];
    const bands = out.frequency_band_analysis as Array<{ reference_avg_db: number; comparison_avg_db: number; frequency_range_hz: [number, number] }>;
    expect(segments).toHaveLength(bands.length * 2);
    bands.forEach((band, i) => {
      const [ref, comp] = [segments[2 * i][0], segments[2 * i + 1][0]];
      expectDb(axes.db(attr(ref, 'y1')), band.reference_avg_db);
      expectDb(axes.db(attr(comp, 'y1')), band.comparison_avg_db);
      expectHz(axes.hz(attr(ref, 'x1')), Math.max(band.frequency_range_hz[0], 20));
    });
  });

  it('adds no chart unless asked', async () => {
    const pair = buildBeforeAfter({}, {}, {});
    const ids = await rew.ingestAll({ before: pair.before, after: pair.after });
    const out = await rew.callOk('rew_compare_measurements', { measurement_ids: [ids.before, ids.after], comparison_type: 'before_after' });
    expect(out.chart).toBeUndefined();
  });
});

// ----------------------------------------------------------------------------
// rew_optimize_room validate_adjustment
// ----------------------------------------------------------------------------

describe('CF ticket 19: rew_optimize_room validation chart', () => {
  it('marks the validated feature before and after at the reported frequency and depth', async () => {
    const pair = buildBeforeAfter({}, { features: [nullAt(80, 15, 5)] }, { features: [nullAt(105, 12, 5)] });
    const ids = await rew.ingestAll({ before: pair.before, after: pair.after });
    const out = await rew.callOk('rew_optimize_room', {
      action: 'validate_adjustment',
      pre_measurement_id: ids.before,
      measurement_id: ids.after,
      target_frequency_hz: 80,
      target_category: 'null',
      chart: true
    });
    const svg = await readChart(out);
    expectSelfContained(svg);
    expect(svg).toContain('class="legend"');
    expect(svg).toMatch(/<line class="fline"/);

    const drawn = markersOf(svg);
    expect(drawn.map(m => m.curve)).toEqual([0, 1]);
    for (const [marker, feature, id] of [
      [drawn[0], out.before_feature, ids.before],
      [drawn[1], out.after_feature, ids.after]
    ] as const) {
      const level = await storedLevelAt(id, feature.frequency_hz);
      expectHz(marker.hz, feature.frequency_hz);
      expectDb(marker.db, level);
      expectDb(marker.referenceDb!, level + feature.magnitude_db);
    }
  });

  it('refuses a chart for the other actions rather than ignoring it', async () => {
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(84, 15, 8)] }));
    const out = await rew.call('rew_optimize_room', { action: 'get_recommendation', measurement_id: id, chart: true });
    expect(out.isError).toBe(true);
    expect(out.json.message).toMatch(/validate_adjustment only/);
  });
});

// ----------------------------------------------------------------------------
// Lifetime and the pure renderer
// ----------------------------------------------------------------------------

describe('CF ticket 19: chart lifetime', () => {
  it(`keeps the ${MAX_CHARTS} most recent charts, lists them, and says a dropped one is gone`, async () => {
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(84, 15, 8)] }));
    const uris: string[] = [];
    for (let i = 0; i <= MAX_CHARTS; i++) {
      uris.push((await rew.callOk('rew_compare_to_target', { measurement_id: id, chart: true })).chart.uri);
    }

    const listed = (await rew.client.listResources()).resources.filter(r => r.uri.startsWith('chart://'));
    expect(listed).toHaveLength(MAX_CHARTS);
    expect(listed[0].uri).toBe(uris[uris.length - 1]);
    expect(listed.every(r => r.mimeType === 'image/svg+xml')).toBe(true);
    await expect(rew.client.readResource({ uri: uris[0] })).rejects.toThrow(/Chart not found.*at most 20/);
    await expect(rew.client.readResource({ uri: uris[1] })).resolves.toBeDefined();

    const templates = await rew.client.listResourceTemplates();
    expect(templates.resourceTemplates.map(t => t.uriTemplate)).toContain('chart://{chart_id}');
  });
});

describe('CF ticket 19: renderResponseChart', () => {
  it('escapes every XML special character', () => {
    expect(escapeXml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });

  it('refuses to draw a chart with nothing in range', () => {
    expect(() => renderResponseChart({ title: 't', curves: [{ label: 'x', style: 'primary', frequencies_hz: [100], levels_db: [80] }] }))
      .toThrow(/Nothing to chart/);
  });

  it('labels a log frequency axis in 1-2-5 steps with units', () => {
    const freqs = Array.from({ length: 200 }, (_, i) => 20 * Math.pow(1000, i / 199));
    const svg = renderResponseChart({
      title: 'Test',
      curves: [{ label: 'x', style: 'primary', frequencies_hz: freqs, levels_db: freqs.map(() => 75) }]
    });
    const labels = [...svg.matchAll(/<text class="tick" x="[^"]+" y="[^"]+" text-anchor="middle">([^<]+)<\/text>/g)].map(m => m[1]);
    expect(labels).toEqual(['20', '50', '100', '200', '500', '1k', '2k', '5k', '10k', '20k']);
  });
});
