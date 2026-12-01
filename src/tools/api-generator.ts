/**
 * Tool: rew_api_generator
 * 
 * Control REW's signal generator via API.
 * Useful for generating test tones, pink noise, sweeps, etc.
 */

import { z } from 'zod';
import { getActiveApiClient } from './api-connect.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { ToolResponse } from '../types/index.js';
import {
  LevelCapError,
  MAX_LEVEL_ENV,
  DEFAULT_MAX_LEVEL_DBFS,
  assertLevelWithinCap,
  describeOutput,
  levelCapDbfs,
  levelCapErrorResponse,
  verifyRewLevel,
  type Playback
} from './level-cap.js';

// Input schema
export const ApiGeneratorInputSchema = z.object({
  action: z.enum(['status', 'start', 'stop', 'set_signal', 'set_level', 'set_frequency', 'list_signals'])
    .describe('Generator action to perform'),
  
  signal: z.string().optional()
    .describe('REW signal id (for set_signal), as listed by list_signals, e.g. "pinknoise", "whitenoise", "sine", "logsweep"'),
  
  level_db: z.number().min(-60).max(0).optional()
    .describe(`Output level in dBFS (for set_level). Refused above the server's cap (${DEFAULT_MAX_LEVEL_DBFS} dBFS unless ${MAX_LEVEL_ENV} raises it)`),
  
  frequency_hz: z.number().min(20).max(20000).optional()
    .describe('Frequency in Hz (for set_frequency, applies to tone signals)')
});

export type ApiGeneratorInput = z.infer<typeof ApiGeneratorInputSchema>;

export interface ApiGeneratorResult {
  action: string;
  success: boolean;
  message: string;
  generator_status?: {
    enabled: boolean;
    playing: boolean;
    signal?: string;
    level_db?: number;
    frequency_hz?: number;
  };
  available_signals?: string[];
  available_commands?: string[];
  /** What start played: level, output and duration. */
  playback?: Playback;
}

/**
 * Execute API generator tool
 */
export async function executeApiGenerator(input: ApiGeneratorInput): Promise<ToolResponse<ApiGeneratorResult>> {
  try {
    const validated = ApiGeneratorInputSchema.parse(input);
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
        const [generatorStatus, frequency, commands] = await Promise.all([
          client.getGeneratorStatus(),
          client.getGeneratorFrequency(),
          client.getGeneratorCommands()
        ]);

        return {
          status: 'success',
          data: {
            action: 'status',
            success: true,
            message: `Generator signal: ${generatorStatus.signal}${generatorStatus.playing ? ' (playing)' : ''}`,
            generator_status: {
              enabled: generatorStatus.enabled,
              playing: generatorStatus.playing,
              signal: generatorStatus.signal,
              level_db: generatorStatus.level,
              frequency_hz: frequency
            },
            available_commands: commands
          }
        };
      }

      case 'list_signals': {
        const signals = await client.getGeneratorSignals();

        return {
          status: 'success',
          data: {
            action: 'list_signals',
            success: true,
            message: `${signals.length} signals available`,
            available_signals: signals
          }
        };
      }

      case 'start': {
        // Read back the level REW will play at, whoever set it, and refuse above the cap
        const levelDbfs = await verifyRewLevel('generator', () => client.getGeneratorLevel());
        const signal = await Promise.resolve().then(() => client.getGeneratorSignal()).catch(() => '');
        const playback: Playback = {
          level_dbfs: levelDbfs,
          cap_dbfs: levelCapDbfs(),
          output: await describeOutput(client),
          duration: 'until stopped with rew_api_generator action stop, or until this server closes'
        };

        // REW API uses "Play" command for generator
        const success = await client.executeGeneratorCommand('Play');

        return {
          status: 'success',
          data: {
            action: 'start',
            success,
            message: success
              ? `Generator playing${signal ? ` ${signal}` : ''} at ${levelDbfs} dBFS on ${playback.output}, until stopped with action stop or until this server closes.`
              : 'Failed to start generator',
            playback
          }
        };
      }

      case 'stop': {
        // REW API uses "Stop" command for generator
        const success = await client.executeGeneratorCommand('Stop');

        return {
          status: 'success',
          data: {
            action: 'stop',
            success,
            message: success ? 'Generator stopped' : 'Failed to stop generator'
          }
        };
      }

      case 'set_signal': {
        if (!validated.signal) {
          return {
            status: 'error',
            error_type: 'validation_error',
            message: 'Signal type required for set_signal action',
            suggestion: 'Use action: list_signals to see available signal types'
          };
        }

        const success = await client.setGeneratorSignal(validated.signal);

        return {
          status: 'success',
          data: {
            action: 'set_signal',
            success,
            message: success 
              ? `Signal set to: ${validated.signal}`
              : `Failed to set signal. Check signal name is correct.`
          }
        };
      }

      case 'set_level': {
        if (validated.level_db === undefined) {
          return {
            status: 'error',
            error_type: 'validation_error',
            message: 'Level required for set_level action',
            suggestion: `Provide level_db between -60 and the cap (${levelCapDbfs()} dBFS)`
          };
        }

        assertLevelWithinCap(validated.level_db, 'generator level');
        const success = await client.setGeneratorLevel(validated.level_db, 'dBFS');

        return {
          status: 'success',
          data: {
            action: 'set_level',
            success,
            message: success 
              ? `Level set to: ${validated.level_db} dBFS`
              : `Failed to set level`
          }
        };
      }

      case 'set_frequency': {
        if (validated.frequency_hz === undefined) {
          return {
            status: 'error',
            error_type: 'validation_error',
            message: 'Frequency required for set_frequency action',
            suggestion: 'Provide frequency_hz between 20 and 20000'
          };
        }

        const success = await client.setGeneratorFrequency(validated.frequency_hz);

        return {
          status: 'success',
          data: {
            action: 'set_frequency',
            success,
            message: success 
              ? `Frequency set to: ${validated.frequency_hz} Hz`
              : `Failed to set frequency. Current signal may not support frequency setting.`
          }
        };
      }

      default:
        return {
          status: 'error',
          error_type: 'validation_error',
          message: `Unknown action: ${validated.action}`,
          suggestion: 'Use one of: status, start, stop, set_signal, set_level, set_frequency, list_signals'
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
