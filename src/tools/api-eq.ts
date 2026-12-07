/**
 * Tool: rew_api_eq
 *
 * Manage global EQ defaults and settings via API.
 * Control equalisers, manufacturers, defaults, and house curve.
 */

import { z } from 'zod';
import type { REWApiClient } from '../api/rew-client.js';
import type { ToolResponse } from '../types/index.js';
import { defineRewTool } from './runner.js';

// Input schema
export const ApiEQInputSchema = z.object({
  action: z.enum([
    'list_equalisers', 'list_manufacturers',
    'get_defaults', 'set_defaults',
    'get_house_curve', 'set_house_curve'
  ]).describe('EQ management action to perform'),

  defaults: z.unknown().optional()
    .describe('EQ defaults configuration (for set_defaults)'),

  house_curve: z.unknown().optional()
    .describe('House curve configuration (for set_house_curve)')
});

export type ApiEQInput = z.infer<typeof ApiEQInputSchema>;

export interface ApiEQResult {
  action: string;
  success: boolean;
  message: string;
  equalisers?: unknown[];
  manufacturers?: string[];
  defaults?: unknown;
  house_curve?: unknown;
}

/**
 * Execute API EQ tool
 */
async function executeApiEQ(input: ApiEQInput, client: REWApiClient): Promise<ToolResponse<ApiEQResult>> {
  switch (input.action) {
    case 'list_equalisers': {
      const equalisers = await client.getEqualisers();

      return {
        status: 'success',
        data: {
          action: 'list_equalisers',
          success: true,
          message: `${Array.isArray(equalisers) ? equalisers.length : 0} equalisers available`,
          equalisers: Array.isArray(equalisers) ? equalisers : []
        }
      };
    }

    case 'list_manufacturers': {
      const manufacturers = await client.getEQManufacturers();

      return {
        status: 'success',
        data: {
          action: 'list_manufacturers',
          success: true,
          message: `${manufacturers.length} manufacturers available`,
          manufacturers
        }
      };
    }

    case 'get_defaults': {
      const defaults = await client.getEQDefaults();

      return {
        status: 'success',
        data: {
          action: 'get_defaults',
          success: true,
          message: 'EQ defaults retrieved',
          defaults
        }
      };
    }

    case 'set_defaults': {
      if (input.defaults === undefined) {
        return {
          status: 'error',
          error_type: 'validation_error',
          message: 'Defaults configuration required for set_defaults action',
          suggestion: 'Use action: get_defaults to see current configuration'
        };
      }

      const success = await client.setEQDefaults(input.defaults);

      return {
        status: 'success',
        data: {
          action: 'set_defaults',
          success,
          message: success ? 'EQ defaults updated' : 'Failed to update EQ defaults'
        }
      };
    }

    case 'get_house_curve': {
      const houseCurve = await client.getHouseCurve();

      return {
        status: 'success',
        data: {
          action: 'get_house_curve',
          success: true,
          message: 'House curve retrieved',
          house_curve: houseCurve
        }
      };
    }

    case 'set_house_curve': {
      if (input.house_curve === undefined) {
        return {
          status: 'error',
          error_type: 'validation_error',
          message: 'House curve configuration required for set_house_curve action',
          suggestion: 'Use action: get_house_curve to see current configuration'
        };
      }

      const success = await client.setHouseCurve(input.house_curve);

      return {
        status: 'success',
        data: {
          action: 'set_house_curve',
          success,
          message: success ? 'House curve updated' : 'Failed to update house curve'
        }
      };
    }
  }
}

export const apiEqTool = defineRewTool({
  name: 'rew_api_eq',
  title: 'EQ Management',
  description: 'Manage global EQ defaults and settings via API. Actions: list_equalisers, list_manufacturers, get_defaults, set_defaults, get_house_curve, set_house_curve.',
  inputSchema: ApiEQInputSchema,
  handler: executeApiEQ
});
