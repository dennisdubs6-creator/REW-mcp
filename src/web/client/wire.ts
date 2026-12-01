/**
 * What travels between the web app's server and its page.
 *
 * Types only, with no imports, so both sides compile it: the server
 * (`src/web/api.ts`) builds these, the page (`src/web/client/`) reads them.
 * The `*View` types are the parts of a tool result the page reads; the server
 * checks at compile time that each tool's result still has them.
 */

export type SpeakerId = 'L' | 'R' | 'C' | 'Sub' | 'Combined' | 'LFE' | 'SL' | 'SR' | 'RL' | 'RR';

export type Severity = 'significant' | 'moderate' | 'minor' | 'negligible';

export type DisplaySmoothing = 'none' | '1/12' | '1/6' | '1/3';

/** A measurement the server holds, without its data. */
export interface WebMeasurement {
  id: string;
  speaker_id: SpeakerId;
  condition: string;
  /** REW's title, or the name in the export; absent when there is none. */
  name?: string;
  /** When the server loaded it. */
  loaded_at: string;
  /** When REW took it, as REW wrote it; absent when not known. */
  measured_at?: string;
  /** The computed demo room: not a measurement of any room. */
  synthetic: boolean;
  /** REW's own id for it, when it was fetched from REW through its API. */
  rew_uuid?: string;
  has_frequency_response: boolean;
  /** Decay and reflections need it. */
  has_impulse_response: boolean;
  data_quality: 'high' | 'medium' | 'low' | 'uncertain';
}

/** `GET /api/state`: small, so the page can ask every few seconds. */
export interface WebState {
  server: {
    name: string;
    version: string;
    /** True when the MCP server runs in the same process: the assistant and the page share these measurements. */
    with_mcp_server: boolean;
  };
  rew: { connected: boolean };
  measurements: WebMeasurement[];
}

/** `GET /api/measurements/<id>/curve`. For drawing only: no analysis reads it. */
export interface WebCurve {
  measurement_id: string;
  frequencies_hz: number[];
  spl_db: number[];
  smoothing: DisplaySmoothing;
  measured_points: number;
}

/** A point in the room, in the room's unit. */
export interface RoomPoint {
  from_left: number;
  from_front: number;
  from_floor: number;
}

/** The `room_dimensions` tool input, as the page builds it and as a saved layout holds it. */
export interface RoomInput {
  length: number;
  width: number;
  height: number;
  unit: 'm' | 'ft';
  positions?: {
    listener: RoomPoint;
    speakers: Partial<Record<Exclude<SpeakerId, 'Combined'>, RoomPoint>>;
  };
  surfaces?: Array<{ id: string; corners: [RoomPoint, RoomPoint, RoomPoint, RoomPoint]; partial?: boolean }>;
}

/** A layout saved in the room notebook. */
export interface WebLayout {
  room: string;
  saved_at: string;
  source: 'room_scan' | 'given';
  /** Changes logged after it was saved: it may no longer describe the room. */
  changes_since: string[];
  layout: RoomInput;
}

/** `GET /api/layouts`. */
export interface WebLayouts {
  /** `off`: `REW_NOTEBOOK_DIR` is not set, so nothing is kept on disk. */
  notebook: 'on' | 'off' | 'unusable';
  /** Why the notebook is unusable, or which rooms could not be read. */
  problem?: string;
  layouts: WebLayout[];
}

/** What the server answers to a tool call, and to anything it refuses. */
export type ToolOutcome<T> =
  | { status: 'success'; data: T }
  | { status: 'error'; error_type: string; message: string; suggestion?: string };

export interface Limitation {
  code: string;
  detail: string;
}

/** Every advice result carries these. */
export interface GuardrailView {
  human_judgment_required: true;
  confidence_limitations: Limitation[];
}

export interface FindingView {
  rank: number;
  kind: 'peak' | 'null' | 'long_decay' | 'reflection' | 'left_right' | 'sub_integration';
  speakers: SpeakerId[];
  frequency_hz?: number;
  delay_ms?: number;
  severity: Severity;
  fixability: 'placement' | 'settings' | 'treatment' | 'unfixable';
  finding: string;
  causes: Array<{ cause: string; grade: 'likely' | 'possible' }>;
  action: string;
}

/** `rew_checkup`. */
export interface CheckupView extends GuardrailView {
  summary: string;
  overall_severity: Severity;
  speakers: Array<{ speaker_id: SpeakerId; measurement_id: string; has_impulse_response: boolean }>;
  response_range_hz: [number, number];
  findings: FindingView[];
  findings_total: number;
  not_assessed: Array<{ what: string; reason: string }>;
  next_step: string;
}

/** `rew_demo_room`. */
export interface DemoRoomView {
  synthetic: true;
  measurements: Array<{ measurement_id: string; speaker_id: SpeakerId }>;
  treatment: 'none' | 'treated';
  room_dimensions: RoomInput;
}

/** `rew_ingest_measurement` and `rew_api_get_measurement`. */
export interface LoadedView {
  measurement_id?: string;
}

/** `rew_api_connect`. */
export interface ConnectView {
  rew_version?: string;
  measurements_available: number;
}

/** `rew_api_list_measurements`. */
export interface RewListView {
  measurements: Array<{ uuid: string; name: string; index: number; has_ir: boolean; has_fr: boolean }>;
}

/** `rew_optimize_room` `validate_adjustment`. */
export interface ValidationView extends GuardrailView {
  improvement_type: 'improved' | 'slightly_improved' | 'unchanged' | 'worsened' | 'moved' | 'not_measurable';
  metric_name: string;
  summary: string;
  next_action: string;
  /** Absent when the change could not be measured. */
  explanation?: string;
  reason?: string;
}

/** The tools the page may call. Every other tool is reached through the assistant. */
export type WebToolName =
  | 'rew_demo_room'
  | 'rew_ingest_measurement'
  | 'rew_api_connect'
  | 'rew_api_list_measurements'
  | 'rew_api_get_measurement'
  | 'rew_checkup'
  | 'rew_optimize_room';
