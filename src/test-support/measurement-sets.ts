/**
 * Related measurements built from one shared spec: before/after pairs and
 * left/right/sub sets.
 */

import { buildFrequencyResponse } from './frequency-response.js';
import type { FrequencyResponseFixture, FrequencyResponseSpec } from './types.js';

/**
 * Combine frequency-response specs left to right. `features` arrays are
 * concatenated (shared room features plus per-measurement ones); every other
 * field set in a later spec replaces the earlier value.
 */
export function combineSpecs(...specs: FrequencyResponseSpec[]): FrequencyResponseSpec {
  return specs.reduce<FrequencyResponseSpec>((combined, spec) => {
    const features = [...(combined.features ?? []), ...(spec.features ?? [])];
    const merged: FrequencyResponseSpec = { ...combined, ...spec };
    if (features.length > 0) merged.features = features;
    return merged;
  }, {});
}

/** A before/after pair of the same speaker. */
export interface BeforeAfterPair {
  before: FrequencyResponseFixture;
  after: FrequencyResponseFixture;
}

/**
 * Build a before/after pair: `combineSpecs(shared, before)` and
 * `combineSpecs(shared, after)`. Conditions default to `before` and `after`.
 * Both share the same noise seed unless overridden, so the only difference
 * between them is what the two specs change.
 *
 * @example
 * const { before, after } = buildBeforeAfter(
 *   { ripple: { amplitudeDb: 0.5 } },
 *   { features: [nullAt(84, 12, 5)] },
 *   { features: [nullAt(95, 12, 5)] }   // the null moved
 * );
 */
export function buildBeforeAfter(
  shared: FrequencyResponseSpec,
  before: FrequencyResponseSpec,
  after: FrequencyResponseSpec
): BeforeAfterPair {
  return {
    before: buildFrequencyResponse(combineSpecs({ condition: 'before' }, shared, before)),
    after: buildFrequencyResponse(combineSpecs({ condition: 'after' }, shared, after))
  };
}

/** Options for {@link buildSpeakerSet}. */
export interface SpeakerSetOptions {
  /** Shared room response applied to every speaker (features, ripple, level, ...). */
  room?: FrequencyResponseSpec;
  /** Crossover between mains and sub in Hz (LR4 both sides). Default 80. */
  crossoverHz?: number;
  /** Per-speaker overrides, combined after `room`. */
  left?: FrequencyResponseSpec;
  right?: FrequencyResponseSpec;
  /** Sub overrides, or `false` for no sub (mains are then full range). */
  sub?: FrequencyResponseSpec | false;
}

/** Left, right and (optionally) sub measurements. */
export interface SpeakerSet {
  left: FrequencyResponseFixture;
  right: FrequencyResponseFixture;
  sub?: FrequencyResponseFixture;
}

/**
 * Build left/right/sub measurements of one room. Mains are high-passed and the
 * sub low-passed at `crossoverHz` (Linkwitz-Riley 4th order, so they sum flat
 * in phase); every measurement carries minimum phase unless a spec sets
 * `phase`. The sub ends at 1 kHz by default, where it is far below the mains.
 * Speaker ids are `L`, `R` and `Sub`.
 *
 * @example
 * const set = buildSpeakerSet({
 *   room: { features: [nullAt(63, 12, 6)] },
 *   right: { levelDb: 72 },          // 3 dB level offset
 *   sub: { phase: { delayMs: 10 } }  // sub 10 ms late
 * });
 */
export function buildSpeakerSet(options: SpeakerSetOptions = {}): SpeakerSet {
  const crossoverHz = options.crossoverHz ?? 80;
  const hasSub = options.sub !== false;
  const mains: FrequencyResponseSpec = hasSub
    ? { phase: 'minimum', highpass: { frequencyHz: crossoverHz, order: 4, alignment: 'linkwitz-riley' } }
    : { phase: 'minimum' };
  const room = options.room ?? {};

  const set: SpeakerSet = {
    left: buildFrequencyResponse(combineSpecs(mains, room, { speakerId: 'L' }, options.left ?? {})),
    right: buildFrequencyResponse(combineSpecs(mains, room, { speakerId: 'R' }, options.right ?? {}))
  };
  if (options.sub !== false) {
    set.sub = buildFrequencyResponse(
      combineSpecs(
        { phase: 'minimum', endHz: 1000 },
        room,
        {
          speakerId: 'Sub',
          lowpass: { frequencyHz: crossoverHz, order: 4, alignment: 'linkwitz-riley' }
        },
        options.sub ?? {}
      )
    );
  }
  return set;
}
