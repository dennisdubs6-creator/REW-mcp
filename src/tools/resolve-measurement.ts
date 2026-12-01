/**
 * Resolve a measurement ID for the frequency-response tools.
 *
 * Capture and analysis hand each other two kinds of ID:
 * - a store ID, from rew_ingest_measurement, rew_api_get_measurement or
 *   rew_average_measurements
 * - a REW measurement UUID, from rew_api_list_measurements, a measurement
 *   session or rew_api_measure_workflow
 *
 * Both are accepted. A REW UUID that is not stored yet is fetched from REW
 * once, with as little smoothing as REW offers, and kept under that UUID, so
 * asking for it again is a store hit.
 *
 * Only the frequency response is fetched, so this is not for the tools that
 * need an impulse response (rew_analyze_decay, rew_analyze_impulse).
 */

import { measurementStore } from '../store/measurement.js';
import { getActiveApiClient } from './api-connect.js';
import { REWApiError } from '../api/rew-api-error.js';
import { calculateQuickStats } from '../analysis/peaks-nulls.js';
import type { FrequencyResponseData, StoredMeasurement } from '../types/index.js';
import type { REWApiClient } from '../api/rew-client.js';

// REW also answers /measurements/{index}; indices shift when measurements are
// added or removed, so only a UUID is ever looked up in REW.
const REW_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Fetch a frequency response with the least smoothing REW will give.
 *
 * Omitting `smoothing` returns whatever smoothing the measurement currently
 * has in REW, so it is always stated: any further smoothing is the analysis'
 * job. A sweep's native data is linear (65k+ points); REW resamples it to at
 * most 96 points per octave, and log-spaced data carries at least 1/48 octave
 * smoothing ("None is not a valid smoothing for 96 PPO data").
 *
 * REW answers 500 when asked to resample a response that is natively coarser
 * than 96 ppo (an imported 48 ppo response, say). That one is taken at its own
 * spacing, where "None" yields the least smoothing that spacing allows.
 */
async function fetchFrequencyResponse(client: REWApiClient, uuid: string): Promise<FrequencyResponseData> {
  try {
    return await client.getFrequencyResponse(uuid, { smoothing: '1/48', ppo: 96 });
  } catch (error) {
    if (error instanceof REWApiError && error.code === 'INTERNAL_ERROR') {
      return client.getFrequencyResponse(uuid, { smoothing: 'None' });
    }
    throw error;
  }
}

/** What to tell a caller whose measurement ID could not be resolved. */
export const MEASUREMENT_ID_HINT =
  'Pass a store ID (from rew_ingest_measurement or rew_api_get_measurement) or a REW measurement UUID ' +
  '(from rew_api_list_measurements). A REW UUID can only be resolved while connected via rew_api_connect.';

export async function resolveMeasurement(id: string): Promise<StoredMeasurement | undefined> {
  const stored = measurementStore.get(id);
  if (stored) return stored;

  if (!REW_UUID.test(id)) return undefined;

  const client = getActiveApiClient();
  if (!client || !client.isConnected()) return undefined;

  let name: string;
  let frequencyResponse: FrequencyResponseData;
  try {
    name = (await client.getMeasurement(id)).name;
    frequencyResponse = await fetchFrequencyResponse(client, id);
  } catch (error) {
    if (error instanceof REWApiError && error.code === 'NOT_FOUND') return undefined;
    throw error;
  }

  const measurement: StoredMeasurement = {
    id,
    rew_uuid: id,
    metadata: {
      speaker_id: 'Combined',
      condition: 'rew_api',
      notes: `Fetched from REW API: ${name}`
    },
    timestamp: new Date().toISOString(),
    frequency_response: frequencyResponse,
    quick_stats: calculateQuickStats(frequencyResponse),
    data_quality: { confidence: 'high', warnings: [] },
    parsed_file_metadata: {
      source_description: `REW API: ${name}`,
      measurement_name: name
    }
  };

  measurementStore.store(measurement);
  return measurement;
}
