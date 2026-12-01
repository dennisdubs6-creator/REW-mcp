/**
 * Unit tests for the recommendations resource: the optimisation journal of a setup.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { readRecommendationsResource, listRecommendationResources } from './recommendations-resource.js';
import { openRecommendation, recordOutcome, reloadJournal } from '../journal/index.js';

const recommend = (setup: string, frequency_hz: number) => openRecommendation({
  setup,
  measurement: { id: `m-${frequency_hz}` },
  issue: { category: 'peak', frequency_hz, severity: 'moderate', description: `Peak at ${frequency_hz} Hz` },
  recommendation: { element: 'monitors', action: 'Adjust speaker distance', confidence: 'medium' }
});

describe('recommendations-resource', () => {
  beforeEach(() => {
    delete process.env.REW_MCP_DATA_DIR;
    reloadJournal();
  });

  it('is empty, not an error, for a setup nothing was recorded for', () => {
    const result = readRecommendationsResource('default');

    expect(result).toEqual({ setup: 'default', persisted: false, open: [], attempts: [] });
  });

  it('separates open recommendations from attempts with a result', () => {
    const tried = recommend('studio', 62);
    const open = recommend('studio', 125);
    recordOutcome(tried.id, {
      change_made: 'moved the left monitor 15 cm',
      before: { id: 'm-62' },
      after: { id: 'm-62-after' },
      improvement_type: 'partial',
      pre_value_db: 8,
      post_value_db: 5,
      summary: 'Peak at 62 Hz improved from 8.0 dB to 5.0 dB'
    });

    const result = readRecommendationsResource('studio');

    expect(result.open.map(e => e.id)).toEqual([open.id]);
    expect(result.attempts.map(e => e.id)).toEqual([tried.id]);
    expect(result.attempts[0].outcome?.change_made).toBe('moved the left monitor 15 cm');
  });

  it('keeps setups apart, and reads a label with spaces from its URI form', () => {
    recommend('living room', 62);
    recommend('studio', 62);

    expect(readRecommendationsResource('living%20room').open).toHaveLength(1);
    expect(readRecommendationsResource('living%20room').setup).toBe('living room');
  });

  it('lists one resource per setup', () => {
    recommend('living room', 62);
    recommend('studio', 62);
    recommend('studio', 125);

    expect(listRecommendationResources().map(r => r.uri))
      .toEqual(['recommendations://living%20room', 'recommendations://studio']);
  });
});
