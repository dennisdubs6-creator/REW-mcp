/**
 * REW API Client
 *
 * Connects to REW's REST API at localhost:4735
 * Reference: https://www.roomeqwizard.com/help/help_en-GB/html/api.html
 */

import { decodeREWFloatArray } from './base64-decoder.js';
import type { FrequencyResponseData, ImpulseResponseData, GroupDelayData, DistortionData } from '../types/index.js';
import { REWApiError } from './rew-api-error.js';
import { sweepSamples } from '../tools/level-cap.js';
import {
  MeasurementSummarySchema,
  type MeasurementSummary,
  InputCalibrationSchema,
  ImpulseResponseSchema,
  RT60Schema,
  FrequencyResponseSchema,
  GroupDelaySchema,
  DistortionSchema,
  InputLevelsSchema,
  validateApiResponse,
  REW_UUID_PATTERN,
  REW_INDEX_PATTERN,
  REW_MEASUREMENT_ID_PATTERN,
  MEASUREMENT_ID_MESSAGE,
  GROUP_ID_MESSAGE,
  type InputCalibration,
  type InputLevels,
  type SweepConfig
} from './schemas.js';

export interface REWApiConfig {
  host: string;      // Default: '127.0.0.1'
  port: number;      // Default: 4735
  timeout: number;   // Default: 10000ms
}

export interface ConnectionStatus {
  connected: boolean;
  rew_version?: string;
  measurements_available: number;
  api_capabilities: {
    pro_features: boolean;
    blocking_mode: boolean;
  };
  error_message?: string;
}

export interface MeasurementInfo {
  uuid: string;
  name: string;
  index: number;
  type: string;
  has_ir: boolean;
  has_fr: boolean;
}

export interface MeasurementData {
  uuid: string;
  name: string;
  frequency_response?: FrequencyResponseData;
  impulse_response?: ImpulseResponseData;
  metadata: {
    sample_rate_hz?: number;
    start_time?: string;
    notes?: string;
    /** When the measurement was taken, as REW writes it (`date`, local time). */
    measured_at?: string;
    /** Whether REW applied a mic calibration file, from `micCalPath`; `unknown` when REW did not send it. */
    mic_calibration: 'present' | 'none' | 'unknown';
    /** REW's `timingReference`, when it sent one. */
    timing_reference?: string;
  };
  /**
   * REW's `signalToNoisedB` from the measurement summary, when it sends a
   * finite number. REW's own broadband figure; what it measures is not
   * documented, so it is recorded, not graded from.
   */
  signal_to_noise_db?: number;
}

export interface FrequencyResponseOptions {
  smoothing?: string;  // '1/3', '1/6', etc.; 'None' when left out
  ppo?: number;        // Points per octave
  unit?: string;       // 'dBFS', 'dB SPL'
}

export interface ImpulseResponseOptions {
  windowed?: boolean;
}

/** What {@link REWApiClient.executeMeasureCommand} reports. */
export interface MeasureCommandResult {
  success: boolean;
  status: number;
  /** "Measurement started (async)" on 202, otherwise REW's own text when it sent any. */
  message?: string;
  /** REW refused because the command needs a Pro upgrade licence. */
  pro_license_required: boolean;
  data?: unknown;
}

/** REW's `MeasurementNaming`; every field optional for a partial PUT. */
export interface MeasurementNaming {
  title?: string;
  namingOption?: string;
  nextNumber?: number;
  numberIncrement?: number;
  dateTimeFormat?: string;
  prefixMeasNameWithOutput?: boolean;
  appendLevelToMeasName?: boolean;
}

/** `GET /generator/status`, renamed for callers. */
export interface GeneratorStatus {
  enabled: boolean;
  playing: boolean;
  signal: string;
  level?: number;
  level_unit?: string;
}

/** `GET /spl-meter/{id}/levels`, renamed for callers. A missing reading is NaN. */
export interface SPLMeterLevels {
  spl: number;
  leq: number;
  sel: number;
  /** REW's `splWeighting` */
  weighting: string;
  filter: string;
  elapsed_time_s?: number;
}

/** SPL meter settings a caller may change; see {@link REWApiClient.setSPLMeterConfig}. */
export interface SPLMeterConfigInput {
  mode?: 'SPL' | 'Leq' | 'SEL';
  weighting?: string;
  filter?: string;
}

/** REW's EQ defaults, each read from or written to its own endpoint. */
export interface EQDefaults {
  /** `/eq/default-equaliser`: `{ manufacturer, model }` */
  equaliser?: unknown;
  /** `/eq/default-target-settings`: `TargetSettings` */
  target_settings?: unknown;
  /** `/eq/default-target-level`: a number in dB */
  target_level?: number;
  /** `/eq/default-room-curve-settings`: `RoomCurveSettings` */
  room_curve_settings?: unknown;
}

/** `value` of a REW `Value` (`{ value, unit }`), or undefined. */
function valueOf(data: unknown): number | undefined {
  const value = (data as { value?: unknown } | null | undefined)?.value;
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export interface RT60Data {
  frequencies_hz: number[];
  t20_seconds: number[];
  t30_seconds: number[];
  edt_seconds: number[];
}

/**
 * REW API HTTP Response
 */
interface REWApiResponse {
  status: number;
  data?: unknown;
  error?: string;
}

/** Words REW uses when an action needs its Pro upgrade licence. */
const PRO_LICENCE_TEXT = /pro upgrade licen[cs]e|requires? (?:a )?pro\b/i;

/**
 * REW's own text from an answer body, for error messages.
 *
 * REW answers with an `APIResponse` (`{"message": …, "validValues": [...]}`)
 * or, for some refusals, plain text. Returns undefined when there is none.
 */
export function rewErrorText(data: unknown): string | undefined {
  let text: string | undefined;
  if (typeof data === 'string') {
    text = data.trim();
  } else if (typeof data === 'object' && data !== null) {
    const { message, validValues } = data as { message?: unknown; validValues?: unknown };
    const parts: string[] = [];
    if (typeof message === 'string' && message.trim() !== '') parts.push(message.trim());
    if (Array.isArray(validValues) && validValues.length > 0) {
      parts.push(`Valid values: ${validValues.map(String).join(', ')}`);
    }
    text = parts.join('. ');
  }
  if (!text) return undefined;
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

/** Whether an answer is REW refusing an action for want of a Pro licence. */
export function isProLicenceRefusal(status: number, data: unknown): boolean {
  if (status === 401 || status === 403) return true;
  const text = rewErrorText(data);
  return status >= 400 && text !== undefined && PRO_LICENCE_TEXT.test(text);
}

/** Short description of an unrecognised response body, for error messages. */
function describeReceived(data: unknown): string {
  if (data === null) return 'null';
  if (typeof data === 'string') {
    return `the text ${JSON.stringify(data.length > 120 ? `${data.slice(0, 120)}…` : data)}`;
  }
  if (typeof data !== 'object') return `${typeof data} ${JSON.stringify(data)}`;
  const keys = Object.keys(data);
  const shown = keys.slice(0, 5).map(k => JSON.stringify(k)).join(', ');
  return `an object with keys ${shown}${keys.length > 5 ? `, … (${keys.length} keys)` : ''}`;
}

/** The kinds of id REW takes as a path parameter. */
export type RewPathIdKind = 'measurement' | 'group' | 'spl-meter';

declare const rewPathSegmentBrand: unique symbol;
/** A validated, encoded id, made only by {@link rewPathId}. */
export type RewPathSegment = string & { readonly [rewPathSegmentBrand]: true };

/**
 * Validate an id for a REW URL path and return it encoded.
 *
 * - `measurement`: a REW UUID or a positive integer index (REW counts from 1);
 * - `group`: a REW UUID;
 * - `spl-meter`: a positive integer.
 *
 * Throws `REWApiError` with code `INVALID_ID` for anything else, so no
 * request is sent. The accepted id is still passed through `encodeURIComponent`.
 */
export function rewPathId(kind: RewPathIdKind, id: string | number): RewPathSegment {
  const text = typeof id === 'number' ? String(id) : id;
  const valid = typeof text === 'string' && (
    kind === 'measurement' ? REW_MEASUREMENT_ID_PATTERN.test(text)
      : kind === 'group' ? REW_UUID_PATTERN.test(text)
        : REW_INDEX_PATTERN.test(text)
  );
  if (!valid) {
    const rule = kind === 'measurement' ? MEASUREMENT_ID_MESSAGE
      : kind === 'group' ? GROUP_ID_MESSAGE
        : 'must be a positive integer';
    throw new REWApiError(
      `Invalid ${kind} id ${JSON.stringify(id)}: ${rule}. No request was sent.`,
      'INVALID_ID',
      0
    );
  }
  return encodeURIComponent(text) as RewPathSegment;
}

/**
 * Build a REW path whose every interpolation is an id from {@link rewPathId}:
 *
 *     rewPath`/measurements/${rewPathId('measurement', id)}/frequency-response`
 *
 * The type system refuses a raw string in the template.
 */
export function rewPath(strings: TemplateStringsArray, ...segments: RewPathSegment[]): string {
  return strings.reduce((path, literal, i) => path + literal + (i < segments.length ? segments[i] : ''), '');
}

/** Hosts the client talks to without an override. */
export const LOOPBACK_HOSTS: readonly string[] = ['127.0.0.1', 'localhost', '::1'];

const HOSTNAME = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const IPV6 = /^[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*$/;

/**
 * Why `host` may not be used, or undefined when it may.
 *
 * `127.0.0.1`, `localhost` and `::1` (also as `[::1]`) are always allowed.
 * Any other host needs `REW_ALLOW_REMOTE_HOST=1` in the server's environment,
 * read on every call, and must still be a plain hostname or IP address.
 */
export function rewHostProblem(host: string): string | undefined {
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (LOOPBACK_HOSTS.includes(bare.toLowerCase())) return undefined;
  if (process.env.REW_ALLOW_REMOTE_HOST !== '1') {
    return `host ${JSON.stringify(host)} is not this machine. Only 127.0.0.1, localhost and ::1 are allowed unless the server runs with REW_ALLOW_REMOTE_HOST=1`;
  }
  if (!HOSTNAME.test(bare) && !IPV6.test(bare)) {
    return `host ${JSON.stringify(host)} is not a hostname or IP address`;
  }
  return undefined;
}

/** `host` as it goes into a URL: an IPv6 literal is bracketed. */
export function urlHost(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

/** Segments the REW API uses: letters, digits, `-`, `_` and `.`, never a dot segment. */
const SAFE_PATH_SEGMENT = /^(?!\.+$)[A-Za-z0-9_.-]+$/;

/**
 * Last check before a request goes out: the path (before any query) is
 * absolute and made only of plain segments, so no dot segment, encoded
 * character, empty segment or host can redirect it.
 */
function assertSafePath(path: string): void {
  const queryAt = path.search(/[?#]/);
  const pathname = queryAt === -1 ? path : path.slice(0, queryAt);
  const fragment = path.includes('#');
  const segments = pathname.split('/').slice(1);
  if (!pathname.startsWith('/') || fragment || segments.length === 0 || !segments.every(s => SAFE_PATH_SEGMENT.test(s))) {
    throw new REWApiError(
      `Refusing to send a request to ${JSON.stringify(path)}: the path may only contain plain segments. No request was sent.`,
      'INVALID_ID',
      0
    );
  }
}

function toMeasurementInfo(entry: MeasurementSummary, fallbackIndex: number, fallbackUuid: string): MeasurementInfo {
  return {
    uuid: entry.uuid || entry.id || fallbackUuid,
    name: entry.name || entry.title || `Measurement ${fallbackIndex}`,
    index: entry.index ?? fallbackIndex,
    type: entry.type || 'unknown',
    has_ir: entry.has_ir ?? (entry.hasImpulse !== false),
    has_fr: entry.has_fr ?? (entry.hasFrequencyResponse !== false)
  };
}

/**
 * Parse the body of `GET /measurements`.
 *
 * REW 0.9.9 returns an object keyed by measurement index
 * (`{"1": {"title": …, "uuid": …}}`); older versions return an array. The
 * keyed form is returned in index order. Any other body throws
 * `INVALID_RESPONSE` naming what was received; it is never read as an empty list.
 */
export function parseMeasurementList(data: unknown): MeasurementInfo[] {
  const invalid = (): never => {
    throw new REWApiError(
      `Unrecognised response from GET /measurements: expected an array or an object keyed by measurement index, received ${describeReceived(data)}`,
      'INVALID_RESPONSE',
      200
    );
  };

  if (Array.isArray(data)) {
    return data.map((m: unknown, index: number) => {
      const parsed = MeasurementSummarySchema.safeParse(m);
      if (!parsed.success) {
        // Malformed entry: keep what can be read, claim no data
        const raw = (typeof m === 'object' && m !== null ? m : {}) as Record<string, unknown>;
        return {
          uuid: String(raw.uuid ?? raw.id ?? `measurement-${index}`),
          name: String(raw.name ?? raw.title ?? `Measurement ${index + 1}`),
          index,
          type: 'unknown',
          has_ir: false,
          has_fr: false
        };
      }
      return toMeasurementInfo({ ...parsed.data, index: parsed.data.index ?? index }, index + 1, `measurement_${index}`);
    });
  }

  if (typeof data !== 'object' || data === null) {
    return invalid();
  }

  const entries = Object.entries(data as Record<string, unknown>);
  const measurements = entries.map(([key, value]) => {
    const parsed = MeasurementSummarySchema.safeParse(value);
    if (!/^[1-9]\d*$/.test(key) || !parsed.success) {
      return invalid();
    }
    const index = Number(key);
    return toMeasurementInfo({ ...parsed.data, index }, index, key);
  });
  return measurements.sort((a, b) => a.index - b.index);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** REW sends "No cal file" in `micCalPath` when no calibration file was applied. */
function micCalibration(micCalPath: unknown): 'present' | 'none' | 'unknown' {
  const path = nonEmptyString(micCalPath);
  if (path === undefined) return 'unknown';
  return /^no cal file$/i.test(path.trim()) ? 'none' : 'present';
}

/** REW version from `GET /version` (`{"message": "5.40 Beta 153 API 0.9.9"}`), without the API part. */
function parseRewVersion(data: unknown): string | undefined {
  const message = (data as Record<string, unknown> | undefined)?.message;
  if (typeof message !== 'string' || message.trim() === '') return undefined;
  return message.replace(/\s+API\s+\S+\s*$/, '').trim();
}

/** Measure commands that play no sweep, so the request timeout is enough for them. */
const NO_SWEEP_COMMANDS: readonly string[] = ['Cancel', 'Check levels'];

/** What {@link sweepDeadlineMs} goes by, as REW reports it; a missing or unusable value is allowed. */
export interface SweepTiming {
  /** REW's sweep length string, e.g. "512k" */
  length?: unknown;
  sampleRateHz?: unknown;
  /** How often the sweep is repeated within one measurement */
  repetitions?: unknown;
  startDelayS?: unknown;
}

/** The longest sweep REW 0.9.9 offers, at the lowest rate it is usually run at: taken when REW does not say. */
const LONGEST_SWEEP_SAMPLES = 4 * 1024 * 1024;
const LOWEST_USUAL_RATE_HZ = 44100;

/** Room for what surrounds a sweep: noise floor capture, dither, timing reference, processing. */
const SWEEP_MARGIN_MS = 30_000;

/**
 * How long to wait for REW to answer a sweep command in blocking mode, where
 * the answer comes when the sweep has ended. Never less than the request
 * timeout. A setting REW did not give is taken at its longest, so a sweep that
 * is still playing is not reported as failed.
 */
export function sweepDeadlineMs(timing: SweepTiming, requestTimeoutMs: number): number {
  const positive = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
  const samples = sweepSamples(timing.length) ?? LONGEST_SWEEP_SAMPLES;
  const rate = positive(timing.sampleRateHz) ?? LOWEST_USUAL_RATE_HZ;
  const sweeps = positive(timing.repetitions) ?? 1;
  const playsMs = (sweeps * samples / rate + (positive(timing.startDelayS) ?? 0)) * 1000;
  return Math.max(requestTimeoutMs, Math.ceil(playsMs + SWEEP_MARGIN_MS));
}

/**
 * The REWs whose generator this process told to play and has not told to
 * stop, by address, with the client that did: a later client for the same
 * address may be the one that stops it.
 */
const playingGenerators = new Map<string, REWApiClient>();

/** Stop every generator this process left playing. Never rejects. */
export async function stopPlayingGenerators(): Promise<void> {
  await Promise.allSettled([...playingGenerators.values()].map(client => client.executeGeneratorCommand('Stop')));
}

/**
 * REW API Client Class
 */
export class REWApiClient {
  private config: REWApiConfig;
  private connected: boolean = false;
  private baseUrl: string;

  constructor(config?: Partial<REWApiConfig>) {
    this.config = {
      host: config?.host || '127.0.0.1',
      port: config?.port || 4735,
      timeout: config?.timeout || 10000
    };
    const hostProblem = rewHostProblem(this.config.host);
    if (hostProblem) {
      throw new REWApiError(`Refusing to connect: ${hostProblem}.`, 'INVALID_ID', 0);
    }
    this.baseUrl = `http://${urlHost(this.config.host)}:${this.config.port}`;
  }

  /**
   * Make an HTTP request to the REW API
   *
   * Every call passes `path` as a string literal or a {@link rewPath} template
   * and any query separately, so src/behaviour-tests/rew-connection/client-matches-rew-api.test.ts
   * can check each method and path against REW's API description.
   *
   * `timeoutMs` covers the whole exchange, body included. A redirect is not
   * followed: the host was checked for this URL only.
   */
  private async request(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    query?: URLSearchParams,
    timeoutMs: number = this.config.timeout
  ): Promise<REWApiResponse> {
    assertSafePath(path);
    const search = query?.toString();
    const url = `${this.baseUrl}${path}${search ? `?${search}` : ''}`;
    
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const options: RequestInit = {
        method,
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        signal: controller.signal,
        redirect: 'manual'
      };

      if (body !== undefined) {
        options.body = JSON.stringify(body);
      }

      const response = await fetch(url, options);

      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        return {
          status: response.status,
          error: `The server at ${this.baseUrl} answered with a redirect (HTTP ${response.status}), which is not followed.`
        };
      }

      let data;
      const contentType = response.headers.get('content-type');
      if (contentType?.includes('application/json')) {
        data = await response.json();
      } else {
        data = await response.text();
      }

      return {
        status: response.status,
        data
      };
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return {
          status: 408,
          error: 'Request timeout'
        };
      }
      
      return {
        status: 0,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Handle API response errors with typed exceptions
   * @param response - REW API response
   * @param context - Context for error message (e.g., "Measurement abc123")
   * @throws REWApiError with appropriate error code
   */
  private handleResponseError(response: REWApiResponse, context: string): never {
    const { status } = response;
    if (status === 0) {
      throw new REWApiError(
        `Connection to REW failed: ${response.error || 'Connection refused'}`,
        'CONNECTION_REFUSED',
        0
      );
    }
    if (status === 408 && response.error) {
      throw new REWApiError(
        `Request timeout: ${context}`,
        'TIMEOUT',
        408
      );
    }
    const rewText = rewErrorText(response.data);
    const said = rewText ? ` REW said: "${rewText}"` : '';
    if (isProLicenceRefusal(status, response.data)) {
      throw new REWApiError(
        `${context}: REW refused this because it needs a REW Pro upgrade licence (HTTP ${status}).${said}`,
        'PRO_LICENSE_REQUIRED',
        status
      );
    }
    if (status === 404) {
      throw new REWApiError(`${context} not found (HTTP 404).${said}`, 'NOT_FOUND', 404);
    }
    if (status >= 400 && status < 500) {
      throw new REWApiError(`${context}: REW rejected the request (HTTP ${status}).${said}`, 'BAD_REQUEST', status);
    }
    throw new REWApiError(
      `${context}: unexpected answer from REW (HTTP ${status}).${said || (response.error ? ` ${response.error}` : '')}`,
      'INTERNAL_ERROR',
      status
    );
  }

  /** Throw {@link handleResponseError} unless REW answered 2xx. */
  private ensureOk(response: REWApiResponse, context: string): void {
    if (response.status < 200 || response.status >= 300) {
      this.handleResponseError(response, context);
    }
  }

  /**
   * Decode a field that may be either a Base64-encoded big-endian float array or a numeric array.
   */
  private decodeFloatField(value: unknown): number[] {
    if (typeof value === 'string') {
      return decodeREWFloatArray(value);
    }
    if (Array.isArray(value)) {
      return value.filter((v): v is number => typeof v === 'number' && isFinite(v));
    }
    return [];
  }

  /**
   * Compute frequency axis from REW API startFrequency + pointsPerOctave/freqStep,
   * or fall back to an explicit frequencies / frequencies_hz field.
   */
  private decodeFrequencyAxis(data: Record<string, unknown>, pointCount: number): number[] {
    const startFreq = (data.startFrequency ?? data.startFreq) as number | undefined;
    const ppo = (data.pointsPerOctave ?? data.ppo) as number | undefined;
    const freqStep = data.freqStep as number | undefined;

    if (startFreq !== undefined && pointCount > 0) {
      if (ppo !== undefined && ppo > 0) {
        const logRatio = Math.log(2) / ppo;
        return Array.from({ length: pointCount }, (_, i) => startFreq * Math.exp(i * logRatio));
      }
      if (freqStep !== undefined && freqStep > 0) {
        return Array.from({ length: pointCount }, (_, i) => startFreq + i * freqStep);
      }
    }

    if (data.frequencies !== undefined) {
      return this.decodeFloatField(data.frequencies);
    }
    if (data.frequencies_hz !== undefined) {
      return this.decodeFloatField(data.frequencies_hz);
    }
    return [];
  }

  /**
   * Connect to REW API and verify connection
   *
   * Per REW docs, the API is accessible at localhost:4735 by default.
   * The OpenAPI spec is at /doc.json or /doc.yaml.
   * Swagger UI is served at the root URL.
   *
   * NOTE: The /application endpoint may not exist in all REW versions,
   * so we use /doc.json and /measurements as the primary health checks.
   */
  async connect(): Promise<ConnectionStatus> {
    // Reset connected state so failed reconnection never leaves stale connected=true
    this.connected = false;
    try {
      // First, verify the API server is actually running by checking the OpenAPI spec
      // This is the most reliable endpoint since swagger-ui serves it
      const healthCheck = await this.request('GET', '/doc.json');
      
      if (healthCheck.status === 0) {
        // Connection refused - REW not running or API not enabled
        return {
          connected: false,
          measurements_available: 0,
          api_capabilities: { pro_features: false, blocking_mode: false },
          error_message: `Cannot connect to REW at ${this.baseUrl}. Ensure REW is running and the API is enabled in Preferences → API (click "Start" button).`
        };
      }
      
      if (healthCheck.status === 404) {
        // Server responding but endpoint not found - likely wrong port or old REW version
        return {
          connected: false,
          measurements_available: 0,
          api_capabilities: { pro_features: false, blocking_mode: false },
          error_message: `REW API endpoint not found (HTTP 404). This usually means: (1) REW version is too old (API requires v5.30+), or (2) The API server isn't started. Check Preferences → API and click "Start". Also verify the port number matches.`
        };
      }
      
      if (healthCheck.status !== 200) {
        return {
          connected: false,
          measurements_available: 0,
          api_capabilities: { pro_features: false, blocking_mode: false },
          error_message: healthCheck.error || `Unexpected HTTP ${healthCheck.status} from /doc.json endpoint`
        };
      }

      // Verify we can access measurements endpoint
      const measurementsResponse = await this.request('GET', '/measurements');
      
      if (measurementsResponse.status === 404) {
        return {
          connected: false,
          measurements_available: 0,
          api_capabilities: { pro_features: false, blocking_mode: false },
          error_message: `REW /measurements endpoint not found. The API may be partially available. Check REW version.`
        };
      }
      
      if (measurementsResponse.status !== 200) {
        return {
          connected: false,
          measurements_available: 0,
          api_capabilities: { pro_features: false, blocking_mode: false },
          error_message: measurementsResponse.error || `Unexpected HTTP ${measurementsResponse.status} from /measurements endpoint`
        };
      }

      let measurementCount: number;
      try {
        measurementCount = parseMeasurementList(measurementsResponse.data).length;
      } catch (error) {
        return {
          connected: false,
          measurements_available: 0,
          api_capabilities: { pro_features: false, blocking_mode: false },
          error_message: error instanceof Error ? error.message : 'Unrecognised response from GET /measurements'
        };
      }

      // REW reports its version as {"message": "5.40 Beta 153 API 0.9.9"}.
      // Nothing in REW 0.9.9's API reports whether a Pro licence is present.
      const versionResponse = await this.request('GET', '/version');
      const rewVersion = versionResponse.status === 200 ? parseRewVersion(versionResponse.data) : undefined;
      const hasProFeatures = false;

      // Check for blocking mode capability (optional)
      const blockingResponse = await this.request('GET', '/application/blocking');
      const hasBlocking = blockingResponse.status === 200;

      this.connected = true;

      return {
        connected: true,
        rew_version: rewVersion,
        measurements_available: measurementCount,
        api_capabilities: {
          pro_features: hasProFeatures,
          blocking_mode: hasBlocking
        }
      };
    } catch (error) {
      return {
        connected: false,
        measurements_available: 0,
        api_capabilities: { pro_features: false, blocking_mode: false },
        error_message: error instanceof Error ? error.message : 'Connection failed'
      };
    }
  }

  /**
   * Check API health without full connection
   * Returns diagnostic info about the API server state
   */
  async healthCheck(): Promise<{
    server_responding: boolean;
    openapi_available: boolean;
    api_version?: string;
    error?: string;
    suggestion?: string;
  }> {
    // Try the OpenAPI spec first
    const docResponse = await this.request('GET', '/doc.json');
    
    if (docResponse.status === 0) {
      return {
        server_responding: false,
        openapi_available: false,
        error: docResponse.error || 'Connection refused',
        suggestion: 'REW is not responding. Ensure REW is running and go to Preferences → API → click "Start".'
      };
    }

    if (docResponse.status === 404) {
      // Something is responding but it's not the REW API
      return {
        server_responding: true,
        openapi_available: false,
        error: 'HTTP 404 - API spec not found',
        suggestion: 'A server is responding but the REW API is not available. Check: (1) REW version is 5.30+, (2) API is enabled and started in Preferences → API, (3) Port number is correct.'
      };
    }

    if (docResponse.status === 200) {
      // Extract version from OpenAPI spec if available
      const docData = docResponse.data as Record<string, unknown> | undefined;
      const version = docData?.info ? ((docData.info as Record<string, unknown>).version as string) : undefined;
      return {
        server_responding: true,
        openapi_available: true,
        api_version: version
      };
    }

    return {
      server_responding: true,
      openapi_available: false,
      error: `Unexpected status: ${docResponse.status}`,
      suggestion: 'Check REW API settings and try restarting the API server.'
    };
  }

  /**
   * Disconnect from API (cleanup)
   */
  disconnect(): void {
    this.connected = false;
  }

  /**
   * Check if connected
   */
  isConnected(): boolean {
    return this.connected;
  }

  /**
   * List all measurements in REW
   * Per REW docs: "use UUIDs as indices shift when measurements are added/removed"
   */
  async listMeasurements(): Promise<MeasurementInfo[]> {
    const response = await this.request('GET', '/measurements');

    if (response.status !== 200) {
      this.handleResponseError(response, 'Measurement list');
    }

    return parseMeasurementList(response.data);
  }

  /**
   * Get a specific measurement by UUID
   */
  async getMeasurement(uuid: string): Promise<MeasurementData> {
    const response = await this.request('GET', rewPath`/measurements/${rewPathId('measurement', uuid)}`);

    if (response.status !== 200) {
      this.handleResponseError(response, `Measurement ${uuid}`);
    }

    const data = response.data as Record<string, unknown>;
    // REW 0.9.9's MeasurementSummary; a missing or non-numeric figure is left out, never 0
    const summary = MeasurementSummarySchema.safeParse(data);
    const snr = summary.success ? summary.data.signalToNoisedB : undefined;

    return {
      uuid: (data.uuid as string) || uuid,
      name: (data.name as string) || (data.title as string) || 'Unknown',
      metadata: {
        sample_rate_hz: data.sampleRate as number | undefined,
        start_time: data.startTime as string | undefined,
        notes: nonEmptyString(data.notes),
        measured_at: nonEmptyString(data.date),
        mic_calibration: micCalibration(data.micCalPath),
        timing_reference: nonEmptyString(data.timingReference)
      },
      ...(snr !== undefined && Number.isFinite(snr) && { signal_to_noise_db: snr })
    };
  }

  /**
   * Get frequency response data from a measurement
   *
   * Per REW API docs, FrequencyResponse returns:
   * - startFrequency: starting frequency in Hz
   * - pointsPerOctave (ppo): for log-spaced data
   * - freqStep: for linear-spaced data
   * - magnitude: Base64-encoded magnitudes
   * - phase: Base64-encoded phases (optional)
   *
   * - smoothing: the smoothing REW applied
   *
   * Frequencies must be computed from startFrequency + ppo/freqStep.
   *
   * REW takes a left-out `smoothing` as the measurement's current smoothing, so
   * the parameter is always sent: "None" unless the caller names another.
   */
  async getFrequencyResponse(
    uuid: string,
    options?: FrequencyResponseOptions
  ): Promise<FrequencyResponseData> {
    const params = new URLSearchParams();

    params.set('smoothing', options?.smoothing ?? 'None');
    if (options?.ppo) {
      params.set('ppo', options.ppo.toString());
    }
    if (options?.unit) {
      params.set('unit', options.unit);
    }

    const response = await this.request(
      'GET', rewPath`/measurements/${rewPathId('measurement', uuid)}/frequency-response`, undefined, params
    );

    if (response.status !== 200 || !response.data) {
      this.handleResponseError(response, `Frequency response for ${uuid}`);
    }

    const data = response.data as Record<string, unknown>;

    // Decode Base64 magnitude array
    const spl = this.decodeFloatField(data.magnitude ?? data.magnitudes);

    // Decode Base64 phase array (optional)
    const phase = data.phase !== undefined
      ? this.decodeFloatField(data.phase)
      : spl.map(() => 0);

    // Compute frequencies from startFrequency + ppo/freqStep per REW API spec
    const frequencies = this.decodeFrequencyAxis(data, spl.length);

    const smoothing = nonEmptyString(data.smoothing);
    const result: FrequencyResponseData = {
      frequencies_hz: frequencies,
      spl_db: spl,
      phase_degrees: phase,
      ...(smoothing !== undefined && { smoothing })
    };

    // Validate structure matches schema
    validateApiResponse(FrequencyResponseSchema, result, 'getFrequencyResponse');
    return result;
  }

  /**
   * Get impulse response data from a measurement
   *
   * Per REW API docs, ImpulseResponse returns:
   * - startTime: start time
   * - sampleInterval: sample interval in seconds
   * - sampleRate: sample rate in Hz
   * - data: Base64-encoded response data (NOT 'samples')
   */
  async getImpulseResponse(
    uuid: string,
    options?: ImpulseResponseOptions
  ): Promise<ImpulseResponseData> {
    const params = new URLSearchParams();

    if (options?.windowed !== undefined) {
      params.set('windowed', options.windowed.toString());
    }

    const response = await this.request(
      'GET', rewPath`/measurements/${rewPathId('measurement', uuid)}/impulse-response`, undefined, params
    );

    if (response.status === 204 || (response.status === 200 && !response.data)) {
      throw new REWApiError(`REW sent no impulse response for ${uuid}`, 'NOT_FOUND', response.status);
    }
    if (response.status !== 200) {
      this.handleResponseError(response, `Impulse response for ${uuid}`);
    }

    const rawData = response.data;

    // Validate structure before processing
    if (typeof rawData !== 'object' || rawData === null) {
      throw new REWApiError('Invalid impulse response data structure', 'INVALID_RESPONSE', 200);
    }

    const apiData = rawData as Record<string, unknown>;

    // Decode Base64 array - per REW API spec, the field is 'data' not 'samples'
    // Also check 'samples' for backward compatibility with any existing mocks/tests
    const samples = (apiData.data || apiData.samples)
      ? decodeREWFloatArray((apiData.data || apiData.samples) as string)
      : [];

    // Find peak
    let peakIndex = 0;
    let maxAbs = 0;
    for (let i = 0; i < samples.length; i++) {
      const abs = Math.abs(samples[i]);
      if (abs > maxAbs) {
        maxAbs = abs;
        peakIndex = i;
      }
    }

    const sampleRate = (apiData.sampleRate as number) || 48000;

    const result: ImpulseResponseData = {
      samples,
      sample_rate_hz: sampleRate,
      peak_index: peakIndex,
      start_time_s: (apiData.startTime as number) || 0,
      duration_s: samples.length / sampleRate
    };

    // Validate final structure
    validateApiResponse(ImpulseResponseSchema, result, 'getImpulseResponse');
    return result;
  }

  /**
   * Get RT60 data
   *
   * Per REW API docs: "RT60 results can be read from /measurements/:id/rt60,
   * specifying the octave fraction as a query parameter, e.g. ?octaveFrac=1"
   *
   * @param uuid - Measurement UUID
   * @param options - Options including octaveFrac (1 for full octave, 3 or '1/3' for third octave)
   */
  async getRT60(uuid: string, options?: { octaveFrac?: number | string }): Promise<RT60Data> {
    const params = new URLSearchParams();

    if (options?.octaveFrac !== undefined) {
      // Handle both numeric (1, 3) and string ('1/3') formats
      const octaveFrac = String(options.octaveFrac);
      params.set('octaveFrac', octaveFrac);
    }

    const response = await this.request(
      'GET', rewPath`/measurements/${rewPathId('measurement', uuid)}/rt60`, undefined, params
    );

    if (response.status !== 200 || !response.data) {
      this.handleResponseError(response, `RT60 data for ${uuid}`);
    }

    const data = response.data as Record<string, unknown>;

    const result = {
      frequencies_hz: data.frequencies ? decodeREWFloatArray(data.frequencies as string) : [],
      t20_seconds: data.t20 ? decodeREWFloatArray(data.t20 as string) : [],
      t30_seconds: data.t30 ? decodeREWFloatArray(data.t30 as string) : [],
      edt_seconds: data.edt ? decodeREWFloatArray(data.edt as string) : []
    };

    return validateApiResponse(RT60Schema, result, 'getRT60');
  }

  /**
   * Enable/disable blocking mode
   * Per REW docs: "the API will not respond until the requested action is completed"
   */
  async setBlockingMode(enabled: boolean): Promise<boolean> {
    const response = await this.request('POST', '/application/blocking', enabled);
    this.ensureOk(response, `${enabled ? 'Enabling' : 'Disabling'} blocking mode`);
    return true;
  }

  /**
   * Get current blocking mode status
   */
  async getBlockingMode(): Promise<boolean> {
    const response = await this.request('GET', '/application/blocking');
    return response.status === 200 && response.data === true;
  }

  // ============================================================
  // MEASUREMENT CONTROL METHODS
  // Note: Automated sweep measurements require REW Pro license
  //
  // Bodies and answers follow REW API 0.9.9's /doc.json. Setters throw a
  // REWApiError carrying REW's own text when REW does not answer 2xx.
  // ============================================================

  /**
   * Get list of available measurement commands
   */
  async getMeasureCommands(): Promise<string[]> {
    const response = await this.request('GET', '/measure/commands');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Execute a measurement command (`Command`: `{ command, parameters: [] }`).
   *
   * REW answers 202 while a measurement runs, or 200 in blocking mode. Does not
   * throw on a refusal: `message` carries REW's text and `pro_license_required`
   * is true when REW refused for want of a Pro licence (HTTP 401 or 403, or a
   * body that says so).
   *
   * In blocking mode REW answers a sweep only when it has ended, so a sweep
   * command is given {@link sweepDeadlineMs} instead of the request timeout.
   */
  async executeMeasureCommand(command: string, parameters?: string[]): Promise<MeasureCommandResult> {
    const body = {
      command,
      parameters: parameters || []
    };

    const timeoutMs = NO_SWEEP_COMMANDS.includes(command) ? this.config.timeout : await this.sweepTimeout();
    const response = await this.request('POST', '/measure/command', body, undefined, timeoutMs);
    const success = response.status === 200 || response.status === 202;
    const proLicenseRequired = !success && isProLicenceRefusal(response.status, response.data);

    return {
      success,
      status: response.status,
      message: response.status === 202
        ? 'Measurement started (async)'
        : (rewErrorText(response.data) ?? response.error),
      pro_license_required: proLicenseRequired,
      data: response.data
    };
  }

  /** {@link sweepDeadlineMs} for the sweep REW is set to play. Reads only; a setting it cannot read is left out. */
  private async sweepTimeout(): Promise<number> {
    const [config, sampleRateHz, repetitions, startDelayS] = await Promise.all([
      this.getSweepConfig().catch(() => undefined),
      this.getSampleRate().catch(() => undefined),
      this.getSweepRepetitions().catch(() => undefined),
      this.getMeasureStartDelay().catch(() => undefined)
    ]);
    return sweepDeadlineMs({ length: config?.length, sampleRateHz, repetitions, startDelayS }, this.config.timeout);
  }

  /**
   * Get current measurement level. REW sends a `Value` (`{ value, unit }`);
   * `level` repeats `value` for callers. A missing value is NaN and a missing
   * unit is "", never a default.
   */
  async getMeasureLevel(): Promise<{ level: number; unit: string; value?: number }> {
    const response = await this.request('GET', '/measure/level');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Measurement level');
    }
    const raw = (response.data ?? {}) as { value?: unknown; unit?: unknown };
    // Nothing is invented: the level cap (src/tools/level-cap.ts) refuses to
    // play when the value is not a number or the unit is not dBFS.
    return {
      level: typeof raw.value === 'number' ? raw.value : Number.NaN,
      unit: typeof raw.unit === 'string' ? raw.unit : '',
      value: typeof raw.value === 'number' ? raw.value : undefined
    };
  }

  /**
   * Set measurement level
   * API expects a `Value`: { value: -12, unit: "dBFS" }
   * @param level - Level value
   * @param unit - Unit (dBFS, dBV, dBu, V) - defaults to dBFS
   */
  async setMeasureLevel(level: number, unit?: string): Promise<boolean> {
    const response = await this.request('POST', '/measure/level', { value: level, unit: unit ?? 'dBFS' });
    this.ensureOk(response, 'Setting the measurement level');
    return true;
  }

  /**
   * Get available level units
   */
  async getMeasureLevelUnits(): Promise<string[]> {
    const response = await this.request('GET', '/measure/level/units');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Get sweep configuration (`MeasSweepConfiguration`: `startFrequency`,
   * `endFrequency`, `length` as a string such as "256k", `fillSilenceWithDither`).
   */
  async getSweepConfig(): Promise<SweepConfig> {
    const response = await this.request('GET', '/measure/sweep/configuration');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Sweep configuration');
    }
    return response.data as SweepConfig;
  }

  /**
   * Get how often the sweep is repeated within one measurement
   */
  async getSweepRepetitions(): Promise<unknown> {
    const response = await this.request('GET', '/measure/sweep/repetitions');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Sweep repetitions');
    }
    return response.data;
  }

  /**
   * Change some sweep settings. Uses PUT, which REW describes as "configure
   * some settings", so fields left out keep their value. `length` must be one
   * of {@link getSweepLengths}.
   */
  async setSweepConfig(config: SweepConfig): Promise<boolean> {
    const response = await this.request('PUT', '/measure/sweep/configuration', config);
    this.ensureOk(response, 'Setting the sweep configuration');
    return true;
  }

  /**
   * Get measurement naming settings (`MeasurementNaming`)
   */
  async getMeasureNaming(): Promise<unknown> {
    const response = await this.request('GET', '/measure/naming');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Measurement naming settings');
    }
    return response.data;
  }

  /**
   * Change some measurement naming settings (`MeasurementNaming`: `title`,
   * `namingOption`, `nextNumber`, `numberIncrement`, `dateTimeFormat`, …).
   * Uses PUT so fields left out keep their value.
   */
  async setMeasureNaming(naming: MeasurementNaming): Promise<boolean> {
    const response = await this.request('PUT', '/measure/naming', naming);
    this.ensureOk(response, 'Setting measurement naming');
    return true;
  }

  /**
   * Get/set notes for next measurement (a JSON string)
   */
  async getMeasureNotes(): Promise<string> {
    const response = await this.request('GET', '/measure/notes');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Measurement notes');
    }
    return response.data as string;
  }

  async setMeasureNotes(notes: string): Promise<boolean> {
    const response = await this.request('POST', '/measure/notes', notes);
    this.ensureOk(response, 'Setting measurement notes');
    return true;
  }

  /**
   * Get the timing reference (a string, e.g. "None")
   */
  async getTimingReference(): Promise<unknown> {
    const response = await this.request('GET', '/measure/timing/reference');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Timing reference settings');
    }
    return response.data;
  }

  // ============================================================
  // AUDIO CONFIGURATION METHODS
  // ============================================================

  /**
   * Get audio status (`AudioStatus`: `{ enabled, ready }`)
   */
  async getAudioStatus(): Promise<{
    enabled: boolean;
    ready: boolean;
  }> {
    const response = await this.request('GET', '/audio/status');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Audio status');
    }
    const data = response.data as { enabled?: boolean; ready?: boolean };
    return { enabled: data?.enabled === true, ready: data?.ready === true };
  }

  /**
   * Get current audio driver (REW sends `Driver`: `{ driver }`)
   */
  async getAudioDriver(): Promise<string> {
    const response = await this.request('GET', '/audio/driver');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Audio driver');
    }
    return (response.data as { driver?: string })?.driver ?? '';
  }

  /**
   * Get available audio driver types
   */
  async getAudioDriverTypes(): Promise<string[]> {
    const response = await this.request('GET', '/audio/driver-types');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Get current sample rate in Hz (REW sends a `Value`: `{ value, unit: "Hz" }`)
   */
  async getSampleRate(): Promise<number> {
    const response = await this.request('GET', '/audio/samplerate');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Sample rate');
    }
    return valueOf(response.data) ?? 0;
  }

  /**
   * Get available sample rates in Hz (REW sends an array of `Value`)
   */
  async getAvailableSampleRates(): Promise<number[]> {
    const response = await this.request('GET', '/audio/samplerates');
    if (response.status !== 200 || !Array.isArray(response.data)) {
      return [];
    }
    return response.data.map(valueOf).filter((v): v is number => v !== undefined);
  }

  /**
   * Set sample rate
   * API expects: { value: 48000, unit: "Hz" }; REW answers 202
   */
  async setSampleRate(rate: number): Promise<boolean> {
    const response = await this.request('POST', '/audio/samplerate', { value: rate, unit: 'Hz' });
    this.ensureOk(response, `Setting the sample rate to ${rate} Hz`);
    return true;
  }

  /**
   * Get Java audio input devices
   */
  async getJavaInputDevices(): Promise<string[]> {
    const response = await this.request('GET', '/audio/java/input-devices');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Get Java audio output devices
   */
  async getJavaOutputDevices(): Promise<string[]> {
    const response = await this.request('GET', '/audio/java/output-devices');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Get current Java input device (REW sends `Device`: `{ device }`)
   */
  async getJavaInputDevice(): Promise<string> {
    const response = await this.request('GET', '/audio/java/input-device');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Java input device');
    }
    return (response.data as { device?: string })?.device ?? '';
  }

  /**
   * Set Java input device
   * API expects: { device: "Device Name" }; REW answers 202
   */
  async setJavaInputDevice(device: string): Promise<boolean> {
    const response = await this.request('POST', '/audio/java/input-device', { device });
    this.ensureOk(response, `Setting the input device to "${device}"`);
    return true;
  }

  /**
   * Get current Java output device (REW sends `Device`: `{ device }`)
   */
  async getJavaOutputDevice(): Promise<string> {
    const response = await this.request('GET', '/audio/java/output-device');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Java output device');
    }
    return (response.data as { device?: string })?.device ?? '';
  }

  /**
   * Get the Java output channel REW plays on (`OutputChannel`: `{ channel }`,
   * e.g. "L", "R").
   */
  async getJavaOutputChannel(): Promise<string> {
    const response = await this.request('GET', '/audio/java/output-channel');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Java output channel');
    }
    return (response.data as { channel?: string })?.channel ?? '';
  }

  /**
   * Set Java output device
   * API expects: { device: "Device Name" }; REW answers 202
   */
  async setJavaOutputDevice(device: string): Promise<boolean> {
    const response = await this.request('POST', '/audio/java/output-device', { device });
    this.ensureOk(response, `Setting the output device to "${device}"`);
    return true;
  }

  /**
   * Get input calibration configuration (`InputCalConfiguration`)
   */
  async getInputCalibration(): Promise<InputCalibration | null> {
    const response = await this.request('GET', '/audio/input-cal');
    if (response.status !== 200) {
      return null;
    }
    if (response.data) {
      const result = InputCalibrationSchema.safeParse(response.data);
      return result.success ? result.data : null;
    }
    return null;
  }

  // ============================================================
  // SIGNAL GENERATOR METHODS
  // ============================================================

  /**
   * Get generator status from `GET /generator/status`
   * (`GeneratorStatus`: `{ enabled, playing, signal, level, levelUnit }`).
   */
  async getGeneratorStatus(): Promise<GeneratorStatus> {
    const response = await this.request('GET', '/generator/status');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Generator status');
    }
    const data = (response.data ?? {}) as Record<string, unknown>;
    return {
      enabled: data.enabled === true,
      playing: data.playing === true,
      signal: typeof data.signal === 'string' ? data.signal : 'unknown',
      level: typeof data.level === 'number' ? data.level : undefined,
      level_unit: typeof data.levelUnit === 'string' ? data.levelUnit : undefined
    };
  }

  /**
   * Get available generator signals: REW's ids, e.g. "pinknoise", "sine", "logsweep"
   */
  async getGeneratorSignals(): Promise<string[]> {
    const response = await this.request('GET', '/generator/signals');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Get current generator signal id (REW sends `Signal`: `{ signal }`)
   */
  async getGeneratorSignal(): Promise<string> {
    const response = await this.request('GET', '/generator/signal');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Generator signal');
    }
    return (response.data as { signal?: string })?.signal ?? '';
  }

  /**
   * Select the generator signal: `POST /generator/signal` with a `Signal`
   * body, `{ signal: "pinknoise" }`. The id is one of {@link getGeneratorSignals}.
   */
  async setGeneratorSignal(signal: string): Promise<boolean> {
    const response = await this.request('POST', '/generator/signal', { signal });
    this.ensureOk(response, `Selecting generator signal "${signal}"`);
    return true;
  }

  /**
   * Get generator level. REW sends a `Value` (`{ value, unit }`); `level`
   * repeats `value` for callers. A missing value is NaN and a missing unit is
   * "", never a default.
   */
  async getGeneratorLevel(): Promise<{ level: number; unit: string; value?: number }> {
    const response = await this.request('GET', '/generator/level');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Generator level');
    }
    const raw = (response.data ?? {}) as { value?: unknown; unit?: unknown };
    // Nothing is invented: the level cap (src/tools/level-cap.ts) refuses to
    // play when the value is not a number or the unit is not dBFS.
    return {
      level: typeof raw.value === 'number' ? raw.value : Number.NaN,
      unit: typeof raw.unit === 'string' ? raw.unit : '',
      value: typeof raw.value === 'number' ? raw.value : undefined
    };
  }

  /**
   * Set generator level
   * API expects a `Value`: { value: -18, unit: "dBFS" }
   */
  async setGeneratorLevel(level: number, unit?: string): Promise<boolean> {
    const response = await this.request('POST', '/generator/level', { value: level, unit: unit ?? 'dBFS' });
    this.ensureOk(response, 'Setting the generator level');
    return true;
  }

  /**
   * Get generator frequency in Hz (REW sends a `Value`). Undefined when the
   * current signal has no frequency.
   */
  async getGeneratorFrequency(): Promise<number | undefined> {
    const response = await this.request('GET', '/generator/frequency');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Generator frequency');
    }
    return valueOf(response.data);
  }

  /**
   * Set generator frequency (for tone signals)
   * API expects: { value: 1000, unit: "Hz" }
   */
  async setGeneratorFrequency(frequency: number): Promise<boolean> {
    const response = await this.request('POST', '/generator/frequency', { value: frequency, unit: 'Hz' });
    this.ensureOk(response, `Setting the generator frequency to ${frequency} Hz`);
    return true;
  }

  /**
   * Get generator commands ("Play", "Stop")
   */
  async getGeneratorCommands(): Promise<string[]> {
    const response = await this.request('GET', '/generator/commands');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Execute generator command (Play, Stop)
   * API expects: { command: "Play", parameters: [] }
   * Returns 202 for async commands
   */
  async executeGeneratorCommand(command: string): Promise<boolean> {
    const wasPlaying = playingGenerators.has(this.baseUrl);
    // Before REW answers: a Play whose answer is lost may well be playing
    if (command === 'Play') playingGenerators.set(this.baseUrl, this);
    const response = await this.request('POST', '/generator/command', { command, parameters: [] });
    const refused = response.status >= 400 && response.status < 500 && response.status !== 408;
    if (command === 'Play' && refused && !wasPlaying) playingGenerators.delete(this.baseUrl);
    this.ensureOk(response, `Generator command "${command}"`);
    if (command === 'Stop') playingGenerators.delete(this.baseUrl);
    return true;
  }

  // ============================================================
  // SPL METER METHODS
  // ============================================================

  /**
   * Get SPL meter commands ("Start", "Stop", "Reset", "Open", "Close", "Calibrate")
   */
  async getSPLMeterCommands(): Promise<string[]> {
    const response = await this.request('GET', '/spl-meter/commands');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Execute SPL meter command (Start, Stop, Reset)
   * API expects: { command: "Start", parameters: [] }
   */
  async executeSPLMeterCommand(meterId: number, command: string): Promise<boolean> {
    const response = await this.request('POST', rewPath`/spl-meter/${rewPathId('spl-meter', meterId)}/command`, { command, parameters: [] });
    this.ensureOk(response, `SPL meter ${meterId} command "${command}"`);
    return true;
  }

  /**
   * Get SPL meter levels. REW sends `SPLValues` (`spl`, `leq`, `sel`,
   * `splWeighting`, `filter`, `elapsedTime`, …); `weighting` is `splWeighting`.
   */
  async getSPLMeterLevels(meterId: number): Promise<SPLMeterLevels> {
    const response = await this.request('GET', rewPath`/spl-meter/${rewPathId('spl-meter', meterId)}/levels`);
    if (response.status !== 200) {
      this.handleResponseError(response, `SPL meter ${meterId} levels`);
    }
    const data = (response.data ?? {}) as Record<string, unknown>;
    const num = (v: unknown): number => (typeof v === 'number' ? v : Number.NaN);
    return {
      spl: num(data.spl),
      leq: num(data.leq),
      sel: num(data.sel),
      weighting: typeof data.splWeighting === 'string' ? data.splWeighting : '',
      filter: typeof data.filter === 'string' ? data.filter : '',
      elapsed_time_s: typeof data.elapsedTime === 'number' ? data.elapsedTime : undefined
    };
  }

  /**
   * Get SPL meter configuration (`SPLMeterConfiguration`)
   */
  async getSPLMeterConfig(meterId: number): Promise<unknown> {
    const response = await this.request('GET', rewPath`/spl-meter/${rewPathId('spl-meter', meterId)}/configuration`);
    if (response.status !== 200) {
      this.handleResponseError(response, `SPL meter ${meterId} configuration`);
    }
    return response.data;
  }

  /**
   * Change some SPL meter settings with PUT, which REW describes as "some
   * configuration settings". `mode` shows only that reading (`showSPL`,
   * `showLeq`, `showSEL`); `weighting` sets `splWeighting`, `leqWeighting` and
   * `selWeighting`; `filter` is "Fast" or "Slow".
   */
  async setSPLMeterConfig(meterId: number, config: SPLMeterConfigInput): Promise<boolean> {
    const segment = rewPathId('spl-meter', meterId);
    const body: Record<string, unknown> = {};
    if (config.mode) {
      body.showSPL = config.mode === 'SPL';
      body.showLeq = config.mode === 'Leq';
      body.showSEL = config.mode === 'SEL';
    }
    if (config.weighting) {
      body.splWeighting = config.weighting;
      body.leqWeighting = config.weighting;
      body.selWeighting = config.weighting;
    }
    if (config.filter) body.filter = config.filter;
    const response = await this.request('PUT', rewPath`/spl-meter/${segment}/configuration`, body);
    this.ensureOk(response, `Configuring SPL meter ${meterId}`);
    return true;
  }

  // ============================================================
  // INPUT LEVEL MONITORING METHODS
  // ============================================================

  /**
   * Get available input level monitoring commands ("Start", "Stop")
   */
  async getInputLevelCommands(): Promise<string[]> {
    const response = await this.request('GET', '/input-levels/commands');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Start input level monitoring
   * API expects a `Command`: { command: "Start", parameters: [] }
   */
  async startInputLevelMonitoring(): Promise<boolean> {
    const response = await this.request('POST', '/input-levels/command', { command: 'Start', parameters: [] });
    this.ensureOk(response, 'Starting input level monitoring');
    return true;
  }

  /**
   * Stop input level monitoring
   * API expects a `Command`: { command: "Stop", parameters: [] }
   */
  async stopInputLevelMonitoring(): Promise<boolean> {
    const response = await this.request('POST', '/input-levels/command', { command: 'Stop', parameters: [] });
    this.ensureOk(response, 'Stopping input level monitoring');
    return true;
  }

  /**
   * Get available input level units
   */
  async getInputLevelUnits(): Promise<string[]> {
    const response = await this.request('GET', '/input-levels/units');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Get latest input levels (RMS and peak per channel)
   * @param unit - Optional unit (e.g., "dBFS")
   * @returns InputLevels object or null if monitoring not active or validation fails
   */
  async getInputLevels(unit?: string): Promise<InputLevels | null> {
    const params = new URLSearchParams(unit ? { unit } : {});
    const response = await this.request('GET', '/input-levels/last-levels', undefined, params);

    if (response.status !== 200 || !response.data) {
      return null;
    }

    // Validate response structure
    const parsed = InputLevelsSchema.safeParse(response.data);
    if (!parsed.success) {
      return null;
    }

    // Transform to normalized interface
    return {
      unit: parsed.data.unit,
      rms_levels: parsed.data.rms,
      peak_levels: parsed.data.peak,
      time_span_seconds: parsed.data.timeSpanSeconds
    };
  }

  // ============================================================
  // MEASUREMENT DATA RETRIEVAL — NEW ENDPOINTS (P1)
  // ============================================================

  /**
   * Get group delay data for a measurement
   */
  async getGroupDelay(uuid: string, options?: { ppo?: number }): Promise<GroupDelayData> {
    const params = new URLSearchParams();
    if (options?.ppo) {
      params.set('ppo', String(options.ppo));
    }
    const response = await this.request(
      'GET', rewPath`/measurements/${rewPathId('measurement', uuid)}/group-delay`, undefined, params
    );
    if (response.status !== 200 || !response.data) {
      this.handleResponseError(response, `Group delay for ${uuid}`);
    }
    const data = response.data as Record<string, unknown>;
    const groupDelay = this.decodeFloatField(data.groupDelay ?? data.group_delay_ms);
    const frequencies = this.decodeFrequencyAxis(data, groupDelay.length);
    const result: GroupDelayData = {
      frequencies_hz: frequencies,
      group_delay_ms: groupDelay,
    };
    return validateApiResponse(GroupDelaySchema, result, 'getGroupDelay');
  }

  /**
   * Get distortion data (THD + harmonics) for a measurement
   */
  async getDistortion(uuid: string): Promise<DistortionData> {
    const response = await this.request('GET', rewPath`/measurements/${rewPathId('measurement', uuid)}/distortion`);
    if (response.status !== 200 || !response.data) {
      this.handleResponseError(response, `Distortion data for ${uuid}`);
    }
    const data = response.data as Record<string, unknown>;
    const thd = this.decodeFloatField(data.thd ?? data.thd_percent);
    const frequencies = this.decodeFrequencyAxis(data, thd.length);
    const result: DistortionData = {
      frequencies_hz: frequencies,
      thd_percent: thd,
      harmonics: data.harmonics as Record<string, number[]> | undefined,
    };
    return validateApiResponse(DistortionSchema, result, 'getDistortion');
  }

  /**
   * Get IR window settings for a measurement
   */
  async getIRWindows(uuid: string): Promise<unknown> {
    const response = await this.request('GET', rewPath`/measurements/${rewPathId('measurement', uuid)}/ir-windows`);
    if (response.status !== 200) {
      this.handleResponseError(response, `IR windows for ${uuid}`);
    }
    return response.data;
  }

  /**
   * Set IR window parameters for a measurement
   */
  async setIRWindows(uuid: string, windows: unknown): Promise<boolean> {
    const response = await this.request('POST', rewPath`/measurements/${rewPathId('measurement', uuid)}/ir-windows`, windows);
    this.ensureOk(response, `Setting IR windows for ${uuid}`);
    return true;
  }

  // ============================================================
  // PER-MEASUREMENT COMMANDS (P1)
  // ============================================================

  /**
   * Get available commands for a specific measurement
   */
  async getMeasurementCommands(uuid: string): Promise<string[]> {
    const response = await this.request('GET', rewPath`/measurements/${rewPathId('measurement', uuid)}/commands`);
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Execute a command on a specific measurement
   * Commands include: "Generate waterfall", "Generate spectrogram", "Generate RT60",
   * "Generate minimum phase", "Smooth", "Normalise", "Invert", "Offset",
   * "Trim IR", "Window", "Time align", "Delete", etc.
   *
   * REW's body is a `ProcessSingleMeasurement`: `{ command, parameters }`
   * where `parameters` is an object, e.g. `{ "ppo": 48 }`.
   */
  async executeMeasurementCommand(uuid: string, command: string, parameters?: Record<string, unknown>): Promise<{
    success: boolean;
    status: number;
    data?: unknown;
  }> {
    const response = await this.request('POST', rewPath`/measurements/${rewPathId('measurement', uuid)}/command`, {
      command,
      parameters: parameters ?? {},
    });
    this.ensureOk(response, `Measurement command "${command}" on ${uuid}`);
    return {
      success: true,
      status: response.status,
      data: response.data,
    };
  }

  // ============================================================
  // BULK MEASUREMENT COMMANDS & ARITHMETIC (P1)
  // ============================================================

  /**
   * Get available bulk measurement commands
   */
  async getMeasurementsCommands(): Promise<string[]> {
    const response = await this.request('GET', '/measurements/commands');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Execute a bulk measurement command (Load, Save all, Dirac pulse, etc.)
   */
  async executeMeasurementsCommand(command: string, parameters?: string[]): Promise<{
    success: boolean;
    status: number;
    data?: unknown;
  }> {
    const response = await this.request('POST', '/measurements/command', {
      command,
      parameters: parameters || [],
    });
    this.ensureOk(response, `Measurements command "${command}"`);
    return {
      success: true,
      status: response.status,
      data: response.data,
    };
  }

  /**
   * Get available arithmetic functions for combining measurements
   */
  async getArithmeticFunctions(): Promise<string[]> {
    const response = await this.request('GET', '/measurements/arithmetic-functions');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Batch-process measurements (`ProcessMeasurements`: `{ processName,
   * measurementUUIDs, parameters }`). Arithmetic is
   * `processName: "Arithmetic"` with `parameters: { function: "A + B" }`;
   * see {@link getArithmeticFunctions}.
   */
  async processMeasurements(uuids: string[], processName: string, parameters?: Record<string, unknown>): Promise<{
    success: boolean;
    status: number;
  }> {
    const response = await this.request('POST', '/measurements/process-measurements', {
      processName,
      measurementUUIDs: uuids,
      parameters: parameters ?? {},
    });
    this.ensureOk(response, `Processing measurements with "${processName}"`);
    return {
      success: true,
      status: response.status,
    };
  }

  // ============================================================
  // SELECTED MEASUREMENT (P1)
  // ============================================================

  /**
   * Get the currently selected measurement UUID
   */
  async getSelectedMeasurement(): Promise<string | null> {
    const response = await this.request('GET', '/measurements/selected-uuid');
    if (response.status !== 200) {
      return null;
    }
    return response.data as string;
  }

  /**
   * Set the currently selected measurement
   */
  async setSelectedMeasurement(uuid: string): Promise<boolean> {
    const response = await this.request('POST', '/measurements/selected-uuid', uuid);
    this.ensureOk(response, `Selecting measurement ${uuid}`);
    return true;
  }

  // ============================================================
  // PER-MEASUREMENT EQ ENDPOINTS (P1)
  // ============================================================

  /**
   * Get the equaliser assigned to a measurement
   */
  async getMeasurementEqualiser(uuid: string): Promise<unknown> {
    const response = await this.request('GET', rewPath`/measurements/${rewPathId('measurement', uuid)}/equaliser`);
    if (response.status !== 200) {
      this.handleResponseError(response, `Equaliser for ${uuid}`);
    }
    return response.data;
  }

  /**
   * Assign an equaliser to a measurement
   */
  async setMeasurementEqualiser(uuid: string, equaliser: unknown): Promise<boolean> {
    const response = await this.request('POST', rewPath`/measurements/${rewPathId('measurement', uuid)}/equaliser`, equaliser);
    this.ensureOk(response, `Setting the equaliser for ${uuid}`);
    return true;
  }

  /**
   * Get EQ filters applied to a measurement
   */
  async getMeasurementFilters(uuid: string): Promise<unknown[]> {
    const response = await this.request('GET', rewPath`/measurements/${rewPathId('measurement', uuid)}/filters`);
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Set EQ filters on a measurement. REW's body is a `FilterList`: `{ filters: [...] }`.
   */
  async setMeasurementFilters(uuid: string, filters: unknown[]): Promise<boolean> {
    const response = await this.request('POST', rewPath`/measurements/${rewPathId('measurement', uuid)}/filters`, { filters });
    this.ensureOk(response, `Setting EQ filters for ${uuid}`);
    return true;
  }

  /**
   * Get target curve settings for a measurement
   */
  async getMeasurementTargetSettings(uuid: string): Promise<unknown> {
    const response = await this.request('GET', rewPath`/measurements/${rewPathId('measurement', uuid)}/target-settings`);
    if (response.status !== 200) {
      this.handleResponseError(response, `Target settings for ${uuid}`);
    }
    return response.data;
  }

  /**
   * Set target curve settings for a measurement
   */
  async setMeasurementTargetSettings(uuid: string, settings: unknown): Promise<boolean> {
    const response = await this.request('POST', rewPath`/measurements/${rewPathId('measurement', uuid)}/target-settings`, settings);
    this.ensureOk(response, `Setting target settings for ${uuid}`);
    return true;
  }

  /**
   * Get the computed target response curve for a measurement
   */
  async getMeasurementTargetResponse(uuid: string): Promise<FrequencyResponseData> {
    const response = await this.request('GET', rewPath`/measurements/${rewPathId('measurement', uuid)}/target-response`);
    if (response.status !== 200 || !response.data) {
      this.handleResponseError(response, `Target response for ${uuid}`);
    }
    const data = response.data as Record<string, unknown>;
    const spl = this.decodeFloatField(data.magnitude ?? data.magnitudes);
    const frequencies = this.decodeFrequencyAxis(data, spl.length);
    return { frequencies_hz: frequencies, spl_db: spl, phase_degrees: [] };
  }

  /**
   * Get the predicted response of the equalised measurement
   * (`GET /measurements/{id}/eq/frequency-response`, a `FrequencyResponse`).
   */
  async getEQPredictedResponse(uuid: string): Promise<FrequencyResponseData> {
    const response = await this.request('GET', rewPath`/measurements/${rewPathId('measurement', uuid)}/eq/frequency-response`);
    if (response.status !== 200 || !response.data) {
      this.handleResponseError(response, `EQ predicted response for ${uuid}`);
    }
    const data = response.data as Record<string, unknown>;
    const spl = this.decodeFloatField(data.magnitude ?? data.magnitudes);
    const frequencies = this.decodeFrequencyAxis(data, spl.length);
    const phase = data.phase !== undefined ? this.decodeFloatField(data.phase) : [];
    return { frequencies_hz: frequencies, spl_db: spl, phase_degrees: phase };
  }

  /**
   * Auto-generate EQ filters to match the target curve: the EQ command
   * "Match target" (`POST /measurements/{id}/eq/command`). `message` is REW's
   * own text, if any.
   */
  async matchTarget(uuid: string): Promise<{ success: boolean; message?: string }> {
    const response = await this.request('POST', rewPath`/measurements/${rewPathId('measurement', uuid)}/eq/command`, {
      command: 'Match target',
      parameters: []
    });
    this.ensureOk(response, `Match target for ${uuid}`);
    return { success: true, message: rewErrorText(response.data) };
  }

  // ============================================================
  // AUDIO CHANNEL ROUTING & OUTPUT CALIBRATION (P1)
  // ============================================================

  /**
   * Get output calibration configuration
   */
  async getOutputCalibration(): Promise<unknown> {
    const response = await this.request('GET', '/audio/output-cal');
    if (response.status !== 200) {
      return null;
    }
    return response.data;
  }

  /**
   * Get current Java input channel number
   */
  async getJavaInputChannel(): Promise<number> {
    const response = await this.request('GET', '/audio/java/input-channel');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Java input channel');
    }
    return (response.data as { channel?: number })?.channel ?? 0;
  }

  /**
   * Set Java input channel
   */
  async setJavaInputChannel(channel: number): Promise<boolean> {
    const response = await this.request('POST', '/audio/java/input-channel', { channel });
    this.ensureOk(response, `Setting the input channel to ${channel}`);
    return true;
  }

  /**
   * Get reference input channel
   */
  async getJavaRefInputChannel(): Promise<number> {
    const response = await this.request('GET', '/audio/java/ref-input-channel');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Java reference input channel');
    }
    return (response.data as { channel?: number })?.channel ?? 0;
  }

  /**
   * Set reference input channel
   */
  async setJavaRefInputChannel(channel: number): Promise<boolean> {
    const response = await this.request('POST', '/audio/java/ref-input-channel', { channel });
    this.ensureOk(response, `Setting the reference input channel to ${channel}`);
    return true;
  }

  /**
   * Get last used input channel
   */
  async getJavaLastInputChannel(): Promise<number> {
    const response = await this.request('GET', '/audio/java/last-input-channel');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Java last input channel');
    }
    return (response.data as { channel?: number })?.channel ?? 0;
  }

  /**
   * Get output channel mapping
   */
  async getJavaOutputChannelMapping(): Promise<unknown> {
    const response = await this.request('GET', '/audio/java/output-channel-mapping');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Java output channel mapping');
    }
    return response.data;
  }

  /**
   * Set output channel mapping
   */
  async setJavaOutputChannelMapping(mapping: unknown): Promise<boolean> {
    const response = await this.request('POST', '/audio/java/output-channel-mapping', mapping);
    this.ensureOk(response, 'Setting the output channel mapping');
    return true;
  }

  /**
   * Get stereo-only mode
   */
  async getJavaStereoOnly(): Promise<boolean> {
    const response = await this.request('GET', '/audio/java/stereo-only');
    if (response.status !== 200) {
      return false;
    }
    return (response.data as { enable?: boolean })?.enable === true;
  }

  /**
   * Set stereo-only mode
   */
  async setJavaStereoOnly(stereoOnly: boolean): Promise<boolean> {
    const response = await this.request('POST', '/audio/java/stereo-only', { enable: stereoOnly });
    this.ensureOk(response, 'Setting stereo-only mode');
    return true;
  }

  // ============================================================
  // MEASURE CONFIG EXPANSION (P1)
  // ============================================================

  /**
   * Get speaker protection options
   */
  async getMeasureProtectionOptions(): Promise<unknown> {
    const response = await this.request('GET', '/measure/protection-options');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Protection options');
    }
    return response.data;
  }

  /**
   * Set speaker protection options
   */
  async setMeasureProtectionOptions(options: unknown): Promise<boolean> {
    const response = await this.request('POST', '/measure/protection-options', options);
    this.ensureOk(response, 'Setting protection options');
    return true;
  }

  /**
   * Get playback mode
   */
  async getMeasurePlaybackMode(): Promise<string> {
    const response = await this.request('GET', '/measure/playback-mode');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Playback mode');
    }
    return response.data as string;
  }

  /**
   * Set playback mode
   */
  async setMeasurePlaybackMode(mode: string): Promise<boolean> {
    const response = await this.request('POST', '/measure/playback-mode', mode);
    this.ensureOk(response, `Setting the playback mode to "${mode}"`);
    return true;
  }

  /**
   * Get measurement mode (sequential, ramped, repeated)
   */
  async getMeasurementMode(): Promise<string> {
    const response = await this.request('GET', '/measure/measurement-mode');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Measurement mode');
    }
    return response.data as string;
  }

  /**
   * Set measurement mode
   */
  async setMeasurementMode(mode: string): Promise<boolean> {
    const response = await this.request('POST', '/measure/measurement-mode', mode);
    this.ensureOk(response, `Setting the measurement mode to "${mode}"`);
    return true;
  }

  /**
   * Get sequential channel configuration
   */
  async getSequentialChannels(): Promise<unknown> {
    const response = await this.request('GET', '/measure/sequential-channels');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Sequential channels');
    }
    return response.data;
  }

  /**
   * Set sequential channel configuration
   */
  async setSequentialChannels(channels: unknown): Promise<boolean> {
    const response = await this.request('POST', '/measure/sequential-channels', channels);
    this.ensureOk(response, 'Setting sequential channels');
    return true;
  }

  /**
   * Get measurement start delay
   */
  async getMeasureStartDelay(): Promise<unknown> {
    const response = await this.request('GET', '/measure/start-delay');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Start delay');
    }
    return response.data;
  }

  /**
   * Set measurement start delay
   */
  async setMeasureStartDelay(delay: unknown): Promise<boolean> {
    const response = await this.request('POST', '/measure/start-delay', delay);
    this.ensureOk(response, 'Setting the start delay');
    return true;
  }

  /**
   * Get available sweep lengths as REW's strings ("64k", "128k", …, "4M")
   */
  async getSweepLengths(): Promise<string[]> {
    const response = await this.request('GET', '/measure/sweep/configuration/sweep-lengths');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  // ============================================================
  // GENERATOR EXPANSION (P1)
  // ============================================================

  /**
   * Get detailed signal configuration (duty cycle, channels, etc.)
   */
  async getGeneratorSignalConfig(): Promise<unknown> {
    const response = await this.request('GET', '/generator/signal/configuration');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Generator signal configuration');
    }
    return response.data;
  }

  /**
   * Set detailed signal configuration
   */
  async setGeneratorSignalConfig(config: unknown): Promise<boolean> {
    const response = await this.request('POST', '/generator/signal/configuration', config);
    this.ensureOk(response, 'Setting the generator signal configuration');
    return true;
  }

  /**
   * Get generator protection settings
   */
  async getGeneratorProtection(): Promise<unknown> {
    const response = await this.request('GET', '/generator/protection');
    if (response.status !== 200) {
      this.handleResponseError(response, 'Generator protection');
    }
    return response.data;
  }

  /**
   * Set generator protection settings
   */
  async setGeneratorProtection(protection: unknown): Promise<boolean> {
    const response = await this.request('POST', '/generator/protection', protection);
    this.ensureOk(response, 'Setting generator protection');
    return true;
  }

  // ============================================================
  // SPL METER EXPANSION (P1)
  // ============================================================

  /**
   * Get the SPL meters' frequency weightings ("A", "C", "Z")
   */
  async getSPLMeterWeightings(): Promise<string[]> {
    const response = await this.request('GET', '/spl-meter/weightings');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Get the SPL meters' time filters ("Fast", "Slow")
   */
  async getSPLMeterFilters(): Promise<string[]> {
    const response = await this.request('GET', '/spl-meter/filters');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  // ============================================================
  // IMPORT ENDPOINTS (P2)
  //
  // REW answers an import with an `APIResponse` (200, or 202 while queued);
  // it does not return the new measurement's UUID.
  // ============================================================

  /**
   * Import a text frequency response file (`FilePath`: `{ path }`)
   */
  async importFrequencyResponseFile(filePath: string): Promise<{ success: boolean; uuid?: string; message?: string }> {
    const response = await this.request('POST', '/import/frequency-response', { path: filePath });
    this.ensureOk(response, `Importing frequency response file ${filePath}`);
    return { success: true, message: rewErrorText(response.data) };
  }

  /**
   * Import frequency response from inline data
   */
  async importFrequencyResponseData(data: {
    frequencies: number[];
    magnitudes: number[];
    phases?: number[];
  }): Promise<{ success: boolean; uuid?: string }> {
    const response = await this.request('POST', '/import/frequency-response-data', data);
    this.ensureOk(response, 'Importing frequency response data');
    return { success: true };
  }

  /**
   * Import an impulse response file (`FilePath`: `{ path }`; REW imports all channels)
   */
  async importImpulseResponseFile(filePath: string): Promise<{ success: boolean; uuid?: string; message?: string }> {
    const response = await this.request('POST', '/import/impulse-response', { path: filePath });
    this.ensureOk(response, `Importing impulse response file ${filePath}`);
    return { success: true, message: rewErrorText(response.data) };
  }

  /**
   * Import impulse response from inline data
   */
  async importImpulseResponseData(data: {
    samples: number[];
    sampleRate: number;
  }): Promise<{ success: boolean; uuid?: string }> {
    const response = await this.request('POST', '/import/impulse-response-data', data);
    this.ensureOk(response, 'Importing impulse response data');
    return { success: true };
  }

  /**
   * Import RTA capture from a file path (`RTAFilePath`: `{ path }`)
   */
  async importRTAFile(filePath: string): Promise<{ success: boolean }> {
    const response = await this.request('POST', '/import/rta-file', { path: filePath });
    this.ensureOk(response, `Importing RTA file ${filePath}`);
    return { success: true };
  }

  /**
   * Import a sweep recording: set the stimulus file REW used
   * (`POST /import/sweep-recordings/stimulus`, a JSON string), then the
   * recorded response (`POST /import/sweep-recordings/response`, `FilePath`).
   */
  async importSweepRecording(stimulusPath: string, responsePath: string): Promise<{ success: boolean; uuid?: string; message?: string }> {
    const stimulus = await this.request('POST', '/import/sweep-recordings/stimulus', stimulusPath);
    this.ensureOk(stimulus, `Setting sweep stimulus ${stimulusPath}`);
    const response = await this.request('POST', '/import/sweep-recordings/response', { path: responsePath });
    this.ensureOk(response, `Importing sweep recording ${responsePath}`);
    return { success: true, message: rewErrorText(response.data) };
  }

  // ============================================================
  // EQ DEFAULTS & MANAGEMENT (P2)
  // ============================================================

  /**
   * List available equaliser types
   */
  async getEqualisers(): Promise<unknown[]> {
    const response = await this.request('GET', '/eq/equalisers');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * List EQ hardware/software manufacturers
   */
  async getEQManufacturers(): Promise<string[]> {
    const response = await this.request('GET', '/eq/manufacturers');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Get REW's defaults for new measurements' EQ, from its four endpoints.
   */
  async getEQDefaults(): Promise<EQDefaults> {
    const [equaliser, targetSettings, targetLevel, roomCurve] = await Promise.all([
      this.request('GET', '/eq/default-equaliser'),
      this.request('GET', '/eq/default-target-settings'),
      this.request('GET', '/eq/default-target-level'),
      this.request('GET', '/eq/default-room-curve-settings')
    ]);
    this.ensureOk(equaliser, 'Default equaliser');
    this.ensureOk(targetSettings, 'Default target settings');
    this.ensureOk(targetLevel, 'Default target level');
    this.ensureOk(roomCurve, 'Default room curve settings');
    return {
      equaliser: equaliser.data,
      target_settings: targetSettings.data,
      target_level: typeof targetLevel.data === 'number' ? targetLevel.data : undefined,
      room_curve_settings: roomCurve.data
    };
  }

  /**
   * Set some of REW's EQ defaults. Each field given goes to its own endpoint;
   * target and room curve settings use PUT, so fields left out keep their value.
   */
  async setEQDefaults(defaults: EQDefaults): Promise<boolean> {
    if (defaults.equaliser !== undefined) {
      this.ensureOk(await this.request('POST', '/eq/default-equaliser', defaults.equaliser), 'Setting the default equaliser');
    }
    if (defaults.target_settings !== undefined) {
      this.ensureOk(await this.request('PUT', '/eq/default-target-settings', defaults.target_settings), 'Setting default target settings');
    }
    if (defaults.target_level !== undefined) {
      this.ensureOk(await this.request('POST', '/eq/default-target-level', defaults.target_level), 'Setting the default target level');
    }
    if (defaults.room_curve_settings !== undefined) {
      this.ensureOk(await this.request('PUT', '/eq/default-room-curve-settings', defaults.room_curve_settings), 'Setting default room curve settings');
    }
    return true;
  }

  /**
   * Get the house curve file path (a string; empty when none)
   */
  async getHouseCurve(): Promise<unknown> {
    const response = await this.request('GET', '/eq/house-curve');
    if (response.status !== 200) {
      this.handleResponseError(response, 'House curve');
    }
    return response.data;
  }

  /**
   * Set the house curve: REW's body is the curve file's path as a JSON string
   */
  async setHouseCurve(curve: unknown): Promise<boolean> {
    const response = await this.request('POST', '/eq/house-curve', curve);
    this.ensureOk(response, 'Setting the house curve');
    return true;
  }

  // ============================================================
  // MEASUREMENT GROUPS (P2)
  // ============================================================

  /**
   * List all measurement groups
   */
  async listGroups(): Promise<unknown[]> {
    const response = await this.request('GET', '/groups');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Create a new measurement group (`GroupInfo`: `{ name }`). REW answers
   * with an `APIResponse` and no id, so the id is looked up by name in
   * `GET /groups` (the last group with that name); empty when not found.
   */
  async createGroup(name: string): Promise<{ id: string }> {
    const response = await this.request('POST', '/groups', { name });
    this.ensureOk(response, 'Create group');
    const data = (response.data ?? {}) as Record<string, unknown>;
    const direct = typeof data.uuid === 'string' ? data.uuid : (typeof data.id === 'string' ? data.id : undefined);
    if (direct) return { id: direct };
    const groups = await this.listGroups();
    const match = [...groups].reverse().find(g => (g as { name?: unknown })?.name === name) as { uuid?: unknown } | undefined;
    return { id: typeof match?.uuid === 'string' ? match.uuid : '' };
  }

  /**
   * Get group details
   */
  async getGroup(groupId: string): Promise<unknown> {
    const response = await this.request('GET', rewPath`/groups/${rewPathId('group', groupId)}`);
    if (response.status !== 200) {
      this.handleResponseError(response, `Group ${groupId}`);
    }
    return response.data;
  }

  /**
   * Update a group
   */
  async updateGroup(groupId: string, data: unknown): Promise<boolean> {
    const response = await this.request('PUT', rewPath`/groups/${rewPathId('group', groupId)}`, data);
    this.ensureOk(response, `Updating group ${groupId}`);
    return true;
  }

  /**
   * Delete a group
   */
  async deleteGroup(groupId: string): Promise<boolean> {
    const response = await this.request('DELETE', rewPath`/groups/${rewPathId('group', groupId)}`);
    this.ensureOk(response, `Deleting group ${groupId}`);
    return true;
  }

  /**
   * List measurements in a group
   */
  async getGroupMeasurements(groupId: string): Promise<unknown[]> {
    const response = await this.request('GET', rewPath`/groups/${rewPathId('group', groupId)}/measurements`);
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Add a measurement to a group: REW takes a `MeasurementSummary` holding the
   * measurement's UUID. REW 0.9.9 has no way to remove one.
   */
  async addMeasurementToGroup(groupId: string, measurementUuid: string): Promise<boolean> {
    const response = await this.request('POST', rewPath`/groups/${rewPathId('group', groupId)}/measurements`, { uuid: measurementUuid });
    this.ensureOk(response, `Adding measurement ${measurementUuid} to group ${groupId}`);
    return true;
  }

  // ============================================================
  // REAL-TIME ANALYZER (P2)
  // ============================================================

  /**
   * Get available RTA commands
   */
  async getRTACommands(): Promise<string[]> {
    const response = await this.request('GET', '/rta/commands');
    if (response.status !== 200) {
      return [];
    }
    return Array.isArray(response.data) ? response.data : [];
  }

  /**
   * Execute an RTA command (Start, Stop, Capture, Reset)
   */
  async executeRTACommand(command: string): Promise<{ success: boolean; status: number }> {
    const response = await this.request('POST', '/rta/command', { command, parameters: [] });
    this.ensureOk(response, `RTA command "${command}"`);
    return {
      success: true,
      status: response.status,
    };
  }

  /**
   * Get RTA configuration
   */
  async getRTAConfiguration(): Promise<unknown> {
    const response = await this.request('GET', '/rta/configuration');
    if (response.status !== 200) {
      this.handleResponseError(response, 'RTA configuration');
    }
    return response.data;
  }

  /**
   * Set RTA configuration
   */
  async setRTAConfiguration(config: unknown): Promise<boolean> {
    const response = await this.request('POST', '/rta/configuration', config);
    this.ensureOk(response, 'Setting the RTA configuration');
    return true;
  }

  /**
   * Get current RTA spectral levels
   */
  async getRTALevels(): Promise<unknown> {
    const response = await this.request('GET', '/rta/levels');
    if (response.status !== 200) {
      this.handleResponseError(response, 'RTA levels');
    }
    return response.data;
  }

  /**
   * Get captured RTA snapshots
   */
  async getRTACapturedData(): Promise<unknown> {
    const response = await this.request('GET', '/rta/captured-data');
    if (response.status !== 200) {
      this.handleResponseError(response, 'RTA captured data');
    }
    return response.data;
  }

  /**
   * Get RTA distortion data (THD + harmonics)
   */
  async getRTADistortion(): Promise<unknown> {
    const response = await this.request('GET', '/rta/distortion');
    if (response.status !== 200) {
      this.handleResponseError(response, 'RTA distortion');
    }
    return response.data;
  }
}

// Export singleton instance factory
export function createREWApiClient(config?: Partial<REWApiConfig>): REWApiClient {
  return new REWApiClient(config);
}

// Default client instance
let defaultClient: REWApiClient | null = null;

export function getDefaultClient(): REWApiClient {
  if (!defaultClient) {
    defaultClient = new REWApiClient();
  }
  return defaultClient;
}

export function resetDefaultClient(): void {
  if (defaultClient) {
    defaultClient.disconnect();
    defaultClient = null;
  }
}
