/**
 * The page's requests to its own server. Every request carries the token the
 * page was served with; nothing is ever sent anywhere else.
 */

import type { DisplaySmoothing, ToolOutcome, WebCurve, WebLayouts, WebState, WebToolName } from './wire.js';

const token = document.querySelector<HTMLMetaElement>('meta[name="rew-web-token"]')?.content ?? '';

/** An answer that is not the server's: it did not answer, or something else did. */
function unreachable(detail: string): ToolOutcome<never> {
  return {
    status: 'error',
    error_type: 'server_unreachable',
    message: `The server did not answer (${detail})`,
    suggestion: 'Check that it is still running, then reload the page.'
  };
}

async function request<T>(path: string, init: RequestInit = {}): Promise<ToolOutcome<T>> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers: { ...init.headers, 'x-rew-web-token': token } });
  } catch (error) {
    return unreachable(error instanceof Error ? error.message : 'network error');
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return unreachable(`HTTP ${response.status}`);
  }
  // Every answer of the API is an outcome, whatever the HTTP status
  const status = typeof body === 'object' && body !== null ? (body as { status?: unknown }).status : undefined;
  if (status !== 'success' && status !== 'error') return unreachable(`HTTP ${response.status}`);
  return body as ToolOutcome<T>;
}

export function getState(): Promise<ToolOutcome<WebState>> {
  return request<WebState>('/api/state');
}

export function getLayouts(): Promise<ToolOutcome<WebLayouts>> {
  return request<WebLayouts>('/api/layouts');
}

export function getCurve(measurementId: string, smoothing: DisplaySmoothing): Promise<ToolOutcome<WebCurve>> {
  return request<WebCurve>(`/api/measurements/${encodeURIComponent(measurementId)}/curve?smoothing=${encodeURIComponent(smoothing)}`);
}

/** Run one of the page's tools on the server. */
export function callTool<T>(name: WebToolName, args: Record<string, unknown>): Promise<ToolOutcome<T>> {
  return request<T>(`/api/tools/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(args)
  });
}
