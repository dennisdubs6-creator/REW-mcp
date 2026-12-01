/**
 * What the web app's page can ask the server: which measurements it holds, a
 * curve to draw, the layouts saved in the room notebook, and a short list of
 * tools.
 *
 * It adds no analysis. A tool called from the page runs through `callTool`,
 * the same function the MCP handler uses, on the same store: the page and the
 * assistant read the same result.
 */

import { callTool } from '../tools/index.js';
import { getActiveApiClient } from '../tools/api-connect.js';
import { RoomDimensionsInputSchema } from '../tools/room-dimensions.js';
import { measurementStore, measurementNotFound } from '../store/measurement.js';
import { NotebookError, latestLayout, listRooms, notebookRoot } from '../notebook/notebook.js';
import { SERVER_INFO } from '../server.js';
import { DISPLAY_SMOOTHINGS, displayCurve } from './display-curve.js';
import type { StoredMeasurement, ToolResponse } from '../types/index.js';
import type { CheckupResult } from '../tools/checkup.js';
import type { DemoRoomResult } from '../tools/demo-room.js';
import type { ApiConnectResult } from '../tools/api-connect.js';
import type { ApiListMeasurementsResult } from '../tools/api-list-measurements.js';
import type { ValidateAdjustmentResult } from '../tools/optimize-room.js';
import type {
  CheckupView,
  ConnectView,
  DemoRoomView,
  DisplaySmoothing,
  RewListView,
  RoomInput,
  ToolOutcome,
  ValidationView,
  WebCurve,
  WebLayout,
  WebLayouts,
  WebMeasurement,
  WebState,
  WebToolName
} from './client/wire.js';

/**
 * The tools the page may call: the ones its controls use, and of
 * `rew_optimize_room` only {@link WEB_OPTIMIZE_ACTION}. None plays sound,
 * changes REW or writes to disk. Every other tool stays with the assistant,
 * whose client asks before it runs one that does.
 */
export const WEB_TOOLS: readonly WebToolName[] = [
  'rew_demo_room',
  'rew_ingest_measurement',
  'rew_api_connect',
  'rew_api_list_measurements',
  'rew_api_get_measurement',
  'rew_checkup',
  'rew_optimize_room'
];

/** The one `rew_optimize_room` action the page has a control for. Every other action stays with the assistant. */
const WEB_OPTIMIZE_ACTION = 'validate_adjustment';

/** Fails to compile when a tool's result no longer has what the page reads from it. */
type Has<Result extends View, View> = Result;
export type PageReads = [
  Has<CheckupResult, CheckupView>,
  Has<DemoRoomResult, DemoRoomView>,
  Has<ApiConnectResult, ConnectView>,
  Has<ApiListMeasurementsResult, RewListView>,
  Has<ValidateAdjustmentResult, ValidationView>
];

function refused(error_type: string, message: string, suggestion?: string): ToolOutcome<never> {
  return { status: 'error', error_type, message, ...(suggestion !== undefined && { suggestion }) };
}

function summaryOf(m: StoredMeasurement): WebMeasurement {
  const name = m.rew_record?.title ?? m.parsed_file_metadata?.measurement_name;
  return {
    id: m.id,
    speaker_id: m.metadata.speaker_id,
    condition: m.metadata.condition,
    ...(name && { name }),
    loaded_at: m.timestamp,
    ...(m.rew_record?.measured_at && { measured_at: m.rew_record.measured_at }),
    synthetic: m.synthetic === true,
    ...(m.rew_uuid !== undefined && { rew_uuid: m.rew_uuid }),
    has_frequency_response: m.frequency_response.frequencies_hz.length > 0,
    has_impulse_response: m.impulse_response !== undefined,
    data_quality: m.data_quality.confidence
  };
}

/** What the server holds now. */
export function webState(withMcpServer: boolean): WebState {
  return {
    server: { name: SERVER_INFO.name, version: SERVER_INFO.version, with_mcp_server: withMcpServer },
    rew: { connected: getActiveApiClient()?.isConnected() === true },
    measurements: measurementStore.getAll().map(summaryOf)
  };
}

export function isDisplaySmoothing(value: string): value is DisplaySmoothing {
  return (DISPLAY_SMOOTHINGS as readonly string[]).includes(value);
}

/** The curve to draw for a stored measurement. */
export function webCurve(measurementId: string, smoothing: DisplaySmoothing): ToolOutcome<WebCurve> {
  const measurement = measurementStore.get(measurementId);
  if (!measurement) {
    const notFound = measurementNotFound(measurementId);
    return refused('measurement_not_found', notFound.message ?? 'Measurement not found');
  }
  return {
    status: 'success',
    data: { measurement_id: measurement.id, ...displayCurve(measurement.frequency_response, smoothing) }
  };
}

/** The layouts saved in the room notebook, newest first. Reads only. */
export function webLayouts(): WebLayouts {
  try {
    notebookRoot();
  } catch (error) {
    if (error instanceof NotebookError && error.problem === 'notebook_disabled') return { notebook: 'off', layouts: [] };
    return { notebook: 'unusable', problem: error instanceof Error ? error.message : String(error), layouts: [] };
  }
  const layouts: WebLayout[] = [];
  const unreadable: string[] = [];
  try {
    for (const room of listRooms()) {
      try {
        const saved = latestLayout(room);
        if (!saved) continue;
        // A layout is drawn and sent back as it is, so only one the tools would take is offered
        const layout = RoomDimensionsInputSchema.safeParse(saved.layout);
        if (!layout.success) {
          unreadable.push(room);
          continue;
        }
        layouts.push({ room, saved_at: saved.saved_at, source: saved.source, changes_since: saved.changes_since, layout: layout.data as RoomInput });
      } catch {
        unreadable.push(room);
      }
    }
  } catch (error) {
    return { notebook: 'unusable', problem: error instanceof Error ? error.message : String(error), layouts: [] };
  }
  layouts.sort((a, b) => b.saved_at.localeCompare(a.saved_at));
  return {
    notebook: 'on',
    ...(unreadable.length > 0 && { problem: `The saved layout of ${unreadable.join(', ')} could not be read` }),
    layouts
  };
}

export function isWebTool(name: string): name is WebToolName {
  return (WEB_TOOLS as readonly string[]).includes(name);
}

/** Run one of the page's tools. The answer is the tool's own, as the assistant would get it. */
export async function runWebTool(name: string, args: unknown): Promise<ToolOutcome<unknown>> {
  if (!isWebTool(name)) {
    return refused(
      'tool_not_available',
      `${name} is not available from the web app`,
      `The web app runs ${WEB_TOOLS.join(', ')}. Every other tool is reached through the assistant.`
    );
  }
  if (name === 'rew_optimize_room' && (args as { action?: unknown } | null)?.action !== WEB_OPTIMIZE_ACTION) {
    return refused(
      'tool_not_available',
      `From the web app, rew_optimize_room runs ${WEB_OPTIMIZE_ACTION} only`,
      'Every other action is reached through the assistant.'
    );
  }
  const result: ToolResponse<unknown> | undefined = await callTool(name, args);
  if (!result) return refused('tool_not_available', `${name} is not a tool of this server`);
  if (result.status === 'error') {
    return refused(result.error_type ?? 'internal_error', result.message ?? 'The tool reported an error', result.suggestion);
  }
  return { status: 'success', data: result.data };
}
