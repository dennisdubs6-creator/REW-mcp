/**
 * Tool: rew_api_spl_meter
 * 
 * Control REW's SPL meter via API.
 * Useful for live level monitoring with various weightings (A, C, Z).
 */

import { z } from 'zod';
import type { REWApiClient } from '../api/rew-client.js';
import type { ToolResponse } from '../types/index.js';
import { defineRewTool } from './runner.js';

// Input schema
export const ApiSPLMeterInputSchema = z.object({
  action: z.enum(['start', 'stop', 'read', 'configure', 'list_meters'])
    .describe('SPL meter action to perform'),

  meter_id: z.number().int().min(1).default(1)
    .describe('SPL meter ID (starts at 1)'),
  
  config: z.object({
    mode: z.enum(['SPL', 'Leq', 'SEL']).optional()
      .describe('Display mode'),
    weighting: z.enum(['A', 'C', 'Z']).optional()
      .describe('Frequency weighting (A=human hearing, C=flat low freq, Z=unweighted)'),
    filter: z.enum(['Slow', 'Fast', 'Impulse']).optional()
      .describe('Time weighting filter')
  }).optional()
    .describe('SPL meter configuration')
});

export type ApiSPLMeterInput = z.infer<typeof ApiSPLMeterInputSchema>;

export interface ApiSPLMeterResult {
  action: string;
  success: boolean;
  message: string;
  meter_id: number;
  levels?: {
    spl_db: number;
    leq_db: number;
    sel_db: number;
    weighting: string;
    filter: string;
    elapsed_time_s?: number;
  };
  config?: {
    mode?: string;
    weighting?: string;
    filter?: string;
  };
  meters?: unknown[];
}

/**
 * Execute API SPL meter tool
 */
async function executeApiSPLMeter(input: ApiSPLMeterInput, client: REWApiClient): Promise<ToolResponse<ApiSPLMeterResult>> {
  const meterId = input.meter_id;

  switch (input.action) {
    case 'list_meters': {
      const meters = await client.getSPLMeters();

      return {
        status: 'success',
        data: {
          action: 'list_meters',
          success: true,
          message: `${Array.isArray(meters) ? meters.length : 0} SPL meters available`,
          meter_id: meterId,
          meters: Array.isArray(meters) ? meters : []
        }
      };
    }

    case 'start': {
      // Configure first if config provided
      if (input.config) {
        await client.setSPLMeterConfig(meterId, input.config);
      }

      const success = await client.executeSPLMeterCommand(meterId, 'Start');

      return {
        status: 'success',
        data: {
          action: 'start',
          success,
          message: success 
            ? `SPL meter ${meterId} started`
            : `Failed to start SPL meter ${meterId}`,
          meter_id: meterId
        }
      };
    }

    case 'stop': {
      const success = await client.executeSPLMeterCommand(meterId, 'Stop');

      return {
        status: 'success',
        data: {
          action: 'stop',
          success,
          message: success 
            ? `SPL meter ${meterId} stopped`
            : `Failed to stop SPL meter ${meterId}`,
          meter_id: meterId
        }
      };
    }

    case 'read': {
      const levels = await client.getSPLMeterLevels(meterId);

      if (!levels) {
        return {
          status: 'success',
          data: {
            action: 'read',
            success: false,
            message: `Failed to read SPL meter ${meterId}. Meter may not be running.`,
            meter_id: meterId
          }
        };
      }

      return {
        status: 'success',
        data: {
          action: 'read',
          success: true,
          message: `SPL: ${levels.spl.toFixed(1)} dB${levels.weighting}`,
          meter_id: meterId,
          levels: {
            spl_db: levels.spl,
            leq_db: levels.leq,
            sel_db: levels.sel,
            weighting: levels.weighting,
            filter: levels.filter
          }
        }
      };
    }

    case 'configure': {
      if (!input.config) {
        // Just read current config
        const config = await client.getSPLMeterConfig(meterId);

        return {
          status: 'success',
          data: {
            action: 'configure',
            success: true,
            message: 'Current SPL meter configuration',
            meter_id: meterId,
            config: config || {}
          }
        };
      }

      const success = await client.setSPLMeterConfig(meterId, input.config);

      return {
        status: 'success',
        data: {
          action: 'configure',
          success,
          message: success 
            ? `SPL meter ${meterId} configured`
            : `Failed to configure SPL meter ${meterId}`,
          meter_id: meterId,
          config: input.config
        }
      };
    }
  }
}

export const apiSplMeterTool = defineRewTool({
  name: 'rew_api_spl_meter',
  title: 'Control REW SPL Meter',
  description: 'Control REW SPL meter via API for live level monitoring. Supports A/C/Z weighting, Slow/Fast/Impulse response. Actions: start, stop, read, configure.',
  inputSchema: ApiSPLMeterInputSchema,
  handler: executeApiSPLMeter
});
