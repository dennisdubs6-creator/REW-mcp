/**
 * Chart Resource Handler
 *
 * Serves the SVG charts that analysis tools draw when called with `chart: true`.
 * URI scheme: chart://{chart_id}
 */

import { CHART_MIME_TYPE, MAX_CHARTS, getChart, listCharts } from '../charts/chart-store.js';

/**
 * Read a chart's SVG.
 *
 * @throws Error with code -32002 if the chart was never made or has been dropped
 */
export function readChartResource(chartId: string): { mimeType: string; text: string } {
  const chart = getChart(chartId);
  if (!chart) {
    const error = new Error(
      `Chart not found: ${chartId}. Charts are kept in memory for the server's lifetime, at most ${MAX_CHARTS} at a time ` +
        '(oldest dropped first); call the tool again with chart: true to redraw it.'
    );
    (error as Error & { code: number }).code = -32002;
    throw error;
  }
  return { mimeType: CHART_MIME_TYPE, text: chart.svg };
}

/** The charts currently kept, for resources/list, newest first. */
export function listChartResources(): Array<{ uri: string; name: string; description: string; mimeType: string }> {
  return listCharts()
    .reverse()
    .map(c => ({
      uri: c.uri,
      name: c.title,
      description: `SVG chart made at ${c.created_at}`,
      mimeType: CHART_MIME_TYPE
    }));
}
