/**
 * Ticket 02: one issue list across tools.
 *
 * The same measurement gives the same issues, at the same severity, from every
 * analysis tool; thresholds, severity bands and the speed of sound have one owner.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  buildFrequencyResponse,
  buildSpeakerSet,
  nullAt,
  peakAt,
  startRewServer
} from '../../test-support/index.js';
import type { RewTestServer, ToolJson } from '../../test-support/index.js';

interface ReportedIssue {
  kind: 'peak' | 'null';
  frequency_hz: number;
  magnitude_db: number;
  severity: string;
}

/** The comparable part of an issue list: kind, frequency, magnitude, severity. */
function comparable(list: ToolJson): ReportedIssue[] {
  return (list.issues as ReportedIssue[]).map(i => ({
    kind: i.kind,
    frequency_hz: i.frequency_hz,
    magnitude_db: i.magnitude_db,
    severity: i.severity
  }));
}

function within(issues: ReportedIssue[], [lo, hi]: [number, number]): ReportedIssue[] {
  return issues.filter(i => i.frequency_hz >= lo && i.frequency_hz <= hi);
}

describe('Ticket 02: one issue list across tools', () => {
  let rew: RewTestServer;

  beforeEach(async () => {
    rew = await startRewServer();
  });

  afterEach(async () => {
    await rew.close();
  });

  async function issueListsFor(id: string): Promise<Record<string, ToolJson>> {
    const room = await rew.callOk('rew_analyze_room', { measurement_id: id });
    const modes = await rew.callOk('rew_analyze_room_modes', { measurement_id: id });
    const recommendation = await rew.callOk('rew_optimize_room', { action: 'get_recommendation', measurement_id: id });
    const progress = await rew.callOk('rew_optimize_room', { action: 'check_progress', measurement_id: id });
    return {
      room: room.detected_issues,
      modes: modes.detected_issues,
      recommendation: recommendation.detected_issues,
      progress: progress.detected_issues
    };
  }

  it('reports the same issues at the same severities from room analysis, recommendation, progress and room modes', async () => {
    const fr = buildFrequencyResponse({
      features: [peakAt(45, 9, 4), nullAt(83, 12, 2), nullAt(160, 14, 8), peakAt(2500, 8, 4)]
    });
    const id = await rew.ingest(fr);

    const lists = await issueListsFor(id);
    const reference = comparable(lists.room);

    expect(reference.length).toBeGreaterThanOrEqual(4);
    expect(reference.some(i => i.kind === 'null' && Math.abs(i.frequency_hz / 83 - 1) < 0.05)).toBe(true);
    expect(reference.some(i => i.kind === 'peak' && Math.abs(i.frequency_hz / 2500 - 1) < 0.05)).toBe(true);

    expect(comparable(lists.recommendation)).toEqual(reference);
    expect(comparable(lists.progress)).toEqual(reference);
    // Room modes analyses the modal region only; inside it, the list is the same one.
    expect(lists.modes.frequency_range_hz[1]).toBeLessThan(20000);
    expect(comparable(lists.modes)).toEqual(within(reference, lists.modes.frequency_range_hz));

    // Every tool states the same detection thresholds.
    for (const list of Object.values(lists)) {
      expect(list.thresholds).toEqual(lists.room.thresholds);
    }
  });

  it('does not call the broad 12 dB dip at 83 Hz "relatively optimal" while the progress check says it needs work', async () => {
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(83, 12, 2)] }));

    const room = await rew.callOk('rew_analyze_room', { measurement_id: id });
    const recommendation = await rew.callOk('rew_optimize_room', { action: 'get_recommendation', measurement_id: id });
    const progress = await rew.callOk('rew_optimize_room', { action: 'check_progress', measurement_id: id });
    const modes = await rew.callOk('rew_analyze_room_modes', { measurement_id: id });

    expect(progress.smoothness.zone).toBe('needs_work');

    const dipIn = (list: ToolJson): ReportedIssue | undefined =>
      (list.issues as ReportedIssue[]).find(i => i.kind === 'null' && Math.abs(i.frequency_hz / 83 - 1) < 0.05);

    for (const list of [room.detected_issues, recommendation.detected_issues, progress.detected_issues, modes.detected_issues]) {
      expect(dipIn(list)).toBeDefined();
      expect(dipIn(list)?.severity).toBe(dipIn(room.detected_issues)?.severity);
    }
    expect(room.overall_summary).not.toMatch(/relatively optimal/i);
    expect(room.overall_severity).not.toBe('negligible');
    expect(recommendation.total_issues).toBeGreaterThan(0);
    expect(recommendation.recommendation.action).not.toMatch(/no significant issues/i);
  });

  it('reports one left/right deviation from the recommendation and the progress check', async () => {
    // 3 dB level offset on the right channel, measured on a different frequency grid.
    const set = buildSpeakerSet({ sub: false, right: { levelDb: 72, pointsPerOctave: 36 } });
    const ids = await rew.ingestAll(set);

    const recommendation = await rew.callOk('rew_optimize_room', {
      action: 'get_recommendation',
      measurement_id: ids.left,
      left_measurement_id: ids.left,
      right_measurement_id: ids.right
    });
    const progress = await rew.callOk('rew_optimize_room', {
      action: 'check_progress',
      measurement_id: ids.left,
      left_measurement_id: ids.left,
      right_measurement_id: ids.right
    });
    const room = await rew.callOk('rew_analyze_room', {
      measurement_id: ids.left,
      left_measurement_id: ids.left,
      right_measurement_id: ids.right
    });

    expect(progress.lr_balance.max_deviation_db).toBeCloseTo(3, 1);
    expect(recommendation.lr_deviation_db).toBeCloseTo(progress.lr_balance.max_deviation_db, 6);
    const bass = room.analysis_sections.lr_symmetry.data.band_symmetry.find(
      (b: { band_name: string }) => b.band_name === 'Bass'
    );
    expect(bass.level_deviation_db).toBeCloseTo(3, 1);
  });

  it('names band range for what it is in the progress check', async () => {
    const id = await rew.ingest(buildFrequencyResponse({ features: [nullAt(83, 12, 2)] }));
    const progress = await rew.callOk('rew_optimize_room', { action: 'check_progress', measurement_id: id });

    expect(progress.smoothness.range_db).toBeGreaterThan(5);
    expect(progress.smoothness.variance_db).toBeUndefined();
    expect(progress.smoothness.message).toMatch(/range/);
  });
});

describe('Ticket 02: shared rules are defined once', () => {
  const srcRoot = join(__dirname, '../..');

  function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap(name => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === 'test-support' ? [] : sourceFiles(path);
      return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
    });
  }

  const files = sourceFiles(srcRoot).map(path => ({ path: relative(srcRoot, path), text: readFileSync(path, 'utf8') }));

  it('defines the speed of sound only in the shared rules module', () => {
    const definers = files.filter(f => /SPEED_OF_SOUND\w*\s*=/.test(f.text) || /\b(343|1125)\b/.test(f.text));
    expect(definers.map(f => f.path)).toEqual(['analysis/rules.ts']);
  });

  it('passes no literal detection thresholds outside the shared rules module', () => {
    const literal = files.filter(f => f.path !== 'analysis/rules.ts' && /threshold_db\s*(:|\?\?)\s*-?\d/.test(f.text));
    // Reflection thresholds are a different quantity (dB relative to the direct sound).
    expect(literal.map(f => f.path).filter(p => !/reflections|impulse/.test(p))).toEqual([]);
  });

  it('classifies peak/null severity in one place', () => {
    const classifiers = files.filter(f => /function classifySeverity/.test(f.text));
    expect(classifiers.map(f => f.path)).toEqual(['analysis/rules.ts']);
  });
});
