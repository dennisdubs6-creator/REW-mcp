/**
 * Response chart: numbers in, SVG string out.
 *
 * Draws one or more frequency-response curves on a log frequency axis, with
 * the features a tool reported marked at their reported frequency and level,
 * an optional ±1 standard deviation band from measured repeatability, and
 * band-average segments. Pure: no MCP, store or measurement imports, so it is
 * tested directly as well as through the tools that use it.
 *
 * The SVG is self-contained (no external fonts, scripts or stylesheets) and
 * draws its own opaque background, with a light palette and a dark one picked
 * by `prefers-color-scheme`, so it reads in light and dark clients alike.
 */

/** Chart width, px (the SVG viewBox). The height is 440 px plus one legend row per entry. */
export const CHART_WIDTH = 800;

/** Plot area inside the chart, px; the legend, when there is one, sits between the title and the plot. */
const PLOT = { left: 64, right: 24, top: 52, bottom: 56 } as const;
const PLOT_WIDTH = CHART_WIDTH - PLOT.left - PLOT.right;
const PLOT_HEIGHT = 332;
const LEGEND_ROW = 18;

/** At most this many feature markers carry a text label (all are drawn). */
const MAX_MARKER_LABELS = 8;

/** One third-octave band of measured repeatability. */
export interface ChartStdDevBand {
  low_hz: number;
  high_hz: number;
  std_dev_db: number;
}

/** How a curve is drawn. */
export type ChartCurveStyle = 'primary' | 'secondary' | 'target';

export interface ChartCurve {
  /** Legend text, e.g. the measurement id and condition. Escaped before use. */
  label: string;
  style: ChartCurveStyle;
  frequencies_hz: number[];
  levels_db: number[];
  /** Measured repeatability: draws a ±1 standard deviation band around the curve. */
  std_dev_bands?: ChartStdDevBand[];
}

/** A reported feature: drawn at (frequency_hz, level_db), with a stem to its baseline. */
export interface ChartMarker {
  kind: 'peak' | 'null' | 'deviation';
  /** Index into `curves` whose colour the marker takes. */
  curve: number;
  frequency_hz: number;
  /** Level the marker sits at, dB (on the curve at `frequency_hz`). */
  level_db: number;
  /** Level the stem runs to: the feature's baseline, or the target. Omitted: no stem. */
  reference_db?: number;
  /** Short text beside the marker and in its tooltip. Escaped before use. */
  label: string;
}

/** A level over a frequency span, e.g. a band average. */
export interface ChartSegment {
  curve: number;
  low_hz: number;
  high_hz: number;
  level_db: number;
  label: string;
}

export interface ResponseChartSpec {
  /** Says which measurement(s). Escaped before use. */
  title: string;
  subtitle?: string;
  /** Default `Level (dB SPL)`. */
  y_label?: string;
  curves: ChartCurve[];
  markers?: ChartMarker[];
  segments?: ChartSegment[];
  /** Frequencies marked with a vertical dashed line (e.g. the frequency validated). */
  frequency_lines_hz?: number[];
  /** Prefix for the SVG's element ids, so two charts inlined in one page do not clash. Default `rew-chart`. */
  id?: string;
  /** Frequency span to draw; default the curves' span. */
  frequency_range_hz?: [number, number];
}

/** Escape text for SVG element content and attribute values. */
export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Map from data to chart coordinates. */
interface Axes {
  x(hz: number): number;
  y(db: number): number;
  /** Top of the plot area, px. */
  top: number;
  fLow: number;
  fHigh: number;
  dbLow: number;
  dbHigh: number;
}

const NUMBER_DIGITS = 1;

function n(value: number): string {
  return Number(value.toFixed(NUMBER_DIGITS)).toString();
}

function formatHz(hz: number): string {
  if (hz >= 1000) return `${Number((hz / 1000).toFixed(1))}k`;
  return `${Number(hz.toFixed(hz < 10 ? 1 : 0))}`;
}

/**
 * Render the chart as an SVG document.
 *
 * @throws when there is no curve with at least two points in range.
 */
export function renderResponseChart(spec: ResponseChartSpec): string {
  const legend = legendEntries(spec);
  const axes = buildAxes(spec, PLOT.top + (legend.length > 0 ? legend.length * LEGEND_ROW + 8 : 0));
  const height = axes.top + PLOT_HEIGHT + PLOT.bottom;
  const id = (spec.id ?? 'rew-chart').replace(/[^A-Za-z0-9_-]/g, '_');
  const curveClass = (index: number): string => `s-${spec.curves[index]?.style ?? 'primary'}`;

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CHART_WIDTH} ${height}" ` +
      `width="${CHART_WIDTH}" height="${height}" class="rew-chart" role="img" aria-labelledby="${id}-title" ` +
      `font-family="system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="12">`
  );
  parts.push(`<title id="${id}-title">${escapeXml(spec.title)}</title>`);
  parts.push(`<style>${STYLE}</style>`);
  parts.push(`<rect class="bg" x="0" y="0" width="${CHART_WIDTH}" height="${height}"/>`);
  parts.push(`<text class="title" x="${PLOT.left}" y="22">${escapeXml(spec.title)}</text>`);
  if (spec.subtitle) {
    parts.push(`<text class="sub" x="${PLOT.left}" y="38">${escapeXml(spec.subtitle)}</text>`);
  }

  parts.push(renderGrid(axes, spec.y_label ?? 'Level (dB SPL)'));

  // Clip curves and bands to the plot area
  parts.push(
    `<clipPath id="${id}-plot"><rect x="${PLOT.left}" y="${axes.top}" width="${PLOT_WIDTH}" height="${PLOT_HEIGHT}"/></clipPath>`
  );
  parts.push(`<g clip-path="url(#${id}-plot)">`);
  spec.curves.forEach((curve, i) => {
    if (curve.std_dev_bands && curve.std_dev_bands.length > 0) {
      for (const d of stdDevBandPaths(curve, axes)) {
        parts.push(`<path class="band ${curveClass(i)}" d="${d}"/>`);
      }
    }
  });
  for (const hz of spec.frequency_lines_hz ?? []) {
    if (hz < axes.fLow || hz > axes.fHigh) continue;
    const x = n(axes.x(hz));
    parts.push(`<line class="fline" x1="${x}" y1="${axes.top}" x2="${x}" y2="${axes.top + PLOT_HEIGHT}"/>`);
  }
  spec.curves.forEach((curve, i) => {
    const d = curvePath(curve, axes);
    if (d) parts.push(`<path class="curve ${curveClass(i)}" data-curve="${i}" d="${d}"/>`);
  });
  for (const s of spec.segments ?? []) {
    const lo = Math.max(s.low_hz, axes.fLow);
    const hi = Math.min(s.high_hz, axes.fHigh);
    if (lo >= hi) continue;
    const y = n(axes.y(s.level_db));
    parts.push(
      `<line class="segment ${curveClass(s.curve)}" data-curve="${s.curve}" x1="${n(axes.x(lo))}" y1="${y}" x2="${n(axes.x(hi))}" y2="${y}">` +
        `<title>${escapeXml(s.label)}</title></line>`
    );
  }
  parts.push('</g>');

  parts.push(renderMarkers(spec.markers ?? [], axes, curveClass));
  if (legend.length > 0) parts.push(renderLegend(legend, curveClass));
  parts.push('</svg>');
  return parts.join('\n');
}

// ============================================================================
// Axes
// ============================================================================

function buildAxes(spec: ResponseChartSpec, top: number): Axes {
  let fLow = Infinity;
  let fHigh = -Infinity;
  for (const c of spec.curves) {
    for (const f of c.frequencies_hz) {
      if (f > 0 && Number.isFinite(f)) {
        fLow = Math.min(fLow, f);
        fHigh = Math.max(fHigh, f);
      }
    }
  }
  if (spec.frequency_range_hz) {
    fLow = Math.max(fLow, spec.frequency_range_hz[0]);
    fHigh = Math.min(fHigh, spec.frequency_range_hz[1]);
  }
  if (!(fLow < fHigh)) {
    throw new Error('Nothing to chart: no curve has two or more points in the frequency range');
  }

  let dbLow = Infinity;
  let dbHigh = -Infinity;
  const include = (db: number): void => {
    if (!Number.isFinite(db)) return;
    dbLow = Math.min(dbLow, db);
    dbHigh = Math.max(dbHigh, db);
  };
  for (const c of spec.curves) {
    c.frequencies_hz.forEach((f, i) => {
      if (f < fLow || f > fHigh) return;
      const sd = c.std_dev_bands ? stdDevAt(c.std_dev_bands, f) : undefined;
      include(c.levels_db[i] + (sd ?? 0));
      include(c.levels_db[i] - (sd ?? 0));
    });
  }
  for (const m of spec.markers ?? []) {
    if (m.frequency_hz < fLow || m.frequency_hz > fHigh) continue;
    include(m.level_db);
    if (m.reference_db !== undefined) include(m.reference_db);
  }
  for (const s of spec.segments ?? []) include(s.level_db);
  if (!(dbLow <= dbHigh)) {
    throw new Error('Nothing to chart: no finite levels in the frequency range');
  }

  const step = dbStep(dbHigh - dbLow);
  // Pad (more above, for marker labels), then snap outward to the tick step
  const pad = Math.max(1, 0.06 * (dbHigh - dbLow));
  dbLow = Math.floor((dbLow - pad) / step) * step;
  dbHigh = Math.ceil((dbHigh + 1.5 * pad) / step) * step;

  const logLow = Math.log10(fLow);
  const logSpan = Math.log10(fHigh) - logLow;
  return {
    top,
    fLow,
    fHigh,
    dbLow,
    dbHigh,
    x: (hz: number) => PLOT.left + ((Math.log10(hz) - logLow) / logSpan) * PLOT_WIDTH,
    y: (db: number) => top + ((dbHigh - db) / (dbHigh - dbLow)) * PLOT_HEIGHT
  };
}

function dbStep(span: number): number {
  if (span <= 12) return 2;
  if (span <= 30) return 5;
  if (span <= 60) return 10;
  return 20;
}

/** 1-2-5 decades, plus the gridlines between them. */
function frequencyTicks(fLow: number, fHigh: number): { major: number[]; minor: number[] } {
  const major: number[] = [];
  const minor: number[] = [];
  for (let decade = Math.pow(10, Math.floor(Math.log10(fLow))); decade <= fHigh; decade *= 10) {
    for (let k = 1; k <= 9; k++) {
      const f = k * decade;
      if (f < fLow * 0.999 || f > fHigh * 1.001) continue;
      (k === 1 || k === 2 || k === 5 ? major : minor).push(f);
    }
  }
  return { major, minor };
}

function renderGrid(axes: Axes, yLabel: string): string {
  const parts: string[] = [];
  const bottom = axes.top + PLOT_HEIGHT;
  const right = PLOT.left + PLOT_WIDTH;
  parts.push(`<rect class="plot" x="${PLOT.left}" y="${axes.top}" width="${PLOT_WIDTH}" height="${PLOT_HEIGHT}"/>`);

  const { major, minor } = frequencyTicks(axes.fLow, axes.fHigh);
  for (const f of minor) {
    const x = n(axes.x(f));
    parts.push(`<line class="grid minor" x1="${x}" y1="${axes.top}" x2="${x}" y2="${bottom}"/>`);
  }
  for (const f of major) {
    const x = n(axes.x(f));
    parts.push(`<line class="grid x-tick" data-hz="${f}" x1="${x}" y1="${axes.top}" x2="${x}" y2="${bottom}"/>`);
    parts.push(`<text class="tick" x="${x}" y="${bottom + 16}" text-anchor="middle">${formatHz(f)}</text>`);
  }

  const step = dbStep(axes.dbHigh - axes.dbLow - 2);
  for (let db = axes.dbLow; db <= axes.dbHigh + 1e-9; db += step) {
    const y = n(axes.y(db));
    parts.push(`<line class="grid y-tick" data-db="${db}" x1="${PLOT.left}" y1="${y}" x2="${right}" y2="${y}"/>`);
    parts.push(`<text class="tick" x="${PLOT.left - 6}" y="${y}" dy="4" text-anchor="end">${db}</text>`);
  }

  parts.push(
    `<text class="axis" x="${PLOT.left + PLOT_WIDTH / 2}" y="${axes.top + PLOT_HEIGHT + PLOT.bottom - 12}" text-anchor="middle">Frequency (Hz)</text>`
  );
  parts.push(
    `<text class="axis" transform="translate(16 ${axes.top + PLOT_HEIGHT / 2}) rotate(-90)" text-anchor="middle">${escapeXml(yLabel)}</text>`
  );
  return parts.join('\n');
}

// ============================================================================
// Curves
// ============================================================================

/**
 * Decimate to what the plot width can show: per pixel column keep the first,
 * lowest and highest point (in frequency order), so peaks and nulls survive.
 */
function decimate(points: Array<[number, number]>): Array<[number, number]> {
  if (points.length <= PLOT_WIDTH * 2) return points;
  const out: Array<[number, number]> = [];
  let column = -1;
  let bucket: Array<[number, number]> = [];
  const flush = (): void => {
    if (bucket.length === 0) return;
    let lo = bucket[0];
    let hi = bucket[0];
    for (const p of bucket) {
      if (p[1] < lo[1]) lo = p;
      if (p[1] > hi[1]) hi = p;
    }
    const keep = [bucket[0], lo, hi, bucket[bucket.length - 1]]
      .filter((p, i, all) => all.indexOf(p) === i)
      .sort((a, b) => a[0] - b[0]);
    out.push(...keep);
    bucket = [];
  };
  for (const p of points) {
    const c = Math.floor(p[0]);
    if (c !== column) {
      flush();
      column = c;
    }
    bucket.push(p);
  }
  flush();
  return out;
}

function pathFrom(points: Array<[number, number]>): string {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'}${n(p[0])} ${n(p[1])}`).join('');
}

function curvePath(curve: ChartCurve, axes: Axes): string | null {
  const points: Array<[number, number]> = [];
  curve.frequencies_hz.forEach((f, i) => {
    const db = curve.levels_db[i];
    if (f < axes.fLow || f > axes.fHigh || !Number.isFinite(db)) return;
    points.push([axes.x(f), axes.y(db)]);
  });
  if (points.length < 2) return null;
  return pathFrom(decimate(points));
}

function stdDevAt(bands: ChartStdDevBand[], hz: number): number | undefined {
  return bands.find(b => hz >= b.low_hz && hz < b.high_hz)?.std_dev_db;
}

/** One closed path per run of points that fall inside a repeatability band. */
function stdDevBandPaths(curve: ChartCurve, axes: Axes): string[] {
  const runs: Array<Array<{ x: number; hi: number; lo: number }>> = [];
  let run: Array<{ x: number; hi: number; lo: number }> = [];
  curve.frequencies_hz.forEach((f, i) => {
    const sd = f >= axes.fLow && f <= axes.fHigh ? stdDevAt(curve.std_dev_bands ?? [], f) : undefined;
    const db = curve.levels_db[i];
    if (sd === undefined || !Number.isFinite(db)) {
      if (run.length > 1) runs.push(run);
      run = [];
      return;
    }
    run.push({ x: axes.x(f), hi: axes.y(db + sd), lo: axes.y(db - sd) });
  });
  if (run.length > 1) runs.push(run);
  return runs.map(r => {
    const upper = decimate(r.map(p => [p.x, p.hi] as [number, number]));
    const lower = decimate(r.map(p => [p.x, p.lo] as [number, number])).reverse();
    return `${pathFrom([...upper, ...lower])}Z`;
  });
}

// ============================================================================
// Markers and legend
// ============================================================================

function renderMarkers(markers: ChartMarker[], axes: Axes, curveClass: (i: number) => string): string {
  const parts: string[] = [];
  const inRange = markers.filter(m => m.frequency_hz >= axes.fLow && m.frequency_hz <= axes.fHigh);
  inRange.forEach((m, i) => {
    const x = n(axes.x(m.frequency_hz));
    const y = n(axes.y(m.level_db));
    const cls = curveClass(m.curve);
    parts.push(`<g class="marker marker-${m.kind}" data-curve="${m.curve}">`);
    parts.push(`<title>${escapeXml(m.label)}</title>`);
    if (m.reference_db !== undefined) {
      parts.push(
        `<line class="stem ${cls}" x1="${x}" y1="${y}" x2="${x}" y2="${n(axes.y(m.reference_db))}"/>` +
          `<line class="base ${cls}" x1="${n(axes.x(m.frequency_hz) - 5)}" y1="${n(axes.y(m.reference_db))}" ` +
          `x2="${n(axes.x(m.frequency_hz) + 5)}" y2="${n(axes.y(m.reference_db))}"/>`
      );
    }
    parts.push(`<circle class="dot ${cls}" cx="${x}" cy="${y}" r="4"/>`);
    if (i < MAX_MARKER_LABELS) {
      // Peaks are labelled above, nulls below; deviations on the side away from the reference
      const below = m.kind === 'null' || (m.kind === 'deviation' && m.reference_db !== undefined && m.level_db < m.reference_db);
      parts.push(
        `<text class="mlabel" x="${x}" y="${n(axes.y(m.level_db) + (below ? 16 : -9))}" text-anchor="middle">${escapeXml(shortLabel(m))}</text>`
      );
    }
    parts.push('</g>');
  });
  return parts.join('\n');
}

function shortLabel(m: ChartMarker): string {
  return `${formatHz(m.frequency_hz)} Hz`;
}

interface LegendEntry {
  curve: number;
  label: string;
  kind: 'line' | 'band';
}

/** One entry per curve and per repeatability band; none for a lone curve without a band. */
function legendEntries(spec: ResponseChartSpec): LegendEntry[] {
  const entries: LegendEntry[] = spec.curves.map((c, i) => ({ curve: i, label: c.label, kind: 'line' as const }));
  spec.curves.forEach((c, i) => {
    if (c.std_dev_bands?.length) entries.push({ curve: i, label: `±1 std dev (${c.label})`, kind: 'band' });
  });
  return entries.length > 1 ? entries : [];
}

/** The legend, one row per entry, between the title and the plot. */
function renderLegend(entries: LegendEntry[], curveClass: (i: number) => string): string {
  const parts: string[] = ['<g class="legend">'];
  const x0 = PLOT.left;
  let y = PLOT.top + 8;
  for (const e of entries) {
    const cls = `${e.kind === 'line' ? 'curve' : 'band'} ${curveClass(e.curve)}`;
    parts.push(
      e.kind === 'line'
        ? `<line class="${cls}" x1="${x0}" y1="${y - 4}" x2="${x0 + 22}" y2="${y - 4}"/>`
        : `<rect class="${cls}" x="${x0}" y="${y - 9}" width="22" height="10"/>`
    );
    parts.push(`<text class="legend-text" x="${x0 + 28}" y="${y}">${escapeXml(e.label)}</text>`);
    y += LEGEND_ROW;
  }
  parts.push('</g>');
  return parts.join('\n');
}

interface Palette {
  bg: string;
  fg: string;
  muted: string;
  grid: string;
  grid2: string;
  primary: string;
  secondary: string;
  target: string;
}

/**
 * Curve colours are a blue/orange pair distinguishable with common
 * colour-vision deficiencies; the target is a dashed neutral line.
 */
const LIGHT: Palette = {
  bg: '#ffffff', fg: '#1f2328', muted: '#59636e', grid: '#d8dee4', grid2: '#eef1f4',
  primary: '#0969da', secondary: '#bc4c00', target: '#6e7781'
};
const DARK: Palette = {
  bg: '#0d1117', fg: '#e6edf3', muted: '#9198a1', grid: '#30363d', grid2: '#1c2128',
  primary: '#4493f8', secondary: '#f0883e', target: '#9198a1'
};

/** Colour rules, every selector scoped to the chart so an inlined SVG does not restyle its page. */
function colourRules(p: Palette): string {
  const rules: Array<[string, string]> = [
    ['.bg', `fill:${p.bg}`],
    ['.plot', `fill:none;stroke:${p.grid}`],
    ['.title,.axis,.mlabel,.legend-text', `fill:${p.fg}`],
    ['.sub,.tick', `fill:${p.muted}`],
    ['.grid', `stroke:${p.grid}`],
    ['.grid.minor', `stroke:${p.grid2}`],
    ['.s-primary', `stroke:${p.primary};fill:${p.primary}`],
    ['.s-secondary', `stroke:${p.secondary};fill:${p.secondary}`],
    ['.s-target', `stroke:${p.target};fill:${p.target}`],
    ['.fline', `stroke:${p.muted}`],
    ['.dot', `stroke:${p.bg}`]
  ];
  return rules.map(([sel, body]) => `${scope(sel)}{${body}}`).join('');
}

function scope(selectors: string): string {
  return selectors.split(',').map(s => `.rew-chart ${s}`).join(',');
}

const LAYOUT_RULES: Array<[string, string]> = [
  ['.title', 'font-size:15px;font-weight:600'],
  ['.tick,.mlabel', 'font-size:11px'],
  ['.grid', 'stroke-width:1'],
  ['.curve', 'stroke-width:1.75;stroke-linejoin:round'],
  ['path.curve,line.curve', 'fill:none'],
  ['.curve.s-target', 'stroke-dasharray:6 4'],
  ['.band', 'stroke-width:0;fill-opacity:.28'],
  ['.segment', 'stroke-width:3;stroke-opacity:.55;stroke-linecap:round'],
  ['.fline', 'stroke-dasharray:3 3'],
  ['.stem,.base', 'stroke-width:1.25'],
  ['.dot', 'stroke-width:1.5']
];

/** Light palette by default; dark under `prefers-color-scheme: dark`. Plain colours, no custom properties. */
const STYLE =
  LAYOUT_RULES.map(([sel, body]) => `${scope(sel)}{${body}}`).join('') +
  colourRules(LIGHT) +
  `@media (prefers-color-scheme: dark){${colourRules(DARK)}}`;
