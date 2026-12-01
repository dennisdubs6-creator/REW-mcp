/**
 * Tool: rew_api_measure_workflow
 * 
 * Comprehensive measurement workflow orchestration.
 * Handles device setup, level calibration, measurement execution, and result retrieval.
 */

import { z } from 'zod';
import { getActiveApiClient } from './api-connect.js';
import { REWApiError } from '../api/rew-api-error.js';
import type { ToolResponse } from '../types/index.js';
import { SWEEP_MEASURE_COMMAND, type REWClientLike, type SweepConfig } from '../api/schemas.js';
import { tuiEventBus } from '../events/index.js';
import type { REWApiClient, SPLMeterLevels } from '../api/rew-client.js';
import { splReadingError } from './api-spl-meter.js';
import { compareSweepsInRew, type SweepComparison } from './api-capture.js';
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
import { whilePlaying } from './in-flight.js';

/** The pink-noise level calibrate_level starts at, in dBFS. */
const CALIBRATION_START_DBFS = -20;

// Input schema for workflow
export const ApiMeasureWorkflowInputSchema = z.object({
  action: z.enum([
    'setup',           // Configure devices and validate setup
    'check_levels',    // Check input/output levels
    'calibrate_level', // Auto-calibrate to target SPL
    'measure',         // Execute a measurement
    'measure_sequence', // Execute multiple measurements
    'get_status'       // Get current workflow status
  ]).describe('Workflow action to perform'),

  // Setup options
  setup: z.object({
    input_device: z.string().optional()
      .describe('Input device name (auto-detect if not specified)'),
    output_device: z.string().optional()
      .describe('Output device name (auto-detect if not specified)'),
    sample_rate: z.number().optional()
      .describe('Sample rate in Hz (default: 48000)'),
    use_blocking: z.boolean().default(true)
      .describe('Use blocking mode for synchronous measurements')
  }).optional(),

  // Measurement options
  measurement: z.object({
    name: z.string().optional()
      .describe('Measurement name/notes'),
    level_dbfs: z.number().min(-60).max(0).default(-12)
      .describe(`Output level in dBFS. Refused above the server's cap (${DEFAULT_MAX_LEVEL_DBFS} dBFS unless ${MAX_LEVEL_ENV} raises it)`),
    start_freq_hz: z.number().min(1).default(20)
      .describe('Sweep start frequency'),
    end_freq_hz: z.number().max(48000).default(20000)
      .describe('Sweep end frequency'),
    target_spl_db: z.number().min(60).max(100).optional()
      .describe('Target SPL for auto-calibration (e.g., 75 dB)'),
    output_channel: z.enum(['left', 'right', 'both']).default('left')
      .describe('Accepted but not applied: the sweep plays on the output channel selected in REW. Choose the channel in REW before measuring')
  }).optional(),

  // Sequence options (for measure_sequence)
  sequence: z.object({
    measurements: z.array(z.object({
      name: z.string(),
      output_channel: z.enum(['left', 'right', 'both']).optional()
        .describe('Accepted but not applied: each sweep plays on the output channel selected in REW'),
      notes: z.string().optional()
    })).optional()
      .describe('List of measurements to perform (default: two sweeps, "Sweep 1" and "Sweep 2"). An entry that says left and one that says right are compared, and the later one is not completed when they look like the same speaker'),
    delay_between_ms: z.number().default(2000)
      .describe('Delay between measurements in ms')
  }).optional()
});

export type ApiMeasureWorkflowInput = z.infer<typeof ApiMeasureWorkflowInputSchema>;

export interface WorkflowStatus {
  connected: boolean;
  audio_ready: boolean;
  input_device?: string;
  output_device?: string;
  sample_rate?: number;
  blocking_mode: boolean;
  current_level_dbfs?: number;
  measurement_count: number;
  pro_features: boolean;
  mic_calibrated: boolean;
  cal_sensitivity_db?: number;
}

export interface MeasurementResult {
  success: boolean;
  uuid?: string;
  name?: string;
  duration_ms?: number;
  error?: string;
}

export interface ApiMeasureWorkflowResult {
  action: string;
  success: boolean;
  message: string;
  status?: WorkflowStatus;
  devices?: {
    input_devices: string[];
    output_devices: string[];
    recommended_input?: string;
    recommended_output?: string;
  };
  levels?: {
    input_level_db?: number;
    output_level_dbfs?: number;
    /** The measured SPL plus the level change made; not measured again at the new level. */
    estimated_spl_db?: number;
    /** calibrate_level: whether the level the target needs was within the limits, so `estimated_spl_db` is the target. */
    target_reached?: boolean;
    clipping: boolean;
    too_low: boolean;
    recommendation?: string;
  };
  measurements?: MeasurementResult[];
  warnings?: string[];
  /** What the action played (check_levels, calibrate_level, measure, measure_sequence). */
  playback?: Playback;
}

/**
 * Execute workflow tool
 */
export async function executeApiMeasureWorkflow(
  input: ApiMeasureWorkflowInput
): Promise<ToolResponse<ApiMeasureWorkflowResult>> {
  try {
    const validated = ApiMeasureWorkflowInputSchema.parse(input);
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
      case 'get_status': {
        return await getWorkflowStatus(client);
      }

      case 'setup': {
        return await setupWorkflow(client, validated.setup);
      }

      case 'check_levels': {
        return await checkLevels(client, validated.measurement);
      }

      case 'calibrate_level': {
        return await calibrateLevel(client, validated.measurement);
      }

      case 'measure': {
        return await executeMeasurement(client, validated.measurement);
      }

      case 'measure_sequence': {
        return await executeMeasurementSequence(client, validated.measurement, validated.sequence);
      }

      default:
        return {
          status: 'error',
          error_type: 'validation_error',
          message: `Unknown action: ${validated.action}`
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
        message: `Invalid input: ${error.errors.map(e => e.message).join(', ')}`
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
      message: error instanceof Error ? error.message : 'Unknown error'
    };
  }
}

/**
 * Get current workflow status
 */
async function getWorkflowStatus(client: REWClientLike): Promise<ToolResponse<ApiMeasureWorkflowResult>> {
  const [
    measurements,
    blocking,
    inputDevice,
    outputDevice,
    sampleRate,
    level,
    inputCal
  ] = await Promise.all([
    client.listMeasurements(),
    client.getBlockingMode(),
    client.getJavaInputDevice(),
    client.getJavaOutputDevice(),
    client.getSampleRate(),
    client.getMeasureLevel(),
    client.getInputCalibration()
  ]);

  const levelData = level as { level?: number; value?: number; unit?: string } | undefined;
  const calData = inputCal as { calDataAllInputs?: { calFilePath?: string; dBFSAt94dBSPL?: number } } | null | undefined;

  const status: WorkflowStatus = {
    connected: true,
    audio_ready: !!(inputDevice && outputDevice),
    input_device: inputDevice || undefined,
    output_device: outputDevice || undefined,
    sample_rate: sampleRate || undefined,
    blocking_mode: blocking,
    current_level_dbfs: levelData?.value ?? levelData?.level,
    measurement_count: measurements?.length || 0,
    pro_features: false, // Will be detected on first measure attempt
    mic_calibrated: !!(calData?.calDataAllInputs?.calFilePath),
    cal_sensitivity_db: calData?.calDataAllInputs?.dBFSAt94dBSPL
  };

  tuiEventBus.emit('workflow:device_status', {
    connected: status.connected,
    input_device: status.input_device,
    output_device: status.output_device,
    sample_rate: status.sample_rate,
    blocking_mode: status.blocking_mode,
    pro_features: status.pro_features,
    mic_calibrated: status.mic_calibrated,
    measurement_count: status.measurement_count,
    current_level_dbfs: status.current_level_dbfs,
    cal_sensitivity_db: status.cal_sensitivity_db,
  });

  const warnings: string[] = [];

  if (!status.audio_ready) {
    warnings.push('Audio devices not configured');
  }
  if (!status.mic_calibrated && calData?.calDataAllInputs?.calFilePath === '') {
    warnings.push('No microphone calibration file loaded - measurements may be inaccurate');
  }
  if (!status.blocking_mode) {
    warnings.push('Blocking mode disabled - measurements may run asynchronously');
  }

  return {
    status: 'success',
    data: {
      action: 'get_status',
      success: true,
      message: status.audio_ready 
        ? `Ready for measurements (${status.measurement_count} existing)`
        : 'Setup required before measurements',
      status,
      warnings: warnings.length > 0 ? warnings : undefined
    }
  };
}

/**
 * Setup workflow - configure devices
 */
async function setupWorkflow(
  client: REWClientLike, 
  options?: ApiMeasureWorkflowInput['setup']
): Promise<ToolResponse<ApiMeasureWorkflowResult>> {
  const warnings: string[] = [];
  
  // Get available devices
  const [inputDevices, outputDevices, sampleRates] = await Promise.all([
    client.getJavaInputDevices(),
    client.getJavaOutputDevices(),
    client.getAvailableSampleRates()
  ]);

  // Find recommended devices (look for measurement mics)
  const micKeywords = ['umik', 'earthworks', 'dayton', 'minidsp', 'measurement', 'reference'];
  const recommendedInput = inputDevices.find((d: string) => 
    micKeywords.some(k => d.toLowerCase().includes(k))
  ) || inputDevices.find((d: string) => !d.toLowerCase().includes('default'));

  const recommendedOutput = outputDevices.find((d: string) => 
    !d.toLowerCase().includes('default') && !d.toLowerCase().includes('microphone')
  );

  // Apply settings
  const results: string[] = [];

  // Set input device
  const inputToSet = options?.input_device || recommendedInput;
  if (inputToSet) {
    const success = await client.setJavaInputDevice(inputToSet);
    results.push(`Input: ${success ? inputToSet : 'failed'}`);
    if (!success) warnings.push(`Failed to set input device: ${inputToSet}`);
  }

  // Set output device  
  const outputToSet = options?.output_device || recommendedOutput;
  if (outputToSet) {
    const success = await client.setJavaOutputDevice(outputToSet);
    results.push(`Output: ${success ? outputToSet : 'failed'}`);
    if (!success) warnings.push(`Failed to set output device: ${outputToSet}`);
  }

  // Set sample rate
  const rateToSet = options?.sample_rate || 48000;
  if (sampleRates.includes(rateToSet)) {
    const success = await client.setSampleRate(rateToSet);
    results.push(`Sample rate: ${success ? rateToSet : 'failed'}`);
  }

  // Enable blocking mode for synchronous measurements
  if (options?.use_blocking !== false) {
    const success = await client.setBlockingMode(true);
    results.push(`Blocking mode: ${success ? 'enabled' : 'failed'}`);
  }

  return {
    status: 'success',
    data: {
      action: 'setup',
      success: warnings.length === 0,
      message: `Setup complete: ${results.join(', ')}`,
      devices: {
        input_devices: inputDevices,
        output_devices: outputDevices,
        recommended_input: recommendedInput,
        recommended_output: recommendedOutput
      },
      warnings: warnings.length > 0 ? warnings : undefined
    }
  };
}

/**
 * Check input/output levels
 */
async function checkLevels(
  client: REWClientLike,
  options?: ApiMeasureWorkflowInput['measurement']
): Promise<ToolResponse<ApiMeasureWorkflowResult>> {
  const level = options?.level_dbfs ?? -12;
  assertLevelWithinCap(level, 'level-check level');

  // REW's "Check levels" is a measure command; the level is set for both the
  // measurement and the generator, and both are read back against the cap.
  await client.setGeneratorSignal('pinknoise');
  await client.setGeneratorLevel(level, 'dBFS');
  await client.setMeasureLevel(level, 'dBFS');
  const levelDbfs = await verifyRewLevel('measurement', () => client.getMeasureLevel());
  await verifyRewLevel('generator', () => client.getGeneratorLevel());
  const playback: Playback = {
    level_dbfs: levelDbfs,
    cap_dbfs: levelCapDbfs(),
    output: await describeOutput(client),
    duration: "as long as REW's Check levels runs (a few seconds); the generator is stopped afterwards"
  };

  const stopGenerator = (): Promise<unknown> => client.executeGeneratorCommand('Stop');
  const result = await whilePlaying(stopGenerator, async () => {
    try {
      // Run "Check levels" command
      return await client.executeMeasureCommand('Check levels');
    } finally {
      // Stop generator, whatever happened
      await stopGenerator();
    }
  });

  const clipping = level > -3;
  const tooLow = level < -30;

  let recommendation: string | undefined;
  if (clipping) {
    recommendation = 'Level too high - risk of clipping. Reduce by 6-10 dB.';
  } else if (tooLow) {
    recommendation = 'Level may be too low for good SNR. Consider increasing by 10-15 dB.';
  } else if (level > -6) {
    recommendation = 'Level is high - ensure no clipping in your signal chain.';
  }

  return {
    status: 'success',
    data: {
      action: 'check_levels',
      success: result.success,
      message: result.success 
        ? `Level check complete. Output: ${level} dBFS`
        : 'Level check failed',
      levels: {
        output_level_dbfs: level,
        clipping,
        too_low: tooLow,
        recommendation
      },
      playback
    }
  };
}

/**
 * Auto-calibrate to target SPL
 */
async function calibrateLevel(
  client: REWClientLike,
  options?: ApiMeasureWorkflowInput['measurement']
): Promise<ToolResponse<ApiMeasureWorkflowResult>> {
  const targetSPL = options?.target_spl_db || 75;

  const cap = levelCapDbfs();
  assertLevelWithinCap(CALIBRATION_START_DBFS, 'calibration start level');

  // Start with pink noise
  await client.setGeneratorSignal('pinknoise');

  // Start at -20 dBFS and adjust
  let currentLevel = CALIBRATION_START_DBFS;
  await client.setGeneratorLevel(currentLevel, 'dBFS');
  const startLevel = await verifyRewLevel('generator', () => client.getGeneratorLevel());
  const output = await describeOutput(client);

  let recommendation = '';
  let estimatedSpl = 0;
  let targetReached = false;
  const playStarted = Date.now();

  const stopGenerator = (): Promise<unknown> => client.executeGeneratorCommand('Stop');
  const unread = await whilePlaying(stopGenerator, async () => {
    try {
      // REW API generator command is 'Play' (matching rew-client.ts, api-generator.ts, api-calibrate-spl.ts)
      await client.executeGeneratorCommand('Play');

      // Wait a moment for levels to stabilize
      await new Promise(resolve => setTimeout(resolve, 1000));

      // A stopped meter answers too, so a level is sent only from a real reading
      const splLevels = await client.getSPLMeterLevels(1) as Partial<SPLMeterLevels> | null | undefined;
      const readingError = splReadingError(
        splLevels,
        1,
        'Start the meter with rew_api_spl_meter action: start, then run calibrate_level again'
      );
      if (readingError) return readingError;

      const currentSPL = splLevels!.spl!;
      // Never above the cap: a target the cap does not reach is reported, not chased
      const wanted = currentLevel + (targetSPL - currentSPL);
      const newLevel = Math.max(-60, Math.min(cap, wanted));
      targetReached = newLevel === wanted;
      estimatedSpl = currentSPL + (newLevel - currentLevel);

      await client.setGeneratorLevel(newLevel, 'dBFS');

      recommendation = `Adjusted from ${currentLevel} to ${newLevel} dBFS. ` +
        `Current SPL: ${currentSPL.toFixed(1)} dB, Target: ${targetSPL} dB` +
        (wanted > cap
          ? `. The target needs about ${wanted.toFixed(1)} dBFS, above this server's cap of ${cap} dBFS ` +
            `(${MAX_LEVEL_ENV} raises it); raise the monitor gain instead.`
          : '');

      currentLevel = newLevel;
    } finally {
      // Always stop generator even if an error occurred
      await stopGenerator();
    }
    return undefined;
  });
  if (unread) return unread;

  return {
    status: 'success',
    data: {
      action: 'calibrate_level',
      success: true,
      message: targetReached
        ? `Level calibration for ${targetSPL} dB SPL target`
        : `Level calibration for ${targetSPL} dB SPL target: target not reached, about ${estimatedSpl.toFixed(1)} dB SPL expected at ${currentLevel} dBFS`,
      levels: {
        output_level_dbfs: currentLevel,
        estimated_spl_db: estimatedSpl,
        target_reached: targetReached,
        clipping: currentLevel > -3,
        too_low: currentLevel < -30,
        recommendation
      },
      playback: {
        level_dbfs: Math.max(startLevel, currentLevel),
        cap_dbfs: cap,
        output,
        duration: `pink noise for about ${((Date.now() - playStarted) / 1000).toFixed(1)} s, then stopped`
      }
    }
  };
}

/**
 * Execute a single measurement
 */
async function executeMeasurement(
  client: REWClientLike,
  options?: ApiMeasureWorkflowInput['measurement']
): Promise<ToolResponse<ApiMeasureWorkflowResult>> {
  // Get current measurement count to detect new measurement
  const beforeMeasurements = await client.listMeasurements();
  const beforeCount = beforeMeasurements?.length || 0;

  // Configure measurement; a level above the cap is refused before it is sent
  if (options?.level_dbfs !== undefined) {
    assertLevelWithinCap(options.level_dbfs, 'measurement sweep level');
    await client.setMeasureLevel(options.level_dbfs, 'dBFS');
  }

  // Set sweep config
  const sweepConfig: SweepConfig = {};
  if (options?.start_freq_hz) sweepConfig.startFrequency = options.start_freq_hz;
  if (options?.end_freq_hz) sweepConfig.endFrequency = options.end_freq_hz;
  if (Object.keys(sweepConfig).length > 0) {
    await client.setSweepConfig(sweepConfig);
  }

  // Set notes/name
  if (options?.name) {
    await client.setMeasureNotes(options.name);
  }

  // Ensure blocking mode for synchronous operation
  await client.setBlockingMode(true);

  // Read back the level REW will sweep at and refuse above the cap
  const playback: Playback = {
    level_dbfs: await verifyRewLevel('measurement', () => client.getMeasureLevel()),
    cap_dbfs: levelCapDbfs(),
    output: await describeOutput(client),
    duration: await describeSweepDuration(client)
  };

  // Execute measurement
  const startTime = Date.now();
  const result = await client.executeMeasureCommand(SWEEP_MEASURE_COMMAND);
  const proRequired = !result.success && (result.pro_license_required === true || result.status === 401 || result.status === 403);
  const rewSaid = result.message ? ` REW said: "${result.message}"` : '';
  const duration = Date.now() - startTime;

  // Check for Pro license requirement
  if (proRequired) {
    return {
      status: 'success',
      data: {
        action: 'measure',
        success: false,
        message: `Automated sweep measurements require REW Pro license (HTTP ${result.status}).${rewSaid}`,
        measurements: [{
          success: false,
          error: 'PRO_LICENSE_REQUIRED'
        }],
        warnings: ['REW Pro license required for API-triggered measurements']
      }
    };
  }

  if (!result.success) {
    return {
      status: 'success',
      data: {
        action: 'measure',
        success: false,
        message: `Measurement failed: HTTP ${result.status}.${rewSaid}`,
        measurements: [{
          success: false,
          error: `HTTP ${result.status}`
        }],
        // REW did not answer in time; the sweep it was asked for may well have played
        ...(result.status === 408 && { warnings: [SWEEP_MAY_BE_PLAYING], playback })
      }
    };
  }

  // Get the new measurement by diffing UUIDs against pre-measurement list
  const beforeUuids = new Set(
    (beforeMeasurements || [])
      .map(m => (m as { uuid?: string })?.uuid)
      .filter((u): u is string => typeof u === 'string')
  );
  const afterMeasurements = await client.listMeasurements();
  const afterCount = afterMeasurements?.length || 0;

  const addedByUuid = (afterMeasurements || []).find(
    m => typeof (m as { uuid?: string })?.uuid === 'string' && !beforeUuids.has((m as { uuid?: string }).uuid!)
  ) as { uuid?: string; title?: string; name?: string } | undefined;

  const newMeasurement = addedByUuid
    ?? (afterCount > beforeCount
      ? (afterMeasurements[afterCount - 1] as { uuid?: string; title?: string; name?: string })
      : undefined);

  if (newMeasurement) {
    return {
      status: 'success',
      data: {
        action: 'measure',
        playback,
        success: true,
        message: `Measurement completed in ${duration}ms`,
        measurements: [{
          success: true,
          uuid: newMeasurement.uuid,
          name: newMeasurement.title || newMeasurement.name || options?.name,
          duration_ms: duration
        }]
      }
    };
  }

  return {
    status: 'success',
    data: {
      action: 'measure',
      playback,
      success: true,
      message: `Measurement command accepted (${duration}ms)`,
      measurements: [{
        success: true,
        duration_ms: duration
      }],
      warnings: ['Could not verify new measurement was created']
    }
  };
}

/** A sweep of the sequence whose measurement in REW is known. */
interface CompletedSweep {
  uuid: string;
  name: string;
  channel?: 'left' | 'right' | 'both';
}

function uuidsOf(list: unknown[] | null | undefined): string[] {
  return (list ?? [])
    .map(m => (m as { uuid?: unknown } | null)?.uuid)
    .filter((uuid): uuid is string => typeof uuid === 'string');
}

/**
 * Whether a sweep looks like an earlier one of the sequence. A declared left
 * and right must be different speakers; other sweeps may be repeats on purpose,
 * so they only get a warning.
 */
async function sameSpeakerCheck(
  client: Partial<Pick<REWApiClient, 'getFrequencyResponse'>>,
  sweep: CompletedSweep,
  earlier: CompletedSweep[]
): Promise<{ failed: boolean; warning?: string }> {
  const opposite = sweep.channel === 'left' ? 'right' : sweep.channel === 'right' ? 'left' : undefined;
  const declared = opposite && [...earlier].reverse().find(e => e.channel === opposite);
  const other = declared ?? earlier.at(-1);
  if (!other) return { failed: false };

  const comparison: SweepComparison = await compareSweepsInRew(client, sweep.uuid, other.uuid);
  if (comparison.status === 'different') return { failed: false };
  if (comparison.status === 'not_compared') {
    return {
      failed: false,
      warning: declared && `Not checked that "${sweep.name}" and "${other.name}" are different speakers: ${comparison.reason}.`
    };
  }
  const identical = `"${sweep.name}" is nearly identical to "${other.name}" (their difference scatters by only ${comparison.std_dev_db.toFixed(2)} dB)`;
  return declared
    ? { failed: true, warning: `${identical}, so the same speaker may have played twice. It is not counted as ${sweep.channel}.` }
    : { failed: false, warning: `${identical}: one output measured twice. If they were meant to be different speakers, the output was not switched.` };
}

/**
 * Execute a sequence of measurements
 */
async function executeMeasurementSequence(
  client: REWClientLike & Partial<Pick<REWApiClient, 'getFrequencyResponse'>>,
  measurementOptions?: ApiMeasureWorkflowInput['measurement'],
  sequenceOptions?: ApiMeasureWorkflowInput['sequence']
): Promise<ToolResponse<ApiMeasureWorkflowResult>> {
  // Nothing here sets REW's output, so the default names no speaker
  const measurements: NonNullable<NonNullable<ApiMeasureWorkflowInput['sequence']>['measurements']> =
    sequenceOptions?.measurements || [{ name: 'Sweep 1' }, { name: 'Sweep 2' }];

  const delay = sequenceOptions?.delay_between_ms || 2000;
  const results: MeasurementResult[] = [];
  const warnings: string[] = [];

  // A level above the cap is refused before anything is sent
  if (measurementOptions?.level_dbfs !== undefined) {
    assertLevelWithinCap(measurementOptions.level_dbfs, 'measurement sweep level');
  }
  let playback: Playback | undefined;
  let played = false;
  const completed: CompletedSweep[] = [];

  // Ensure blocking mode
  await client.setBlockingMode(true);

  for (let i = 0; i < measurements.length; i++) {
    const meas = measurements[i];

    // What REW already holds, so the new measurement can be told from it
    const knownUuids = new Set(uuidsOf(await client.listMeasurements()));

    // Apply measurement level if specified
    if (measurementOptions?.level_dbfs !== undefined) {
      await client.setMeasureLevel(measurementOptions.level_dbfs, 'dBFS');
    }

    // Set notes
    const notes = meas.notes ? `${meas.name} - ${meas.notes}` : meas.name;
    await client.setMeasureNotes(notes);

    // Read back the level REW will sweep at before every sweep and refuse above the cap
    const levelDbfs = await verifyRewLevel('measurement', () => client.getMeasureLevel());
    if (!playback) {
      playback = {
        level_dbfs: levelDbfs,
        cap_dbfs: levelCapDbfs(),
        output: await describeOutput(client),
        duration: `up to ${measurements.length} sweeps, each ${await describeSweepDuration(client)}`
      };
    } else {
      playback.level_dbfs = Math.max(playback.level_dbfs, levelDbfs);
    }

    // Execute
    const startTime = Date.now();
    const result = await client.executeMeasureCommand(SWEEP_MEASURE_COMMAND);
    const duration = Date.now() - startTime;

    if (!result.success) {
      if (result.pro_license_required === true || result.status === 401 || result.status === 403) {
        warnings.push(`REW Pro license required (HTTP ${result.status})`);
        results.push({
          success: false,
          name: meas.name,
          error: 'PRO_LICENSE_REQUIRED'
        });
        break; // Stop sequence if Pro required
      }
      
      // REW did not answer in time; the sweep it was asked for may well have played
      if (result.status === 408) played = true;
      results.push({
        success: false,
        name: meas.name,
        error: `HTTP ${result.status}`,
        duration_ms: duration
      });
      warnings.push(
        `"${meas.name}" failed (HTTP ${result.status}${result.message ? `, ${result.message}` : ''}). REW may still be playing ` +
        'its sweep: check REW before measuring again.'
      );
      break; // The next sweep never starts over one that may still be playing
    }
    played = true;

    // A sweep is completed when exactly one new measurement is in REW
    const added = uuidsOf(await client.listMeasurements()).filter(uuid => !knownUuids.has(uuid));
    if (added.length !== 1) {
      results.push({
        success: false,
        name: meas.name,
        error: added.length === 0 ? 'NO_NEW_MEASUREMENT' : 'AMBIGUOUS_MEASUREMENT',
        duration_ms: duration
      });
      warnings.push(added.length === 0
        ? `REW accepted the sweep for "${meas.name}" but no new measurement appeared. REW may still be playing it, or it was cancelled or clipped: check REW before measuring again.`
        : `${added.length} new measurements appeared in REW (${added.join(', ')}), so which one is "${meas.name}" is not known.`);
      break;
    }
    const sweep: CompletedSweep = { uuid: added[0], name: meas.name, channel: meas.output_channel };

    const twin = await sameSpeakerCheck(client, sweep, completed);
    if (twin.warning) warnings.push(twin.warning);
    if (twin.failed) {
      results.push({ success: false, uuid: sweep.uuid, name: meas.name, error: 'SAME_SPEAKER_SUSPECTED', duration_ms: duration });
      break;
    }

    completed.push(sweep);
    results.push({
      success: true,
      uuid: sweep.uuid,
      name: meas.name,
      duration_ms: duration
    });

    // Delay between measurements (except after last)
    if (i < measurements.length - 1) {
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }

  const successful = results.filter(r => r.success).length;
  if (results.length < measurements.length) {
    warnings.push(`The sequence stopped: ${measurements.length - results.length} of ${measurements.length} sweeps not started.`);
  }
  if (played && measurements.length > 1) {
    warnings.push(
      "This tool does not switch REW's output: every sweep played on the output selected in REW at the time. " +
      'To measure another speaker, switch the output in REW (or route only that speaker), then measure it.'
    );
  }

  return {
    status: 'success',
    data: {
      action: 'measure_sequence',
      success: successful === measurements.length,
      message: `Completed ${successful}/${measurements.length} measurements`,
      measurements: results,
      warnings: warnings.length > 0 ? warnings : undefined,
      // Only a sweep REW accepted, or did not answer about in time, can have played
      playback: played ? playback : undefined
    }
  };
}
