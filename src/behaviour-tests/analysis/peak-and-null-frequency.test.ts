/**
 * Comparison-findings ticket 06: a peak or null is reported at its extremum,
 * its depth is not moved by a feature next to it, and detection stays fast on
 * a large linear-spaced export.
 *
 * Truth comes from the curves themselves (their local maxima and the dip
 * between two peaks are found here from the written points), not from the
 * detector.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ROOM_LAYOUT_5x4x2_5,
  buildFrequencyResponse,
  buildRoomResponse,
  createSeededRandom,
  nullAt,
  peakAt,
  startRewServer
} from '../../test-support/index.js';
import type { FrequencyResponseSpec, MeasurementFixture, RewTestServer, ToolJson } from '../../test-support/index.js';
import { detectIssues } from '../../analysis/peaks-nulls.js';
import type { FrequencyResponseData } from '../../types/index.js';

interface ReportedIssue {
  kind: 'peak' | 'null';
  frequency_hz: number;
  magnitude_db: number;
  q_factor: number | 'undetermined';
}

let rew: RewTestServer;

beforeEach(async () => {
  rew = await startRewServer();
});

afterEach(async () => {
  await rew.close();
});

/** The issue list `rew_analyze_room` reports for a fixture or raw export text. */
async function issuesFor(measurement: MeasurementFixture | string): Promise<ReportedIssue[]> {
  const id = await rew.ingest(measurement);
  const room: ToolJson = await rew.callOk('rew_analyze_room', { measurement_id: id });
  return room.detected_issues.issues as ReportedIssue[];
}

const peaksOf = (issues: ReportedIssue[]): ReportedIssue[] => issues.filter(i => i.kind === 'peak');

/** Frequencies of the curve's strict local maxima (or minima, `sign` −1), from its written points. */
function localExtrema(frequencies: number[], spl: number[], sign: 1 | -1 = 1): number[] {
  const found: number[] = [];
  for (let i = 1; i < frequencies.length - 1; i++) {
    const here = sign * spl[i];
    if (here > sign * spl[i - 1] && here >= sign * spl[i + 1]) found.push(frequencies[i]);
  }
  return found;
}

/** Relative distance from `hz` to the nearest of `candidates`. */
function nearestRelative(hz: number, candidates: number[]): number {
  return Math.min(...candidates.map(c => Math.abs(hz / c - 1)));
}

/** Gain in dB of the fixtures' parametric peak (+) or null (−) at `hz` (the same RBJ peaking-EQ shape). */
function parametricDb(hz: number, centreHz: number, gainDb: number, q: number): number {
  const a = Math.pow(10, gainDb / 40);
  const w = hz / centreHz;
  const real = 1 - w * w;
  const numerator = Math.hypot(real, (w * a) / q);
  const denominator = Math.hypot(real, w / (a * q));
  return 20 * Math.log10(numerator / denominator);
}

/** REW text export of a response on a linear grid: `points` points spaced `spacingHz` apart from `spacingHz`. */
function linearExport(points: number, spacingHz: number, levelAt: (hz: number) => number): string {
  const rows: string[] = [];
  for (let i = 1; i <= points; i++) {
    const hz = i * spacingHz;
    rows.push(`${hz.toFixed(6)} ${levelAt(hz).toFixed(3)} 0.000`);
  }
  return [
    '* Freq(Hz) SPL(dB) Phase(degrees)',
    '* Measurement: Synthetic linear-spaced export',
    '* Dated: 20-Jan-2024 14:30:00',
    '* Source: Synthetic ground-truth fixture',
    '* Excitation: 256k Log Swept Sine',
    `* Response measured over: ${spacingHz.toFixed(1)} to ${(points * spacingHz).toFixed(1)} Hz`,
    ...rows
  ].join('\n') + '\n';
}

describe('Comparison-findings ticket 06: feature frequency and baseline', () => {
  it('reports every peak of the 5 × 4 × 2.5 m modal sum within 1% of a local maximum of the curve', async () => {
    // The fixture's default 96 points per octave, and finer. (At 48 the samples are 1.5% apart, so a flat
    // top's sampled maximum is itself up to 0.7% from the curve's.)
    for (const pointsPerOctave of [96, 192]) {
      const room = buildRoomResponse({ ...ROOM_LAYOUT_5x4x2_5, include: 'modes', pointsPerOctave });
      const maxima = localExtrema(room.frequencies_hz, room.spl_db);

      const peaks = peaksOf(await issuesFor(room));
      expect(peaks.length, `${pointsPerOctave} PPO`).toBeGreaterThanOrEqual(5);
      for (const peak of peaks) {
        expect(nearestRelative(peak.frequency_hz, maxima), `${peak.frequency_hz} Hz at ${pointsPerOctave} PPO`)
          .toBeLessThan(0.01);
      }
    }
  });

  it('never reports two close peaks at the dip between them', async () => {
    for (const q of [25, 30, 40]) {
      const fixture = buildFrequencyResponse({ features: [peakAt(132.6, 8, q), peakAt(137.5, 8, q)] });
      const f = fixture.frequencies_hz;
      const spl = fixture.spl_db;
      const dips = localExtrema(f, spl, -1).filter(hz => hz > 132.6 && hz < 137.5);
      expect(dips, `Q ${q}: the curve dips between the peaks`).toHaveLength(1);
      const maxima = localExtrema(f, spl).filter(hz => hz > 125 && hz < 145);

      const peaks = peaksOf(await issuesFor(fixture)).filter(p => p.frequency_hz > 125 && p.frequency_hz < 145);
      expect(peaks.length, `Q ${q}`).toBeGreaterThanOrEqual(1);
      for (const peak of peaks) {
        const label = `Q ${q}: peak at ${peak.frequency_hz} Hz, dip at ${dips[0]} Hz`;
        expect(nearestRelative(peak.frequency_hz, maxima), label).toBeLessThan(0.01);
        expect(nearestRelative(peak.frequency_hz, maxima), label).toBeLessThan(nearestRelative(peak.frequency_hz, dips));
      }
    }
  });

  it('reads a +9 dB, Q 8 peak at 63 Hz within 1 dB of 9 dB with a 15 dB null at 110 Hz beside it', async () => {
    const issues = await issuesFor(buildFrequencyResponse({ features: [peakAt(63, 9, 8), nullAt(110, 15, 8)] }));

    const peaks = peaksOf(issues);
    expect(peaks).toHaveLength(1);
    expect(Math.abs(peaks[0].frequency_hz / 63 - 1)).toBeLessThan(0.01);
    expect(Math.abs(peaks[0].magnitude_db - 9)).toBeLessThanOrEqual(1);

    const nulls = issues.filter(i => i.kind === 'null');
    expect(nulls).toHaveLength(1);
    expect(Math.abs(nulls[0].magnitude_db - 15)).toBeLessThanOrEqual(1);
  });

  it('reads a symmetric parametric peak or null at its centre, with the depth and Q it read before', async () => {
    // Depth and Q as documented in docs/analysis-rules.md "Measured accuracy" before this ticket.
    const cases: Array<{ spec: FrequencyResponseSpec; hz: number; depthDb: number; q: number }> = [
      { spec: { features: [nullAt(84, 15, 8)] }, hz: 84, depthDb: 14.4, q: 8.1 },
      { spec: { features: [nullAt(120, 15, 8)] }, hz: 120, depthDb: 14.5, q: 8.3 },
      { spec: { features: [nullAt(83, 12, 2)] }, hz: 83, depthDb: 11.5, q: 2.1 },
      { spec: { features: [peakAt(50, 10, 2)] }, hz: 50, depthDb: 9.4, q: 2.1 },
      { spec: { features: [peakAt(50, 10, 1)] }, hz: 50, depthDb: 8.4, q: 1.2 },
      { spec: { features: [peakAt(500, 10, 1)] }, hz: 500, depthDb: 9.5, q: 1.1 }
    ];
    for (const { spec, hz, depthDb, q } of cases) {
      const issues = await issuesFor(buildFrequencyResponse(spec));
      expect(issues, `${hz} Hz`).toHaveLength(1);
      const [feature] = issues;
      expect(Math.abs(feature.frequency_hz / hz - 1), `${hz} Hz`).toBeLessThan(0.005);
      expect(Math.abs(feature.magnitude_db - depthDb), `${hz} Hz`).toBeLessThan(0.1);
      expect(Math.abs((feature.q_factor as number) - q), `${hz} Hz`).toBeLessThan(0.1);
    }
  });

  it('detects features on a 32,768-point linear-spaced export in under 2 s', { timeout: 60_000 }, async () => {
    // A 64k FFT at 48 kHz: 0.73 Hz spacing up to 24 kHz, with 0.3 dB of seeded noise.
    const random = createSeededRandom(6);
    const text = linearExport(32_768, 24_000 / 32_768, hz =>
      75 +
      parametricDb(hz, 63, 9, 8) +
      parametricDb(hz, 110, -15, 8) +
      parametricDb(hz, 1000, 6, 4) +
      parametricDb(hz, 3000, -10, 5) +
      0.3 * random.gaussian()
    );
    const id = await rew.ingest(text);

    const started = performance.now();
    const room: ToolJson = await rew.callOk('rew_analyze_room', { measurement_id: id });
    const elapsedMs = performance.now() - started;

    const issues = room.detected_issues.issues as ReportedIssue[];
    for (const [kind, hz] of [['peak', 63], ['null', 110], ['peak', 1000], ['null', 3000]] as const) {
      expect(
        issues.some(i => i.kind === kind && Math.abs(i.frequency_hz / hz - 1) < 0.02),
        `${kind} at ${hz} Hz`
      ).toBe(true);
    }
    // The 2 s bound is the ticket's figure for a development machine (about
    // 0.4 s there; 15 s before this ticket). A CI runner, or any run under
    // coverage instrumentation, is several times slower, so the bound is not
    // asserted there: the scaling test below guards the same regression on
    // any machine.
    if (!slowedRun()) expect(elapsedMs).toBeLessThan(2000);
  });

  it('detection time grows far slower than the square of the number of points', { timeout: 180_000 }, () => {
    // 8 times the points. Measured on this code: about 13 times the time (18
    // under coverage). On the code before this ticket, whose flank scan read
    // every point for every candidate: about 86 times. The bound sits between,
    // with a factor of two on each side, and does not depend on the machine.
    const small = fastestDetectionMs(4_096, 3);
    const large = fastestDetectionMs(32_768, 2);
    expect(large / small).toBeLessThan(40);
  });
});

/** True on a CI runner or under coverage instrumentation, where wall-clock bounds for a development machine do not hold. */
function slowedRun(): boolean {
  const worker = (globalThis as { __vitest_worker__?: { config?: { coverage?: { enabled?: boolean } } } }).__vitest_worker__;
  return Boolean(process.env.CI) || worker?.config?.coverage?.enabled === true;
}

/** The linear-spaced response of the timing tests: `points` points up to 24 kHz, four features and seeded noise. */
function linearResponse(points: number): FrequencyResponseData {
  const random = createSeededRandom(6);
  const spacingHz = 24_000 / points;
  const frequencies_hz: number[] = [];
  const spl_db: number[] = [];
  for (let i = 1; i <= points; i++) {
    const hz = i * spacingHz;
    frequencies_hz.push(hz);
    spl_db.push(
      75 +
      parametricDb(hz, 63, 9, 8) +
      parametricDb(hz, 110, -15, 8) +
      parametricDb(hz, 1000, 6, 4) +
      parametricDb(hz, 3000, -10, 5) +
      0.3 * random.gaussian()
    );
  }
  return { frequencies_hz, spl_db, phase_degrees: frequencies_hz.map(() => 0) };
}

/** Fastest of `runs` detections on a fresh `points`-point response, in ms (the fastest run is the least disturbed). */
function fastestDetectionMs(points: number, runs: number): number {
  detectIssues(linearResponse(points)); // warm up
  let fastest = Infinity;
  for (let run = 0; run < runs; run++) {
    const response = linearResponse(points); // a new object each run, so nothing cached is reused
    const started = performance.now();
    detectIssues(response);
    fastest = Math.min(fastest, performance.now() - started);
  }
  return fastest;
}
