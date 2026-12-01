/**
 * Recommendations Resource Handler
 *
 * The optimisation journal for one setup: what was recommended, what was then
 * changed, and how the re-measurement came out. It needs no live session, so
 * it is readable after a restart (when REW_MCP_DATA_DIR is set).
 *
 * URI scheme: recommendations://{setup_label}
 */

import {
  journalStatus,
  listEntries,
  listSetups,
  type JournalEntry
} from '../journal/index.js';

export interface RecommendationsResourceData {
  setup: string;
  /** Whether the journal outlives the server process */
  persisted: boolean;
  path?: string;
  /** Recommendations with no recorded result yet */
  open: JournalEntry[];
  /** Recommendations with what was changed and how it went, oldest first */
  attempts: JournalEntry[];
}

/**
 * Read the journal for a setup. A setup nothing has been recorded for yet is
 * empty, not an error.
 *
 * @param setupLabel - Setup label as it appears in the URI
 */
export function readRecommendationsResource(setupLabel: string): RecommendationsResourceData {
  const setup = decodeURIComponent(setupLabel);
  const entries = listEntries(setup);

  return {
    setup,
    ...journalStatus(),
    open: entries.filter(entry => !entry.outcome),
    attempts: entries.filter(entry => entry.outcome)
  };
}

/**
 * One resource per setup the journal holds
 */
export function listRecommendationResources(): Array<{
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}> {
  return listSetups().map(setup => ({
    uri: `recommendations://${encodeURIComponent(setup)}`,
    name: `Optimisation journal: ${setup}`,
    description: `Recommendations, what was changed and how it went, for the setup "${setup}"`,
    mimeType: 'application/json',
  }));
}
