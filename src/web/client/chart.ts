/**
 * The response chart: the measurements shown, on a log frequency axis, with
 * the checkup's findings marked where they are and a readout under the
 * pointer. It draws what it is given and holds no measurement itself.
 */

import { fill, h, svg } from './dom.js';
import { CHART_RANGES, dbAxis, formatHz, frequencyAt, frequencyTicks, levelAt, logPosition, type ChartRange } from './scale.js';
import type { Severity } from './wire.js';

export interface ChartCurve {
  id: string;
  label: string;
  /** Index into the curve colours of the stylesheet. */
  colour: number;
  frequencies_hz: number[];
  spl_db: number[];
}

/** A finding with a frequency, marked above the plot by its rank. */
export interface ChartMark {
  rank: number;
  frequency_hz: number;
  severity: Severity;
  label: string;
}

export interface ChartView {
  curves: ChartCurve[];
  range: ChartRange;
  marks: ChartMark[];
  /** A frequency to point out: the finding the user picked. */
  focus_hz?: number;
  /** Said in place of the chart when there is nothing to draw. */
  empty: string;
}

const HEIGHT = 380;
/** Room above the plot for two rows of finding marks. */
const MARGIN = { left: 48, right: 16, top: 50, bottom: 34 } as const;
const MARK_RADIUS = 10;

export class ResponseChart {
  /** Put this in the page. */
  readonly element: HTMLElement = h('div', { class: 'chart' });
  /** Called with a finding's rank when its mark is clicked. */
  onMark: (rank: number) => void = () => undefined;

  private view: ChartView = { curves: [], range: 'bass', marks: [], empty: '' };
  private width = 0;
  private readonly tooltip = h('div', { class: 'chart-tip', hidden: true });

  constructor() {
    new ResizeObserver(() => {
      const width = Math.floor(this.element.clientWidth);
      if (width !== this.width) this.draw();
    }).observe(this.element);
  }

  show(view: ChartView): void {
    this.view = view;
    this.draw();
  }

  private draw(): void {
    const { curves, range, marks, focus_hz } = this.view;
    this.width = Math.floor(this.element.clientWidth);
    const [low, high] = CHART_RANGES[range];
    const axis = dbAxis(curves, low, high);
    if (!axis || this.width < 120) {
      fill(this.element, h('p', { class: 'chart-empty' }, this.view.empty));
      return;
    }

    const width = this.width;
    const plot = { left: MARGIN.left, top: MARGIN.top, width: width - MARGIN.left - MARGIN.right, height: HEIGHT - MARGIN.top - MARGIN.bottom };
    const right = plot.left + plot.width;
    const bottom = plot.top + plot.height;
    const x = (hz: number): number => plot.left + logPosition(hz, low, high) * plot.width;
    const y = (db: number): number => plot.top + ((axis.high - db) / (axis.high - axis.low)) * plot.height;
    const px = (value: number): string => value.toFixed(1);

    const root = svg('svg', {
      viewBox: `0 0 ${width} ${HEIGHT}`,
      width,
      height: HEIGHT,
      role: 'img',
      'aria-label': `Frequency response of ${curves.map(c => c.label).join(', ')}, ${formatHz(low)} Hz to ${formatHz(high)} Hz`
    });

    // Grid
    const { major, minor } = frequencyTicks(low, high);
    for (const f of minor) root.append(svg('line', { class: 'grid minor', x1: px(x(f)), y1: plot.top, x2: px(x(f)), y2: bottom }));
    for (const f of major) {
      root.append(svg('line', { class: 'grid', x1: px(x(f)), y1: plot.top, x2: px(x(f)), y2: bottom }));
      root.append(svg('text', { class: 'tick', x: px(x(f)), y: bottom + 16, 'text-anchor': 'middle' }, formatHz(f)));
    }
    for (const db of axis.ticks) {
      root.append(svg('line', { class: 'grid', x1: plot.left, y1: px(y(db)), x2: right, y2: px(y(db)) }));
      root.append(svg('text', { class: 'tick', x: plot.left - 7, y: px(y(db) + 4), 'text-anchor': 'end' }, db));
    }
    root.append(svg('text', { class: 'axis', x: right, y: HEIGHT - 4, 'text-anchor': 'end' }, 'Hz'));
    root.append(svg('text', { class: 'axis', x: 6, y: plot.top - 8 }, 'dB SPL'));
    root.append(svg('rect', { class: 'plot', x: plot.left, y: plot.top, width: plot.width, height: plot.height }));

    // Curves, clipped to the plot
    const clipId = 'chart-plot';
    root.append(svg('clipPath', { id: clipId }, svg('rect', { x: plot.left, y: plot.top, width: plot.width, height: plot.height })));
    const drawn = svg('g', { 'clip-path': `url(#${clipId})` });
    for (const curve of curves) {
      let d = '';
      curve.frequencies_hz.forEach((f, i) => {
        // A little past each edge, so the line runs to the edge of the plot
        if (f < low * 0.9 || f > high * 1.1) return;
        d += `${d === '' ? 'M' : 'L'}${px(x(f))} ${px(y(curve.spl_db[i]))}`;
      });
      if (d !== '') drawn.append(svg('path', { class: `curve c${curve.colour}`, d }));
    }
    if (focus_hz !== undefined && focus_hz >= low && focus_hz <= high) {
      drawn.append(svg('line', { class: 'focus-line', x1: px(x(focus_hz)), y1: plot.top, x2: px(x(focus_hz)), y2: bottom }));
    }
    root.append(drawn);

    // The pointer's readout; under the marks, so a mark can still be clicked
    const cross = svg('g', { class: 'cross', visibility: 'hidden' });
    const crossLine = svg('line', { class: 'cross-line', y1: plot.top, y2: bottom });
    cross.append(crossLine);
    const dots = curves.map(curve => {
      const dot = svg('circle', { class: `cross-dot c${curve.colour}`, r: 4 });
      cross.append(dot);
      return dot;
    });
    root.append(cross);
    const surface = svg('rect', { class: 'surface', x: plot.left, y: plot.top, width: plot.width, height: plot.height });
    surface.addEventListener('pointermove', event => {
      const bounds = root.getBoundingClientRect();
      const at = Math.min(right, Math.max(plot.left, event.clientX - bounds.left));
      const hz = frequencyAt((at - plot.left) / plot.width, low, high);
      crossLine.setAttribute('x1', px(at));
      crossLine.setAttribute('x2', px(at));
      const rows: HTMLElement[] = [];
      curves.forEach((curve, i) => {
        const level = levelAt(curve, hz);
        // Not `visibility`: a child's own value would show it through the hidden group
        dots[i].setAttribute('display', level === undefined ? 'none' : 'inline');
        if (level === undefined) return;
        dots[i].setAttribute('cx', px(at));
        dots[i].setAttribute('cy', px(y(level)));
        rows.push(h('div', { class: 'tip-row' },
          h('span', { class: `swatch c${curve.colour}` }),
          h('span', { class: 'tip-label' }, curve.label),
          h('span', { class: 'tip-value' }, `${level.toFixed(1)} dB`)));
      });
      cross.setAttribute('visibility', 'visible');
      fill(this.tooltip, h('div', { class: 'tip-hz' }, `${formatHz(hz)} Hz`), ...rows);
      this.tooltip.hidden = false;
      // Beside the pointer, on the side with more room
      const leftSide = at > plot.left + plot.width / 2;
      this.tooltip.style.left = leftSide ? '' : `${at + 14}px`;
      this.tooltip.style.right = leftSide ? `${width - at + 14}px` : '';
      this.tooltip.style.top = `${plot.top + 8}px`;
    });
    surface.addEventListener('pointerleave', () => {
      cross.setAttribute('visibility', 'hidden');
      this.tooltip.hidden = true;
    });
    root.append(surface);

    // Findings, by rank, above the plot; a second row where two would overlap
    let lastX = [-Infinity, -Infinity];
    for (const mark of [...marks].filter(m => m.frequency_hz >= low && m.frequency_hz <= high).sort((a, b) => a.frequency_hz - b.frequency_hz)) {
      const at = x(mark.frequency_hz);
      const row = at - lastX[0] >= 2 * MARK_RADIUS + 2 ? 0 : at - lastX[1] >= 2 * MARK_RADIUS + 2 ? 1 : 0;
      lastX = row === 0 ? [at, lastX[1]] : [lastX[0], at];
      const cy = plot.top - MARK_RADIUS - 4 - row * (2 * MARK_RADIUS + 2);
      const focused = focus_hz !== undefined && Math.abs(mark.frequency_hz - focus_hz) < 1e-6;
      const group = svg('g', { class: `mark sev-${mark.severity}${focused ? ' focused' : ''}`, tabindex: 0, role: 'button', 'aria-label': `Finding ${mark.rank}: ${mark.label}` },
        svg('title', {}, mark.label),
        svg('line', { class: 'mark-stem', x1: px(at), y1: cy + MARK_RADIUS, x2: px(at), y2: plot.top }),
        svg('circle', { cx: px(at), cy, r: MARK_RADIUS }),
        svg('text', { x: px(at), y: cy + 4, 'text-anchor': 'middle' }, mark.rank));
      group.addEventListener('click', () => this.onMark(mark.rank));
      group.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          this.onMark(mark.rank);
        }
      });
      root.append(group);
    }

    this.tooltip.hidden = true;
    fill(this.element, root, this.tooltip);
  }
}
