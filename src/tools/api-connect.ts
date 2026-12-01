/**
 * Tool: rew_api_connect
 * 
 * Connect to a running REW instance's REST API.
 * REW must be launched with -api flag or have API enabled in preferences.
 */

import { z } from 'zod';
import { createREWApiClient, REWApiClient, rewHostProblem, urlHost } from '../api/rew-client.js';
import type { ToolResponse } from '../types/index.js';
import { tuiEventBus } from '../events/index.js';

// Input schema
export const ApiConnectInputSchema = z.object({
  port: z.number().int().min(1025).max(65535).default(4735)
    .describe('REW API port (default 4735)'),
  timeout_ms: z.number().int().min(1000).max(60000).default(10000)
    .describe('Connection timeout in milliseconds'),
  host: z.string().default('127.0.0.1')
    .superRefine((host, ctx) => {
      const problem = rewHostProblem(host);
      if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
    })
    .describe('Host address: 127.0.0.1 (default), localhost or ::1. Any other host needs REW_ALLOW_REMOTE_HOST=1 in the server environment')
});

export type ApiConnectInput = z.infer<typeof ApiConnectInputSchema>;

export interface ApiConnectResult {
  status: 'connected';
  rew_version?: string;
  measurements_available: number;
  api_capabilities: {
    pro_features: boolean;
    blocking_mode: boolean;
  };
  diagnostics?: {
    server_responding: boolean;
    openapi_available: boolean;
    api_version?: string;
    tested_url: string;
  };
}

// Store active client connection
let activeClient: REWApiClient | null = null;
/** Where {@link activeClient} is connected, and which attempt connected it. */
let activeUrl: string | undefined;
let activeAttempt = 0;
/** Attempts so far; a higher number is a newer call. */
let attempts = 0;

/**
 * Get the active API client (for use by other tools)
 */
export function getActiveApiClient(): REWApiClient | null {
  return activeClient;
}

/**
 * Execute API connect tool
 *
 * The new client stays local until it has connected, so a failed attempt
 * leaves a working connection alone, and it does not replace the client of a
 * newer attempt. A failed attempt at the connected REW itself ends that
 * connection: it no longer answers.
 */
export async function executeApiConnect(input: ApiConnectInput): Promise<ToolResponse<ApiConnectResult>> {
  try {
    // Validate input
    const validated = ApiConnectInputSchema.parse(input);

    const attempt = ++attempts;
    const candidate = createREWApiClient({
      host: validated.host,
      port: validated.port,
      timeout: validated.timeout_ms
    });

    const testedUrl = `http://${urlHost(validated.host)}:${validated.port}`;

    // First run a health check to get diagnostics
    const healthCheck = await candidate.healthCheck();

    // Attempt full connection
    const connectionStatus = await candidate.connect();

    if (!connectionStatus.connected) {
      // The REW that was connected is the one that did not answer, unless a newer attempt reached it since
      if (activeUrl === testedUrl && attempt > activeAttempt) {
        activeClient?.disconnect();
        activeClient = null;
        activeUrl = undefined;
      }
      const failure = connectionStatus.error_message || 'Failed to connect to REW API';
      return {
        status: 'error',
        error_type: 'connection_error',
        message: activeClient ? `${failure.replace(/\.?$/, '.')} The earlier connection to ${activeUrl} was left as it was.` : failure,
        suggestion: 'Start REW with its API enabled (Preferences → API → Start, or launch REW with -api), then connect again',
        details: {
          diagnostics: {
            server_responding: healthCheck.server_responding,
            openapi_available: healthCheck.openapi_available,
            api_version: healthCheck.api_version,
            tested_url: testedUrl
          }
        }
      };
    }

    if (attempt > activeAttempt) {
      activeClient?.disconnect();
      activeClient = candidate;
      activeUrl = testedUrl;
      activeAttempt = attempt;
    } else {
      // A newer attempt connected first; its client stays
      candidate.disconnect();
      if (activeUrl !== testedUrl) {
        return {
          status: 'error',
          error_type: 'superseded',
          message: `A newer rew_api_connect call connected to ${activeUrl} while this one was connecting to ${testedUrl}, so that connection is kept and this one was dropped.`,
          suggestion: `Nothing to do to use ${activeUrl}; call rew_api_connect again to switch to ${testedUrl}`
        };
      }
    }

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

  } catch (error) {
    if (error instanceof z.ZodError) {
      return {
        status: 'error',
        error_type: 'validation_error',
        message: `Invalid input: ${error.errors.map(e => e.message).join(', ')}`,
        suggestion: 'Check that port and timeout values are within valid ranges, and that host is 127.0.0.1, localhost or ::1 (or set REW_ALLOW_REMOTE_HOST=1 for another machine)'
      };
    }

    return {
      status: 'error',
      error_type: 'internal_error',
      message: error instanceof Error ? error.message : 'Unknown error occurred',
      suggestion: 'Check server logs for details'
    };
  }
}
