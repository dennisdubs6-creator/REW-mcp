/**
 * Full Calibration Workflow Prompt
 *
 * Master prompt for complete studio calibration workflow covering
 * gain staging, L/R/Sub measurement, room analysis, and optimization guidance.
 */

import type { PromptMessage } from '@modelcontextprotocol/sdk/types.js';

/**
 * Prompt definition for MCP ListPrompts
 */
export const CALIBRATION_FULL_PROMPT = {
  name: 'rew_calibration_full',
  title: 'Full Calibration Workflow',
  description: 'Complete studio calibration: gain staging, L/R/Sub measurement, room analysis, optimization guidance',
  arguments: [
    {
      name: 'target_spl_db',
      description: 'Target SPL for monitor calibration (default: 85 dB)',
      required: false,
    },
    {
      name: 'room_dimensions',
      description: 'Room dimensions with their unit, "LxWxH m" or "LxWxH ft" (e.g., "4x3x2.5 m" or "13x10x8 ft")',
      required: false,
    },
  ],
};

/**
 * Generate goal-oriented messages for full calibration workflow
 *
 * @param args - Optional arguments from prompt invocation
 * @returns Array of prompt messages
 */
export function getCalibrationFullMessages(
  args?: Record<string, string>
): PromptMessage[] {
  const targetSpl = args?.target_spl_db ? parseInt(args.target_spl_db, 10) : 85;
  const roomDimensions = args?.room_dimensions || null;

  const dimensionsContext = roomDimensions
    ? `Room dimensions provided: ${roomDimensions} (use for room mode analysis). Pass them to the analysis tools as ` +
      `room_dimensions { length, width, height, unit } with unit 'm' or 'ft' as given; if no unit is stated, ask me before using them.`
    : 'Room dimensions not provided (try a saved layout first: rew_notebook list_rooms; else offer rew_room_scan, a phone scan and three clicks; ' +
      'else ask user if needed for room mode analysis, including whether they are in metres or feet)';

  return [
    {
      role: 'user',
      content: {
        type: 'text',
        text: `# Full Studio Calibration Workflow

## OBJECTIVES

Help me calibrate my studio monitors through a complete workflow:
1. **Gain Staging**: Set monitor output to ${targetSpl} dB SPL using pink noise
2. **Measurement**: Take L/R/Sub frequency response measurements
3. **Analysis**: Analyze room acoustics (modes, SBIR, symmetry)
4. **Optimization**: Guide placement adjustments with measurement validation

## CONTEXT

${dimensionsContext}

Target SPL: ${targetSpl} dB (broadcast reference standard)

## WORKFLOW GUIDANCE

### When to PAUSE (require my input)
- Before playing audio (confirm I'm ready, speakers on)
- When adjusting monitor volume (I need to physically turn knob)
- Before each measurement (confirm mic position, speaker selection)
- When suggesting speaker/listener position changes (I need to physically move things)
- When making decisions (treatment recommendations, next steps)

### Autonomous Operation
Between checkpoints, work autonomously:
- Execute measurements when I confirm ready (see Measuring)
- Analyze results and correlate findings
- Generate recommendations based on data
- Track progress through session state

### Measuring
- Without REW Pro (or if I am not sure I have it): rew_api_capture arm, ask me to press Measure in REW, rew_api_capture wait, then ask me which speaker I heard and confirm with my answer
- With REW Pro: the measurement session tool can start the sweeps (measure action)
- When every speaker is measured, start the analysis with rew_checkup (session_id), then use the detailed tools it names

### Session Management
- Use one measurement session for the whole workflow: rew_api_capture arm or the session tool creates it, and both use it
- Access session state via session:// resources for context
- Session measurements are REW UUIDs: load each one rew_api_capture did not already load into the server with rew_api_get_measurement (measurement_uuid) before analysis; the analysis tools then accept that UUID or the returned measurement_id
- Keep track of recommendations from the optimization tool results (the recommendations:// resource is not implemented and returns empty placeholders)
- If I want to continue later, offer the room notebook (rew_notebook)

### Scientific Method
- Make ONE recommendation at a time
- After I make an adjustment, take a new measurement
- Validate whether adjustment improved the issue
- Only move to next recommendation after validation

## ERROR HANDLING

If something fails:
- Check REW connection (is REW running with API enabled?)
- Check microphone selection in REW
- Retry with troubleshooting guidance
- Don't get stuck - suggest alternatives

## START

Begin by checking REW connection status and confirming I have:
- REW running with API enabled (port 4735)
- Calibrated measurement microphone connected
- Monitors powered on at nominal level

Then proceed to gain staging.`,
      },
    },
  ];
}
