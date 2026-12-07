/**
 * Tool Registration
 *
 * Registers all REW MCP tools with the server.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import { zodToJsonSchema } from 'zod-to-json-schema';

import { runTool, type Tool } from './runner.js';
import { ingestTool } from './ingest.js';
import { compareTool } from './compare.js';
import { roomModesTool } from './room-modes.js';
import { decayTool } from './decay.js';
import { impulseTool } from './impulse.js';
import { glmInterpretTool } from './glm-interpret.js';
import { averagingTool } from './averaging.js';
import { apiConnectTool } from './api-connect.js';
import { apiListMeasurementsTool } from './api-list-measurements.js';
import { apiGetMeasurementTool } from './api-get-measurement.js';
import { targetCompareTool } from './target-compare.js';
import { apiMeasureTool } from './api-measure.js';
import { apiAudioTool } from './api-audio.js';
import { apiGeneratorTool } from './api-generator.js';
import { apiSplMeterTool } from './api-spl-meter.js';
import { apiMeasureWorkflowTool } from './api-measure-workflow.js';
import { apiCalibrateSplTool } from './api-calibrate-spl.js';
import { apiCheckLevelsTool } from './api-check-levels.js';
import { apiMeasurementSessionTool } from './api-measurement-session.js';
import { analyzeRoomTool } from './analyze-room.js';
import { optimizeRoomTool } from './optimize-room.js';
import { apiMeasurementCommandsTool } from './api-measurement-commands.js';
import { apiMeasurementEqTool } from './api-measurement-eq.js';
import { apiImportTool } from './api-import.js';
import { apiEqTool } from './api-eq.js';
import { apiGroupsTool } from './api-groups.js';
import { apiRtaTool } from './api-rta.js';

export const tools: Tool[] = [
  ingestTool,
  compareTool,
  roomModesTool,
  decayTool,
  impulseTool,
  glmInterpretTool,
  averagingTool,
  apiConnectTool,
  apiListMeasurementsTool,
  apiGetMeasurementTool,
  targetCompareTool,
  apiMeasureTool,
  apiAudioTool,
  apiGeneratorTool,
  apiSplMeterTool,
  apiMeasureWorkflowTool,
  apiCalibrateSplTool,
  apiCheckLevelsTool,
  apiMeasurementSessionTool,
  analyzeRoomTool,
  optimizeRoomTool,
  apiMeasurementCommandsTool,
  apiMeasurementEqTool,
  apiImportTool,
  apiEqTool,
  apiGroupsTool,
  apiRtaTool
];

const toolsByName = new Map(tools.map(tool => [tool.name, tool]));

/**
 * Register all tools with the MCP server
 */
export function registerTools(server: Server): void {
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map(({ name, title, description, inputSchema }) => ({
      name,
      title,
      description,
      inputSchema: zodToJsonSchema(inputSchema)
    }))
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;

    // Per MCP spec an unknown tool is a protocol error, not a tool execution error
    const tool = toolsByName.get(name);
    if (!tool) {
      throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${name}`);
    }

    const result = await runTool(tool, args);

    return {
      content: [{
        type: 'text',
        text: JSON.stringify(result.status === 'success' ? result.data : result)
      }],
      isError: result.status === 'error'
    };
  });
}
