/**
 * Tool: rew_api_check_levels
 *
 * Check REW input levels for mic gain calibration.
 * Provides zone-based feedback (Clipping, Hot, Optimal, Low, Very Low) and guidance.
 */

import { z } from 'zod';
import { getActiveApiClient } from './api-connect.js';
import type { REWApiClient } from '../api/rew-client.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { ToolResponse } from '../types/index.js';

// Input schema
export const ApiCheckLevelsInputSchema = z.object({
  target_rms: z.number().min(-60).max(0).default(-12).optional()
    .describe('Target RMS level in dBFS (default: -12 dBFS for measurement)')
});

export type ApiCheckLevelsInput = z.infer<typeof ApiCheckLevelsInputSchema>;

/**
 * `NO_TEST_SIGNAL`: the level is low and REW's generator is not playing, so the
 * reading is the room and the microphone's own noise and says nothing about gain.
 */
type LevelZone = 'CLIPPING' | 'HOT' | 'OPTIMAL' | 'LOW' | 'VERY_LOW' | 'NO_TEST_SIGNAL';

export interface ApiCheckLevelsResult {
  zone: LevelZone;
  should_block_measurement: boolean;
  /** Whether REW's generator was playing during the reading; `unknown` when REW did not say. */
  test_signal: 'playing' | 'not_playing' | 'unknown';
  levels: {
    rms_db: number;
    peak_db: number;
    channel_count: number;
    rms_per_channel?: number[];
    peak_per_channel?: number[];
  };
  feedback: {
    status: string;
    recommendation: string;
    warning?: string;
  };
}

/**
 * Determine level zone based on RMS and peak values
 */
function determineLevelZone(rms: number, peak: number, testSignal: ApiCheckLevelsResult['test_signal']): LevelZone {
  // Priority: Clipping first (SETV-02)
  if (peak > -3) return 'CLIPPING';

  // A quiet reading with nothing playing is the noise floor, not a gain setting
  if (rms < -20 && testSignal !== 'playing') return 'NO_TEST_SIGNAL';

  // RMS zones (SETV-01, SETV-03)
  if (rms > -10) return 'HOT';
  if (rms >= -20 && rms <= -10) return 'OPTIMAL';  // Target: -12 dBFS
  if (rms >= -40 && rms < -20) return 'LOW';

  return 'VERY_LOW';  // < -40 dBFS (SETV-03)
}

/**
 * Generate feedback based on zone
 */
function generateFeedback(zone: LevelZone, rms: number, targetRms: number, testSignal: ApiCheckLevelsResult['test_signal']): { status: string; recommendation: string; warning?: string } {
  switch (zone) {
    case 'CLIPPING':
      return {
        status: 'CLIPPING DETECTED',
        recommendation: 'Reduce mic gain or generator level immediately. Signal is distorting.'
      };

    case 'HOT':
      return {
        status: 'Level too hot',
        recommendation: `Reduce mic gain by ${Math.abs(rms - targetRms).toFixed(1)} dB to reach target of ${targetRms} dBFS.`
      };

    case 'OPTIMAL':
      return {
        status: 'Level optimal',
        recommendation: `Current level (${rms.toFixed(1)} dBFS) is good for measurement. No adjustment needed.`
      };

    case 'LOW':
      return {
        status: 'Level low',
        recommendation: `Increase mic gain by ${Math.abs(targetRms - rms).toFixed(1)} dB to reach target of ${targetRms} dBFS.`
      };

    case 'NO_TEST_SIGNAL':
      return {
        status: testSignal === 'unknown' ? 'No test signal known to be playing' : 'No test signal playing',
        recommendation:
          (testSignal === 'unknown'
            ? `REW did not say whether its generator is playing, so this quiet reading (${rms.toFixed(1)} dBFS) may be the noise floor. Leave the mic gain where it is. `
            : `This is the noise floor (${rms.toFixed(1)} dBFS), not a level to set gain from: leave the mic gain where it is. `) +
          'To check gain, play pink noise at your usual monitoring level (rew_api_calibrate_spl start, or the generator in REW) and read the level again while it plays.'
      };

    case 'VERY_LOW':
      return {
        status: 'LEVEL TOO LOW',
        recommendation: `Increase mic gain significantly (${Math.abs(targetRms - rms).toFixed(1)} dB) or increase generator level. Signal may be too weak for accurate measurement.`
      };
  }
}

/**
 * Check for L/R channel mismatch
 */
function checkChannelMismatch(rmsLevels: number[]): string | undefined {
  if (rmsLevels.length !== 2) return undefined;

  const diff = Math.abs(rmsLevels[0] - rmsLevels[1]);
  if (diff > 3) {
    return `L/R channel imbalance detected: ${diff.toFixed(1)} dB difference. Check mic positioning or channel configuration.`;
  }

  return undefined;
}

/** Whether REW's generator is playing; a status that cannot be read is unknown, not an error. */
async function readTestSignal(client: REWApiClient): Promise<ApiCheckLevelsResult['test_signal']> {
  try {
    return (await client.getGeneratorStatus()).playing ? 'playing' : 'not_playing';
  } catch {
    return 'unknown';
  }
}

/** Stop monitoring after a failure: a second error here must not hide the first. */
async function stopAfterFailure(client: REWApiClient): Promise<void> {
  try {
    await client.stopInputLevelMonitoring();
  } catch {
    // The failure being reported is the one that matters
  }
}

/** Start monitoring, read the levels and grade them. The caller stops the monitoring. */
async function readAndGradeLevels(client: REWApiClient, targetRms: number): Promise<ToolResponse<ApiCheckLevelsResult>> {
  // Start input level monitoring
  await client.startInputLevelMonitoring();

  // Get input levels
  const levels = await client.getInputLevels('dBFS');

  if (!levels || levels.rms_levels.length === 0 || levels.peak_levels.length === 0) {
    return {
      status: 'error',
      error_type: 'api_error',
      message: 'Failed to read input levels. Monitoring may not have started or no audio device is active.',
      suggestion: 'Check that REW has an input device selected via rew_api_audio'
    };
  }

  // Calculate average RMS and max peak across channels
  const avgRms = levels.rms_levels.reduce((sum, val) => sum + val, 0) / levels.rms_levels.length;
  const maxPeak = Math.max(...levels.peak_levels);

  // Determine zone
  const testSignal = await readTestSignal(client);
  const zone = determineLevelZone(avgRms, maxPeak, testSignal);

  // Generate feedback
  const feedback = generateFeedback(zone, avgRms, targetRms, testSignal);

  // Check for channel mismatch
  // Noise floors of two inputs say nothing about their balance
  const mismatchWarning = zone === 'NO_TEST_SIGNAL' ? undefined : checkChannelMismatch(levels.rms_levels);
  if (mismatchWarning) {
    feedback.warning = mismatchWarning;
  }

  // Determine if measurement should be blocked (SETV-02, SETV-03)
  const shouldBlock = zone === 'CLIPPING' || zone === 'VERY_LOW';

  return {
    status: 'success',
    data: {
      zone,
      should_block_measurement: shouldBlock,
      test_signal: testSignal,
      levels: {
        rms_db: avgRms,
        peak_db: maxPeak,
        channel_count: levels.rms_levels.length,
        rms_per_channel: levels.rms_levels,
        peak_per_channel: levels.peak_levels
      },
      feedback: {
        status: feedback.status,
        recommendation: feedback.recommendation,
        warning: feedback.warning
      }
    }
  };
}

/**
 * Execute API check levels tool
 */
export async function executeApiCheckLevels(input: ApiCheckLevelsInput): Promise<ToolResponse<ApiCheckLevelsResult>> {
  try {
    const validated = ApiCheckLevelsInputSchema.parse(input);
    const client = getActiveApiClient();

    if (!client) {
      return {
        status: 'error',
        error_type: 'connection_error',
        message: 'Not connected to REW API. Use rew_api_connect first.',
        suggestion: 'Call rew_api_connect to establish connection'
      };
    }

    const targetRms = validated.target_rms ?? -12;

    let response: ToolResponse<ApiCheckLevelsResult>;
    try {
      response = await readAndGradeLevels(client, targetRms);
    } catch (error) {
      await stopAfterFailure(client);
      throw error;
    }
    if (response.status === 'error') {
      await stopAfterFailure(client);
    } else {
      await client.stopInputLevelMonitoring();
    }
    return response;

  } catch (error) {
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
