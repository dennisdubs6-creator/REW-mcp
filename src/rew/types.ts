/**
 * Zod boundary schemas for REW 5.40+ HTTP API payloads.
 * Raw JSON is parsed once here and leaves stamped as typed data.
 */

import { z } from "zod";
import { decodeFloats } from "./codec.js";

export const SMOOTHING_VALUES = [
  "1/1",
  "1/2",
  "1/3",
  "1/6",
  "1/12",
  "1/24",
  "1/48",
  "Var",
  "Psy",
  "ERB",
  "None",
] as const;

export type SmoothingValue = (typeof SMOOTHING_VALUES)[number];

export const measurementSummarySchema = z.looseObject({
  uuid: z.string(),
  title: z.string().optional(),
  notes: z.string().optional(),
  date: z.string().optional(),
  startFreq: z.number().optional(),
  endFreq: z.number().optional(),
  sampleRate: z.number().optional(),
  timingReference: z.string().optional(),
  delay: z.number().optional(),
  signalToNoisedB: z.number().optional(),
  groupName: z.string().optional(),
  groupUuid: z.string().optional(),
});
export type MeasurementSummary = z.output<typeof measurementSummarySchema>;

/** GET /measurements returns an object keyed by 1-based index string. */
export const measurementListSchema = z.record(z.string(), measurementSummarySchema);

export interface IndexedMeasurement extends MeasurementSummary {
  index: number;
}

export function toIndexedList(
  list: z.output<typeof measurementListSchema>,
): IndexedMeasurement[] {
  return Object.entries(list)
    .map(([index, summary]) => ({ ...summary, index: Number(index) }))
    .sort((a, b) => a.index - b.index);
}

const frequencyResponseWireSchema = z.looseObject({
  unit: z.string().optional(),
  smoothing: z.string().optional(),
  startFreq: z.number(),
  ppo: z.number().optional(),
  freqStep: z.number().optional(),
  magnitude: z.string(),
  phase: z.string().optional(),
});

export interface Spectrum {
  freqsHz: Float64Array;
  magDb: Float64Array;
  phaseDeg: Float64Array | undefined;
  unit: string | undefined;
  smoothing: string | undefined;
  ppo: number | undefined;
}

export const spectrumSchema = frequencyResponseWireSchema.transform(
  (wire, ctx): Spectrum => {
    const magDb = decodeFloats(wire.magnitude);
    const freqsHz = new Float64Array(magDb.length);
    if (wire.ppo !== undefined && wire.ppo > 0) {
      const ratio = Math.LN2 / wire.ppo;
      for (let i = 0; i < freqsHz.length; i++) {
        freqsHz[i] = wire.startFreq * Math.exp(i * ratio);
      }
    } else if (wire.freqStep !== undefined && wire.freqStep > 0) {
      for (let i = 0; i < freqsHz.length; i++) {
        freqsHz[i] = wire.startFreq + i * wire.freqStep;
      }
    } else {
      ctx.addIssue({
        code: "custom",
        message: "frequency response has neither ppo nor freqStep",
      });
      return z.NEVER;
    }
    return {
      freqsHz,
      magDb,
      phaseDeg: wire.phase !== undefined ? decodeFloats(wire.phase) : undefined,
      unit: wire.unit,
      smoothing: wire.smoothing,
      ppo: wire.ppo,
    };
  },
);

export const impulseResponseSchema = z.looseObject({
  startTime: z.number().optional(),
  sampleInterval: z.number().optional(),
  sampleRate: z.number().optional(),
  timingReference: z.string().optional(),
  data: z.string(),
});

export const noDataMessageSchema = z.looseObject({ message: z.string() });

export const impulseResponseOrMessageSchema = z.union([
  impulseResponseSchema,
  noDataMessageSchema,
]);

const levelDb = z.number().nullable().optional();

export const splValuesSchema = z.looseObject({
  meterNumber: z.number().optional(),
  splWeighting: z.string().optional(),
  leqWeighting: z.string().optional(),
  selWeighting: z.string().optional(),
  filter: z.string().optional(),
  spl: levelDb,
  leq: levelDb,
  sel: levelDb,
  leq1m: levelDb,
  leq10m: levelDb,
  lcPeak: levelDb,
  lzPeak: levelDb,
  isRollingLeq: z.boolean().optional(),
  rollingLeqMinutes: z.number().optional(),
  elapsedTime: z.number().optional(),
});
export type SplValues = z.output<typeof splValuesSchema>;

export const filterSettingSchema = z.looseObject({
  index: z.number().optional(),
  type: z.string().optional(),
  enabled: z.boolean().optional(),
  frequency: z.number().optional(),
  gaindB: z.number().optional(),
  q: z.number().optional(),
});
export type FilterSetting = z.output<typeof filterSettingSchema>;

export const filterListSchema = z.array(filterSettingSchema);

export const rt60Schema = z.record(z.string(), z.record(z.string(), z.unknown()));

export const distortionSchema = z.looseObject({
  type: z.string().optional(),
  columnHeaders: z.array(z.string()).optional(),
  data: z.array(z.array(z.number().nullable())).optional(),
});

export const groupInfoSchema = z.looseObject({
  uuid: z.string(),
  name: z.string().optional(),
  notes: z.string().optional(),
});
export type GroupInfo = z.output<typeof groupInfoSchema>;

const arrayOrIndexed = <S extends z.ZodType>(item: S) =>
  z
    .union([z.array(item), z.record(z.string(), item)])
    .transform((wire): Array<z.output<S>> =>
      Array.isArray(wire) ? wire : Object.values(wire),
    );

export const groupListSchema = arrayOrIndexed(groupInfoSchema);
export const groupMeasurementsSchema = arrayOrIndexed(measurementSummarySchema);
export const unknownSchema = z.unknown();

/**
 * Scalar numeric endpoints may return a bare number or numeric string, or `null`
 * (normalised from REW's bare NaN). Rejects null/non-finite loudly rather than
 * coercing null -> 0.
 */
export const wireNumberSchema = z
  .union([z.number(), z.string()])
  .transform(Number)
  .refine(Number.isFinite, { message: "REW answered a value it could not compute" });
