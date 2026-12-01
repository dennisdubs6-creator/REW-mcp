/**
 * Tool Registration
 * 
 * Registers all REW MCP tools with the server.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type CallToolResult,
  type Tool
} from '@modelcontextprotocol/sdk/types.js';
import type { ZodTypeAny } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';

import { executeIngest, IngestInputSchema } from './ingest.js';
import { executeCompare, CompareInputSchema } from './compare.js';
import { executeRoomModes, RoomModesInputSchema } from './room-modes.js';
import { executeDecay, DecayInputSchema } from './decay.js';
import { executeImpulse, ImpulseInputSchema } from './impulse.js';
import { executeGLMInterpret, GLMInterpretInputSchema } from './glm-interpret.js';
import { executeAveraging, AveragingInputSchema } from './averaging.js';
import { executeApiConnect, ApiConnectInputSchema } from './api-connect.js';
import { executeApiListMeasurements, ApiListMeasurementsInputSchema } from './api-list-measurements.js';
import { executeApiGetMeasurement, ApiGetMeasurementInputSchema } from './api-get-measurement.js';
import { executeTargetCompare, TargetCompareInputSchema } from './target-compare.js';
import { executeApiMeasure, ApiMeasureInputSchema } from './api-measure.js';
import { executeApiAudio, ApiAudioInputSchema } from './api-audio.js';
import { executeApiGenerator, ApiGeneratorInputSchema } from './api-generator.js';
import { executeApiSPLMeter, ApiSPLMeterInputSchema } from './api-spl-meter.js';
import { executeApiMeasureWorkflow, ApiMeasureWorkflowInputSchema } from './api-measure-workflow.js';
import { executeApiCalibrateSPL, ApiCalibrateSPLInputSchema } from './api-calibrate-spl.js';
import { executeApiCheckLevels, ApiCheckLevelsInputSchema } from './api-check-levels.js';
import { executeApiCapture, ApiCaptureInputSchema } from './api-capture.js';
import { executeNotebook, NotebookInputSchema } from './notebook.js';
import { NOTEBOOK_DIR_ENV } from '../notebook/notebook.js';
import { executeRoomScan, RoomScanInputSchema } from './room-scan.js';
import { advertiseSavedRoom } from './room-dimensions.js';
import { executeDemoRoom, DemoRoomInputSchema } from './demo-room.js';
import { executeCheckup, CheckupInputSchema } from './checkup.js';
import { executeApiMeasurementSession, ApiMeasurementSessionInputSchema } from './api-measurement-session.js';
import { executeAnalyzeRoom, AnalyzeRoomInputSchema } from './analyze-room.js';
import { executeOptimizeRoom, OptimizeRoomInputSchema } from './optimize-room.js';
import { executeApiMeasurementCommands, ApiMeasurementCommandsInputSchema } from './api-measurement-commands.js';
import { executeApiMeasurementEQ, ApiMeasurementEQInputSchema } from './api-measurement-eq.js';
import { executeApiImport, ApiImportInputSchema } from './api-import.js';
import { executeApiEQ, ApiEQInputSchema } from './api-eq.js';
import { executeApiGroups, ApiGroupsInputSchema } from './api-groups.js';
import { executeApiRTA, ApiRTAInputSchema } from './api-rta.js';
import { CHART_MIME_TYPE, type ChartReference } from '../charts/chart-store.js';
import { trackCall } from './in-flight.js';
import { DEFAULT_MAX_LEVEL_DBFS, MAX_LEVEL_ENV } from './level-cap.js';
import { OUTPUT_SCHEMAS } from './output-schemas.generated.js';
import type { ToolResponse } from '../types/index.js';

/**
 * MCP tool annotations (`ToolAnnotations` in @modelcontextprotocol/sdk). A
 * tool with several actions carries the annotations of its most consequential
 * action, and its description says which. `openWorldHint` marks the tools that
 * send sound into the room; every other tool acts only on this server's store
 * or on the local REW.
 */
type Hints = { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint: boolean };

/** Reads only: analysis of stored measurements, or GETs to REW. */
const READ_ONLY: Hints = { readOnlyHint: true, openWorldHint: false };
/** Adds a measurement to this server's store; REW is only read. */
const ADDS_TO_STORE: Hints = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
/** Changes a REW setting or starts a silent REW function; nothing is lost and repeating it changes nothing more. */
const CHANGES_REW_SETTING: Hints = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** Adds to REW (a measurement, a group); nothing is lost, but repeating it adds again. */
const ADDS_TO_REW: Hints = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
/** Deletes or overwrites data in REW. */
const DESTRUCTIVE_IN_REW: Hints = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
/** Plays sound through the speakers, at or below the level cap. */
const PLAYS_SOUND: Hints = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };

const CAP = `Never plays above the server's level cap, ${DEFAULT_MAX_LEVEL_DBFS} dBFS unless ${MAX_LEVEL_ENV} raises it: a level input above it is refused, and REW's own level is read back and refused above it before any sound starts. The result states the level, output and duration played.`;

/** The `title` annotation repeats the tool's title. */
function annotate(title: string, hints: Hints): Hints & { title: string } {
  return { title, ...hints };
}

/** A `resource_link` content block for the chart a tool result names, if it names one. */
function chartLink(data: unknown): { type: 'resource_link'; uri: string; name: string; mimeType: string } | undefined {
  const chart = (data as { chart?: Partial<ChartReference> } | null)?.chart;
  if (!chart || typeof chart.uri !== 'string' || !chart.uri.startsWith('chart://')) return undefined;
  return { type: 'resource_link', uri: chart.uri, name: chart.title ?? 'Response chart', mimeType: CHART_MIME_TYPE };
}

/** A tool's input schema as advertised. References into the room input follow it to where the wrapping moved it. */
function inputSchemaOf(schema: ZodTypeAny): Tool['inputSchema'] {
  return JSON.parse(JSON.stringify(zodToJsonSchema(schema, { postProcess: advertiseSavedRoom })), (key, value: unknown) =>
    key === '$ref' && typeof value === 'string' ? value.replace('/room_dimensions/properties/', '/room_dimensions/anyOf/0/properties/') : value) as Tool['inputSchema'];
}

/** Each tool's handler. Inputs are validated by the tool itself. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const TOOL_HANDLERS: Record<string, (args: any) => Promise<ToolResponse<unknown>>> = {
  rew_ingest_measurement: executeIngest,
  rew_compare_measurements: executeCompare,
  rew_analyze_room_modes: executeRoomModes,
  rew_analyze_decay: executeDecay,
  rew_analyze_impulse: executeImpulse,
  rew_interpret_with_glm_context: executeGLMInterpret,
  rew_average_measurements: executeAveraging,
  rew_api_connect: executeApiConnect,
  rew_api_list_measurements: executeApiListMeasurements,
  rew_api_get_measurement: executeApiGetMeasurement,
  rew_compare_to_target: executeTargetCompare,
  rew_api_measure: executeApiMeasure,
  rew_api_audio: executeApiAudio,
  rew_api_generator: executeApiGenerator,
  rew_api_spl_meter: executeApiSPLMeter,
  rew_api_measure_workflow: executeApiMeasureWorkflow,
  rew_api_calibrate_spl: executeApiCalibrateSPL,
  rew_api_check_levels: executeApiCheckLevels,
  rew_api_measurement_session: executeApiMeasurementSession,
  rew_api_capture: executeApiCapture,
  rew_checkup: executeCheckup,
  rew_demo_room: executeDemoRoom,
  rew_notebook: executeNotebook,
  rew_room_scan: executeRoomScan,
  rew_analyze_room: executeAnalyzeRoom,
  rew_optimize_room: executeOptimizeRoom,
  rew_api_measurement_commands: executeApiMeasurementCommands,
  rew_api_measurement_eq: executeApiMeasurementEQ,
  rew_api_import: executeApiImport,
  rew_api_eq: executeApiEQ,
  rew_api_groups: executeApiGroups,
  rew_api_rta: executeApiRTA
};

/** Adds the generated `outputSchema` to each tool that returns structured content. */
function withOutputSchemas<T extends { name: string }>(tools: T[]): Array<T & Pick<Tool, 'outputSchema'>> {
  return tools.map((tool) => {
    const outputSchema = OUTPUT_SCHEMAS[tool.name];
    return outputSchema ? { ...tool, outputSchema } : tool;
  });
}

/**
 * The error a tool result reports, if it reports one. A live REW tool states a
 * REW action that did not succeed as `success: false` in its data; that is an
 * error, not a successful call.
 */
function errorOf(result: ToolResponse<unknown>): ToolResponse<unknown> | undefined {
  if (result.status === 'error') return result;
  const data = result.data as { success?: unknown; message?: unknown; pro_license_required?: unknown } | null | undefined;
  if (data && typeof data === 'object' && data.success === false) {
    return {
      status: 'error',
      error_type: data.pro_license_required === true ? 'license_error' : 'action_failed',
      message: typeof data.message === 'string' ? data.message : 'The REW action did not succeed',
      details: data
    };
  }
  return undefined;
}

/**
 * The MCP result for a tool response. A success carries its data as JSON text
 * and, for a tool with an output schema, as `structuredContent` (the same
 * object). An error carries `isError: true` and one JSON text block:
 * `{status: "error", error_type, message, suggestion?, details?}`.
 */
function toCallToolResult(name: string, result: ToolResponse<unknown>): CallToolResult {
  const error = errorOf(result);
  if (error) {
    const { status, error_type, message, suggestion, details } = error;
    return {
      content: [{ type: 'text', text: JSON.stringify({ status, error_type, message, suggestion, details }) }],
      isError: true
    };
  }
  const text = JSON.stringify(result.data);
  const chart = chartLink(result.data);
  return {
    content: [
      { type: 'text', text },
      // A chart asked for with chart: true is also linked, for clients that show resource links
      ...(chart ? [chart] : [])
    ],
    // Parsed from the text, so it is exactly what a client reading the text sees
    ...(OUTPUT_SCHEMAS[name] ? { structuredContent: JSON.parse(text) as Record<string, unknown> } : {}),
    isError: false
  };
}

/**
 * Run a tool by name, as every caller gets it: a throw becomes an
 * `internal_error`, and a REW action that did not succeed is an error.
 * Undefined for a tool that does not exist. The MCP handler and the web app
 * (`src/web/`) both call this, so a result is the same wherever it is read.
 */
export async function callTool(name: string, args: unknown): Promise<ToolResponse<unknown> | undefined> {
  if (!Object.hasOwn(TOOL_HANDLERS, name)) return undefined;
  const execute = TOOL_HANDLERS[name];
  let result: ToolResponse<unknown>;
  try {
    result = await trackCall(execute(args ?? {}));
  } catch (error) {
    result = {
      status: 'error',
      error_type: 'internal_error',
      message: error instanceof Error ? error.message : 'Unknown error occurred'
    };
  }
  return errorOf(result) ?? result;
}

/**
 * Register all tools with the MCP server
 */
export function registerTools(server: Server): void {
  // List tools handler
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: withOutputSchemas([
        {
          name: 'rew_ingest_measurement',
          title: 'REW Measurement Ingestion',
          description: 'Parse and store a REW measurement export for analysis. Accepts frequency response or impulse response data in REW text export format.',
          inputSchema: inputSchemaOf(IngestInputSchema),
          annotations: annotate('REW Measurement Ingestion', ADDS_TO_STORE)
        },
        {
          name: 'rew_compare_measurements',
          title: 'Compare REW Measurements',
          description: 'Compare two or more REW measurements to determine what improved, worsened, or stayed the same. Supports pre/post GLM comparison, placement comparisons, and L/R symmetry analysis.',
          inputSchema: inputSchemaOf(CompareInputSchema),
          annotations: annotate('Compare REW Measurements', READ_ONLY)
        },
        {
          name: 'rew_analyze_room_modes',
          title: 'Analyze Room Modes',
          description: 'Analyze a measurement for room modes, peaks, and nulls. Optionally correlates detected issues with theoretical room modes based on room dimensions.',
          inputSchema: inputSchemaOf(RoomModesInputSchema),
          annotations: annotate('Analyze Room Modes', READ_ONLY)
        },
        {
          name: 'rew_analyze_decay',
          title: 'Analyze Decay Times',
          description: 'Analyze decay characteristics from impulse response data to identify frequencies with excessive ringing or resonance. Each frequency reports ISO 3382 T30 (or T20 when less decay lies above the noise floor) from a Schroeder curve truncated at the measured noise floor, with confidence from the usable dynamic range.',
          inputSchema: inputSchemaOf(DecayInputSchema),
          annotations: annotate('Analyze Decay Times', READ_ONLY)
        },
        {
          name: 'rew_analyze_impulse',
          title: 'Analyze Impulse Response',
          description: 'Analyze impulse response data to detect early reflections, estimate reflection paths, and assess their impact on sound quality. With room_dimensions including speaker and listener positions, each reflection lists the room surfaces whose predicted delay matches it, with the reflection point.',
          inputSchema: inputSchemaOf(ImpulseInputSchema),
          annotations: annotate('Analyze Impulse Response', READ_ONLY)
        },
        {
          name: 'rew_interpret_with_glm_context',
          title: 'GLM-Aware Interpretation',
          description: 'Interpret measurement analysis results considering Genelec GLM\'s capabilities and limitations. Explains what GLM can address, what requires physical solutions, and provides calibration-aware recommendations.',
          inputSchema: inputSchemaOf(GLMInterpretInputSchema),
          annotations: annotate('GLM-Aware Interpretation', READ_ONLY)
        },
        {
          name: 'rew_average_measurements',
          title: 'Average Measurements',
          description: 'Create a spatial average from multiple measurement positions. Implements REW\'s averaging methods: RMS (incoherent, recommended for spatial averaging), Vector (coherent, requires phase data), or hybrid methods. Useful for multi-position room calibration.',
          inputSchema: inputSchemaOf(AveragingInputSchema),
          annotations: annotate('Average Measurements', ADDS_TO_STORE)
        },
        {
          name: 'rew_analyze_room',
          title: 'Unified Room Analysis',
          description: 'Comprehensive room analysis combining peaks/nulls, room modes, sub integration, and L/R symmetry. Returns top 5 prioritized recommendations based on fixability-first scoring (60% fixability + 40% severity). Automatically handles missing optional inputs.',
          inputSchema: inputSchemaOf(AnalyzeRoomInputSchema),
          annotations: annotate('Unified Room Analysis', READ_ONLY)
        },
        {
          name: 'rew_api_connect',
          title: 'Connect to REW API',
          description: 'Connect to a running REW instance\'s REST API. REW must be launched with -api flag or have API enabled in preferences. Default port is 4735.',
          inputSchema: inputSchemaOf(ApiConnectInputSchema),
          annotations: annotate('Connect to REW API', READ_ONLY)
        },
        {
          name: 'rew_api_list_measurements',
          title: 'List REW Measurements',
          description: 'List all measurements available in the connected REW instance. Requires prior connection via rew_api_connect.',
          inputSchema: inputSchemaOf(ApiListMeasurementsInputSchema),
          annotations: annotate('List REW Measurements', READ_ONLY)
        },
        {
          name: 'rew_api_get_measurement',
          title: 'Get REW Measurement',
          description: 'Fetch a measurement directly from REW via API. Use UUID (not index) to identify measurements, as indices shift when measurements are added/removed.',
          inputSchema: inputSchemaOf(ApiGetMeasurementInputSchema),
          annotations: annotate('Get REW Measurement', ADDS_TO_STORE)
        },
        {
          name: 'rew_compare_to_target',
          title: 'Compare to Target Curve',
          description: 'Compare a measurement against a target response curve. Supports flat, REW room curve (LF rise + HF fall), Harman curve, or custom curves. Provides deviation statistics and recommendations.',
          inputSchema: inputSchemaOf(TargetCompareInputSchema),
          annotations: annotate('Compare to Target Curve', READ_ONLY)
        },
        // Remote measurement tools
        {
          name: 'rew_api_measure',
          title: 'Control REW Measurements',
          description: 'Control REW measurements via API. Actions: status (get config), sweep (trigger measurement), spl (sends the same REW command, SPL, so it also plays a measurement sweep), cancel, configure, protection, playback_mode, measurement_mode. Sweep length is a REW length string (64k to 4M). Note: Automated sweep measurements require REW Pro license; a refusal says so. Plays sound: annotated for sweep and spl. ' + CAP,
          inputSchema: inputSchemaOf(ApiMeasureInputSchema),
          annotations: annotate('Control REW Measurements', PLAYS_SOUND)
        },
        {
          name: 'rew_api_audio',
          title: 'Configure REW Audio',
          description: 'Configure REW audio devices via API. Actions: status, list_devices, set_input, set_output, set_sample_rate, get_channels, set_input_channel (channel), set_output_mapping (mapping), get_output_cal. Use to select measurement mic and output device. Annotated for its set actions, which change REW\'s devices, sample rate and channels.',
          inputSchema: inputSchemaOf(ApiAudioInputSchema),
          annotations: annotate('Configure REW Audio', CHANGES_REW_SETTING)
        },
        {
          name: 'rew_api_generator',
          title: 'Control REW Signal Generator',
          description: 'Control REW signal generator via API. Generate test tones, pink noise, sweeps. Actions: status, start, stop, set_signal, set_level, set_frequency, list_signals. set_signal takes a REW signal id from list_signals, e.g. pinknoise. Plays sound: start plays the current signal until stop; annotated for start. ' + CAP,
          inputSchema: inputSchemaOf(ApiGeneratorInputSchema),
          annotations: annotate('Control REW Signal Generator', PLAYS_SOUND)
        },
        {
          name: 'rew_api_spl_meter',
          title: 'Control REW SPL Meter',
          description: 'Control REW SPL meter via API for live level monitoring. Supports A/C/Z weighting, Slow/Fast response. Actions: start, stop, read, configure. Meters 2-4 need REW Pro. Annotated for start, stop and configure, which change the meter\'s state.',
          inputSchema: inputSchemaOf(ApiSPLMeterInputSchema),
          annotations: annotate('Control REW SPL Meter', CHANGES_REW_SETTING)
        },
        {
          name: 'rew_api_measure_workflow',
          title: 'REW Measurement Workflow',
          description: 'Complete measurement workflow orchestration. Actions: setup (auto-configure devices), check_levels (verify signal chain), calibrate_level (target SPL), measure (single sweep), measure_sequence (several sweeps, e.g. multi-position; it does not switch REW\'s output between speakers), get_status (devices and measurement count). Handles device selection, blocking mode, and result retrieval automatically. Note: Sweep measurements require REW Pro license. Plays sound: check_levels, calibrate_level, measure and measure_sequence play noise or sweeps; annotated for them. ' + CAP,
          inputSchema: inputSchemaOf(ApiMeasureWorkflowInputSchema),
          annotations: annotate('REW Measurement Workflow', PLAYS_SOUND)
        },
        {
          name: 'rew_api_calibrate_spl',
          title: 'Calibrate Monitor SPL',
          description: 'Semi-automated monitor level calibration workflow. Actions: start (play pink noise + start SPL meter), check (read current SPL + get adjustment guidance), stop (end calibration). Guides user to target SPL (default: 85 dB broadcast reference) with configurable tolerance. Plays sound: start plays pink noise at -20 dBFS until stop; annotated for start. ' + CAP,
          inputSchema: inputSchemaOf(ApiCalibrateSPLInputSchema),
          annotations: annotate('Calibrate Monitor SPL', PLAYS_SOUND)
        },
        {
          name: 'rew_api_check_levels',
          title: 'Check REW Input Levels',
          description: 'Check input levels for mic gain calibration. Reads RMS/peak dBFS and provides zone-based feedback (Clipping, Hot, Optimal, Low, Very Low) with adjustment guidance; a quiet reading while the REW generator is not playing is the noise floor (No Test Signal). Blocks measurement for clipping or very low conditions. Starts and stops REW\'s input level monitor; plays nothing.',
          inputSchema: inputSchemaOf(ApiCheckLevelsInputSchema),
          annotations: annotate('Check REW Input Levels', CHANGES_REW_SETTING)
        },
        {
          name: 'rew_api_measurement_session',
          title: 'Measurement Session Workflow',
          description: 'Automated L/R/Sub (or L/R, or one speaker) measurement workflow with session state. Without REW Pro use rew_api_capture, which shares these sessions. Actions: start_session (create new), measure (trigger measurement), get_status (check progress), stop_session (end). Sessions persist across tool calls and can be resumed. REW Pro license required for automated measurements. Plays sound: measure plays a measurement sweep; annotated for it. ' + CAP,
          inputSchema: inputSchemaOf(ApiMeasurementSessionInputSchema),
          annotations: annotate('Measurement Session Workflow', PLAYS_SOUND)
        },
        {
          name: 'rew_api_capture',
          title: 'Guided Manual Capture',
          description: 'Capture a measurement the user takes by pressing Measure in REW. Works with free REW (no Pro licence): it only reads REW, and plays nothing. Actions: arm (note what REW holds; starts a session for left/right/sub, left/right or one speaker), wait (find the measurement that appeared), confirm (the user says which speaker played; it is fetched with its impulse response and recorded), cancel. Call arm, ask the user to press Measure, call wait, ask which speaker they heard, then confirm. Nothing is recorded from a guess.',
          inputSchema: inputSchemaOf(ApiCaptureInputSchema),
          annotations: annotate('Guided Manual Capture', ADDS_TO_STORE)
        },
        {
          name: 'rew_checkup',
          title: 'Room Checkup',
          description: 'Start here after measuring. One call over a capture session, or the left/right/mono/sub measurements given: peaks and nulls (20-500 Hz), decay, early reflections, left against right and sub integration, merged into one short list, most severe first, with graded candidate causes and what could not be assessed. Each finding is from the same analysis the detailed tools run; details names those calls.',
          inputSchema: inputSchemaOf(CheckupInputSchema),
          annotations: annotate('Room Checkup', ADDS_TO_STORE)
        },
        {
          name: 'rew_demo_room',
          title: 'Demo Room',
          description: 'Try the tools without REW or a microphone: loads left and right of a computed room, with its size and positions. A speaker can be moved or the room treated, and the change validated. Synthetic, never a measurement; every result made from it says so.',
          inputSchema: inputSchemaOf(DemoRoomInputSchema),
          annotations: annotate('Demo Room', ADDS_TO_STORE)
        },
        {
          name: 'rew_notebook',
          title: 'Room Notebook',
          description: `Keep a room's history across restarts, on the user's own disk. Off unless ${NOTEBOOK_DIR_ENV} is set in the server's environment. Actions: list_rooms, open (what was measured, changed, planned and found, to continue), save_measurement (with the layout it was taken in, which belongs to it alone), load_measurements (back into this server), save_layout (the room and positions as they are now, so later calls pass room_dimensions { saved: room }), log (a change, plan or note), record_verdict (run a rew_optimize_room validation and keep its result). Append-only: nothing is rewritten or deleted.`,
          inputSchema: inputSchemaOf(NotebookInputSchema),
          annotations: annotate('Room Notebook', ADDS_TO_STORE)
        },
        {
          name: 'rew_room_scan',
          title: 'Room Scan',
          description: 'Instead of asking the user to measure the room: read a phone scan of it (a PLY, OBJ or GLB mesh), find every flat surface and where it is, at any angle, and place the speakers and the microphone by clicking on them. Actions: import (reads the scan and writes a page next to it for the user to click on), place (turns the text that page made into room_dimensions for the analysis tools; save_as keeps it for later calls as { saved: name }). Reads the scan file; import writes one HTML page next to it; place writes only with save_as.',
          inputSchema: inputSchemaOf(RoomScanInputSchema),
          annotations: annotate('Room Scan', ADDS_TO_STORE)
        },
        {
          name: 'rew_optimize_room',
          title: 'Room Optimization Guidance',
          description: 'Get placement recommendations, validate adjustments, and track optimization progress. Actions: get_recommendation (next issue to fix), validate_adjustment (check if a change to a peak, null or balance helped), validate_treatment (check if decay shortened per octave band or early reflections weakened, by more than the readings scatter; with the change undone and measured again, whether it made the difference), propose_experiment (for a null that could be a boundary or a mode: the smallest speaker move that tells them apart, with each prediction stated first), evaluate_experiment (what the measurement after the move shows: moved as predicted, stayed, neither or both), check_progress (overall status: bass band range against a 3 dB max - min target, left/right balance, sub integration). One recommendation at a time for scientific approach.',
          inputSchema: inputSchemaOf(OptimizeRoomInputSchema),
          annotations: annotate('Room Optimization Guidance', READ_ONLY)
        },
        {
          name: 'rew_api_measurement_commands',
          title: 'Measurement Commands',
          description: 'Execute per-measurement commands via API. Actions: list_commands (get available commands for a measurement), execute (run a command on a measurement). Annotated for execute, whose commands (Invert, Smooth, Trim IR to windows, Scale IR, and others) change the measurement in place.',
          inputSchema: inputSchemaOf(ApiMeasurementCommandsInputSchema),
          annotations: annotate('Measurement Commands', DESTRUCTIVE_IN_REW)
        },
        {
          name: 'rew_api_measurement_eq',
          title: 'Measurement EQ',
          description: 'Manage per-measurement EQ settings via API. Actions: get_equaliser, set_equaliser, get_filters, set_filters, get_target, set_target, predicted_response, match_target. Annotated for set_filters and match_target, which replace the measurement\'s EQ filters.',
          inputSchema: inputSchemaOf(ApiMeasurementEQInputSchema),
          annotations: annotate('Measurement EQ', DESTRUCTIVE_IN_REW)
        },
        {
          name: 'rew_api_import',
          title: 'Import Measurements',
          description: 'Import measurement data into REW via API. Actions: frequency_response_file, frequency_response_data, impulse_response_file, impulse_response_data, rta_file, sweep_recording (needs stimulus_path and file_path). REW does not return the new measurement\'s UUID. Each import adds a measurement to REW.',
          inputSchema: inputSchemaOf(ApiImportInputSchema),
          annotations: annotate('Import Measurements', ADDS_TO_REW)
        },
        {
          name: 'rew_api_eq',
          title: 'EQ Management',
          description: 'Manage global EQ defaults and settings via API. Actions: list_equalisers, list_manufacturers, get_defaults, set_defaults (equaliser, target_settings, target_level, room_curve_settings), get_house_curve, set_house_curve (a file path). Annotated for set_defaults and set_house_curve, which change REW\'s EQ defaults.',
          inputSchema: inputSchemaOf(ApiEQInputSchema),
          annotations: annotate('EQ Management', CHANGES_REW_SETTING)
        },
        {
          name: 'rew_api_groups',
          title: 'Measurement Groups',
          description: 'Manage measurement groups via API. Actions: list, create, get, update, delete, list_measurements, add_measurement. REW 0.9.9 cannot remove a measurement from a group. Annotated for delete, which deletes a group.',
          inputSchema: inputSchemaOf(ApiGroupsInputSchema),
          annotations: annotate('Measurement Groups', DESTRUCTIVE_IN_REW)
        },
        {
          name: 'rew_api_rta',
          title: 'Real-Time Analyzer',
          description: 'Control REW Real-Time Analyzer via API. Actions: start, stop, capture, reset, configure, read_levels, read_captured, read_distortion. Annotated for start, stop, capture, reset and configure, which change the analyser\'s state; plays nothing.',
          inputSchema: inputSchemaOf(ApiRTAInputSchema),
          annotations: annotate('Real-Time Analyzer', CHANGES_REW_SETTING)
        }
      ])
    };
  });

  // Call tool handler
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const result = await callTool(name, args);
    if (!result) {
      // A tool that does not exist is a protocol error (MCP 2025-11-25, "Error Handling")
      throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${name}`);
    }
    return toCallToolResult(name, result);
  });
}
