/**
 * WorkflowPane component — left pane.
 *
 * Shows session info, which channels are measured, guidance text,
 * and calibration status (SPL + generator).
 */

import React from 'react';
import { Box, Text } from 'ink';
import { SESSION_CHANNELS, type SessionChannel } from '../../session/index.js';
import type {
  WorkflowSessionStartedPayload,
  WorkflowStepChangedPayload,
  WorkflowSessionCompletedPayload,
  CalibrationSPLReadingPayload,
  CalibrationGeneratorStatePayload,
} from '../../events/types.js';

export interface WorkflowPaneProps {
  session: WorkflowSessionStartedPayload | null;
  currentStep: WorkflowStepChangedPayload | null;
  sessionCompleted: WorkflowSessionCompletedPayload | null;
  splReading: CalibrationSPLReadingPayload | null;
  generatorState: CalibrationGeneratorStatePayload | null;
}

const CHANNEL_LABELS: Record<SessionChannel, string> = {
  left: 'Left',
  right: 'Right',
  sub: 'Sub (optional)',
  combined: 'Combined (optional)',
};

function Indicator({ label, done }: { label: string; done: boolean }): React.ReactElement {
  return (
    <Text color={done ? 'green' : 'gray'}>
      {done ? '\u2713' : '\u25CB'} {label}
    </Text>
  );
}

export function WorkflowPane({
  session,
  currentStep,
  sessionCompleted,
  splReading,
  generatorState,
}: WorkflowPaneProps): React.ReactElement {
  // Channels are measured in any order, so each has its own mark
  const measured = new Set<SessionChannel>(
    sessionCompleted
      ? sessionCompleted.measurements.map(m => m.channel)
      : currentStep?.measured_channels ?? []
  );

  const guidance = currentStep?.guidance ?? (sessionCompleted ? 'Session complete.' : 'Waiting for session...');

  return (
    <Box flexDirection="column" borderStyle="single" paddingX={1} width="50%">
      <Text bold underline>
        Workflow
      </Text>

      {/* Session ID */}
      <Box marginTop={1}>
        <Text dimColor>Session: </Text>
        <Text>{session?.session_id ?? '---'}</Text>
      </Box>

      {/* Step progress */}
      <Box flexDirection="column" marginTop={1}>
        {SESSION_CHANNELS.map((channel) => (
          <Indicator key={channel} label={CHANNEL_LABELS[channel]} done={measured.has(channel)} />
        ))}
        <Indicator label="Complete (left + right)" done={measured.has('left') && measured.has('right')} />
      </Box>

      {/* Guidance */}
      <Box marginTop={1}>
        <Text italic color="cyan">
          {guidance}
        </Text>
      </Box>

      {/* Calibration section */}
      <Box flexDirection="column" marginTop={1}>
        <Text bold dimColor>
          Calibration
        </Text>
        <Box gap={1}>
          <Text dimColor>SPL:</Text>
          <Text>
            {splReading
              ? `${splReading.current_spl?.toFixed(1) ?? '?'} / ${splReading.target_spl.toFixed(1)} dB`
              : '---'}
          </Text>
          {splReading && (
            <Text color={splReading.within_tolerance ? 'green' : 'yellow'}>
              {splReading.within_tolerance ? '\u2713' : `\u0394${splReading.adjustment_db?.toFixed(1) ?? '?'} dB`}
            </Text>
          )}
        </Box>
        <Box gap={1}>
          <Text dimColor>Generator:</Text>
          <Text>
            {generatorState
              ? `${generatorState.playing ? 'Playing' : 'Stopped'} (${generatorState.signal_type} @ ${generatorState.level_dbfs} dBFS)`
              : '---'}
          </Text>
        </Box>
      </Box>
    </Box>
  );
}
