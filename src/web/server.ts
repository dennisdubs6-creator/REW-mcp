/**
 * The web app's HTTP server: one page, its scripts and a small JSON API, on
 * this computer only.
 *
 * It listens on 127.0.0.1 and nowhere else. A page on another site must not
 * be able to drive it from the user's browser, so:
 * - every request must name this server in `Host` (stops DNS rebinding);
 * - every API request must carry the token the page was served with, in a
 *   header a cross-site request cannot set, and no foreign `Origin`.
 * The page gets a strict Content-Security-Policy, and nothing is cached.
 */

import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { isDisplaySmoothing, runWebTool, webCurve, webLayouts, webState } from './api.js';
import { pageHtml } from './page.js';
import { STYLES } from './styles.js';
import type { ToolOutcome } from './client/wire.js';

/** The only address the web app listens on. */
export const WEB_HOST = '127.0.0.1';

/** Port of `rew-mcp web` unless `--port` or {@link WEB_PORT_ENV} says otherwise. */
export const DEFAULT_WEB_PORT = 52381;

/** Names the port. In the MCP server's environment it also turns the web app on. */
export const WEB_PORT_ENV = 'REW_WEB_PORT';

/** The header that carries the page's token on every API request. */
export const TOKEN_HEADER = 'x-rew-web-token';

/** Largest request body: a REW text export with its impulse response is a few megabytes. */
export const MAX_BODY_BYTES = 32 * 1024 * 1024;

const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join('; ');

/** A script of the page: a compiled module of `src/web/client/`. */
const SCRIPT_PATH = /^\/assets\/([a-z][a-z0-9-]*\.js)$/;

export interface WebServerOptions {
  /** Port to listen on; 0 picks a free one. Default {@link DEFAULT_WEB_PORT}. */
  port?: number;
  /** True when the MCP server runs in this process: the page says so, and the web app does not keep the process alive. */
  withMcpServer?: boolean;
  /** Where the page's compiled scripts are. Default: `client/` beside this module, where the build puts them. */
  clientDir?: string;
}

export interface WebServer {
  /** Where to open the page. */
  url: string;
  port: number;
  /** The token the page is served with. */
  token: string;
  close(): Promise<void>;
}

interface Context {
  port: number;
  token: string;
  withMcpServer: boolean;
  clientDir: string;
}

/** The port {@link WEB_PORT_ENV} names: a number, `undefined` when it is not set, or what is wrong with it. */
export function webPortFromEnv(env: NodeJS.ProcessEnv = process.env): number | undefined | { problem: string } {
  const value = env[WEB_PORT_ENV]?.trim();
  if (!value) return undefined;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return { problem: `${WEB_PORT_ENV} must be a port from 1024 to 65535, not "${value}"` };
  }
  return port;
}

function send(res: http.ServerResponse, status: number, contentType: string, body: string | Buffer): void {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(body),
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendText(res: http.ServerResponse, status: number, text: string): void {
  send(res, status, 'text/plain; charset=utf-8', text);
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(body));
}

function sendError(res: http.ServerResponse, status: number, error_type: string, message: string, suggestion?: string): void {
  const body: ToolOutcome<never> = { status: 'error', error_type, message, ...(suggestion !== undefined && { suggestion }) };
  sendJson(res, status, body);
}

/** The hosts a browser on this computer reaches the server by. */
function hostAllowed(host: string | undefined, port: number): boolean {
  return host === `${WEB_HOST}:${port}` || host === `localhost:${port}`;
}

function sameToken(given: string, token: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Why an API request is refused, or undefined when it comes from this server's own page. */
function apiRefusal(req: http.IncomingMessage, context: Context): { error_type: string; message: string; suggestion?: string } | undefined {
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== `http://${WEB_HOST}:${context.port}` && origin !== `http://localhost:${context.port}`) {
    return { error_type: 'cross_origin', message: 'Requests from another site are refused' };
  }
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin') {
    return { error_type: 'cross_origin', message: 'Requests from another site are refused' };
  }
  const token = req.headers[TOKEN_HEADER];
  if (typeof token !== 'string' || !sameToken(token, context.token)) {
    return {
      error_type: 'stale_page',
      message: 'This page does not belong to the server that is running now',
      suggestion: 'Reload the page. The server was restarted, and what it held in memory is gone.'
    };
  }
  return undefined;
}

class BodyTooLarge extends Error {}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        // Stop reading; the caller answers, then the connection is closed
        req.pause();
        req.removeAllListeners('data');
        reject(new BodyTooLarge());
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL, context: Context): Promise<void> {
  const refusal = apiRefusal(req, context);
  if (refusal) {
    sendError(res, 403, refusal.error_type, refusal.message, refusal.suggestion);
    return;
  }
  const segments = url.pathname.split('/').slice(2).map(s => decodeURIComponent(s));

  if (req.method === 'GET') {
    if (segments.length === 1 && segments[0] === 'state') {
      sendJson(res, 200, { status: 'success', data: webState(context.withMcpServer) });
      return;
    }
    if (segments.length === 1 && segments[0] === 'layouts') {
      sendJson(res, 200, { status: 'success', data: webLayouts() });
      return;
    }
    if (segments.length === 3 && segments[0] === 'measurements' && segments[2] === 'curve') {
      const smoothing = url.searchParams.get('smoothing') ?? 'none';
      if (!isDisplaySmoothing(smoothing)) {
        sendError(res, 400, 'validation_error', `smoothing must be none, 1/12, 1/6 or 1/3, not "${smoothing}"`);
        return;
      }
      const curve = webCurve(segments[1], smoothing);
      sendJson(res, curve.status === 'success' ? 200 : 404, curve);
      return;
    }
    sendError(res, 404, 'not_found', `No such address: ${url.pathname}`);
    return;
  }

  if (segments.length === 2 && segments[0] === 'tools') {
    if ((req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') {
      sendError(res, 415, 'validation_error', 'A tool call is sent as application/json');
      return;
    }
    let args: unknown;
    try {
      const body = await readBody(req);
      args = body.length === 0 ? {} : JSON.parse(body.toString('utf8'));
    } catch (error) {
      if (error instanceof BodyTooLarge) {
        res.once('finish', () => req.destroy());
        sendError(res, 413, 'too_large', `The request is larger than ${MAX_BODY_BYTES / (1024 * 1024)} MB`, 'Export a shorter impulse response window from REW, or fetch the measurement from REW instead');
        return;
      }
      sendError(res, 400, 'validation_error', 'The request body is not JSON');
      return;
    }
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
      sendError(res, 400, 'validation_error', 'Tool arguments are a JSON object');
      return;
    }
    // A tool's own error is its answer, not a failed request
    sendJson(res, 200, await runWebTool(segments[1], args));
    return;
  }
  sendError(res, 404, 'not_found', `No such address: ${url.pathname}`);
}

function sendScript(res: http.ServerResponse, name: string, context: Context): void {
  let script: Buffer;
  try {
    script = fs.readFileSync(path.join(context.clientDir, name));
  } catch {
    sendText(res, 404, `${name} was not found. Build the server first: npm run build`);
    return;
  }
  send(res, 200, 'text/javascript; charset=utf-8', script);
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse, context: Context): Promise<void> {
  if (!hostAllowed(req.headers.host, context.port)) {
    sendText(res, 403, `This server answers only as ${WEB_HOST}:${context.port} or localhost:${context.port}`);
    return;
  }
  if (req.method !== 'GET' && req.method !== 'POST') {
    sendText(res, 405, 'Only GET and POST');
    return;
  }
  let url: URL;
  try {
    url = new URL(req.url ?? '/', `http://${WEB_HOST}:${context.port}`);
    // Refuse an address that does not decode, here, once
    decodeURIComponent(url.pathname);
  } catch {
    sendText(res, 400, 'Not an address');
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    await handleApi(req, res, url, context);
    return;
  }
  if (req.method !== 'GET') {
    sendText(res, 405, 'Only GET');
    return;
  }
  if (url.pathname === '/') {
    send(res, 200, 'text/html; charset=utf-8', pageHtml(context.token));
    return;
  }
  if (url.pathname === '/assets/styles.css') {
    send(res, 200, 'text/css; charset=utf-8', STYLES);
    return;
  }
  const script = SCRIPT_PATH.exec(url.pathname);
  if (script) {
    sendScript(res, script[1], context);
    return;
  }
  sendText(res, 404, 'Not found');
}

/**
 * Start the web app.
 *
 * @throws when the port cannot be listened on; a port in use says so.
 */
export function startWebServer(options: WebServerOptions = {}): Promise<WebServer> {
  const context: Context = {
    port: options.port ?? DEFAULT_WEB_PORT,
    token: randomBytes(32).toString('base64url'),
    withMcpServer: options.withMcpServer === true,
    clientDir: options.clientDir ?? fileURLToPath(new URL('./client/', import.meta.url))
  };
  const server = http.createServer((req, res) => {
    handle(req, res, context).catch((error: unknown) => {
      console.error('[Web app]', error);
      if (!res.headersSent) sendError(res, 500, 'internal_error', error instanceof Error ? error.message : 'Unknown error');
      else res.end();
    });
  });

  return new Promise<WebServer>((resolve, reject) => {
    const failed = (error: NodeJS.ErrnoException): void => {
      reject(error.code === 'EADDRINUSE'
        ? new Error(`Port ${context.port} is in use: another web app may be running. Choose another port (--port, or ${WEB_PORT_ENV})`)
        : error);
    };
    server.once('error', failed);
    server.listen(context.port, WEB_HOST, () => {
      server.off('error', failed);
      context.port = (server.address() as AddressInfo).port;
      // Beside the MCP server, the web app is never why the process stays alive
      if (context.withMcpServer) server.unref();
      resolve({
        url: `http://${WEB_HOST}:${context.port}/`,
        port: context.port,
        token: context.token,
        close: () => new Promise<void>(done => {
          server.close(() => done());
          server.closeAllConnections();
        })
      });
    });
  });
}
