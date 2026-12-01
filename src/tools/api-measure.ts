/**
 * Tool: rew_api_measure
 * 
 * Control REW measurements via API.
 * Note: Automated sweep measurements require REW Pro license.
 */

import { z } from 'zod';
import { getActiveApiClient } from './api-connect.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { ToolResponse } from '../types/index.js';
import { SWEEP_MEASURE_COMMAND, type SweepConfig } from '../api/schemas.js';
import {
  LevelCapError,
  MAX_LEVEL_ENV,
  DEFAULT_MAX_LEVEL_DBFS,
  assertLevelWithinCap,
  describeOutput,
  describeSweepDuration,
  levelCapDbfs,
  levelCapErrorResponse,
  verifyRewLevel,
  SWEEP_MAY_BE_PLAYING,
  type Playback
} from './level-cap.js';

// Input schema for measure commands
export const ApiMeasureInputSchema = z.object({
  action: z.enum(['status', 'sweep', 'spl', 'cancel', 'configure', 'protection', 'playback_mode', 'measurement_mode'])
    .describe('Measurement action to perform'),
  
  // Configuration options (for action: configure or sweep)
  config: z.object({
    level_db: z.number().min(-60).max(0).optional()
      .describe(`Measurement level in dBFS. Refused above the server's cap (${DEFAULT_MAX_LEVEL_DBFS} dBFS unless ${MAX_LEVEL_ENV} raises it)`),
    start_freq_hz: z.number().min(1).max(20000).optional()
      .describe('Sweep start frequency in Hz'),
    end_freq_hz: z.number().min(100).max(48000).optional()
      .describe('Sweep end frequency in Hz'),
    sweep_length: z.enum(['64k', '128k', '256k', '512k', '1M', '2M', '4M']).optional()
      .describe('Sweep length as REW names it ("64k" … "4M" samples)'),
    notes: z.string().optional()
      .describe('Notes to attach to the measurement'),
    name_prefix: z.string().optional()
      .describe('Base name for new measurements (REW measurement naming title)')
  }).optional()
    .describe('Measurement configuration options'),

  mode: z.string().optional()
    .describe('Mode value (for playback_mode or measurement_mode actions)'),

  protection_options: z.unknown().optional()
    .describe('Protection options (for protection action with set)')
});

export type ApiMeasureInput = z.infer<typeof ApiMeasureInputSchema>;

export interface ApiMeasureResult {
  action: string;
  success: boolean;
  message: string;
  current_config?: {
    level_db?: number;
    level_unit?: string;
    sweep_start_hz?: number;
    sweep_end_hz?: number;
    sweep_length?: string;
  };
  available_commands?: string[];
  pro_license_required?: boolean;
  protection_options?: unknown;
  playback_mode?: string;
  measurement_mode?: string;
  /** What a sweep played (sweep and spl): level, output and duration. */
  playback?: Playback;
}

/**
 * Execute API measure tool
 */
export async function executeApiMeasure(input: ApiMeasureInput): Promise<ToolResponse<ApiMeasureResult>> {
  try {
    const validated = ApiMeasureInputSchema.parse(input);
    const client = getActiveApiClient();

    if (!client) {
      return {
        status: 'error',
        error_type: 'connection_error',
        message: 'Not connected to REW API. Use rew_api_connect first.',
        suggestion: 'Call rew_api_connect to establish connection'
      };
    }

    switch (validated.action) {
      case 'status': {
        // Get current measurement status and configuration
        const [level, sweepConfig, commands] = await Promise.all([
          client.getMeasureLevel(),
          client.getSweepConfig(),
          client.getMeasureCommands()
        ]);

        return {
          status: 'success',
          data: {
            action: 'status',
            success: true,
            message: 'Measurement status retrieved',
            current_config: {
              level_db: level?.level,
              level_unit: level?.unit,
              sweep_start_hz: sweepConfig?.startFrequency,
              sweep_end_hz: sweepConfig?.endFrequency,
              sweep_length: sweepConfig?.length
            },
            available_commands: commands
          }
        };
      }

      case 'configure': {
        const config = validated.config;
        if (!config) {
          return {
            status: 'error',
            error_type: 'validation_error',
            message: 'Configuration options required for configure action',
            suggestion: 'Provide config object with level_db, start_freq_hz, etc.'
          };
        }

        const results: string[] = [];
        let allSucceeded = true;

        // Set level if provided
        if (config.level_db !== undefined) {
          assertLevelWithinCap(config.level_db, 'measurement sweep level');
          const levelSet = await client.setMeasureLevel(config.level_db, 'dBFS');
          if (!levelSet) allSucceeded = false;
          results.push(`Level: ${levelSet ? 'set' : 'failed'}`);
        }

        // Set sweep config if any freq params provided
        if (config.start_freq_hz !== undefined || config.end_freq_hz !== undefined || config.sweep_length !== undefined) {
          const sweepConfig: SweepConfig = {};
          if (config.start_freq_hz !== undefined) sweepConfig.startFrequency = config.start_freq_hz;
          if (config.end_freq_hz !== undefined) sweepConfig.endFrequency = config.end_freq_hz;
          if (config.sweep_length !== undefined) sweepConfig.length = config.sweep_length;

          const sweepSet = await client.setSweepConfig(sweepConfig);
          if (!sweepSet) allSucceeded = false;
          results.push(`Sweep config: ${sweepSet ? 'set' : 'failed'}`);
        }

        // Set notes if provided
        if (config.notes !== undefined) {
          const notesSet = await client.setMeasureNotes(config.notes);
          if (!notesSet) allSucceeded = false;
          results.push(`Notes: ${notesSet ? 'set' : 'failed'}`);
        }

        // Set naming prefix if provided
        if (config.name_prefix !== undefined && typeof client.setMeasureNaming === 'function') {
          const namingSet = await client.setMeasureNaming({ title: config.name_prefix });
          if (!namingSet) allSucceeded = false;
          results.push(`Name prefix: ${namingSet ? 'set' : 'failed'}`);
        }

        return {
          status: 'success',
          data: {
            action: 'configure',
            success: allSucceeded,
            message: `Configuration updated: ${results.join(', ')}`
          }
        };
      }

      // `spl` sends REW's "SPL" command, the same command as `sweep`
      // (SWEEP_MEASURE_COMMAND), so it also plays a measurement sweep.
      case 'sweep':
      case 'spl': {
        const action = validated.action;
        const config = action === 'sweep' ? validated.config : undefined;
        // Refuse a level above the cap before anything is sent to REW
        if (config?.level_db !== undefined) {
          assertLevelWithinCap(config.level_db, 'measurement sweep level');
        }
        if (config) {
          if (config.level_db !== undefined) {
            await client.setMeasureLevel(config.level_db, 'dBFS');
          }
          if (
            config.start_freq_hz !== undefined ||
            config.end_freq_hz !== undefined ||
            config.sweep_length !== undefined
          ) {
            const sweepConfig: SweepConfig = {};
            if (config.start_freq_hz !== undefined) sweepConfig.startFrequency = config.start_freq_hz;
            if (config.end_freq_hz !== undefined) sweepConfig.endFrequency = config.end_freq_hz;
            if (config.sweep_length !== undefined) sweepConfig.length = config.sweep_length;
            await client.setSweepConfig(sweepConfig);
          }
          if (config.notes !== undefined) {
            await client.setMeasureNotes(config.notes);
          }
          if (config.name_prefix !== undefined && typeof client.setMeasureNaming === 'function') {
            await client.setMeasureNaming({ title: config.name_prefix });
          }
        }

        // Read back the level REW will sweep at, whoever set it, and refuse above the cap
        const levelDbfs = await verifyRewLevel('measurement', () => client.getMeasureLevel());
        const playback: Playback = {
          level_dbfs: levelDbfs,
          cap_dbfs: levelCapDbfs(),
          output: await describeOutput(client),
          duration: await describeSweepDuration(client)
        };

        const result = await client.executeMeasureCommand(SWEEP_MEASURE_COMMAND);

        if (!result.success) {
          const said = result.message ? ` REW said: "${result.message}"` : '';
          return {
            status: 'success',
            data: {
              action,
              success: false,
              message: result.pro_license_required
                ? `Automated sweep measurements need a REW Pro upgrade licence; REW refused with HTTP ${result.status}.${said}`
                : `Measurement command failed: HTTP ${result.status}.${said}${result.status === 408 ? ` ${SWEEP_MAY_BE_PLAYING}` : ''}`,
              pro_license_required: result.pro_license_required,
              ...(result.status === 408 && { playback })
            }
          };
        }

        const started = result.status === 202
          ? 'Sweep measurement started (running asynchronously)'
          : 'Sweep measurement completed';
        return {
          status: 'success',
          data: {
            action,
            success: true,
            message: `${started}: ${playback.level_dbfs} dBFS on ${playback.output}, ${playback.duration}.`,
            playback
          }
        };
      }

      case 'cancel': {
        // Cancel current measurement
        const result = await client.executeMeasureCommand('Cancel');

        return {
          status: 'success',
          data: {
            action: 'cancel',
            success: result.success,
            message: result.success 
              ? 'Measurement cancelled'
              : 'No measurement to cancel or cancel failed'
          }
        };
      }

      case 'protection': {
        if (validated.protection_options !== undefined) {
          const success = await client.setMeasureProtectionOptions(validated.protection_options);

          return {
            status: 'success',
            data: {
              action: 'protection',
              success,
              message: success ? 'Protection options updated' : 'Failed to update protection options'
            }
          };
        }

        const protectionOptions = await client.getMeasureProtectionOptions();

        return {
          status: 'success',
          data: {
            action: 'protection',
            success: true,
            message: 'Protection options retrieved',
            protection_options: protectionOptions
          }
        };
      }

      case 'playback_mode': {
        if (validated.mode) {
          const success = await client.setMeasurePlaybackMode(validated.mode);

          return {
            status: 'success',
            data: {
              action: 'playback_mode',
              success,
              message: success
                ? `Playback mode set to: ${validated.mode}`
                : 'Failed to set playback mode'
            }
          };
        }

        const mode = await client.getMeasurePlaybackMode();

        return {
          status: 'success',
          data: {
            action: 'playback_mode',
            success: true,
            message: `Current playback mode: ${mode}`,
            playback_mode: mode
          }
        };
      }

      case 'measurement_mode': {
        if (validated.mode) {
          const success = await client.setMeasurementMode(validated.mode);

          return {
            status: 'success',
            data: {
              action: 'measurement_mode',
              success,
              message: success
                ? `Measurement mode set to: ${validated.mode}`
                : 'Failed to set measurement mode'
            }
          };
        }

        const mode = await client.getMeasurementMode();

        return {
          status: 'success',
          data: {
            action: 'measurement_mode',
            success: true,
            message: `Current measurement mode: ${mode}`,
            measurement_mode: mode
          }
        };
      }

      default:
        return {
          status: 'error',
          error_type: 'validation_error',
          message: `Unknown action: ${validated.action}`,
          suggestion: 'Use one of: status, sweep, spl, cancel, configure, protection, playback_mode, measurement_mode'
        };
    }

  } catch (error) {
    if (error instanceof LevelCapError) {
      return levelCapErrorResponse(error);
    }

    if (error instanceof z.ZodError) {
      return {
        status: 'error',
        error_type: 'validation_error',
        message: `Invalid input: ${error.errors.map(e => e.message).join(', ')}`,
        suggestion: 'Check input parameters'
      };
    }

    if (error instanceof REWApiError) {
      const suggestionMap: Record<string, string> = {
        'NOT_FOUND': 'Check REW application for errors',
        'CONNECTION_REFUSED': 'Ensure REW is running with API enabled. Check Preferences → API → Start',
        'TIMEOUT': 'REW took too long to respond. Check if REW is busy or frozen',
        'INTERNAL_ERROR': 'Check REW application for errors',
        'INVALID_RESPONSE': 'Check REW application for errors'
      };

      return {
        status: 'error',
        error_type: error.code.toLowerCase(),
        message: error.message,
        suggestion: suggestionMap[error.code] || 'Check REW application for errors'
      };
    }

    return {
      status: 'error',
      error_type: 'internal_error',
      message: error instanceof Error ? error.message : 'Unknown error occurred',
      suggestion: 'Check REW API connection'
    };
  }
}
