/**
 * Glue between stored measurements and the pure chart renderer: curves,
 * feature markers and titles drawn from the same numbers a tool reports.
 */

import type { StoredMeasurement } from '../types/index.js';
import type { ChartCurve, ChartCurveStyle, ChartMarker, ResponseChartSpec } from './response-chart.js';
import { renderResponseChart } from './response-chart.js';
import { storeChart, type ChartReference } from './chart-store.js';

/** The `chart` input every charting tool declares. */
export const CHART_INPUT_DESCRIPTION =
  'Set true to also draw an SVG chart of the response. The result then carries `chart.uri`; read it with MCP resources/read. Off by default.';

/** How a measurement is named in a title or legend. */
export function measurementLabel(m: StoredMeasurement): string {
  const parts = [m.metadata.speaker_id, m.metadata.condition].filter(Boolean);
  const name = m.parsed_file_metadata?.measurement_name;
  return `${name ? `${name} ` : ''}[${m.id}]${parts.length ? ` (${parts.join(', ')})` : ''}`;
}

/** A measurement's frequency response as a chart curve, with its repeatability band when it has one. */
export function measurementCurve(
  m: StoredMeasurement,
  style: ChartCurveStyle,
  label = measurementLabel(m),
  offsetDb = 0
): ChartCurve {
  const fr = m.frequency_response;
  return {
    label,
    style,
    frequencies_hz: fr.frequencies_hz,
    levels_db: offsetDb === 0 ? fr.spl_db : fr.spl_db.map(v => v + offsetDb),
    ...(m.repeatability && {
      std_dev_bands: m.repeatability.bands.map(b => ({ low_hz: b.low_hz, high_hz: b.high_hz, std_dev_db: b.std_dev_db }))
    })
  };
}

/**
 * The level of a curve at a frequency, dB: the point's own value when the
 * frequency is a measured point (a reported extremum is), otherwise linear
 * interpolation in log frequency.
 */
export function levelAt(frequencies: number[], levels: number[], hz: number): number {
  if (frequencies.length === 0) return NaN;
  if (hz <= frequencies[0]) return levels[0];
  const last = frequencies.length - 1;
  if (hz >= frequencies[last]) return levels[last];
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (frequencies[mid] <= hz) lo = mid;
    else hi = mid;
  }
  if (frequencies[lo] === hz) return levels[lo];
  const t = (Math.log(hz) - Math.log(frequencies[lo])) / (Math.log(frequencies[hi]) - Math.log(frequencies[lo]));
  return levels[lo] + t * (levels[hi] - levels[lo]);
}

/**
 * A peak or null marker on `curve`, at its reported frequency, with a stem to
 * its baseline (`magnitude_db` below a peak, above a null).
 */
export function featureMarker(
  curveIndex: number,
  curve: ChartCurve,
  feature: { kind: 'peak' | 'null'; frequency_hz: number; magnitude_db: number },
  prefix = ''
): ChartMarker {
  const level = levelAt(curve.frequencies_hz, curve.levels_db, feature.frequency_hz);
  const sign = feature.kind === 'peak' ? 1 : -1;
  return {
    kind: feature.kind,
    curve: curveIndex,
    frequency_hz: feature.frequency_hz,
    level_db: level,
    reference_db: level - sign * feature.magnitude_db,
    label: `${prefix}${feature.kind === 'peak' ? 'Peak' : 'Null'} at ${feature.frequency_hz.toFixed(1)} Hz, ` +
      `${feature.magnitude_db.toFixed(1)} dB ${feature.kind === 'peak' ? 'above' : 'below'} its baseline`
  };
}

/** Render a chart, keep it for resources/read and return the reference for the tool result. */
export function publishChart(spec: ResponseChartSpec): ChartReference {
  return storeChart(spec.title, renderResponseChart(spec));
}
