/**
 * Tool: rew_api_calibrate_spl
 *
 * Semi-automated SPL calibration workflow for monitor level setting.
 * Plays pink noise, reads SPL meter, guides user to target level.
 */

import { z } from 'zod';
import { getActiveApiClient } from './api-connect.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { ToolResponse } from '../types/index.js';
import { tuiEventBus } from '../events/index.js';
import { splReadingError } from './api-spl-meter.js';
import {
  LevelCapError,
  assertLevelWithinCap,
  describeOutput,
  levelCapDbfs,
  levelCapErrorResponse,
  verifyRewLevel,
  type Playback
} from './level-cap.js';

/** The pink-noise level calibration plays at, in dBFS. */
export const CALIBRATION_LEVEL_DBFS = -20;

/** The most one check advises raising the volume, dB: a reading that is wrong must not cost a speaker. */
const MAX_RAISE_PER_STEP_DB = 10;

// Input schema
export const ApiCalibrateSPLInputSchema = z.object({
  action: z.enum(['start', 'check', 'stop'])
    .describe('Calibration action: start (begin pink noise + SPL meter), check (read level + get guidance), stop (end calibration)'),

  target_spl: z.number().min(60).max(100).default(85)
    .describe('Target SPL in dB (default: 85 dB broadcast reference level)'),

  tolerance_db: z.number().min(0.1).max(5).default(1.0)
    .describe('Acceptable tolerance in dB (default: 1.0 dB for Class 2 professional)'),

  weighting: z.enum(['A', 'C', 'Z']).default('C')
    .describe('SPL meter weighting (default: C for full-range monitoring)'),

  meter_id: z.number().int().min(1).max(4).default(1)
    .describe('SPL meter ID (1-4, default: 1)')
});

export type ApiCalibrateSPLInput = z.infer<typeof ApiCalibrateSPLInputSchema>;

export interface ApiCalibrateSPLResult {
  action: string;
  success: boolean;
  message: string;
  calibration_status?: {
    current_spl?: number;
    target_spl: number;
    /** Distance to the target; not the step to take, see `advised_step_db`. */
    adjustment_db?: number;
    /** The volume change to make before the next check: 0 within tolerance, raised by at most MAX_RAISE_PER_STEP_DB. */
    advised_step_db?: number;
    within_tolerance: boolean;
    tolerance_db: number;
    weighting: string;
    guidance?: string;
  };
  /** What start played: level, output and duration. */
  playback?: Playback;
}

/**
 * Execute API calibrate SPL tool
 */
export async function executeApiCalibrateSPL(input: ApiCalibrateSPLInput): Promise<ToolResponse<ApiCalibrateSPLResult>> {
  try {
    const validated = ApiCalibrateSPLInputSchema.parse(input);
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
      case 'start': {
        // Refuse before anything is sent if the cap is below the calibration level
        assertLevelWithinCap(CALIBRATION_LEVEL_DBFS, 'calibration pink-noise level');

        // Step 1: Configure generator for pink noise at the calibration level
        const signalSet = await client.setGeneratorSignal('pinknoise');
        if (!signalSet) {
          return {
            status: 'error',
            error_type: 'api_error',
            message: 'Failed to set generator signal to pink noise (pinknoise)',
            suggestion: 'Check REW signal generator is available'
          };
        }

        const levelSet = await client.setGeneratorLevel(CALIBRATION_LEVEL_DBFS, 'dBFS');
        if (!levelSet) {
          return {
            status: 'error',
            error_type: 'api_error',
            message: 'Failed to set generator level',
            suggestion: 'Check REW signal generator is available'
          };
        }

        // Read back the level REW will play at and refuse above the cap
        const levelDbfs = await verifyRewLevel('generator', () => client.getGeneratorLevel());
        const playback: Playback = {
          level_dbfs: levelDbfs,
          cap_dbfs: levelCapDbfs(),
          output: await describeOutput(client),
          duration: 'until stopped with rew_api_calibrate_spl action stop, or until this server closes'
        };

        // Steps 2-6: start the generator, stabilize, configure and start the SPL meter.
        // On every failure or throw the generator is stopped before returning.
        let failure: ToolResponse<ApiCalibrateSPLResult> | undefined;
        let completed = false;
        try {
          // Step 2: Start generator
          const generatorStarted = await client.executeGeneratorCommand('Play');
          if (!generatorStarted) {
            failure = {
              status: 'error',
              error_type: 'api_error',
              message: 'Failed to start generator',
              suggestion: 'Check REW signal generator is available'
            };
          }

          // Step 3: Wait 2 seconds for stabilization
          if (!failure) await new Promise(resolve => setTimeout(resolve, 2000));

          // Step 4: Configure SPL meter
          if (!failure) {
            const meterConfigured = await client.setSPLMeterConfig(validated.meter_id, {
              weighting: validated.weighting,
              filter: 'Slow'
            });
            if (!meterConfigured) {
              failure = {
                status: 'error',
                error_type: 'api_error',
                message: 'Failed to configure SPL meter',
                suggestion: 'Check REW SPL meter is available'
              };
            }
          }

          // Step 5: Start SPL meter
          if (!failure) {
            const meterStarted = await client.executeSPLMeterCommand(validated.meter_id, 'Start');
            if (!meterStarted) {
              failure = {
                status: 'error',
                error_type: 'api_error',
                message: 'Failed to start SPL meter',
                suggestion: 'Check REW SPL meter is available'
              };
            }
          }

          // Step 6: Wait 1 second for meter averaging
          if (!failure) await new Promise(resolve => setTimeout(resolve, 1000));
          completed = !failure;
        } finally {
          if (!completed) {
            // The pink noise never stays playing after a failure or an exception
            try {
              await client.executeGeneratorCommand('Stop');
            } catch {
              // Ignore a secondary cleanup error so the original error propagates
            }
          }
        }
        if (failure) return failure;

        return {
          status: 'success',
          data: {
            action: 'start',
            success: true,
            message: `Calibration started. Pink noise playing at ${levelDbfs} dBFS on ${playback.output} until action: stop; SPL meter reading with ${validated.weighting}-weighting. Wait a few seconds, then use action: check.`,
            calibration_status: {
              target_spl: validated.target_spl,
              within_tolerance: false,
              tolerance_db: validated.tolerance_db,
              weighting: validated.weighting
            },
            playback
          }
        };
      }

      case 'check': {
        // Step 1: Read SPL meter
        const levels = await client.getSPLMeterLevels(validated.meter_id);

        const unread = splReadingError(
          levels,
          validated.meter_id,
          `Start calibration with action: start (it plays pink noise and starts SPL meter ${validated.meter_id}), wait a few seconds, then check again`
        );
        if (unread) return unread;

        // Without the pink noise the reading is the room, not the monitors' level
        let playing: boolean | undefined;
        try {
          playing = (await client.getGeneratorStatus()).playing;
        } catch {
          playing = undefined;
        }
        if (playing === false) {
          return {
            status: 'error',
            error_type: 'no_test_signal',
            message: `REW's generator is not playing, so the ${levels.spl.toFixed(1)} dB reading is not the monitors' level and gives no advice on their volume.`,
            suggestion: 'Start calibration with action: start, wait a few seconds, then check again'
          };
        }

        // Step 2: Calculate adjustment
        const currentSPL = levels.spl;
        const adjustment = validated.target_spl - currentSPL;

        // Step 3: Determine within tolerance
        const withinTolerance = Math.abs(adjustment) <= validated.tolerance_db;

        // Step 4: Generate guidance
        let guidance: string;
        if (withinTolerance) {
          guidance = `Target achieved! Current level is within tolerance (${currentSPL.toFixed(1)} dB${levels.weighting}). Use action: stop to end calibration.`;
        } else if (adjustment > MAX_RAISE_PER_STEP_DB) {
          guidance = `Too quiet: ${adjustment.toFixed(1)} dB below the target. Increase monitor volume by ${MAX_RAISE_PER_STEP_DB} dB at most, then check again. ` +
            'If the reading does not follow the volume, check the routing and the microphone before raising it further.';
        } else if (adjustment > 0) {
          guidance = `Too quiet. Increase monitor volume by approximately ${Math.abs(adjustment).toFixed(1)} dB, then check again.`;
        } else {
          guidance = `Too loud. Decrease monitor volume by approximately ${Math.abs(adjustment).toFixed(1)} dB, then check again.`;
        }

        if (playing === undefined) {
          guidance += ' REW did not say whether its generator is playing: make sure the pink noise is audible before changing the volume.';
        }

        const calibrationStatus = {
          current_spl: currentSPL,
          target_spl: validated.target_spl,
          adjustment_db: adjustment,
          advised_step_db: withinTolerance ? 0 : Math.min(adjustment, MAX_RAISE_PER_STEP_DB),
          within_tolerance: withinTolerance,
          tolerance_db: validated.tolerance_db,
          weighting: levels.weighting,
          guidance
        };

        tuiEventBus.emit('calibration:spl_reading', calibrationStatus);

        return {
          status: 'success',
          data: {
            action: 'check',
            success: true,
            message: guidance,
            calibration_status: calibrationStatus
          }
        };
      }

      case 'stop': {
        // Step 1: Stop generator
        const generatorStopped = await client.executeGeneratorCommand('Stop');

        // Step 2: Stop SPL meter
        const meterStopped = await client.executeSPLMeterCommand(validated.meter_id, 'Stop');

        const success = generatorStopped && meterStopped;

        return {
          status: 'success',
          data: {
            action: 'stop',
            success,
            message: success
              ? 'Calibration stopped. Generator and SPL meter stopped.'
              : 'Calibration stopped with warnings (check generator and SPL meter state).',
            calibration_status: {
              target_spl: validated.target_spl,
              within_tolerance: false,
              tolerance_db: validated.tolerance_db,
              weighting: validated.weighting
            }
          }
        };
      }

      default:
        return {
          status: 'error',
          error_type: 'validation_error',
          message: `Unknown action: ${validated.action}`,
          suggestion: 'Use one of: start, check, stop'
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
      tuiEventBus.emit('health:api_error', {
        code: error.code,
        httpStatus: error.httpStatus,
        message: error.message,
      });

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
