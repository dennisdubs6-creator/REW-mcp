/**
 * Treatment validation
 *
 * Did absorption (or any change) shorten the decay, or lower the early
 * reflections, by more than the readings scatter? Decay is compared per octave
 * band, reflections at the same delay. With a third measurement, taken after
 * the change was undone, a change counts as caused by it only when it went
 * away again.
 */

import { estimateDecayAtFrequency, type DecayEstimate, type DecayMethod } from '../analysis/decay.js';
import { detectReflections, levelAtDelay, reflectionSearch } from '../analysis/reflections.js';
import { TREATMENT_VALIDATION } from '../analysis/rules.js';
import type { ImpulseResponseData } from '../types/index.js';

/** The impulse responses of one microphone position: before, after and, when the change was undone, after that. */
export interface TreatmentPosition {
  before: ImpulseResponseData;
  after: ImpulseResponseData;
  returned?: ImpulseResponseData;
}

/**
 * Whether the change was shown to cause the difference:
 * - `not_tested`: it was not undone and measured again;
 * - `attributed`: undoing it brought the first reading back, and the difference with it;
 * - `not_attributed`: undoing it did not, so something else may have made the difference.
 */
export type TreatmentAttribution = 'not_tested' | 'attributed' | 'not_attributed';

/** A decay time: the mean over the positions that could be read. */
export interface DecayReading {
  t60_seconds: number;
  /** One standard deviation of that mean, seconds (ISO 3382-2 Annex A per reading). */
  std_dev_seconds: number;
}

export type TreatmentDecayBand =
  | {
      center_hz: number;
      verdict: 'shorter' | 'unchanged' | 'longer';
      method: DecayMethod;
      /** Positions read in every measurement compared. */
      positions: number;
      before: DecayReading;
      after: DecayReading;
      returned?: DecayReading;
      /** After less before, seconds: negative is shorter. */
      change_seconds: number;
      /** The change, seconds, under which the band is unchanged: twice the combined standard deviation. */
      unchanged_bound_seconds: number;
      attribution?: TreatmentAttribution;
    }
  | { center_hz: number; verdict: 'not_measurable'; reason: string };

export type TreatmentReflection =
  | {
      delay_ms: number;
      verdict: 'weaker' | 'unchanged' | 'stronger';
      /** Levels relative to the direct sound, dB. */
      before_db: number;
      after_db: number;
      returned_db?: number;
      /** After less before, dB: negative is weaker. */
      change_db: number;
      unchanged_bound_db: number;
      attribution?: TreatmentAttribution;
    }
  | { delay_ms: number; verdict: 'not_measurable'; reason: string };

export interface TreatmentComparison {
  decay: TreatmentDecayBand[];
  /** The early reflections of the before-measurement, each read at the same delay afterwards. */
  reflections: TreatmentReflection[] | { status: 'not_measurable'; reason: string };
}

/** -1 when `to` is smaller than `from` by more than `bound`, 1 when larger, else 0. */
function direction(from: number, to: number, bound: number): -1 | 0 | 1 {
  if (Math.abs(to - from) <= bound) return 0;
  return to < from ? -1 : 1;
}

function attributionOf(
  changed: -1 | 0 | 1,
  backToBefore: -1 | 0 | 1 | undefined,
  awayFromReturned: -1 | 0 | 1 | undefined
): TreatmentAttribution | undefined {
  if (changed === 0) return undefined;
  if (backToBefore === undefined) return 'not_tested';
  return backToBefore === 0 && awayFromReturned === changed ? 'attributed' : 'not_attributed';
}

type Measured = Extract<DecayEstimate, { status: 'measured' }>;

/** Every impulse response of a position read in the band by one method (`order`, first choice first), or why not. */
function readPosition(position: TreatmentPosition, centreHz: number, first: readonly DecayMethod[] = ['t30', 't20']): Measured[] | string {
  const irs = [position.before, position.after, ...(position.returned ? [position.returned] : [])];
  let order = first;
  for (let pass = 0; pass < 2; pass++) {
    const readings: Measured[] = [];
    for (const ir of irs) {
      const reading = estimateDecayAtFrequency(ir, centreHz, 1, order);
      if (reading.status === 'not_measurable') return reading.reason;
      readings.push(reading);
    }
    if (readings.every(r => r.method === readings[0].method)) return readings;
    // T20 and T30 read different parts of the decay: compare like with like
    order = ['t20'];
  }
  return 'The measurements could not be read by the same method';
}

function meanReading(readings: Measured[]): DecayReading {
  const n = readings.length;
  return {
    t60_seconds: readings.reduce((sum, r) => sum + r.t60_seconds, 0) / n,
    std_dev_seconds: Math.sqrt(readings.reduce((sum, r) => sum + (r.relative_uncertainty * r.t60_seconds) ** 2, 0)) / n
  };
}

function boundOf(a: DecayReading, b: DecayReading): number {
  return TREATMENT_VALIDATION.decay_factor * Math.hypot(a.std_dev_seconds, b.std_dev_seconds);
}

function compareDecayBand(positions: TreatmentPosition[], centreHz: number): TreatmentDecayBand {
  const read = positions.map(p => readPosition(p, centreHz));
  const measured = read.filter((r): r is Measured[] => typeof r !== 'string');
  if (measured.length === 0) {
    return { center_hz: centreHz, verdict: 'not_measurable', reason: read.find(r => typeof r === 'string') ?? 'No position could be read' };
  }
  // One method for every position: T20 throughout when any of them needs it
  const used = new Set(measured.map(r => r[0].method)).size === 1
    ? measured
    : positions.map(p => readPosition(p, centreHz, ['t20'])).filter((r): r is Measured[] => typeof r !== 'string');
  const before = meanReading(used.map(r => r[0]));
  const after = meanReading(used.map(r => r[1]));
  const returned = used.every(r => r.length === 3) ? meanReading(used.map(r => r[2])) : undefined;

  const bound = boundOf(before, after);
  const changed = direction(before.t60_seconds, after.t60_seconds, bound);
  const attribution = attributionOf(
    changed,
    returned && direction(before.t60_seconds, returned.t60_seconds, boundOf(before, returned)),
    returned && direction(returned.t60_seconds, after.t60_seconds, boundOf(returned, after))
  );
  return {
    center_hz: centreHz,
    verdict: changed < 0 ? 'shorter' : changed > 0 ? 'longer' : 'unchanged',
    method: used[0][0].method,
    positions: used.length,
    before,
    after,
    ...(returned && { returned }),
    change_seconds: after.t60_seconds - before.t60_seconds,
    unchanged_bound_seconds: bound,
    ...(attribution && { attribution })
  };
}

function compareReflections({ before, after, returned }: TreatmentPosition): TreatmentComparison['reflections'] {
  if ([before, after, ...(returned ? [returned] : [])].some(ir => reflectionSearch(ir).band_limited)) {
    return { status: 'not_measurable', reason: 'A measurement is band-limited (a sub), so early reflections cannot be told from its own ringing.' };
  }
  const { reflection_threshold_db, max_reflections, reflection_window_ms: window, reflection_unchanged_db: bound } = TREATMENT_VALIDATION;
  return detectReflections(before, { threshold_db: reflection_threshold_db })
    .sort((a, b) => b.level_relative_db - a.level_relative_db)
    .slice(0, max_reflections)
    .sort((a, b) => a.delay_ms - b.delay_ms)
    .map((reflection): TreatmentReflection => {
      const { delay_ms } = reflection;
      // Every measurement read the same way, the before one too
      const beforeDb = levelAtDelay(before, delay_ms, window);
      const afterDb = levelAtDelay(after, delay_ms, window);
      const returnedDb = returned ? levelAtDelay(returned, delay_ms, window) : undefined;
      if (beforeDb === null || afterDb === null || returnedDb === null) {
        return { delay_ms, verdict: 'not_measurable', reason: 'The delay is too close to the direct sound, past the end of the data, or in a silent response, so it cannot be read in every measurement.' };
      }
      const changed = direction(beforeDb, afterDb, bound);
      const attribution = attributionOf(
        changed,
        returnedDb === undefined ? undefined : direction(beforeDb, returnedDb, bound),
        returnedDb === undefined ? undefined : direction(returnedDb, afterDb, bound)
      );
      return {
        delay_ms,
        verdict: changed < 0 ? 'weaker' : changed > 0 ? 'stronger' : 'unchanged',
        before_db: beforeDb,
        after_db: afterDb,
        ...(returnedDb !== undefined && { returned_db: returnedDb }),
        change_db: afterDb - beforeDb,
        unchanged_bound_db: bound,
        ...(attribution && { attribution })
      };
    });
}

/**
 * Compare decay and early reflections before and after a change. Decay is
 * averaged over `positions` (each measured before and after at the same
 * place), which narrows its scatter; reflections belong to one place and are
 * compared at the first position only.
 */
export function compareTreatment(positions: TreatmentPosition[]): TreatmentComparison {
  return {
    decay: TREATMENT_VALIDATION.decay_bands_hz.map(hz => compareDecayBand(positions, hz)),
    reflections: compareReflections(positions[0])
  };
}
