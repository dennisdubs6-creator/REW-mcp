/**
 * Tool: rew_api_list_measurements
 * 
 * List all measurements available in the connected REW instance.
 */

import { z } from 'zod';
import type { REWApiClient } from '../api/rew-client.js';
import type { ToolResponse } from '../types/index.js';
import { defineRewTool } from './runner.js';

// Input schema (no required parameters)
export const ApiListMeasurementsInputSchema = z.object({
  filter_type: z.enum(['all', 'frequency_response', 'impulse_response']).default('all')
    .describe('Filter by measurement type')
});

export type ApiListMeasurementsInput = z.infer<typeof ApiListMeasurementsInputSchema>;

export interface MeasurementListItem {
  uuid: string;
  name: string;
  index: number;
  type: string;
  has_ir: boolean;
  has_fr: boolean;
}

export interface ApiListMeasurementsResult {
  connected: boolean;
  measurement_count: number;
  measurements: MeasurementListItem[];
}

/**
 * Execute API list measurements tool
 */
async function executeApiListMeasurements(input: ApiListMeasurementsInput, client: REWApiClient): Promise<ToolResponse<ApiListMeasurementsResult>> {
  // List measurements
  const measurements = await client.listMeasurements();

  // Filter if requested
  let filteredMeasurements = measurements;
  if (input.filter_type === 'frequency_response') {
    filteredMeasurements = measurements.filter(m => m.has_fr);
  } else if (input.filter_type === 'impulse_response') {
    filteredMeasurements = measurements.filter(m => m.has_ir);
  }

  return {
    status: 'success',
    data: {
      connected: true,
      measurement_count: filteredMeasurements.length,
      measurements: filteredMeasurements
    }
  };
}

export const apiListMeasurementsTool = defineRewTool({
  name: 'rew_api_list_measurements',
  title: 'List REW Measurements',
  description: 'List all measurements available in the connected REW instance. Requires prior connection via rew_api_connect.',
  inputSchema: ApiListMeasurementsInputSchema,
  handler: executeApiListMeasurements
});
