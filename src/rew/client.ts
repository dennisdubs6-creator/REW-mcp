/**
 * Single HTTP boundary to Room EQ Wizard's REST API (default http://127.0.0.1:4735).
 */

import type { z } from "zod";
import { parseRewJson } from "./codec.js";

export class RewApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly body?: string,
  ) {
    super(message);
    this.name = "RewApiError";
  }
}

export interface RewClientOptions {
  baseUrl?: string;
  readTimeoutMs?: number;
  commandTimeoutMs?: number;
  measurementPollIntervalMs?: number;
}

type Query = Record<string, string | number | boolean | undefined>;

export class RewClient {
  readonly baseUrl: string;
  private readonly readTimeoutMs: number;
  readonly commandTimeoutMs: number;
  readonly measurementPollIntervalMs: number;
  private blockingEnabled = false;

  constructor(options: RewClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "http://127.0.0.1:4735").replace(/\/$/, "");
    this.readTimeoutMs = options.readTimeoutMs ?? 15_000;
    this.commandTimeoutMs = options.commandTimeoutMs ?? 180_000;
    this.measurementPollIntervalMs = options.measurementPollIntervalMs ?? 500;
  }

  private async request(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    opts: { body?: unknown; query?: Query; timeoutMs: number },
  ): Promise<unknown> {
    const url = new URL(this.baseUrl + path);
    for (const [key, value] of Object.entries(opts.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: opts.body !== undefined ? { "content-type": "application/json" } : undefined,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
    } catch (error) {
      throw new RewApiError(
        `REW API unreachable at ${this.baseUrl} (${(error as Error).message}). ` +
          `Start REW with the -api flag (macOS: open -a REW.app --args -api) ` +
          `or enable the API server in REW Preferences → API.`,
      );
    }
    const text = await response.text();
    if (!response.ok && response.status !== 202) {
      throw new RewApiError(
        `REW API ${method} ${path} → ${response.status} ${response.statusText}${text ? `: ${text}` : ""}`,
        response.status,
        text,
      );
    }
    if (text === "") return undefined;
    try {
      return parseRewJson(text);
    } catch {
      return text;
    }
  }

  async get<T>(path: string, schema: z.ZodType<T>, query?: Query): Promise<T> {
    const raw = await this.request("GET", path, { query, timeoutMs: this.readTimeoutMs });
    return schema.parse(raw);
  }

  async post(path: string, body?: unknown, query?: Query): Promise<unknown> {
    return this.request("POST", path, { body, query, timeoutMs: this.readTimeoutMs });
  }

  async put(path: string, body?: unknown): Promise<unknown> {
    return this.request("PUT", path, { body, timeoutMs: this.readTimeoutMs });
  }

  async delete(path: string): Promise<unknown> {
    return this.request("DELETE", path, { timeoutMs: this.readTimeoutMs });
  }

  /**
   * Run a potentially long REW command. Enables REW blocking mode once per client.
   * Note: /measure/command still answers 202 Accepted asynchronously, so callers
   * creating measurements via /measure/command must use awaitMeasurementsCreatedBy.
   */
  async command(path: string, body: unknown): Promise<unknown> {
    if (!this.blockingEnabled) {
      await this.request("POST", "/application/blocking", {
        body: true,
        timeoutMs: this.readTimeoutMs,
      });
      this.blockingEnabled = true;
    }
    return this.request("POST", path, { body, timeoutMs: this.commandTimeoutMs });
  }
}
