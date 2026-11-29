/**
 * Charts kept for `resources/read`.
 *
 * A chart lives in memory for the life of the server process. At most
 * `MAX_CHARTS` are kept; storing one more drops the oldest. Reading a chart
 * that was dropped (or never existed) is an error naming that limit.
 */

import { randomUUID } from 'node:crypto';

/** How many charts are kept; the oldest is dropped first. */
export const MAX_CHARTS = 20;

export const CHART_URI_SCHEME = 'chart';
export const CHART_MIME_TYPE = 'image/svg+xml';

export interface StoredChart {
  id: string;
  uri: string;
  title: string;
  svg: string;
  created_at: string;
}

/** What a tool result says about the chart it produced. */
export interface ChartReference {
  /** Read with MCP `resources/read`; the contents are an SVG document. */
  uri: string;
  mime_type: typeof CHART_MIME_TYPE;
  title: string;
  size_bytes: number;
  /** How long the chart can be read. */
  retention: string;
}

const charts = new Map<string, StoredChart>();

export const CHART_RETENTION =
  `Kept in memory until the server restarts or ${MAX_CHARTS} newer charts have been made, whichever is first.`;

/** Store an SVG chart and return the reference a tool result carries. */
export function storeChart(title: string, svg: string): ChartReference {
  const id = randomUUID();
  const uri = `${CHART_URI_SCHEME}://${id}`;
  charts.set(id, { id, uri, title, svg, created_at: new Date().toISOString() });
  while (charts.size > MAX_CHARTS) {
    const oldest = charts.keys().next().value;
    if (oldest === undefined) break;
    charts.delete(oldest);
  }
  return {
    uri,
    mime_type: CHART_MIME_TYPE,
    title,
    size_bytes: Buffer.byteLength(svg, 'utf8'),
    retention: CHART_RETENTION
  };
}

export function getChart(id: string): StoredChart | undefined {
  return charts.get(id);
}

/** Charts currently kept, oldest first. */
export function listCharts(): StoredChart[] {
  return [...charts.values()];
}

export function clearCharts(): void {
  charts.clear();
}
