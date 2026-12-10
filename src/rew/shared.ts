/**
 * Shared REW fetch recipes and settings merge helpers.
 */

import { z } from "zod";
import type { RewClient } from "./client.js";
import { decodeFloats } from "./codec.js";
import {
  impulseResponseOrMessageSchema,
  measurementListSchema,
  spectrumSchema,
  toIndexedList,
  unknownSchema,
  type IndexedMeasurement,
  type Spectrum,
} from "./types.js";

export interface DecodedImpulseResponse {
  samples: number[];
  sampleRateHz: number;
  peakIndex: number;
  startTimeS: number;
  durationS: number;
  timingReference?: string;
}

export async function writeMergedSettings(
  client: RewClient,
  endpoint: string,
  settings: Record<string, unknown> | undefined,
  verb: "post" | "put" = "post",
): Promise<void> {
  if (settings !== undefined && Object.keys(settings).length > 0) {
    const current = await client.get(endpoint, z.looseObject({}));
    await client[verb](endpoint, { ...current, ...settings });
  }
}

export async function readMergeWriteSettings(
  client: RewClient,
  endpoint: string,
  settings: Record<string, unknown> | undefined,
  verb: "post" | "put" = "post",
): Promise<unknown> {
  await writeMergedSettings(client, endpoint, settings, verb);
  return client.get(endpoint, unknownSchema);
}

export interface SpectrumQuery {
  smoothing?: string;
  ppo?: number;
  unit?: string;
}

export async function fetchSpectrum(
  client: RewClient,
  measurement: string,
  query: SpectrumQuery = {},
): Promise<Spectrum> {
  return client.get(
    `/measurements/${encodeURIComponent(measurement)}/frequency-response`,
    spectrumSchema,
    { smoothing: query.smoothing, ppo: query.ppo, unit: query.unit },
  );
}

export async function fetchImpulseResponse(
  client: RewClient,
  measurement: string,
  opts: { windowed?: boolean; normalised?: boolean } = {},
): Promise<DecodedImpulseResponse> {
  const ir = await client.get(
    `/measurements/${encodeURIComponent(measurement)}/impulse-response`,
    impulseResponseOrMessageSchema,
    {
      windowed: opts.windowed ?? false,
      normalised: opts.normalised ?? true,
    },
  );
  if (typeof ir.data !== "string") {
    throw new Error(
      `Measurement has no impulse response (REW: "${String(ir.message)}") — ` +
        `only measurements with an IR (swept, or imported IR) support decay/impulse analysis`,
    );
  }
  const decoded = decodeFloats(ir.data);
  const samples = Array.from(decoded);
  const wireSampleRate = typeof ir.sampleRate === "number" ? ir.sampleRate : undefined;
  const wireInterval = typeof ir.sampleInterval === "number" ? ir.sampleInterval : undefined;
  const wireStartTime = typeof ir.startTime === "number" ? ir.startTime : 0;
  const wireTimingRef = typeof ir.timingReference === "string" ? ir.timingReference : undefined;
  const sampleRateHz =
    wireSampleRate ??
    (wireInterval !== undefined && wireInterval > 0 ? Math.round(1 / wireInterval) : 48000);
  let peakIndex = 0;
  let maxAbs = -1;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > maxAbs) {
      maxAbs = a;
      peakIndex = i;
    }
  }
  return {
    samples,
    sampleRateHz,
    peakIndex,
    startTimeS: wireStartTime,
    durationS: samples.length / sampleRateHz,
    timingReference: wireTimingRef,
  };
}

export async function listMeasurements(client: RewClient): Promise<IndexedMeasurement[]> {
  const raw = await client.get("/measurements", measurementListSchema);
  return toIndexedList(raw);
}

export async function resolveIndex(client: RewClient, measurement: string): Promise<number> {
  if (/^\d+$/.test(measurement)) return Number(measurement);
  const found = (await listMeasurements(client)).find((m) => m.uuid === measurement);
  if (found === undefined) {
    throw new Error(`No measurement with UUID ${measurement} — see list_measurements`);
  }
  return found.index;
}

export async function resolveUuid(client: RewClient, measurement: string): Promise<string> {
  if (!/^\d+$/.test(measurement)) return measurement;
  const index = Number(measurement);
  const found = (await listMeasurements(client)).find((m) => m.index === index);
  if (found === undefined) {
    throw new Error(`No measurement at index ${measurement} — see list_measurements`);
  }
  return found.uuid;
}

async function measurementsAppearedSince(
  client: RewClient,
): Promise<() => Promise<IndexedMeasurement[]>> {
  const before = new Set((await listMeasurements(client)).map((m) => m.uuid));
  return async () => (await listMeasurements(client)).filter((m) => !before.has(m.uuid));
}

export async function measurementsCreatedBy<T>(
  client: RewClient,
  action: () => Promise<T>,
): Promise<{ result: T; created: IndexedMeasurement[] }> {
  const appeared = await measurementsAppearedSince(client);
  const result = await action();
  return { result, created: await appeared() };
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function awaitMeasurementsCreatedBy<T>(
  client: RewClient,
  action: () => Promise<T>,
  failureHint: string,
): Promise<{ result: T; created: [IndexedMeasurement, ...IndexedMeasurement[]] }> {
  const appeared = await measurementsAppearedSince(client);
  const deadline = Date.now() + client.commandTimeoutMs;
  const result = await action();
  for (;;) {
    const [first, ...rest] = await appeared();
    if (first !== undefined) return { result, created: [first, ...rest] };
    if (Date.now() >= deadline) {
      throw new Error(
        `No new measurement appeared within ${Math.round(client.commandTimeoutMs / 1000)}s — ${failureHint}`,
      );
    }
    await delay(client.measurementPollIntervalMs);
  }
}

export async function newestMeasurement(
  client: RewClient,
): Promise<IndexedMeasurement | null> {
  const all = await listMeasurements(client);
  return all.length > 0 ? all[all.length - 1] : null;
}

export function summarize(m: IndexedMeasurement): Record<string, unknown> {
  return {
    uuid: m.uuid,
    index: m.index,
    title: m.title,
    notes: m.notes || undefined,
    date: m.date,
    rangeHz:
      m.startFreq !== undefined && m.endFreq !== undefined
        ? [m.startFreq, m.endFreq]
        : undefined,
    group: m.groupName,
  };
}
