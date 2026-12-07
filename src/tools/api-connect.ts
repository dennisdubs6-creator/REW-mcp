/**
 * Tool: rew_api_connect
 * 
 * Connect to a running REW instance's REST API.
 * REW must be launched with -api flag or have API enabled in preferences.
 */

import { z } from 'zod';
import { createREWApiClient } from '../api/rew-client.js';
import { getActiveConnection, setActiveConnection } from '../api/connection.js';
import type { ToolResponse } from '../types/index.js';
import { tuiEventBus } from '../events/index.js';
import { defineTool } from './runner.js';

// Input schema
export const ApiConnectInputSchema = z.object({
  port: z.number().int().min(1025).max(65535).default(4735)
    .describe('REW API port (default 4735)'),
  timeout_ms: z.number().int().min(1000).max(60000).default(10000)
    .describe('Connection timeout in milliseconds'),
  host: z.string().default('127.0.0.1')
    .describe('Host address (default localhost)')
});

export type ApiConnectInput = z.infer<typeof ApiConnectInputSchema>;

export interface ApiConnectResult {
  status: 'connected' | 'error';
  rew_version?: string;
  measurements_available: number;
  api_capabilities: {
    pro_features: boolean;
    blocking_mode: boolean;
  };
  error_message?: string;
  diagnostics?: {
    server_responding: boolean;
    openapi_available: boolean;
    api_version?: string;
    tested_url: string;
  };
}

/**
 * Execute API connect tool
 */
async function executeApiConnect(input: ApiConnectInput): Promise<ToolResponse<ApiConnectResult>> {
  // Drop the existing connection, if any
  getActiveConnection()?.disconnect();
  setActiveConnection(null);

  const client = createREWApiClient({
    host: input.host,
    port: input.port,
    timeout: input.timeout_ms
  });

  const testedUrl = `http://${input.host}:${input.port}`;

  // First run a health check to get diagnostics
  const healthCheck = await client.healthCheck();

  // Attempt full connection
  const connectionStatus = await client.connect();

  if (!connectionStatus.connected) {
    return {
      status: 'success',
      data: {
        status: 'error',
        measurements_available: 0,
        api_capabilities: {
          pro_features: false,
          blocking_mode: false
        },
        error_message: connectionStatus.error_message || 'Failed to connect to REW API',
        diagnostics: {
          server_responding: healthCheck.server_responding,
          openapi_available: healthCheck.openapi_available,
          api_version: healthCheck.api_version,
          tested_url: testedUrl
        }
      }
    };
  }

  setActiveConnection(client);

  const connectResult = {
    status: 'success' as const,
    data: {
      status: 'connected' as const,
      rew_version: connectionStatus.rew_version,
      measurements_available: connectionStatus.measurements_available,
      api_capabilities: connectionStatus.api_capabilities,
      diagnostics: {
        server_responding: true,
        openapi_available: healthCheck.openapi_available,
        api_version: healthCheck.api_version,
        tested_url: testedUrl
      }
    }
  };

  tuiEventBus.emit('health:rew_connected', {
    rew_version: connectResult.data.rew_version,
    measurements_available: connectResult.data.measurements_available,
    api_capabilities: connectResult.data.api_capabilities,
    diagnostics: connectResult.data.diagnostics,
  });

  return connectResult;
}

export const apiConnectTool = defineTool({
  name: 'rew_api_connect',
  title: 'Connect to REW API',
  description: 'Connect to a running REW instance\'s REST API. REW must be launched with -api flag or have API enabled in preferences. Default port is 4735.',
  inputSchema: ApiConnectInputSchema,
  handler: executeApiConnect
});
