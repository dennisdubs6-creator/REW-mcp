/**
 * Tool runner
 *
 * Runs a tool descriptor: parses its input, hands REW tools the active
 * connection, and turns every failure into one error envelope.
 */

import { z } from 'zod';
import { getActiveConnection } from '../api/connection.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { REWApiClient } from '../api/rew-client.js';
import { tuiEventBus } from '../events/index.js';
import type { ToolResponse } from '../types/index.js';

interface ToolMeta<S extends z.ZodTypeAny> {
  name: string;
  title: string;
  description: string;
  inputSchema: S;
}

/** A tool descriptor. Build one with defineTool or defineRewTool; run it with runTool. */
export interface Tool<R = unknown> extends ToolMeta<z.ZodTypeAny> {
  invoke(args: unknown, client: REWApiClient | null): Promise<ToolResponse<R>>;
}

/** A tool that works on stored measurements and needs no REW connection. */
export function defineTool<S extends z.ZodTypeAny, R>(
  tool: ToolMeta<S> & { handler: (input: z.output<S>) => Promise<ToolResponse<R>> }
): Tool<R> {
  const { handler, ...meta } = tool;
  return {
    ...meta,
    invoke: async (args) => handler(meta.inputSchema.parse(args))
  };
}

/** A tool that talks to REW; its handler always receives a connected client. */
export function defineRewTool<S extends z.ZodTypeAny, R>(
  tool: ToolMeta<S> & { handler: (input: z.output<S>, client: REWApiClient) => Promise<ToolResponse<R>> }
): Tool<R> {
  const { handler, ...meta } = tool;
  return {
    ...meta,
    invoke: async (args, client) => {
      const input = meta.inputSchema.parse(args);
      if (!client?.isConnected()) {
        return {
          status: 'error',
          error_type: 'connection_error',
          message: 'Not connected to REW API. Use rew_api_connect first.',
          suggestion: 'Call rew_api_connect to establish connection'
        };
      }
      return handler(input, client);
    }
  };
}

const REW_ERROR_SUGGESTIONS: Record<string, string> = {
  NOT_FOUND: 'Check REW application for errors',
  CONNECTION_REFUSED: 'Ensure REW is running with API enabled. Check Preferences → API → Start',
  TIMEOUT: 'REW took too long to respond. Check if REW is busy or frozen',
  INTERNAL_ERROR: 'Check REW application for errors',
  INVALID_RESPONSE: 'Check REW application for errors'
};

function errorResponse(error: unknown): ToolResponse<never> {
  if (error instanceof z.ZodError) {
    const issues = error.errors.map(e => (e.path.length ? `${e.path.join('.')}: ${e.message}` : e.message));
    return {
      status: 'error',
      error_type: 'validation_error',
      message: `Invalid input: ${issues.join(', ')}`,
      suggestion: 'Check input parameters'
    };
  }

  if (error instanceof REWApiError) {
    tuiEventBus.emit('health:api_error', {
      code: error.code,
      httpStatus: error.httpStatus,
      message: error.message
    });
    return {
      status: 'error',
      error_type: error.code.toLowerCase(),
      message: error.message,
      suggestion: REW_ERROR_SUGGESTIONS[error.code] ?? 'Check REW application for errors'
    };
  }

  return {
    status: 'error',
    error_type: 'internal_error',
    message: error instanceof Error ? error.message : 'Unknown error occurred',
    suggestion: 'Check server logs for details'
  };
}

/** Run a tool. Never throws: every failure comes back as an error envelope. */
export async function runTool<R>(
  tool: Tool<R>,
  args: unknown,
  client: REWApiClient | null = getActiveConnection()
): Promise<ToolResponse<R>> {
  try {
    return await tool.invoke(args, client);
  } catch (error) {
    return errorResponse(error);
  }
}
