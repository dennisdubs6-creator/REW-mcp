/**
 * Tool: rew_api_import
 *
 * Import measurement data into REW via API.
 * Supports frequency response files/data, impulse response files/data, RTA files, and sweep recordings.
 */

import { z } from 'zod';
import type { REWApiClient } from '../api/rew-client.js';
import type { ToolResponse } from '../types/index.js';
import { defineRewTool } from './runner.js';

// Input schema
export const ApiImportInputSchema = z.object({
  action: z.enum([
    'frequency_response_file', 'frequency_response_data',
    'impulse_response_file', 'impulse_response_data',
    'rta_file', 'sweep_recording'
  ]).describe('Import action to perform'),

  file_path: z.string().optional()
    .describe('File path for file-based imports'),

  data: z.object({
    frequencies: z.array(z.number()).optional()
      .describe('Frequency array (for frequency_response_data)'),
    magnitudes: z.array(z.number()).optional()
      .describe('Magnitude array (for frequency_response_data)'),
    phases: z.array(z.number()).optional()
      .describe('Phase array (for frequency_response_data)'),
    samples: z.array(z.number()).optional()
      .describe('Sample array (for impulse_response_data)'),
    sample_rate: z.number().optional()
      .describe('Sample rate in Hz (for impulse_response_data)')
  }).optional()
    .describe('Data for data-based imports')
});

export type ApiImportInput = z.infer<typeof ApiImportInputSchema>;

export interface ApiImportResult {
  action: string;
  success: boolean;
  message: string;
  uuid?: string;
}

/**
 * Execute API import tool
 */
async function executeApiImport(input: ApiImportInput, client: REWApiClient): Promise<ToolResponse<ApiImportResult>> {
  switch (input.action) {
    case 'frequency_response_file': {
      if (!input.file_path) {
        return {
          status: 'error',
          error_type: 'validation_error',
          message: 'file_path required for frequency_response_file action',
          suggestion: 'Provide the path to a frequency response file'
        };
      }

      const result = await client.importFrequencyResponseFile(input.file_path);

      return {
        status: 'success',
        data: {
          action: 'frequency_response_file',
          success: result.success,
          message: result.success
            ? `Frequency response imported${result.uuid ? ` (UUID: ${result.uuid})` : ''}`
            : 'Failed to import frequency response file',
          uuid: result.uuid
        }
      };
    }

    case 'frequency_response_data': {
      if (!input.data?.frequencies || !input.data?.magnitudes) {
        return {
          status: 'error',
          error_type: 'validation_error',
          message: 'data.frequencies and data.magnitudes required for frequency_response_data action',
          suggestion: 'Provide arrays of frequencies and magnitudes'
        };
      }

      const result = await client.importFrequencyResponseData({
        frequencies: input.data.frequencies,
        magnitudes: input.data.magnitudes,
        phases: input.data.phases
      });

      return {
        status: 'success',
        data: {
          action: 'frequency_response_data',
          success: result.success,
          message: result.success
            ? `Frequency response data imported (${input.data.frequencies.length} points)${result.uuid ? ` UUID: ${result.uuid}` : ''}`
            : 'Failed to import frequency response data',
          uuid: result.uuid
        }
      };
    }

    case 'impulse_response_file': {
      if (!input.file_path) {
        return {
          status: 'error',
          error_type: 'validation_error',
          message: 'file_path required for impulse_response_file action',
          suggestion: 'Provide the path to an impulse response file'
        };
      }

      const result = await client.importImpulseResponseFile(input.file_path);

      return {
        status: 'success',
        data: {
          action: 'impulse_response_file',
          success: result.success,
          message: result.success
            ? `Impulse response imported${result.uuid ? ` (UUID: ${result.uuid})` : ''}`
            : 'Failed to import impulse response file',
          uuid: result.uuid
        }
      };
    }

    case 'impulse_response_data': {
      if (!input.data?.samples || !input.data?.sample_rate) {
        return {
          status: 'error',
          error_type: 'validation_error',
          message: 'data.samples and data.sample_rate required for impulse_response_data action',
          suggestion: 'Provide sample array and sample rate'
        };
      }

      const result = await client.importImpulseResponseData({
        samples: input.data.samples,
        sampleRate: input.data.sample_rate
      });

      return {
        status: 'success',
        data: {
          action: 'impulse_response_data',
          success: result.success,
          message: result.success
            ? `Impulse response data imported (${input.data.samples.length} samples @ ${input.data.sample_rate} Hz)${result.uuid ? ` UUID: ${result.uuid}` : ''}`
            : 'Failed to import impulse response data',
          uuid: result.uuid
        }
      };
    }

    case 'rta_file': {
      if (!input.file_path) {
        return {
          status: 'error',
          error_type: 'validation_error',
          message: 'file_path required for rta_file action',
          suggestion: 'Provide the path to an RTA file'
        };
      }

      const result = await client.importRTAFile(input.file_path);

      return {
        status: 'success',
        data: {
          action: 'rta_file',
          success: result.success,
          message: result.success
            ? 'RTA file imported'
            : 'Failed to import RTA file'
        }
      };
    }

    case 'sweep_recording': {
      if (!input.file_path) {
        return {
          status: 'error',
          error_type: 'validation_error',
          message: 'file_path required for sweep_recording action',
          suggestion: 'Provide the path to a sweep recording file'
        };
      }

      const result = await client.importSweepRecording(input.file_path);

      return {
        status: 'success',
        data: {
          action: 'sweep_recording',
          success: result.success,
          message: result.success
            ? `Sweep recording imported${result.uuid ? ` (UUID: ${result.uuid})` : ''}`
            : 'Failed to import sweep recording',
          uuid: result.uuid
        }
      };
    }
  }
}

export const apiImportTool = defineRewTool({
  name: 'rew_api_import',
  title: 'Import Measurements',
  description: 'Import measurement data into REW via API. Actions: frequency_response_file, frequency_response_data, impulse_response_file, impulse_response_data, rta_file, sweep_recording.',
  inputSchema: ApiImportInputSchema,
  handler: executeApiImport
});
