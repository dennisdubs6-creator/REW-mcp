/**
 * Measurement Workflow Prompt
 *
 * Session-aware prompt for guided L/R/Sub measurement sequence
 * with session state tracking.
 */

import type { PromptMessage } from '@modelcontextprotocol/sdk/types.js';
import { getSession, PROFILE_CHANNELS } from '../session/index.js';

/**
 * Prompt definition for MCP ListPrompts
 */
export const MEASUREMENT_WORKFLOW_PROMPT = {
  name: 'rew_measurement_workflow',
  title: 'Measurement Sequence',
  description: 'Guided L/R/Sub measurement with session state tracking',
  arguments: [
    {
      name: 'session_id',
      description: 'Active session ID',
      required: true,
    },
  ],
};

/**
 * Generate session-aware messages for measurement workflow
 *
 * @param args - Arguments from prompt invocation (requires session_id)
 * @returns Array of prompt messages with embedded session resource
 * @throws Error if session_id is missing or session not found
 */
export function getMeasurementWorkflowMessages(
  args?: Record<string, string>
): PromptMessage[] {
  if (!args?.session_id) {
    throw new Error('session_id is required for measurement workflow prompt');
  }

  // Validate session exists and get current state
  const session = getSession(args.session_id);

  // Build session state summary for embedded resource
  const sessionSummary = {
    session_id: session.session_id,
    sequence_step: session.sequence_step,
    measurements_completed: session.measurements.length,
    measurements: session.measurements.map(m => ({
      channel: m.channel,
      name: m.name,
      timestamp: new Date(m.timestamp).toISOString(),
    })),
    target_spl: session.target_spl,
    notes: session.notes,
  };

  const completedChannels = session.measurements.map(m => m.channel);
  const labels = { left: 'Left Speaker', right: 'Right Speaker', sub: 'Subwoofer', mono: 'Speaker' } as const;
  const channels = PROFILE_CHANNELS[session.profile];
  const remainingSteps = channels.filter(c => !completedChannels.includes(c)).map(c => labels[c]);

  const progressContext = remainingSteps.length > 0
    ? `Remaining measurements: ${remainingSteps.join(', ')}`
    : 'All measurements complete';

  return [
    {
      role: 'assistant',
      content: {
        type: 'resource',
        resource: {
          uri: `session://${session.session_id}`,
          mimeType: 'application/json',
          text: JSON.stringify(sessionSummary, null, 2),
        },
      },
    },
    {
      role: 'user',
      content: {
        type: 'text',
        text: `# Measurement Sequence Workflow

## OBJECTIVE

Complete the ${channels.map(c => labels[c]).join('/')} frequency response measurement sequence for session ${session.session_id.substring(0, 8)}.

${progressContext}

## CONTEXT

Current session state is embedded above. Use measurement session tool to:
- Check current sequence step
- Execute measurements
- Track progress

## MEASUREMENT SEQUENCE

Standard order: ${channels.map(c => labels[c]).join(' -> ')}

For each measurement:
1. Confirm speaker selection with me (which speaker to measure)
2. Confirm mic position (at listening position, pointing at speaker)
3. With REW Pro: execute the measurement via the session tool (measure action).
   Without REW Pro: rew_api_capture arm, ask me to press Measure in REW, rew_api_capture wait, then ask me which speaker I heard and confirm with my answer
4. Verify measurement captured (check session state)

## WORKFLOW GUIDANCE

### When to PAUSE (require my input)
- Before each measurement (confirm speaker, mic position)
- If measurement fails (troubleshoot together)
- After all measurements (review results, next steps)

### Autonomous Operation
Between checkpoints:
- Execute measurements when I confirm ready
- Check session state after each measurement
- Move to next step in sequence automatically

### Measurement Naming
Measurements are auto-named from the first 8 characters of the session ID and the channel:
- Left: "{session_id_prefix}_left"
- Right: "{session_id_prefix}_right"
- Sub: "{session_id_prefix}_sub"

The session tool's get_status action lists each measurement's REW uuid. Before analysis, load each one into the server with rew_api_get_measurement (measurement_uuid).

## ERROR HANDLING

If measurement fails:
- Check REW connection and microphone selection
- Verify signal is reaching mic (check input levels)
- Retry measurement for that channel
- Don't skip - each channel is needed for analysis

## START

Review the embedded session state, then confirm with me which measurement to take next.`,
      },
    },
  ];
}
