/**
 * In-memory Measurement Store
 * 
 * Stores parsed REW measurements for analysis operations.
 */

import type { StoredMeasurement, MeasurementMetadata, ToolResponse } from '../types/index.js';

class MeasurementStore {
  private measurements: Map<string, StoredMeasurement> = new Map();

  /**
   * Generate a unique measurement ID from metadata
   */
  generateId(metadata: MeasurementMetadata): string {
    const base = `${metadata.speaker_id}_${metadata.condition}`;
    const sanitized = base.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();
    
    // If ID exists, append a counter
    let id = sanitized;
    let counter = 1;
    while (this.measurements.has(id)) {
      id = `${sanitized}_${counter}`;
      counter++;
    }
    
    return id;
  }

  /**
   * Store a measurement
   */
  store(measurement: StoredMeasurement): void {
    this.measurements.set(measurement.id, measurement);
  }

  /**
   * Get a measurement by its store ID or, for a measurement fetched through
   * the REW API, by its REW UUID (the identifier the session tools and
   * `rew_api_list_measurements` report). If the same UUID was fetched more
   * than once, the most recent fetch wins.
   */
  get(id: string): StoredMeasurement | undefined {
    const byId = this.measurements.get(id);
    if (byId) return byId;
    let byUuid: StoredMeasurement | undefined;
    for (const m of this.measurements.values()) {
      if (m.rew_uuid === id) byUuid = m;
    }
    return byUuid;
  }

  /**
   * Check if a measurement exists (by store ID or REW UUID)
   */
  has(id: string): boolean {
    return this.get(id) !== undefined;
  }

  /**
   * Every identifier `get` accepts right now: store IDs, then REW UUIDs.
   */
  validIdentifiers(): string[] {
    const all = this.getAll();
    const uuids = all.map(m => m.rew_uuid).filter((u): u is string => !!u);
    return [...all.map(m => m.id), ...Array.from(new Set(uuids))];
  }

  /**
   * Get all measurements
   */
  getAll(): StoredMeasurement[] {
    return Array.from(this.measurements.values());
  }

  /**
   * Get measurements by speaker ID
   */
  getBySpeaker(speakerId: string): StoredMeasurement[] {
    return this.getAll().filter(m => m.metadata.speaker_id === speakerId);
  }

  /**
   * Get measurements by condition
   */
  getByCondition(condition: string): StoredMeasurement[] {
    return this.getAll().filter(m => m.metadata.condition === condition);
  }

  /**
   * List all measurement IDs with basic info
   */
  list(): Array<{
    id: string;
    speaker_id: string;
    condition: string;
    timestamp: string;
    data_type: string;
    frequency_range_hz: [number, number];
  }> {
    return this.getAll().map(m => {
      const hasFR = m.frequency_response.frequencies_hz.length > 0;
      const hasIR = !!m.impulse_response;
      const data_type = hasFR && hasIR
        ? 'combined'
        : hasIR
          ? 'impulse_response'
          : 'frequency_response';

      return {
        id: m.id,
        speaker_id: m.metadata.speaker_id,
        condition: m.metadata.condition,
        timestamp: m.timestamp,
        data_type,
        frequency_range_hz: hasFR
          ? [
              m.frequency_response.frequencies_hz[0],
              m.frequency_response.frequencies_hz[m.frequency_response.frequencies_hz.length - 1]
            ] as [number, number]
          : [0, 0]
      };
    });
  }

  /**
   * Delete a measurement
   */
  delete(id: string): boolean {
    return this.measurements.delete(id);
  }

  /**
   * Clear all measurements
   */
  clear(): void {
    this.measurements.clear();
  }

  /**
   * Get count of stored measurements
   */
  get count(): number {
    return this.measurements.size;
  }
}

// Export singleton instance
export const measurementStore = new MeasurementStore();

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The `measurement_not_found` error every analysis tool returns for an
 * identifier the store does not hold. It lists the identifiers that are valid
 * now and names the tools that list (`rew_api_list_measurements`) and load
 * (`rew_api_get_measurement`, `rew_ingest_measurement`) measurements, so the
 * caller can recover.
 *
 * @param id - The identifier that was not found
 * @param role - What the identifier was for, e.g. "Sub measurement"
 */
export function measurementNotFound(id: string, role = 'Measurement'): ToolResponse<never> {
  const valid = measurementStore.validIdentifiers();
  const loaded = valid.length > 0
    ? `Loaded measurement IDs: ${valid.join(', ')}.`
    : 'No measurements are loaded yet.';
  const suggestion = UUID_PATTERN.test(id)
    ? `This looks like a REW measurement UUID. Fetch it first with rew_api_get_measurement { measurement_uuid: '${id}' }; afterwards the UUID or the returned measurement_id is accepted. rew_api_list_measurements lists the UUIDs in REW.`
    : 'Use a loaded ID, fetch a REW measurement with rew_api_get_measurement (rew_api_list_measurements lists the UUIDs in REW), or load a text export with rew_ingest_measurement.';
  return {
    status: 'error',
    error_type: 'measurement_not_found',
    message: `${role} '${id}' not found: not loaded on this server. ${loaded}`,
    suggestion
  };
}
