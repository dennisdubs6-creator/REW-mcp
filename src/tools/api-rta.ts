/**
 * Tool: rew_api_rta
 *
 * Control REW's Real-Time Analyzer (RTA) via API.
 * Start/stop the RTA, configure settings, and read captured data.
 */

import { z } from 'zod';
import type { REWApiClient } from '../api/rew-client.js';
import type { ToolResponse } from '../types/index.js';
import { defineRewTool } from './runner.js';

// Input schema
export const ApiRTAInputSchema = z.object({
  action: z.enum([
    'start', 'stop', 'capture', 'reset',
    'configure', 'read_levels', 'read_captured', 'read_distortion'
  ]).describe('RTA action to perform'),

  config: z.object({
    fft_size: z.number().optional()
      .describe('FFT size'),
    averaging: z.number().optional()
      .describe('Number of averages'),
    window: z.string().optional()
      .describe('Window function (e.g., "Hann", "Blackman-Harris")')
  }).optional()
    .describe('RTA configuration (for configure action)')
});

export type ApiRTAInput = z.infer<typeof ApiRTAInputSchema>;

export interface ApiRTAResult {
  action: string;
  success: boolean;
  message: string;
  available_commands?: string[];
  configuration?: unknown;
  levels?: unknown;
  captured_data?: unknown;
  distortion?: unknown;
}

/**
 * Execute API RTA tool
 */
async function executeApiRTA(input: ApiRTAInput, client: REWApiClient): Promise<ToolResponse<ApiRTAResult>> {
  switch (input.action) {
    case 'start': {
      const result = await client.executeRTACommand('Start');

      return {
        status: 'success',
        data: {
          action: 'start',
          success: result.success,
          message: result.success ? 'RTA started' : `Failed to start RTA: HTTP ${result.status}`
        }
      };
    }

    case 'stop': {
      const result = await client.executeRTACommand('Stop');

      return {
        status: 'success',
        data: {
          action: 'stop',
          success: result.success,
          message: result.success ? 'RTA stopped' : `Failed to stop RTA: HTTP ${result.status}`
        }
      };
    }

    case 'capture': {
      const result = await client.executeRTACommand('Capture');

      return {
        status: 'success',
        data: {
          action: 'capture',
          success: result.success,
          message: result.success ? 'RTA data captured' : `Failed to capture RTA data: HTTP ${result.status}`
        }
      };
    }

    case 'reset': {
      const result = await client.executeRTACommand('Reset');

      return {
        status: 'success',
        data: {
          action: 'reset',
          success: result.success,
          message: result.success ? 'RTA reset' : `Failed to reset RTA: HTTP ${result.status}`
        }
      };
    }

    case 'configure': {
      if (input.config) {
        const success = await client.setRTAConfiguration(input.config);

        return {
          status: 'success',
          data: {
            action: 'configure',
            success,
            message: success ? 'RTA configuration updated' : 'Failed to update RTA configuration',
            configuration: input.config
          }
        };
      }

      // No config provided — read current configuration
      const config = await client.getRTAConfiguration();

      return {
        status: 'success',
        data: {
          action: 'configure',
          success: true,
          message: 'Current RTA configuration',
          configuration: config
        }
      };
    }

    case 'read_levels': {
      const levels = await client.getRTALevels();

      return {
        status: 'success',
        data: {
          action: 'read_levels',
          success: true,
          message: 'RTA levels retrieved',
          levels
        }
      };
    }

    case 'read_captured': {
      const capturedData = await client.getRTACapturedData();

      return {
        status: 'success',
        data: {
          action: 'read_captured',
          success: true,
          message: 'RTA captured data retrieved',
          captured_data: capturedData
        }
      };
    }

    case 'read_distortion': {
      const distortion = await client.getRTADistortion();

      return {
        status: 'success',
        data: {
          action: 'read_distortion',
          success: true,
          message: 'RTA distortion data retrieved',
          distortion
        }
      };
    }
  }
}

export const apiRtaTool = defineRewTool({
  name: 'rew_api_rta',
  title: 'Real-Time Analyzer',
  description: 'Control REW Real-Time Analyzer via API. Actions: start, stop, capture, reset, configure, read_levels, read_captured, read_distortion.',
  inputSchema: ApiRTAInputSchema,
  handler: executeApiRTA
});
