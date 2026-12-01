/**
 * Unit tests for the optimisation journal.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  openRecommendation,
  earlierAttempts,
  recordOutcome,
  getEntry,
  listEntries,
  journalStatus,
  reloadJournal,
  type JournalIssue
} from './journal.js';

const issue = (category: string, frequency_hz: number): JournalIssue =>
  ({ category, frequency_hz, severity: 'moderate', description: `${category} at ${frequency_hz} Hz` });

// An imported measurement: a store ID plus when it was stored
const BEFORE = { id: 'before-1', stored_at: '2026-12-01T10:00:00.000Z' };

const recommend = (overrides: Partial<Parameters<typeof openRecommendation>[0]> = {}) => openRecommendation({
  setup: 'default',
  measurement: BEFORE,
  issue: issue('null', 125),
  recommendation: { element: 'monitors', action: 'Move the speaker', confidence: 'low' },
  ...overrides
});

const outcome = (improvement_type: string, afterUuid = 'after-1') => ({
  change_made: 'moved the left monitor 15 cm from the wall',
  before: BEFORE,
  after: { id: afterUuid, rew_uuid: afterUuid },
  improvement_type,
  pre_value_db: 8.5,
  post_value_db: 4,
  summary: 'Null at 125 Hz improved from 8.5 dB to 4.0 dB'
});

describe('journal', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rew-journal-'));
    delete process.env.REW_MCP_DATA_DIR;
    reloadJournal();
  });

  afterEach(() => {
    delete process.env.REW_MCP_DATA_DIR;
    reloadJournal();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('recommendations', () => {
    it('gives each recommendation an ID', () => {
      const entry = recommend();

      expect(entry.id).toMatch(/^rec_[0-9a-f]{8}$/);
      expect(getEntry(entry.id)).toBe(entry);
    });

    it('treats asking again about the same issue on the same measurement as one recommendation', () => {
      const first = recommend();
      const second = recommend({
        issue: issue('sbir', 126),
        recommendation: { element: 'monitors', action: 'Change the distance to the wall', confidence: 'high' }
      });

      expect(second.id).toBe(first.id);
      expect(listEntries('default')).toHaveLength(1);
      // The later wording wins: it may rest on new evidence
      expect(getEntry(first.id)?.recommendation.action).toBe('Change the distance to the wall');
    });

    it('opens a new recommendation once the earlier one has a result', () => {
      const first = recommend();
      recordOutcome(first.id, outcome('partial'));

      expect(recommend({ measurement: { id: 'after-1', rew_uuid: 'after-1' } }).id).not.toBe(first.id);
    });

    it('does not take a different measurement for the same one because it carries the same store ID', () => {
      const first = recommend();

      // After a restart the ID "before-1" is handed out again, to another import
      const twin = recommend({ measurement: { id: 'before-1', stored_at: '2026-12-02T09:00:00.000Z' } });

      expect(twin.id).not.toBe(first.id);
    });

    it('recognises a REW measurement by its UUID', () => {
      const first = recommend({ measurement: { id: 'uuid-1', rew_uuid: 'uuid-1' } });

      expect(recommend({ measurement: { id: 'uuid-1', rew_uuid: 'uuid-1' } }).id).toBe(first.id);
    });

    it('keeps the recommendation as it was given, extras and all', () => {
      const entry = recommend({
        recommendation: { element: 'subwoofer', action: 'Adjust the sub', confidence: 'medium', phase_suggestion: 'Try phase flip' }
      });

      expect(getEntry(entry.id)?.recommendation.phase_suggestion).toBe('Try phase flip');
    });

    it('returns undefined when asked to record a result for an unknown ID', () => {
      expect(recordOutcome('rec_missing', outcome('success'))).toBeUndefined();
    });

    it('holds one result per recommendation: the same attempt again changes nothing, another attempt is turned away', () => {
      const entry = recommend();
      expect(recordOutcome(entry.id, outcome('partial'))?.recorded).toBe('new');

      // The same after measurement again, this time without the note
      const again = recordOutcome(entry.id, { ...outcome('partial'), change_made: undefined });
      expect(again?.recorded).toBe('already');

      // A different after measurement
      const other = recordOutcome(entry.id, outcome('success', 'after-2'));
      expect(other?.recorded).toBe('conflict');

      // The same after measurement against another before measurement is a different comparison too
      const otherBefore = recordOutcome(entry.id, { ...outcome('unchanged'), before: { id: 'before-9', stored_at: 'later' } });
      expect(otherBefore?.recorded).toBe('conflict');

      const kept = getEntry(entry.id)?.outcome;
      expect(kept?.improvement_type).toBe('partial');
      expect(kept?.change_made).toBe('moved the left monitor 15 cm from the wall');
      expect(kept?.after.id).toBe('after-1');
    });
  });

  describe('earlier attempts', () => {
    it('finds attempts at the same issue, including after it moved or was renamed', () => {
      const tried = recommend({ issue: issue('sbir_candidate', 125) });
      recordOutcome(tried.id, outcome('unchanged'));

      // Same null, now called SBIR, a few Hz away
      expect(earlierAttempts('default', undefined, issue('sbir', 140)).map(e => e.id)).toEqual([tried.id]);
    });

    it('does not offer attempts without a result, at another issue, or of the other kind', () => {
      recommend();
      const tried = recommend({ measurement: { id: 'before-2' }, issue: issue('null', 250) });
      recordOutcome(tried.id, outcome('success'));

      // 125 Hz has only an open recommendation; 250 Hz is over a third of an octave from 180 Hz
      expect(earlierAttempts('default', undefined, issue('null', 125))).toEqual([]);
      expect(earlierAttempts('default', undefined, issue('null', 180))).toEqual([]);
      expect(earlierAttempts('default', undefined, issue('peak', 250))).toEqual([]);
    });

    it('keeps setups and channels apart', () => {
      const tried = recommend({ setup: 'desk on north wall', channel: 'left' });
      recordOutcome(tried.id, outcome('worsened'));

      expect(earlierAttempts('desk on north wall', 'left', issue('null', 125))).toHaveLength(1);
      expect(earlierAttempts('desk on south wall', 'left', issue('null', 125))).toEqual([]);
      expect(earlierAttempts('desk on north wall', 'right', issue('null', 125))).toEqual([]);
    });

    it('matches issues without a frequency by category', () => {
      const tried = recommend({ issue: issue('lr_symmetry', 0) });
      recordOutcome(tried.id, outcome('not_validated'));

      expect(earlierAttempts('default', undefined, issue('lr_symmetry', 0))).toHaveLength(1);
      expect(earlierAttempts('default', undefined, issue('sub_integration', 0))).toEqual([]);
    });
  });

  describe('persistence', () => {
    it('lives in memory only without REW_MCP_DATA_DIR', () => {
      recommend();

      expect(journalStatus()).toEqual({ persisted: false });
      reloadJournal();
      expect(listEntries('default')).toEqual([]);
    });

    it('survives a restart when REW_MCP_DATA_DIR is set', () => {
      process.env.REW_MCP_DATA_DIR = join(dir, 'data');
      const entry = recommend();
      recordOutcome(entry.id, outcome('partial'));

      expect(journalStatus()).toEqual({ persisted: true, path: join(dir, 'data', 'journal.json') });

      // A new process: nothing in memory
      reloadJournal();

      const restored = getEntry(entry.id);
      expect(restored?.outcome?.change_made).toBe('moved the left monitor 15 cm from the wall');
      expect(restored?.outcome?.after).toEqual({ id: 'after-1', rew_uuid: 'after-1' });
      expect(earlierAttempts('default', undefined, issue('null', 125))).toHaveLength(1);
    });

    it('writes one readable JSON file', () => {
      process.env.REW_MCP_DATA_DIR = dir;
      recommend();

      const file = JSON.parse(readFileSync(join(dir, 'journal.json'), 'utf8'));
      expect(file.version).toBe(1);
      expect(file.entries).toHaveLength(1);
      expect(existsSync(join(dir, 'journal.json.tmp'))).toBe(false);
    });

    it('shows nothing it could not write', () => {
      // The data directory is a file, so nothing can be written under it
      const blocked = join(dir, 'not-a-directory');
      writeFileSync(blocked, 'x');
      process.env.REW_MCP_DATA_DIR = blocked;

      expect(() => recommend()).toThrow();
      expect(listEntries('default')).toEqual([]);

      // Writable again: the failed attempts have left nothing behind
      process.env.REW_MCP_DATA_DIR = dir;
      reloadJournal();
      const entry = recommend();
      process.env.REW_MCP_DATA_DIR = blocked;
      expect(() => recordOutcome(entry.id, outcome('partial'))).toThrow();
      expect(getEntry(entry.id)?.outcome).toBeUndefined();
    });

    it('refuses to start over on top of a file it cannot read', () => {
      process.env.REW_MCP_DATA_DIR = dir;
      writeFileSync(join(dir, 'journal.json'), '{ not json');

      expect(() => recommend()).toThrow(/could not be read/);
      expect(readFileSync(join(dir, 'journal.json'), 'utf8')).toBe('{ not json');
    });
  });
});
