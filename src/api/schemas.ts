/**
 * Zod schemas for REW API response validation
 *
 * These schemas provide runtime validation and type inference
 * for data received from the REW API.
 */

import { z } from 'zod';

// Input calibration schema (used in api-audio.ts)
export const InputCalibrationSchema = z.object({
  enabled: z.boolean().optional(),
  gain_db: z.number().optional(),
  offset_db: z.number().optional(),
  calibration_file: z.string().optional(),
  sensitivity_db: z.number().optional(),
  calDataAllInputs: z.object({
    calFilePath: z.string().optional(),
    dBFSAt94dBSPL: z.number().optional()
  }).optional()
}).passthrough();  // Allow additional fields from API

export type InputCalibration = z.infer<typeof InputCalibrationSchema>;

// Ids that go into a REW URL path (ticket cf-02).
//
// REW issues canonical 8-4-4-4-12 hex UUIDs. A measurement is also
// addressable by its index, which starts from 1. Groups are addressed by
// UUID only (REW's doc.json: "the group with UUID id"). SPL meters are
// numbered from 1. Nothing else may reach a path: no dots, slashes,
// percent signs, query or fragment characters.
const UUID_SOURCE = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const INDEX_SOURCE = '[1-9][0-9]{0,8}';

/** A REW UUID, e.g. `3ab0a79b-bfbb-490f-be4c-068f6403d26b`. */
export const REW_UUID_PATTERN = new RegExp(`^${UUID_SOURCE}$`);
/** A positive integer index without sign or leading zeros, at most 9 digits. */
export const REW_INDEX_PATTERN = new RegExp(`^${INDEX_SOURCE}$`);
/** A measurement id: a REW UUID or a positive integer index. */
export const REW_MEASUREMENT_ID_PATTERN = new RegExp(`^(?:${UUID_SOURCE}|${INDEX_SOURCE})$`);

export const MEASUREMENT_ID_MESSAGE = 'must be a REW measurement UUID (8-4-4-4-12 hex) or a positive integer index';
export const GROUP_ID_MESSAGE = 'must be a REW group UUID (8-4-4-4-12 hex)';

/** Tool input for an id that names a REW measurement. */
export const MeasurementIdSchema = z.string().regex(REW_MEASUREMENT_ID_PATTERN, `Measurement id ${MEASUREMENT_ID_MESSAGE}`);
/** Tool input for an id that names a REW group. */
export const GroupIdSchema = z.string().regex(REW_UUID_PATTERN, `Group id ${GROUP_ID_MESSAGE}`);

// Generic API response wrapper
export const REWApiResponseSchema = z.object({
  status: z.number(),
  data: z.unknown().optional(),
  error: z.string().optional()
});

export type REWApiResponse = z.infer<typeof REWApiResponseSchema>;

// Measurement info from list endpoint
export const MeasurementInfoSchema = z.object({
  uuid: z.string(),
  name: z.string(),
  index: z.number().optional(),
  type: z.string().optional(),
  has_ir: z.boolean().optional(),
  has_fr: z.boolean().optional(),
  title: z.string().optional(),
  id: z.string().optional(),
  hasImpulse: z.boolean().optional(),
  hasFrequencyResponse: z.boolean().optional()
}).passthrough();

export type MeasurementInfo = z.infer<typeof MeasurementInfoSchema>;

/**
 * One entry of `GET /measurements` as REW sends it. REW 0.9.9 sends a
 * `MeasurementSummary` (`title`, `uuid`, `date`, `notes`, …) keyed by index;
 * older versions sent an array with `name`. Every field is optional here and
 * the client maps the entry to {@link MeasurementInfo}.
 */
export const MeasurementSummarySchema = z.object({
  uuid: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  title: z.string().optional(),
  index: z.number().optional(),
  type: z.string().optional(),
  has_ir: z.boolean().optional(),
  has_fr: z.boolean().optional(),
  hasImpulse: z.boolean().optional(),
  hasFrequencyResponse: z.boolean().optional(),
  /** REW's own broadband signal-to-noise, dB, when it sends one (semantics not documented); anything but a number reads as absent. */
  signalToNoisedB: z.number().optional().catch(undefined)
}).passthrough();

export type MeasurementSummary = z.infer<typeof MeasurementSummarySchema>;

// Array of measurements
export const MeasurementArraySchema = z.array(MeasurementInfoSchema);

// Sweep configuration: REW API 0.9.9's `MeasSweepConfiguration`
// (used in api-measure.ts and api-measure-workflow.ts). `length` is one of
// REW's length strings, e.g. "256k" (GET /measure/sweep/configuration/sweep-lengths).
export const SweepConfigSchema = z.object({
  startFrequency: z.number().optional(),
  endFrequency: z.number().optional(),
  length: z.string().optional(),
  fillSilenceWithDither: z.boolean().optional()
}).passthrough();

export type SweepConfig = z.infer<typeof SweepConfigSchema>;

// Measure level schema
export const MeasureLevelSchema = z.object({
  level: z.number().optional(),
  value: z.number().optional(),
  unit: z.string().optional()
}).passthrough();

export type MeasureLevel = z.infer<typeof MeasureLevelSchema>;

// Input levels response from /input-levels/last-levels
export const InputLevelsSchema = z.object({
  unit: z.string(),
  rms: z.array(z.number()),       // RMS level per channel
  peak: z.array(z.number()),      // Peak level per channel
  timeSpanSeconds: z.number()     // Averaging window
}).passthrough();

export type InputLevelsResponse = z.infer<typeof InputLevelsSchema>;

// Normalized interface for internal use
export interface InputLevels {
  unit: string;
  rms_levels: number[];
  peak_levels: number[];
  time_span_seconds: number;
}

// REW client type (for workflow functions that accept client parameter)
// This is a structural type, not validation - client is internal
export interface REWClientLike {
  getAudioStatus(): Promise<unknown>;
  getSampleRate(): Promise<number>;
  getJavaInputDevice(): Promise<string | null>;
  getJavaOutputDevice(): Promise<string | null>;
  getJavaInputDevices(): Promise<string[]>;
  getJavaOutputDevices(): Promise<string[]>;
  getAvailableSampleRates(): Promise<number[]>;
  setJavaInputDevice(device: string): Promise<boolean>;
  setJavaOutputDevice(device: string): Promise<boolean>;
  setSampleRate(rate: number): Promise<boolean>;
  getInputCalibration(): Promise<unknown>;
  getBlockingMode(): Promise<boolean>;
  setBlockingMode(enabled: boolean): Promise<boolean>;
  getMeasurementCount?(): Promise<number>;
  listMeasurements(): Promise<unknown[]>;
  getMeasureLevel(): Promise<unknown>;
  setMeasureLevel(level: number, unit?: string): Promise<boolean>;
  getSweepConfig(): Promise<unknown>;
  setSweepConfig(config: unknown): Promise<boolean>;
  setMeasureNotes(notes: string): Promise<boolean>;
  getMeasureCommands(): Promise<string[]>;
  executeMeasureCommand(command: string, parameters?: string[]): Promise<{
    success: boolean;
    status: number;
    message?: string;
    pro_license_required?: boolean;
    data?: unknown;
  }>;
  setGeneratorSignal(signal: string): Promise<boolean>;
  setGeneratorLevel(level: number, unit?: string): Promise<boolean>;
  getGeneratorLevel(): Promise<unknown>;
  getAudioDriver?(): Promise<string>;
  getJavaOutputChannel?(): Promise<string>;
  executeGeneratorCommand(command: string): Promise<boolean>;
  getSPLMeterLevels(meterId: number): Promise<unknown>;
  getInputLevelCommands(): Promise<string[]>;
  startInputLevelMonitoring(): Promise<boolean>;
  stopInputLevelMonitoring(): Promise<boolean>;
  getInputLevelUnits(): Promise<string[]>;
  getInputLevels(unit?: string): Promise<InputLevels | null>;
  // P1 additions
  getMeasurementCommands?(uuid: string): Promise<string[]>;
  executeMeasurementCommand?(uuid: string, command: string, parameters?: Record<string, unknown>): Promise<unknown>;
  getGroupDelay?(uuid: string, options?: unknown): Promise<unknown>;
  getDistortion?(uuid: string): Promise<unknown>;
  getSelectedMeasurement?(): Promise<string | null>;
  setSelectedMeasurement?(uuid: string): Promise<boolean>;
  getOutputCalibration?(): Promise<unknown>;
  getMeasurementFilters?(uuid: string): Promise<unknown[]>;
  setMeasurementFilters?(uuid: string, filters: unknown[]): Promise<boolean>;
  matchTarget?(uuid: string): Promise<{ success: boolean; message?: string }>;
  // P2 additions
  listGroups?(): Promise<unknown[]>;
  createGroup?(name: string): Promise<{ id: string }>;
  getRTACommands?(): Promise<string[]>;
  executeRTACommand?(command: string): Promise<{ success: boolean; status: number }>;
  importFrequencyResponseFile?(filePath: string): Promise<{ success: boolean; uuid?: string }>;
  importImpulseResponseFile?(filePath: string): Promise<{ success: boolean; uuid?: string }>;
}

// Group delay data schema
export const GroupDelaySchema = z.object({
  frequencies_hz: z.array(z.number()),
  group_delay_ms: z.array(z.number()),
}).passthrough();

export type GroupDelayData = z.infer<typeof GroupDelaySchema>;

// Distortion data schema
export const DistortionSchema = z.object({
  frequencies_hz: z.array(z.number()),
  thd_percent: z.array(z.number()),
  harmonics: z.record(z.array(z.number())).optional(),
}).passthrough();

export type DistortionData = z.infer<typeof DistortionSchema>;

// Impulse response data schema
export const ImpulseResponseSchema = z.object({
  samples: z.array(z.number()),
  sample_rate_hz: z.number(),
  peak_index: z.number().optional(),
  start_time_s: z.number().optional(),
  duration_s: z.number().optional()
}).passthrough();

export type ImpulseResponseData = z.infer<typeof ImpulseResponseSchema>;

// RT60 data schema
export const RT60Schema = z.object({
  frequencies_hz: z.array(z.number()),
  t20_seconds: z.array(z.number()),
  t30_seconds: z.array(z.number()),
  edt_seconds: z.array(z.number())
}).passthrough();

export type RT60Data = z.infer<typeof RT60Schema>;

// Frequency response data schema
export const FrequencyResponseSchema = z.object({
  frequencies_hz: z.array(z.number()),
  spl_db: z.array(z.number()),
  phase_degrees: z.array(z.number()).optional()
}).passthrough();

export type FrequencyResponseData = z.infer<typeof FrequencyResponseSchema>;

// Validation helper with error transformation
export function validateApiResponse<T>(
  schema: z.ZodType<T>,
  data: unknown,
  context: string
): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join(', ');
    throw new Error(`API validation failed (${context}): ${issues}`);
  }
  return result.data;
}

/**
 * The `/measure/command` that runs a sweep measurement. REW 0.9.9's
 * `GET /measure/commands` lists SPL, Filtered SPL, the impedance commands,
 * Check levels and Cancel; it has no command named "Measure".
 */
export const SWEEP_MEASURE_COMMAND = 'SPL';
