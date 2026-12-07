/**
 * Tool: rew_api_measurement_commands
 *
 * Execute per-measurement commands via API.
 * Useful for running processing operations on individual measurements.
 */

import { z } from 'zod';
import type { REWApiClient } from '../api/rew-client.js';
import type { ToolResponse } from '../types/index.js';
import { defineRewTool } from './runner.js';

// Input schema
export const ApiMeasurementCommandsInputSchema = z.object({
  action: z.enum(['list_commands', 'execute'])
    .describe('Action to perform'),

  measurement_uuid: z.string()
    .describe('UUID of the measurement'),

  command: z.string().optional()
    .describe('Command to execute (for execute action)'),

  parameters: z.array(z.string()).optional()
    .describe('Parameters for the command (for execute action)')
});

export type ApiMeasurementCommandsInput = z.infer<typeof ApiMeasurementCommandsInputSchema>;

export interface ApiMeasurementCommandsResult {
  action: string;
  success: boolean;
  message: string;
  measurement_uuid: string;
  available_commands?: string[];
  command_result?: unknown;
}

/**
 * Execute API measurement commands tool
 */
async function executeApiMeasurementCommands(input: ApiMeasurementCommandsInput, client: REWApiClient): Promise<ToolResponse<ApiMeasurementCommandsResult>> {
  switch (input.action) {
    case 'list_commands': {
      const commands = await client.getMeasurementCommands(input.measurement_uuid);

      return {
        status: 'success',
        data: {
          action: 'list_commands',
          success: true,
          message: `${commands.length} commands available for measurement`,
          measurement_uuid: input.measurement_uuid,
          available_commands: commands
        }
      };
    }

    case 'execute': {
      if (!input.command) {
        return {
          status: 'error',
          error_type: 'validation_error',
          message: 'Command required for execute action',
          suggestion: 'Use action: list_commands to see available commands'
        };
      }

      const result = await client.executeMeasurementCommand(
        input.measurement_uuid,
        input.command,
        input.parameters
      );

      return {
        status: 'success',
        data: {
          action: 'execute',
          success: result.success,
          message: result.success
            ? `Command "${input.command}" executed successfully`
            : `Command "${input.command}" failed: HTTP ${result.status}`,
          measurement_uuid: input.measurement_uuid,
          command_result: result.data
        }
      };
    }
  }
}

export const apiMeasurementCommandsTool = defineRewTool({
  name: 'rew_api_measurement_commands',
  title: 'Measurement Commands',
  description: 'Execute per-measurement commands via API. Actions: list_commands (get available commands for a measurement), execute (run a command on a measurement).',
  inputSchema: ApiMeasurementCommandsInputSchema,
  handler: executeApiMeasurementCommands
});
