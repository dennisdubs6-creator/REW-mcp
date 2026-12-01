/**
 * Tool: rew_checkup
 *
 * One call over a set of speakers: response, decay, early reflections, left
 * against right and sub integration, merged into one short ranked list. It
 * adds no analysis of its own; each finding comes from the same shared
 * analysis the detailed tools use and names the call that gives the detail.
 *
 * Ranked, short and bounded on purpose: the detailed tools return tens of
 * kilobytes per measurement.
 */

import { z } from 'zod';
import { getActiveApiClient } from './api-connect.js';
import { executeApiGetMeasurement } from './api-get-measurement.js';
import { executeDecay } from './decay.js';
import { executeImpulse } from './impulse.js';
import { RoomDimensionsInputSchema, positionsEvidence, resolvePlacement, roomDimensionsInMetres } from './room-dimensions.js';
import { surfaceName } from '../analysis/room-geometry.js';
import { measurementStore, measurementNotFound } from '../store/measurement.js';
import { detectIssues } from '../analysis/peaks-nulls.js';
import { signalToNoiseOf } from '../analysis/signal-to-noise.js';
import { assessCauses, causePlacement } from '../analysis/causes.js';
import { analyzeSubIntegration, type SubIntegrationAnalysis } from '../analysis/sub-integration.js';
import { FEATURE_MATCHING, SEVERITY_ORDER, worstSeverity } from '../analysis/rules.js';
import { adviseOnFeature } from '../interpretation/feature-advice.js';
import { interpretLRSymmetry } from '../interpretation/lr-symmetry.js';
import { interpretSubIntegration } from '../interpretation/sub-integration-interpret.js';
import { guardrailFields, limitation, lrNotAnalysedLimitation, subNotAnalysedLimitation, type NullNoiseEvidence, type RoomPositionsEvidence } from '../interpretation/guardrails.js';
import { getSession, type SessionChannel } from '../session/index.js';
import type { Fixability } from '../interpretation/types.js';
import type { ConfidenceLevel, Severity, SpeakerId, StoredMeasurement, ToolResponse } from '../types/index.js';
import type { CauseAssessment, CauseKind, EvidenceGrade } from '../types/causes.js';
import type { ConfidenceLimitation, GuardrailFields } from '../types/guardrails.js';
import type { DetectedIssue } from '../types/issues.js';

/** Peaks and nulls are listed up to here; above it the unsmoothed response is dominated by reflections, which are listed as such. */
const RESPONSE_RANGE_HZ = [20, 500] as const;

export const CheckupInputSchema = z.object({
  session_id: z.string().uuid().optional()
    .describe('A measurement session (rew_api_capture or rew_api_measurement_session): checks its latest measurement of each channel'),
  left_measurement_id: z.string().optional().describe('Left speaker measurement (instead of session_id)'),
  right_measurement_id: z.string().optional().describe('Right speaker measurement'),
  mono_measurement_id: z.string().optional().describe('The only speaker of a one-speaker system'),
  sub_measurement_id: z.string().optional().describe('Subwoofer measurement (sub alone)'),
  room_dimensions: RoomDimensionsInputSchema.optional(),
  max_findings: z.number().int().min(1).max(30).default(8)
    .describe('How many findings to list, most severe first (default 8). The result says how many there are')
}).strict();

export type CheckupInput = z.input<typeof CheckupInputSchema>;

/** One finding of the checkup. */
export interface CheckupFinding {
  rank: number;
  kind: 'peak' | 'null' | 'long_decay' | 'reflection' | 'left_right' | 'sub_integration';
  /** The speakers it was measured on. A peak or null within 1/12 octave in both is one finding on both. */
  speakers: SpeakerId[];
  frequency_hz?: number;
  delay_ms?: number;
  severity: Severity;
  fixability: Fixability;
  /** What was measured. */
  finding: string;
  /** Candidate causes, graded; none is asserted. Empty where the analysis offers none. */
  causes: Array<{ cause: CauseKind | 'insufficient_absorption' | 'room_surface'; grade: EvidenceGrade }>;
  action: string;
}

export interface CheckupResult extends GuardrailFields {
  summary: string;
  overall_severity: Severity;
  speakers: Array<{
    speaker_id: SpeakerId;
    measurement_id: string;
    has_impulse_response: boolean;
    data_quality: ConfidenceLevel;
  }>;
  /** The response was searched for peaks and nulls in this range, Hz. */
  response_range_hz: [number, number];
  findings: CheckupFinding[];
  findings_total: number;
  /** What could not be checked, and why. */
  not_assessed: Array<{ what: string; reason: string }>;
  /** The call that gives the detail behind each kind of finding. */
  details: Array<{ for: string; tool: string; arguments: Record<string, string> }>;
  next_step: string;
}

interface Speaker {
  channel: SessionChannel;
  /** The speaker it was given as; a measurement labelled Combined takes it. */
  id: SpeakerId;
  measurement: StoredMeasurement;
}

/** A finding on its way to being ranked. */
type Draft = Omit<CheckupFinding, 'rank'>;

function round(value: number, digits: number): number {
  return Number(value.toFixed(digits));
}

function failed(error_type: string, message: string, suggestion: string): ToolResponse<never> {
  return { status: 'error', error_type, message, suggestion };
}

export async function executeCheckup(input: CheckupInput): Promise<ToolResponse<CheckupResult>> {
  try {
    const validated = CheckupInputSchema.parse(input);
    const resolved = await resolveSpeakers(validated);
    if ('error' in resolved) return resolved.error;
    const { speakers } = resolved;
    const mains = speakers.filter(s => s.channel !== 'sub');
    const sub = speakers.find(s => s.channel === 'sub');
    if (mains.length === 0) {
      return failed('validation_error', 'A checkup needs at least one speaker measurement besides the sub', 'Give session_id, or left_measurement_id, right_measurement_id or mono_measurement_id');
    }

    const dimensionsM = roomDimensionsInMetres(validated.room_dimensions);
    const gaps: ConfidenceLimitation[] = [];
    const notAssessed: CheckupResult['not_assessed'] = [];
    const causes: CauseAssessment[] = [];
    const features: DetectedIssue[] = [];
    const drafts: Draft[] = [];
    const nullNoise: NullNoiseEvidence[] = [];
    let positions: RoomPositionsEvidence = 'not_given';

    // Peaks and nulls, per speaker, merged where both speakers show the same one
    for (const { id, measurement } of mains) {
      const placement = resolvePlacement(validated.room_dimensions, id);
      if (placement.status === 'not_used') gaps.push(placement.limitation);
      if (positions !== 'used') positions = positionsEvidence(placement);
      const placed = causePlacement(placement.status === 'used' ? placement.placement : undefined, dimensionsM, measurement.impulse_response);
      const signalToNoise = signalToNoiseOf(measurement);
      const detected = detectIssues(measurement.frequency_response, RESPONSE_RANGE_HZ, undefined, signalToNoise);
      nullNoise.push({ measurementId: measurement.id, signalToNoise, nulls: detected.nulls });
      for (const feature of detected.list.issues) {
        const assessment = assessCauses(
          {
            kind: feature.kind,
            frequency_hz: feature.frequency_hz,
            ...(feature.kind === 'null' && { depth_db: feature.magnitude_db, depth_is_lower_bound: feature.depth_is_lower_bound })
          },
          dimensionsM,
          placed
        );
        causes.push(assessment);
        features.push(feature);
        mergeFeature(drafts, feature, assessment, id);
      }
    }

    // Decay and reflections, where the measurement has an impulse response
    for (const { id: speakerId, measurement } of mains) {
      if (!measurement.impulse_response) {
        notAssessed.push({
          what: `Decay and reflections of ${speakerId}`,
          reason: 'The measurement has no impulse response. Fetch it from REW with rew_api_get_measurement, or export it with the impulse response.'
        });
        continue;
      }
      // The checkup says itself, once, that the demo room is synthetic
      const limitations = [
        ...await addDecay(drafts, notAssessed, speakerId, measurement),
        ...await addReflections(drafts, speakerId, measurement, validated.room_dimensions)
      ];
      gaps.push(...limitations.filter(l => l.code !== 'synthetic_demo'));
    }

    // Left against right
    const left = mains.find(s => s.channel === 'left')?.measurement;
    const right = mains.find(s => s.channel === 'right')?.measurement;
    if (left && right) {
      const symmetry = interpretLRSymmetry(left.frequency_response, right.frequency_response);
      if (symmetry.not_compared) {
        notAssessed.push({ what: 'Left against right', reason: symmetry.not_compared });
        gaps.push(limitation('not_analysed', `Left against right: ${symmetry.not_compared}`));
      }
      for (const rec of symmetry.recommendations) {
        drafts.push({
          kind: 'left_right',
          speakers: ['L', 'R'],
          severity: rec.severity,
          fixability: rec.fixability,
          finding: rec.finding,
          causes: [],
          action: rec.action
        });
      }
    } else if (!mains.some(s => s.channel === 'mono')) {
      gaps.push(lrNotAnalysedLimitation(left?.id, right?.id));
      notAssessed.push({ what: 'Left against right', reason: `Only the ${left ? 'left' : 'right'} speaker was given.` });
    }

    // Sub integration, against each main speaker
    const subAnalyses: SubIntegrationAnalysis[] = [];
    if (sub) {
      for (const { id, measurement } of mains) {
        const analysis = analyzeSubIntegration(measurement.frequency_response, sub.measurement.frequency_response);
        subAnalyses.push(analysis);
        const interpreted = interpretSubIntegration(analysis);
        if (interpreted.severity === 'cannot_assess') {
          notAssessed.push({ what: `Sub integration with ${id}`, reason: interpreted.summary });
        }
        for (const rec of interpreted.recommendations) {
          drafts.push({
            kind: 'sub_integration',
            speakers: [id, 'Sub'],
            severity: rec.severity,
            fixability: rec.fixability,
            finding: rec.finding,
            causes: [],
            action: rec.action
          });
        }
      }
    } else {
      gaps.push(subNotAnalysedLimitation());
    }

    const ranked = rank(drafts);
    const findings = ranked.slice(0, validated.max_findings).map((f, i) => ({ rank: i + 1, ...f }));
    const measurements = speakers.map(s => s.measurement);

    return {
      status: 'success',
      data: {
        summary: summarise(mains, ranked, notAssessed),
        overall_severity: worstSeverity(ranked.map(f => f.severity)),
        speakers: speakers.map(({ id, measurement: m }) => ({
          speaker_id: id,
          measurement_id: m.id,
          has_impulse_response: m.impulse_response !== undefined,
          data_quality: m.data_quality.confidence
        })),
        response_range_hz: [...RESPONSE_RANGE_HZ],
        findings,
        findings_total: ranked.length,
        not_assessed: notAssessed,
        details: detailCalls(mains, sub?.measurement),
        next_step: ranked.length === 0
          ? 'Nothing above the detection thresholds. Nothing needs changing on this evidence.'
          : 'Pick one finding, change one thing, measure the same speaker again from the same microphone position, and check it with ' +
            'rew_optimize_room validate_adjustment; a left_right finding by measuring both speakers again and running rew_checkup on them.',
        ...guardrailFields({
          frequencyResponses: measurements,
          impulseResponses: mains.map(s => s.measurement),
          listeningPosition: mains[0].measurement,
          roomDimensionsGiven: dimensionsM !== undefined,
          roomPositions: positions,
          scannedSurfaces: validated.room_dimensions?.surfaces !== undefined,
          causes,
          features,
          subIntegration: subAnalyses,
          nullNoise,
          gaps
        })
      }
    };
  } catch (error) {
    if (error instanceof z.ZodError) {
      return failed('validation_error', `Invalid input: ${error.errors.map(e => `${e.path.join('.')}: ${e.message}`).join(', ')}`, 'Check input parameters');
    }
    return failed('internal_error', error instanceof Error ? error.message : 'Unknown error', 'Check the measurements given');
  }
}

/** The measurements to check, by channel: the session's (fetched if they are not loaded yet) or the ones given. */
async function resolveSpeakers(input: z.output<typeof CheckupInputSchema>): Promise<{ speakers: Speaker[] } | { error: ToolResponse<never> }> {
  const given: Array<[SessionChannel, string | undefined]> = [
    ['left', input.left_measurement_id],
    ['right', input.right_measurement_id],
    ['mono', input.mono_measurement_id],
    ['sub', input.sub_measurement_id]
  ];
  if (input.session_id) {
    if (given.some(([, id]) => id)) {
      return { error: failed('validation_error', 'Give session_id or measurement IDs, not both', 'Leave the measurement IDs out to check the session') };
    }
    let session;
    try {
      session = getSession(input.session_id);
    } catch (error) {
      return { error: failed('session_error', error instanceof Error ? error.message : 'Session not found', 'Give measurement IDs instead') };
    }
    for (const m of session.measurements) {
      const stored = m.measurement_id ?? m.uuid;
      const id = stored !== undefined && measurementStore.has(stored) ? stored : await fetchForSession(m.uuid, m.channel);
      if (id === undefined) {
        return { error: failed('measurement_not_found', `The session's ${m.channel} measurement is not loaded on this server and could not be fetched from REW`, 'Connect with rew_api_connect, or capture it again') };
      }
      given.push([m.channel, id]);
    }
  }

  const speakers: Speaker[] = [];
  for (const [channel, id] of given) {
    if (id === undefined) continue;
    const measurement = measurementStore.get(id);
    if (!measurement) return { error: measurementNotFound(id, `${channel} measurement`) };
    const labelled = measurement.metadata.speaker_id;
    const expected = channel === 'mono' ? labelled : SPEAKER_IDS[channel];
    if (labelled !== expected && labelled !== 'Combined') {
      return {
        error: failed(
          'validation_error',
          `${id} was given as the ${channel} speaker but is labelled ${labelled}`,
          'Give it as the speaker it is labelled with, or load it again with the right speaker_id'
        )
      };
    }
    speakers.push({ channel, id: expected === 'Combined' ? 'C' : expected, measurement });
  }
  return { speakers };
}

const SPEAKER_IDS = { left: 'L', right: 'R', sub: 'Sub', mono: 'C' } as const;

/** Fetch a session's measurement from REW; the store ID, or undefined when it cannot be. */
async function fetchForSession(uuid: string | undefined, channel: SessionChannel): Promise<string | undefined> {
  if (uuid === undefined || !getActiveApiClient()) return undefined;
  const fetched = await executeApiGetMeasurement({
    measurement_uuid: uuid,
    include_ir: true,
    smoothing: 'none',
    store_measurement: true,
    metadata: { speaker_id: SPEAKER_IDS[channel], condition: 'session' }
  });
  return fetched.data?.measurement_id;
}

/** Add a peak or null, or join it to the same one already found on another speaker. */
function mergeFeature(drafts: Draft[], feature: DetectedIssue, assessment: CauseAssessment, speakerId: SpeakerId): void {
  const advice = adviseOnFeature(feature, assessment);
  const same = drafts.find(d =>
    d.kind === feature.kind && d.frequency_hz !== undefined && !d.speakers.includes(speakerId) &&
    Math.abs(Math.log2(d.frequency_hz / feature.frequency_hz)) <= FEATURE_MATCHING.same_frequency_octaves
  );
  const causes = assessment.candidates.map(c => ({ cause: c.cause, grade: c.grade }));
  if (same) {
    same.finding = `${same.finding}; on ${speakerId}: ${advice.finding}`;
    same.speakers.push(speakerId);
    // Likely only where it is on every speaker that shows the feature
    const here = new Map(causes.map(c => [c.cause as string, c.grade]));
    same.causes = [
      ...same.causes.map(c => ({ ...c, grade: here.get(c.cause) === 'likely' ? c.grade : 'possible' as const })),
      ...causes.filter(c => !same.causes.some(k => k.cause === c.cause)).map(c => ({ ...c, grade: 'possible' as const }))
    ];
    if (worstSeverity([same.severity, feature.severity]) !== same.severity) {
      // The worse of the two leads: its severity and its action
      same.severity = feature.severity;
      same.action = advice.action;
      same.fixability = advice.fixability;
    }
    return;
  }
  drafts.push({
    kind: feature.kind,
    speakers: [speakerId],
    frequency_hz: round(feature.frequency_hz, 1),
    severity: feature.severity,
    fixability: advice.fixability,
    finding: `${speakerId}: ${advice.finding}`,
    causes,
    action: advice.action
  });
}

/** The longest decay in each band summary range, one finding per measurement; returns its limitations. */
async function addDecay(
  drafts: Draft[],
  notAssessed: CheckupResult['not_assessed'],
  speakerId: SpeakerId,
  measurement: StoredMeasurement
): Promise<ConfidenceLimitation[]> {
  const decay = await executeDecay({ measurement_id: measurement.id, frequency_range_hz: [20, 500], decay_threshold_seconds: 0.4 });
  if (decay.status === 'error' || !decay.data) {
    notAssessed.push({ what: `Decay of ${speakerId}`, reason: decay.message ?? 'The decay analysis failed' });
    return [];
  }
  const { problematic_frequencies: long, overall_assessment, confidence_limitations } = decay.data;
  if (overall_assessment.quality === 'not_measurable') {
    notAssessed.push({ what: `Decay of ${speakerId}`, reason: 'No decay time could be measured at any analysed frequency.' });
  }
  if (long.length > 0) {
    const worst = long[0];
    const recommendation = decay.data.recommendations[0];
    const others = long.length > 1
      ? ` ${long.length} of the analysed frequencies are over it: ${long.map(p => `${p.frequency_hz.toFixed(0)} Hz`).join(', ')}.`
      : '';
    drafts.push({
      kind: 'long_decay',
      speakers: [speakerId],
      frequency_hz: round(worst.frequency_hz, 1),
      severity: worst.severity,
      fixability: 'treatment',
      finding: `${speakerId}: decay of ${worst.t60_seconds.toFixed(2)} s at ${worst.frequency_hz.toFixed(0)} Hz (${worst.confidence} confidence, ` +
        `±${(worst.relative_uncertainty * 100).toFixed(0)} %), over the ${worst.threshold_seconds.toFixed(1)} s threshold.${others}`,
      causes: worst.possible_causes.map(c => ({ cause: c.cause, grade: c.grade })),
      action: recommendation.action
    });
  }
  return confidence_limitations;
}

/** The measurement's strong early reflections, one finding each; returns its limitations. */
async function addReflections(
  drafts: Draft[],
  speakerId: SpeakerId,
  measurement: StoredMeasurement,
  room: z.output<typeof RoomDimensionsInputSchema> | undefined
): Promise<ConfidenceLimitation[]> {
  const impulse = await executeImpulse({ measurement_id: measurement.id, ...(room && { room_dimensions: room }) }, speakerId);
  if (impulse.status === 'error' || !impulse.data) return [limitation('not_measurable', `Reflections of ${speakerId}: ${impulse.message ?? 'the analysis failed'}`)];
  const strong = impulse.data.early_reflections.filter(r => r.severity === 'severe' || r.severity === 'significant');
  for (const r of strong) {
    const surfaces = r.surface_candidates ?? [];
    drafts.push({
      kind: 'reflection',
      speakers: [speakerId],
      delay_ms: round(r.delay_ms, 2),
      severity: 'significant',
      fixability: 'treatment',
      finding: `${speakerId}: reflection ${r.delay_ms.toFixed(1)} ms after the direct sound, ${r.level_relative_db.toFixed(1)} dB relative to it` +
        (surfaces.length > 0 ? ` (the given positions predict one from the ${surfaces.map(s => surfaceName(s.surface)).join(' or ')})` : ''),
      causes: surfaces.length > 0 ? [{ cause: 'room_surface', grade: 'possible' }] : [],
      action: surfaces.length > 0
        ? r.suggested_treatment?.action ?? 'Confirm the surface with a mirror before treating it'
        : 'Find the surface with a mirror at the listening position (or a blanket over the desk, then measure again) before treating anything'
    });
  }
  return impulse.data.confidence_limitations;
}

/** Easiest to change first, among findings of one severity. */
const FIXABILITY_ORDER: readonly Fixability[] = ['placement', 'settings', 'treatment', 'unfixable'];

/** Most severe first, then easiest to change; speakers and analyses keep their order otherwise. */
function rank(drafts: Draft[]): Draft[] {
  return [...drafts].sort((a, b) =>
    SEVERITY_ORDER.indexOf(b.severity) - SEVERITY_ORDER.indexOf(a.severity) ||
    FIXABILITY_ORDER.indexOf(a.fixability) - FIXABILITY_ORDER.indexOf(b.fixability)
  );
}

function summarise(mains: Speaker[], ranked: Draft[], notAssessed: CheckupResult['not_assessed']): string {
  const who = mains.map(s => s.id).join(' and ');
  if (ranked.length === 0) {
    return `Checked ${who}: nothing above the detection thresholds` + (notAssessed.length > 0 ? ` in what could be checked (${notAssessed.length} item(s) could not).` : '.');
  }
  const both = ranked.filter(f => (f.kind === 'peak' || f.kind === 'null') && f.speakers.length > 1).length;
  const likely = ranked.filter(f => f.causes.some(c => c.grade === 'likely')).length;
  return `Checked ${who}: ${ranked.length} finding(s), ${ranked.filter(f => f.severity === 'significant').length} significant. ` +
    (both > 0 ? `${both} peak(s)/null(s) appear on both speakers. ` : '') +
    (likely > 0 ? `A cause is likely for ${likely} of them; every other cause is only possible. ` : 'No cause is confirmed for any of them. ') +
    (notAssessed.length > 0 ? `${notAssessed.length} item(s) could not be assessed.` : '');
}

function detailCalls(mains: Speaker[], sub: StoredMeasurement | undefined): CheckupResult['details'] {
  const left = mains.find(s => s.channel === 'left')?.measurement;
  const right = mains.find(s => s.channel === 'right')?.measurement;
  const sides = left && right ? { left_measurement_id: left.id, right_measurement_id: right.id } : {};
  return mains.flatMap(({ id: speakerId, measurement: m }) => {
    const id = { measurement_id: m.id };
    return [
      { for: `peaks, nulls and causes of ${speakerId}`, tool: 'rew_analyze_room', arguments: { ...id, ...sides, ...(sub && { sub_measurement_id: sub.id }) } },
      ...(m.impulse_response
        ? [
            { for: `decay of ${speakerId}`, tool: 'rew_analyze_decay', arguments: id },
            { for: `reflections of ${speakerId}`, tool: 'rew_analyze_impulse', arguments: id }
          ]
        : [])
    ];
  });
}
