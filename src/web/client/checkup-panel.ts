/**
 * The checkup: which measurements to check, the ranked findings, what could
 * not be checked and what limits the result, and for a peak or null the check
 * of a change against a measurement taken after it.
 *
 * Every finding, cause, grade and limitation is the server's own, shown as it
 * is. The page adds no judgment.
 */

import { callTool } from './api.js';
import { measurementChoice, problemNote, type App } from './app.js';
import type { ChartMark } from './chart.js';
import { fill, h } from './dom.js';
import { formatHz } from './scale.js';
import type { CheckupView, FindingView, GuardrailView, Severity, SpeakerId, ToolOutcome, ValidationView, WebMeasurement } from './wire.js';

type Failure = Extract<ToolOutcome<unknown>, { status: 'error' }>;

type Role = 'left' | 'right' | 'single' | 'sub';

/** Which labels a measurement may carry to be checked in a role; the server refuses any other. */
const ROLE_LABELS: Record<Role, readonly SpeakerId[] | 'any'> = {
  left: ['L', 'Combined'],
  right: ['R', 'Combined'],
  sub: ['Sub', 'Combined'],
  single: 'any'
};

const ROLE_NAMES: Record<Role, string> = { left: 'Left', right: 'Right', single: 'Speaker', sub: 'Subwoofer' };

const KIND_NAMES: Record<FindingView['kind'], string> = {
  peak: 'Peak',
  null: 'Null',
  long_decay: 'Long decay',
  reflection: 'Early reflection',
  left_right: 'Left against right',
  sub_integration: 'Sub integration'
};

const CAUSE_NAMES: Record<string, string> = {
  room_mode: 'a room mode',
  sbir: 'speaker-boundary interference',
  boundary_gain: 'boundary reinforcement',
  speaker_response: 'the speaker’s own response',
  reflection: 'a reflection',
  insufficient_absorption: 'too little absorption',
  room_surface: 'a room surface'
};

const FIX_NAMES: Record<FindingView['fixability'], string> = {
  placement: 'try placement',
  settings: 'try settings',
  treatment: 'try treatment',
  unfixable: 'not fixable by these'
};

const VERDICT_NAMES: Record<ValidationView['improvement_type'], string> = {
  improved: 'Improved',
  slightly_improved: 'Slightly improved',
  unchanged: 'Unchanged',
  worsened: 'Worse',
  moved: 'Moved',
  not_measurable: 'Not measurable'
};

const DEFAULT_FINDINGS = 8;
const ALL_FINDINGS = 30;

/** A check of a change, per finding rank. */
interface ChangeCheck {
  open: boolean;
  speaker: SpeakerId;
  after: string;
  busy: boolean;
  outcome?: ToolOutcome<ValidationView>;
}

function fits(role: Role, m: WebMeasurement): boolean {
  const labels = ROLE_LABELS[role];
  // A main speaker is checked from its response, its impulse response or both; the sub by its response
  return (role !== 'sub' || m.has_frequency_response) && (labels === 'any' || labels.includes(m.speaker_id));
}

function severityBadge(severity: Severity): HTMLElement {
  return h('span', { class: `badge sev-${severity}` }, severity);
}

/** The limits every advice result carries, folded away but never left out. */
function limitations(result: GuardrailView): HTMLElement {
  const limits = result.confidence_limitations.filter(l => l.code !== 'synthetic_demo');
  return h('details', { class: 'limits' },
    h('summary', {}, `What limits this result (${limits.length})`),
    h('ul', {}, ...limits.map(l => h('li', {}, l.detail))));
}

export class CheckupPanel {
  readonly element = h('section', { class: 'card' });
  /** Called when the findings to mark on the chart change. */
  onMarks: (marks: ChartMark[]) => void = () => undefined;

  private mode: 'pair' | 'single' = 'pair';
  private readonly roles: Record<Role, string> = { left: '', right: '', single: '', sub: '' };
  /** Roles the user set by hand: a newer measurement no longer replaces them. */
  private readonly chosen = new Set<Role | 'mode'>();
  private busy = false;
  private maxFindings = DEFAULT_FINDINGS;
  private problem: Failure | string[] | undefined;
  private result: CheckupView | undefined;
  private usedRoom = '';
  private focused: number | undefined;
  private readonly checks = new Map<number, ChangeCheck>();
  private readonly setup = h('div', { class: 'setup' });
  private readonly output = h('div', { class: 'results' });

  constructor(private readonly app: App) {
    fill(this.element, h('h2', {}, 'Checkup'), this.setup, this.output);
    this.render();
  }

  /** Draw again after the server's measurements or the room changed. */
  render(): void {
    this.pickDefaults();
    this.renderSetup();
    this.renderOutput();
  }

  /** Show a finding as the one picked: from its mark on the chart. */
  focusFinding(rank: number): void {
    this.pick(rank, 'finding');
  }

  // ---- What to check ----

  /** The newest measurement that fits each role (one with a response before one without), unless the user chose one that is still there. */
  private pickDefaults(): void {
    const all = this.app.measurements();
    const newest = (role: Role): string => {
      const fitting = [...all].reverse().filter(m => fits(role, m) && (role === 'single' || m.speaker_id !== 'Combined'));
      return (fitting.find(m => m.has_frequency_response) ?? fitting[0])?.id ?? '';
    };
    for (const role of ['left', 'right', 'single', 'sub'] as const) {
      const still = all.some(m => m.id === this.roles[role] && fits(role, m));
      if (this.chosen.has(role) && (still || this.roles[role] === '')) continue;
      this.chosen.delete(role);
      this.roles[role] = newest(role);
    }
    if (!this.chosen.has('mode')) this.mode = this.roles.left === '' && this.roles.right === '' && this.roles.single !== '' ? 'single' : 'pair';
  }

  private renderSetup(): void {
    const all = this.app.measurements();
    if (all.length === 0) {
      fill(this.setup, h('p', { class: 'hint' }, 'Load a measurement first. The checkup then looks at the response, the decay, the early reflections, left against right and the sub, and lists what it finds, most severe first.'));
      return;
    }
    const select = (role: Role): HTMLElement =>
      h('label', { class: 'field' }, ROLE_NAMES[role],
        h('select', {
          onchange: (event: Event) => {
            this.roles[role] = (event.target as HTMLSelectElement).value;
            this.chosen.add(role);
          }
        },
          h('option', { value: '', selected: this.roles[role] === '' }, '—'),
          ...all.filter(m => fits(role, m)).map(m => h('option', { value: m.id, selected: m.id === this.roles[role] }, measurementChoice(m)))));
    const mode = (value: 'pair' | 'single', label: string): HTMLElement =>
      h('label', { class: 'check' },
        h('input', {
          type: 'radio',
          name: 'checkup-mode',
          checked: this.mode === value,
          onchange: () => {
            this.mode = value;
            this.chosen.add('mode');
            this.renderSetup();
          }
        }),
        label);
    const room = this.app.room();
    const roomLine = room.status === 'ready'
      ? `Room: ${room.description}.`
      : room.status === 'incomplete'
        ? 'Room: cannot be used yet (see Room).'
        : 'No room given: causes are graded from the measurements alone.';
    fill(this.setup,
      h('div', { class: 'row' }, mode('pair', 'Left and right'), mode('single', 'One speaker')),
      h('div', { class: 'grid3' }, ...(this.mode === 'pair' ? [select('left'), select('right')] : [select('single')]), select('sub')),
      h('p', { class: 'hint' }, roomLine),
      h('button', { class: 'btn primary', type: 'button', disabled: this.busy, onclick: () => void this.run(DEFAULT_FINDINGS) }, this.busy ? 'Checking…' : 'Run checkup'));
  }

  private async run(maxFindings: number): Promise<void> {
    const all = this.app.measurements();
    const ids = this.mode === 'pair'
      ? { left_measurement_id: this.roles.left, right_measurement_id: this.roles.right, sub_measurement_id: this.roles.sub }
      : { mono_measurement_id: this.roles.single, sub_measurement_id: this.roles.sub };
    const given = Object.fromEntries(Object.entries(ids).filter(([, id]) => id !== ''));
    const mains = Object.entries(given).filter(([key]) => key !== 'sub_measurement_id');
    const room = this.app.room();

    this.problem = undefined;
    if (mains.length === 0) this.problem = ['Choose at least one speaker measurement to check.'];
    else if (room.status === 'incomplete') this.problem = ['The room cannot be used yet.', ...room.problems];
    else if (room.status === 'ready' && room.demo && Object.values(given).some(id => all.find(m => m.id === id)?.synthetic !== true)) {
      this.problem = ['The room in use is the demo room, but these are not all demo measurements. Under Room, choose your own room or “No room given”.'];
    }
    if (this.problem) {
      this.renderOutput();
      return;
    }

    this.busy = true;
    this.renderSetup();
    const outcome = await callTool<CheckupView>('rew_checkup', {
      ...given,
      ...(room.status === 'ready' && { room_dimensions: room.argument }),
      max_findings: maxFindings
    });
    this.busy = false;
    this.checks.clear();
    this.focused = undefined;
    if (outcome.status === 'error') {
      this.problem = outcome;
      this.result = undefined;
    } else {
      this.result = outcome.data;
      this.maxFindings = maxFindings;
      this.usedRoom = room.status === 'ready' ? room.description : '';
      // The curves the findings are about
      for (const speaker of outcome.data.speakers) this.app.setShown(speaker.measurement_id, true);
    }
    this.app.focus(undefined);
    this.renderSetup();
    this.renderOutput();
    this.onMarks(this.marks());
  }

  private marks(): ChartMark[] {
    return (this.result?.findings ?? [])
      .filter((f): f is FindingView & { frequency_hz: number } => f.frequency_hz !== undefined)
      .map(f => ({ rank: f.rank, frequency_hz: f.frequency_hz, severity: f.severity, label: f.finding }));
  }

  // ---- What it found ----

  private renderOutput(): void {
    const parts: Array<Node | false | undefined> = [];
    if (Array.isArray(this.problem)) parts.push(h('div', { class: 'note error', role: 'alert' }, ...this.problem.map(line => h('p', {}, line))));
    else if (this.problem) parts.push(problemNote(this.problem));
    const result = this.result;
    if (result) {
      const synthetic = result.confidence_limitations.find(l => l.code === 'synthetic_demo');
      if (synthetic) parts.push(h('p', { class: 'note demo' }, `Demo: ${synthetic.detail}`));
      parts.push(h('div', { class: 'summary' }, severityBadge(result.overall_severity), h('p', {}, result.summary)));
      // A measurement loaded from an impulse response export alone has no response to search
      const noResponse = result.speakers.filter(s => this.app.measurements().find(m => m.id === s.measurement_id)?.has_frequency_response === false);
      parts.push(h('p', { class: 'hint' },
        `Checked ${result.speakers.map(s => `${s.speaker_id} (${s.measurement_id})`).join(', ')}. ` +
        `Peaks and nulls from ${formatHz(result.response_range_hz[0])} to ${formatHz(result.response_range_hz[1])} Hz. ` +
        noResponse.map(s => `${s.measurement_id} has no frequency response: no peaks or nulls were looked for in it. `).join('') +
        (this.usedRoom ? `Room: ${this.usedRoom}.` : 'No room given.')));
      if (result.findings.length > 0) {
        parts.push(h('ol', { class: 'findings' }, ...result.findings.map(f => this.finding(f, result))));
        if (result.findings_total > result.findings.length) {
          parts.push(h('div', { class: 'row' },
            h('span', { class: 'hint' }, `The ${result.findings.length} most severe of ${result.findings_total} findings.`),
            this.maxFindings < ALL_FINDINGS && h('button', { class: 'btn small', type: 'button', disabled: this.busy, onclick: () => void this.run(ALL_FINDINGS) }, `Show ${Math.min(ALL_FINDINGS, result.findings_total)}`)));
        }
        parts.push(h('p', { class: 'next' },
          'Pick one finding, change one thing, measure the same speaker again from the same microphone position, load it, and use “Check a change” on that finding.'));
      } else {
        parts.push(h('p', { class: 'next' }, result.next_step));
      }
      if (result.not_assessed.length > 0) {
        parts.push(h('div', { class: 'not-assessed' },
          h('h3', {}, 'Not checked'),
          h('ul', {}, ...result.not_assessed.map(n => h('li', {}, h('strong', {}, `${n.what}: `), n.reason)))));
      }
      parts.push(h('p', { class: 'hint' }, 'This is advice from one set of measurements. What to change is your call, and nothing here is applied for you.'));
      parts.push(limitations(result));
    }
    fill(this.output, ...parts);
  }

  private finding(f: FindingView, result: CheckupView): HTMLElement {
    const where = f.frequency_hz !== undefined ? `${formatHz(f.frequency_hz)} Hz` : f.delay_ms !== undefined ? `${f.delay_ms} ms` : '';
    const causes = f.causes.length > 0
      ? h('p', { class: 'causes' }, h('strong', {}, 'Candidate causes, none asserted: '),
        f.causes.map(c => `${CAUSE_NAMES[c.cause] ?? c.cause} (${c.grade})`).join(', '), '.')
      : false;
    const check = this.checks.get(f.rank);
    const canCheck = (f.kind === 'peak' || f.kind === 'null') && f.frequency_hz !== undefined;
    const item = h('li', { class: `finding${this.focused === f.rank ? ' focused' : ''}`, id: `finding-${f.rank}` },
      h('div', { class: 'finding-head' },
        h('span', { class: `rank sev-${f.severity}` }, f.rank),
        h('span', { class: 'finding-title' }, [KIND_NAMES[f.kind], where, f.speakers.join(' + ')].filter(Boolean).join(' · ')),
        severityBadge(f.severity),
        h('span', { class: 'badge' }, FIX_NAMES[f.fixability])),
      h('p', { class: 'finding-text' }, f.finding),
      causes,
      h('p', { class: 'action' }, h('strong', {}, 'What to try: '), f.action),
      h('div', { class: 'row' },
        f.frequency_hz !== undefined && h('button', { class: 'btn small', type: 'button', onclick: () => this.pick(f.rank, 'chart') }, 'Show on chart'),
        canCheck && h('button', { class: 'btn small', type: 'button', 'aria-expanded': check?.open === true ? 'true' : 'false', onclick: () => this.toggleCheck(f, result) }, 'Check a change')),
      check?.open === true && this.changeCheck(f, result, check));
    return item;
  }

  /** Pick a finding out, here and on the chart, and bring the other of the two into view. */
  private pick(rank: number, reveal: 'chart' | 'finding'): void {
    const finding = this.result?.findings.find(f => f.rank === rank);
    if (!finding) return;
    this.focused = rank;
    this.app.focus(finding.frequency_hz, reveal === 'chart');
    this.renderOutput();
    if (reveal === 'finding') document.getElementById(`finding-${rank}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // ---- Did a change help? ----

  /** The measurement of `speaker` the checkup ran on. */
  private before(result: CheckupView, speaker: SpeakerId): string | undefined {
    return result.speakers.find(s => s.speaker_id === speaker)?.measurement_id;
  }

  /** Other measurements labelled as the same speaker: what the same speaker measured again would be. */
  private afterChoices(result: CheckupView, speaker: SpeakerId): WebMeasurement[] {
    const all = this.app.measurements();
    const before = all.find(m => m.id === this.before(result, speaker));
    return before ? all.filter(m => m.id !== before.id && m.speaker_id === before.speaker_id && m.has_frequency_response) : [];
  }

  private toggleCheck(f: FindingView, result: CheckupView): void {
    const check = this.checks.get(f.rank);
    if (check) check.open = !check.open;
    else {
      const speaker = f.speakers[0];
      this.checks.set(f.rank, { open: true, speaker, after: this.afterChoices(result, speaker).at(-1)?.id ?? '', busy: false });
    }
    this.renderOutput();
  }

  private changeCheck(f: FindingView, result: CheckupView, check: ChangeCheck): HTMLElement {
    const choices = this.afterChoices(result, check.speaker);
    if (!choices.some(m => m.id === check.after)) check.after = choices.at(-1)?.id ?? '';
    const before = this.before(result, check.speaker);
    const parts: Array<Node | false | undefined> = [];
    const fields: HTMLElement[] = [];
    if (f.speakers.length > 1) {
      fields.push(h('label', { class: 'field' }, 'Speaker',
        h('select', {
          disabled: check.busy,
          onchange: (event: Event) => {
            check.speaker = (event.target as HTMLSelectElement).value as SpeakerId;
            check.after = '';
            check.outcome = undefined;
            this.renderOutput();
          }
        }, ...f.speakers.map(s => h('option', { value: s, selected: s === check.speaker }, s)))));
    }
    if (choices.length === 0) {
      if (fields.length > 0) parts.push(h('div', { class: 'fields' }, ...fields));
      parts.push(h('p', { class: 'hint' },
        `Before: ${before ?? '—'}. Change one thing, measure speaker ${check.speaker} again from the same microphone position, and load it: it then appears here as the measurement after the change.`));
    } else {
      fields.push(h('label', { class: 'field' }, `After the change (before: ${before ?? '—'})`,
        h('select', {
          disabled: check.busy,
          onchange: (event: Event) => {
            check.after = (event.target as HTMLSelectElement).value;
            // The verdict was about another measurement
            check.outcome = undefined;
            this.renderOutput();
          }
        }, ...choices.map(m => h('option', { value: m.id, selected: m.id === check.after }, measurementChoice(m))))));
      parts.push(
        h('div', { class: 'fields' }, ...fields),
        h('button', { class: 'btn small primary', type: 'button', disabled: check.busy, onclick: () => void this.runCheck(f, result, check) }, check.busy ? 'Checking…' : 'Check'));
    }
    const outcome = check.outcome;
    if (outcome?.status === 'error') parts.push(problemNote(outcome));
    if (outcome?.status === 'success') {
      const verdict = outcome.data;
      parts.push(h('div', { class: 'verdict' },
        h('span', { class: `badge verdict-${verdict.improvement_type}` }, VERDICT_NAMES[verdict.improvement_type]),
        h('p', {}, verdict.summary),
        h('p', { class: 'hint' }, verdict.explanation ?? verdict.reason ?? ''),
        limitations(verdict)));
    }
    return h('div', { class: 'change-check' }, ...parts);
  }

  private async runCheck(f: FindingView, result: CheckupView, check: ChangeCheck): Promise<void> {
    const before = this.before(result, check.speaker);
    const after = check.after;
    if (before === undefined || after === '' || f.frequency_hz === undefined) return;
    check.busy = true;
    this.renderOutput();
    check.outcome = await callTool<ValidationView>('rew_optimize_room', {
      action: 'validate_adjustment',
      pre_measurement_id: before,
      measurement_id: after,
      target_frequency_hz: f.frequency_hz,
      target_category: f.kind
    });
    check.busy = false;
    // The two curves compared and no others, with the frequency pointed out
    this.app.showOnly([before, after]);
    this.focused = f.rank;
    this.app.focus(f.frequency_hz);
    this.renderOutput();
  }
}
