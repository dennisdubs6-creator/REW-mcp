/**
 * Offline measurement store + unified resolver.
 * Any analysis tool can pass EITHER an offline ingested ID OR a live REW UUID/index;
 * live measurements are read straight from REW without stale store desync.
 */

import type { RewClient } from "../rew/client.js";
import { fetchImpulseResponse, fetchSpectrum } from "../rew/shared.js";
import { measurementSummarySchema } from "../rew/types.js";
import type {
  FrequencyResponseData,
  ImpulseResponseData,
  StoredMeasurement,
} from "../analysis/types.js";
import { loadJsonArray, maxCounter, writeJsonAtomic } from "./json-file.js";

export class MeasurementStore {
  private readonly items = new Map<string, StoredMeasurement>();
  private counter = 0;

  /** With a file path, measurements are loaded from and saved to that JSON file; without one, memory only. */
  constructor(private readonly filePath?: string) {
    if (!filePath) return;
    for (const m of loadJsonArray<StoredMeasurement>(filePath)) this.items.set(m.id, m);
    this.counter = maxCounter(this.items.keys(), "local_");
  }

  private persist(): void {
    if (this.filePath) writeJsonAtomic(this.filePath, this.list());
  }

  /**
   * Stores a measurement. A taken custom ID is rejected unless `replace` is set; auto IDs skip taken ones.
   */
  save(
    measurement: Omit<StoredMeasurement, "id"> & { id?: string },
    opts: { replace?: boolean } = {},
  ): StoredMeasurement {
    if (measurement.id !== undefined && this.items.has(measurement.id) && !opts.replace) {
      throw new Error(
        `Offline measurement ID '${measurement.id}' already exists. Choose another ID, pass replace=true to overwrite it, or omit it to auto-assign one.`,
      );
    }
    let id = measurement.id;
    while (id === undefined || (this.items.has(id) && id !== measurement.id)) id = `local_${++this.counter}`;
    const stored: StoredMeasurement = { ...measurement, id };
    this.items.set(id, stored);
    this.persist();
    return stored;
  }

  get(id: string): StoredMeasurement | undefined {
    return this.items.get(id);
  }

  has(id: string): boolean {
    return this.items.has(id);
  }

  list(): StoredMeasurement[] {
    return [...this.items.values()];
  }

  delete(id: string): boolean {
    const deleted = this.items.delete(id);
    if (deleted) this.persist();
    return deleted;
  }

  clear(): void {
    this.items.clear();
    this.persist();
  }
}

export interface ResolvedFrequencyResponse {
  id: string;
  source: "offline_ingest" | "rew_live";
  title?: string;
  fr: FrequencyResponseData;
  smoothingApplied?: string;
}

export interface ResolvedImpulseResponse {
  id: string;
  source: "offline_ingest" | "rew_live";
  title?: string;
  ir: ImpulseResponseData;
  fr?: FrequencyResponseData;
}

export async function resolveFrequencyResponse(
  client: RewClient,
  store: MeasurementStore,
  measurement: string,
  opts: { smoothing?: string; ppo?: number } = {},
): Promise<ResolvedFrequencyResponse> {
  const local = store.get(measurement);
  if (local) {
    if (!local.frequency_response || local.frequency_response.frequencies_hz.length === 0) {
      throw new Error(
        `Offline measurement '${measurement}' has no frequency response data (it may be an impulse-response-only export).`,
      );
    }
    return {
      id: local.id,
      source: "offline_ingest",
      title: local.title,
      fr: local.frequency_response,
      smoothingApplied: local.frequency_response.smoothing,
    };
  }

  const spectrum = await fetchSpectrum(client, measurement, {
    smoothing: opts.smoothing,
    ppo: opts.ppo ?? 96,
  });

  return {
    id: measurement,
    source: "rew_live",
    fr: {
      frequencies_hz: Array.from(spectrum.freqsHz),
      spl_db: Array.from(spectrum.magDb),
      phase_degrees: spectrum.phaseDeg
        ? Array.from(spectrum.phaseDeg)
        : new Array<number>(spectrum.freqsHz.length).fill(0),
      smoothing: spectrum.smoothing,
      unit: spectrum.unit,
    },
    smoothingApplied: spectrum.smoothing,
  };
}

export async function resolveImpulseResponse(
  client: RewClient,
  store: MeasurementStore,
  measurement: string,
  opts: { includeFr?: boolean; smoothing?: string } = {},
): Promise<ResolvedImpulseResponse> {
  const local = store.get(measurement);
  if (local) {
    if (!local.impulse_response || local.impulse_response.samples.length === 0) {
      throw new Error(
        `Offline measurement '${measurement}' has no impulse response data (it may be a frequency-response-only export).`,
      );
    }
    return {
      id: local.id,
      source: "offline_ingest",
      title: local.title,
      ir: local.impulse_response,
      fr: local.frequency_response,
    };
  }

  const decoded = await fetchImpulseResponse(client, measurement, {
    windowed: false,
    normalised: true,
  });

  let title: string | undefined;
  try {
    const meta = await client.get(
      `/measurements/${encodeURIComponent(measurement)}`,
      measurementSummarySchema,
    );
    title = meta.title;
  } catch {
    // Non-fatal: continue without title metadata
  }

  let fr: FrequencyResponseData | undefined;
  if (opts.includeFr) {
    try {
      const resolvedFr = await resolveFrequencyResponse(client, store, measurement, {
        smoothing: opts.smoothing ?? "1/12",
      });
      fr = resolvedFr.fr;
    } catch {
      // Optional FR context for modal decay correlation
    }
  }

  return {
    id: measurement,
    source: "rew_live",
    title,
    ir: {
      samples: decoded.samples,
      sample_rate_hz: decoded.sampleRateHz,
      peak_index: decoded.peakIndex,
      start_time_s: decoded.startTimeS,
      duration_s: decoded.durationS,
      timing_reference: decoded.timingReference,
    },
    fr,
  };
}
