/**
 * History Resource Handler
 *
 * Provides read access to measurement history for a session via MCP Resources.
 * URI scheme: history://{session_id}
 */

import { getSession, type SessionChannel, type SessionState } from '../session/index.js';
import { measurementStore } from '../store/measurement.js';

/**
 * Measurement summary in history
 */
export interface MeasurementSummary {
  measurement_id?: string;
  channel: SessionChannel;
  timestamp: number;
  summary: {
    variance_40_200hz?: number;
    peak_spl_db?: number;
    frequency_range?: [number, number];
  };
}

/**
 * History resource data format
 */
export interface HistoryResourceData {
  session_id: string;
  measurements: MeasurementSummary[];
}

/**
 * Read measurement history for a session
 *
 * @param sessionId - Session UUID
 * @returns Measurement history with summaries
 * @throws Error with code -32002 if session not found
 */
export function readHistoryResource(sessionId: string): HistoryResourceData {
  let session: SessionState;
  try {
    session = getSession(sessionId);
  } catch {
    const error = new Error(`Session not found: ${sessionId}`);
    (error as Error & { code: number }).code = -32002;
    throw error;
  }

  const measurements: MeasurementSummary[] = session.measurements.map((m) => {
    const summary: MeasurementSummary = {
      measurement_id: m.uuid,
      channel: m.channel,
      timestamp: m.timestamp,
      summary: {},
    };

    // If we have a UUID, try to get summary from measurement store
    if (m.uuid) {
      // The store resolves a REW UUID once the measurement has been fetched
      // with rew_api_get_measurement; fall back to matching the REW name.
      const matching = measurementStore.get(m.uuid) ?? measurementStore.getAll().find(
        (stored) => stored.parsed_file_metadata.measurement_name === m.name
      );

      if (matching) {
        const freqs = matching.frequency_response.frequencies_hz;
        const spls = matching.frequency_response.spl_db;

        let peakSpl: number | undefined;
        let minBass40_200 = Infinity;
        let maxBass40_200 = -Infinity;
        let bassCount = 0;

        for (let i = 0; i < spls.length; i++) {
          const val = spls[i];
          if (peakSpl === undefined || val > peakSpl) {
            peakSpl = val;
          }
          const freq = freqs[i];
          if (freq !== undefined && freq >= 40 && freq <= 200) {
            if (val < minBass40_200) minBass40_200 = val;
            if (val > maxBass40_200) maxBass40_200 = val;
            bassCount++;
          }
        }

        const variance40_200 = bassCount >= 2
          ? maxBass40_200 - minBass40_200
          : matching.quick_stats.range_20_200hz_db;

        summary.summary = {
          variance_40_200hz: variance40_200,
          peak_spl_db: peakSpl,
          frequency_range:
            freqs.length > 0
              ? [freqs[0], freqs[freqs.length - 1]]
              : undefined,
        };
      }
    }

    return summary;
  });

  return {
    session_id: session.session_id,
    measurements,
  };
}
