/**
 * Unit tests for session progress: per-channel slots, any order, re-measurable.
 */

import { describe, it, expect } from 'vitest';
import {
  currentMeasurements,
  missingChannels,
  sequenceStep,
  getNextStep,
  getStepGuidance,
  channelToStep,
} from './sequence-state-machine.js';
import type { SessionChannel, SessionMeasurement } from './session-state.js';

let clock = 0;
const m = (channel: SessionChannel, uuid = `${channel}-${++clock}`): SessionMeasurement =>
  ({ uuid, name: uuid, channel, timestamp: ++clock });

describe('session progress', () => {
  describe('currentMeasurements', () => {
    it('is empty for a new session', () => {
      expect(currentMeasurements([])).toEqual({});
    });

    it('takes the latest measurement of each channel and keeps the others out of it', () => {
      const first = m('left', 'left-first');
      const right = m('right', 'right-only');
      const again = m('left', 'left-again');

      const current = currentMeasurements([first, right, again]);

      expect(current.left).toBe(again);
      expect(current.right).toBe(right);
      expect(current.sub).toBeUndefined();
    });
  });

  describe('missingChannels', () => {
    it('needs left and right, never sub or combined', () => {
      expect(missingChannels([])).toEqual(['left', 'right']);
      expect(missingChannels([m('left')])).toEqual(['right']);
      expect(missingChannels([m('right')])).toEqual(['left']);
      expect(missingChannels([m('sub'), m('combined')])).toEqual(['left', 'right']);
      expect(missingChannels([m('right'), m('left')])).toEqual([]);
    });
  });

  describe('sequenceStep', () => {
    it('is idle before anything is measured', () => {
      expect(sequenceStep([])).toBe('idle');
    });

    it('is complete once left and right are measured, in either order, with or without a sub', () => {
      expect(sequenceStep([m('left'), m('right')])).toBe('complete');
      expect(sequenceStep([m('right'), m('left')])).toBe('complete');
      expect(sequenceStep([m('left'), m('right'), m('sub')])).toBe('complete');
    });

    it('names the one main speaker measured so far', () => {
      expect(sequenceStep([m('left')])).toBe('measuring_left');
      expect(sequenceStep([m('right')])).toBe('measuring_right');
      expect(sequenceStep([m('sub'), m('right')])).toBe('measuring_right');
    });

    it('stays put when a channel is measured again', () => {
      expect(sequenceStep([m('left'), m('left')])).toBe('measuring_left');
      expect(sequenceStep([m('left'), m('right'), m('left')])).toBe('complete');
    });

    it('is measuring_sub when only the subwoofer is measured', () => {
      expect(sequenceStep([m('sub')])).toBe('measuring_sub');
    });
  });

  describe('getNextStep', () => {
    it('leads to the first missing speaker, then to complete, then nowhere', () => {
      expect(getNextStep([])).toBe('measuring_left');
      expect(getNextStep([m('left')])).toBe('complete');
      expect(getNextStep([m('right')])).toBe('complete');
      expect(getNextStep([m('left'), m('right')])).toBeNull();
    });
  });

  describe('getStepGuidance', () => {
    it('asks for left and right at the start and offers the optional channels', () => {
      const guidance = getStepGuidance({ measurements: [] });

      expect(guidance).toContain('Measure Left and Right');
      expect(guidance).toContain('Optional: sub, combined.');
      expect(guidance).toContain('Any channel can be measured again.');
    });

    it('says what is measured and what is still needed', () => {
      expect(getStepGuidance({ measurements: [m('right')] }))
        .toContain('Measured: right. Still needed: left.');
    });

    it('calls left plus right complete without asking for a sub', () => {
      const guidance = getStepGuidance({ measurements: [m('left'), m('right')] });

      expect(guidance).toContain('the session is complete');
      expect(guidance).not.toContain('Still needed');
      expect(guidance).toContain('Optional: sub, combined.');
    });

    it('stops offering an optional channel once it is measured', () => {
      const guidance = getStepGuidance({ measurements: [m('left'), m('right'), m('sub')] });

      expect(guidance).toContain('Optional: combined.');
    });

    it('says which channels are waiting for a manual sweep', () => {
      const guidance = getStepGuidance({ measurements: [m('left')], pending_manual: { right: ['left-uuid'] } });

      expect(guidance).toContain('Waiting for a manual sweep of: right.');
      expect(guidance).toContain('call adopt');
    });
  });

  describe('channelToStep', () => {
    it('maps each speaker to its step', () => {
      expect(channelToStep('left')).toBe('measuring_left');
      expect(channelToStep('right')).toBe('measuring_right');
      expect(channelToStep('sub')).toBe('measuring_sub');
    });
  });
});
