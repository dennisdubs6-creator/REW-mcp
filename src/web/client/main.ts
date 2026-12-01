/**
 * The page: what the server holds, drawn, and kept up to date.
 *
 * The server is asked every few seconds, so a measurement the assistant loads
 * through the MCP server appears here without a reload.
 */

import { getCurve, getLayouts, getState } from './api.js';
import { measurementName, type App } from './app.js';
import { ResponseChart, type ChartCurve, type ChartMark } from './chart.js';
import { CheckupPanel } from './checkup-panel.js';
import { fill, h } from './dom.js';
import { RoomPanel, type RoomChoice } from './room-panel.js';
import { CHART_RANGES, type ChartRange } from './scale.js';
import { SourcesPanel } from './sources-panel.js';
import type { DemoRoomView, DisplaySmoothing, WebCurve, WebMeasurement, WebState } from './wire.js';

const POLL_MS = 3000;
/** Curve colours in the stylesheet (`.c0` to `.c5`). */
const COLOURS = 6;
/** A new measurement is put on the chart by itself while fewer than this are shown. */
const AUTO_SHOW = 6;

const SMOOTHINGS: Array<[DisplaySmoothing, string]> = [
  ['none', 'As measured'],
  ['1/12', '1/12 octave'],
  ['1/6', '1/6 octave'],
  ['1/3', '1/3 octave']
];

class Page implements App {
  private state: WebState | undefined;
  private stateText = '';
  /** Every measurement seen so far, so a new one can be told from one the user hid. */
  private readonly seen = new Set<string>();
  private readonly shown = new Set<string>();
  /** Curves by measurement, load time and smoothing. */
  private readonly curves = new Map<string, WebCurve>();
  private range: ChartRange = 'bass';
  private smoothing: DisplaySmoothing = 'none';
  private marks: ChartMark[] = [];
  private focusHz: number | undefined;

  private readonly chart = new ResponseChart();
  private readonly roomPanel = new RoomPanel();
  private readonly sources = new SourcesPanel(this);
  private readonly checkup = new CheckupPanel(this);
  private readonly status = h('div', { class: 'top-status' });
  private readonly banner = h('div', {});
  private readonly list = h('section', { class: 'card' });
  private readonly chartControls = h('div', { class: 'chart-controls' });

  constructor(root: HTMLElement) {
    this.roomPanel.onChange = (): void => this.checkup.render();
    this.checkup.onMarks = (marks): void => {
      this.marks = marks;
      void this.drawChart();
    };
    this.chart.onMark = (rank): void => this.checkup.focusFinding(rank);

    fill(root,
      h('header', { class: 'top' },
        h('div', { class: 'brand' }, h('h1', {}, 'REW MCP'), h('span', {}, 'Room measurements, checked')),
        this.status),
      this.banner,
      h('main', { class: 'layout' },
        h('div', { class: 'side' }, this.list, this.sources.element, this.roomPanel.element),
        h('div', { class: 'main' },
          h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', {}, 'Response'), this.chartControls), this.chart.element),
          this.checkup.element)));

    this.renderList();
    this.renderChartControls();
    void this.drawChart();
    void this.refresh();
    void getLayouts().then(layouts => {
      if (layouts.status === 'success') this.roomPanel.setLayouts(layouts.data);
    });
    setInterval(() => {
      if (!document.hidden) void this.refresh();
    }, POLL_MS);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) void this.refresh();
    });
  }

  // ---- App ----

  measurements(): WebMeasurement[] {
    return this.state?.measurements ?? [];
  }

  rewConnected(): boolean {
    return this.state?.rew.connected === true;
  }

  async refresh(show: string[] = []): Promise<void> {
    const outcome = await getState();
    if (outcome.status === 'error') {
      const stale = outcome.error_type === 'stale_page';
      fill(this.banner, h('div', { class: 'banner', role: 'alert' },
        h('span', {}, `${outcome.message}. ${outcome.suggestion ?? ''}`),
        stale && h('button', { class: 'btn small', type: 'button', onclick: () => location.reload() }, 'Reload')));
      return;
    }
    fill(this.banner);
    const text = JSON.stringify(outcome.data);
    const changed = text !== this.stateText;
    this.state = outcome.data;
    this.stateText = text;

    const ids = new Set(outcome.data.measurements.map(m => m.id));
    for (const id of [...this.shown]) if (!ids.has(id)) this.shown.delete(id);
    for (const m of outcome.data.measurements) {
      // New here: shown by itself, until the chart is full
      if (!this.seen.has(m.id) && m.has_frequency_response && this.shown.size < AUTO_SHOW) this.shown.add(m.id);
      this.seen.add(m.id);
    }
    for (const m of outcome.data.measurements) if (show.includes(m.id) && m.has_frequency_response) this.shown.add(m.id);

    if (changed || show.length > 0) {
      this.renderStatus();
      this.renderList();
      this.sources.render();
      this.checkup.render();
      await this.drawChart();
    }
  }

  colourOf(measurementId: string): number {
    return Math.max(0, this.measurements().findIndex(m => m.id === measurementId)) % COLOURS;
  }

  isShown(measurementId: string): boolean {
    return this.shown.has(measurementId);
  }

  setShown(measurementId: string, shown: boolean): void {
    // Nothing to draw for a measurement without a frequency response
    if (shown && this.measurements().find(m => m.id === measurementId)?.has_frequency_response !== true) return;
    if (shown === this.shown.has(measurementId)) return;
    if (shown) this.shown.add(measurementId);
    else this.shown.delete(measurementId);
    this.renderList();
    void this.drawChart();
  }

  showOnly(measurementIds: string[]): void {
    this.shown.clear();
    for (const m of this.measurements()) if (measurementIds.includes(m.id) && m.has_frequency_response) this.shown.add(m.id);
    this.renderList();
    void this.drawChart();
  }

  focus(frequencyHz: number | undefined, reveal = false): void {
    this.focusHz = frequencyHz;
    if (reveal) this.chart.element.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    // A frequency outside the bass view is shown on the full range
    if (frequencyHz !== undefined && frequencyHz > CHART_RANGES.bass[1] && this.range === 'bass') {
      this.range = 'full';
      this.renderChartControls();
    }
    void this.drawChart();
  }

  room(): RoomChoice {
    return this.roomPanel.choice();
  }

  useDemoRoom(room: DemoRoomView['room_dimensions']): void {
    this.roomPanel.useDemo(room);
  }

  // ---- Drawing ----

  private renderStatus(): void {
    const state = this.state;
    if (!state) return;
    fill(this.status,
      h('span', {
        class: 'chip',
        title: state.server.with_mcp_server
          ? 'This page and the assistant use the same server: what either loads, both see.'
          : 'Started with “rew-mcp web”. It holds its own measurements, apart from any assistant.'
      }, state.server.with_mcp_server ? 'Shared with the assistant' : 'On its own'),
      h('span', { class: `chip ${state.rew.connected ? 'ok' : ''}` }, state.rew.connected ? 'REW connected' : 'REW not connected'),
      h('span', { class: 'chip quiet' }, `${state.server.name} ${state.server.version}`));
  }

  private renderList(): void {
    const all = this.measurements();
    const rows = all.map(m => {
      const id = `shown-${m.id}`;
      return h('li', {},
        h('input', {
          type: 'checkbox',
          id,
          checked: this.shown.has(m.id),
          disabled: !m.has_frequency_response,
          onchange: (event: Event) => this.setShown(m.id, (event.target as HTMLInputElement).checked)
        }),
        h('label', { for: id },
          h('span', { class: `swatch c${this.colourOf(m.id)}` }),
          h('span', { class: 'item-name' }, measurementName(m)),
          h('span', { class: 'item-meta' },
            h('span', { class: 'badge speaker' }, m.speaker_id),
            m.name !== undefined && h('span', {}, m.id),
            m.synthetic && h('span', { class: 'badge demo', title: 'Computed, not a measurement of any room' }, 'demo'),
            m.rew_uuid !== undefined && h('span', { class: 'badge' }, 'REW'),
            !m.has_impulse_response && h('span', { class: 'badge', title: 'No impulse response: decay and reflections cannot be checked' }, 'no IR'),
            !m.has_frequency_response && h('span', { class: 'badge', title: 'No frequency response to draw' }, 'no response'),
            (m.data_quality === 'low' || m.data_quality === 'uncertain') && h('span', { class: 'badge warn', title: 'The data quality checks at loading raised warnings' }, `${m.data_quality} quality`))));
    });
    fill(this.list,
      h('h2', {}, 'Measurements', all.length > 0 && h('span', { class: 'count' }, all.length)),
      all.length === 0
        ? h('p', { class: 'hint' }, 'None yet. Load some below: from REW, from a text export, or the demo room.')
        : h('ul', { class: 'measurements' }, ...rows));
  }

  private renderChartControls(): void {
    const range = (value: ChartRange, label: string): HTMLElement =>
      h('button', {
        class: 'seg',
        type: 'button',
        'aria-pressed': this.range === value ? 'true' : 'false',
        onclick: () => {
          this.range = value;
          this.renderChartControls();
          void this.drawChart();
        }
      }, label);
    fill(this.chartControls,
      h('div', { class: 'segs', role: 'group', 'aria-label': 'Frequency range' }, range('bass', '20–500 Hz'), range('full', 'Full range')),
      h('select', {
        'aria-label': 'Smoothing of the drawn curves',
        title: 'For looking only: every finding comes from the measurement as it is',
        onchange: (event: Event) => {
          this.smoothing = (event.target as HTMLSelectElement).value as DisplaySmoothing;
          void this.drawChart();
        }
      }, ...SMOOTHINGS.map(([value, label]) => h('option', { value, selected: value === this.smoothing }, label))));
  }

  private async drawChart(): Promise<void> {
    const smoothing = this.smoothing;
    const wanted = this.measurements().filter(m => this.shown.has(m.id));
    const curves: ChartCurve[] = [];
    await Promise.all(wanted.map(async m => {
      const key = `${m.id}|${m.loaded_at}|${smoothing}`;
      if (!this.curves.has(key)) {
        const outcome = await getCurve(m.id, smoothing);
        if (outcome.status === 'success') this.curves.set(key, outcome.data);
      }
    }));
    // Asked for something else meanwhile: that drawing wins
    if (smoothing !== this.smoothing) return;
    for (const m of this.measurements()) {
      const curve = this.curves.get(`${m.id}|${m.loaded_at}|${smoothing}`);
      if (!this.shown.has(m.id) || !curve) continue;
      curves.push({ id: m.id, label: measurementName(m), colour: this.colourOf(m.id), frequencies_hz: curve.frequencies_hz, spl_db: curve.spl_db });
    }
    this.chart.show({
      curves,
      range: this.range,
      marks: this.marks,
      ...(this.focusHz !== undefined && { focus_hz: this.focusHz }),
      empty: this.measurements().length === 0
        ? 'No measurement yet. Load one on the left, or try the demo room.'
        : 'Nothing is ticked to be drawn: tick a measurement on the left.'
    });
  }
}

const root = document.getElementById('app');
if (root) new Page(root);
