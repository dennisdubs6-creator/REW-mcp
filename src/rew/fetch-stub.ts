/**
 * Test helper: stub global fetch cleanly to verify REW HTTP wire contracts.
 */

export interface RecordedCall {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
}

export type RouteHandler = (
  call: RecordedCall,
) => { status?: number; body?: unknown; rawText?: string } | unknown;

export function installFetchStub(routes: Record<string, RouteHandler>): {
  calls: RecordedCall[];
  restore: () => void;
} {
  const calls: RecordedCall[] = [];
  const original = globalThis.fetch;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    const method = (init?.method ?? "GET").toUpperCase();
    const query: Record<string, string> = {};
    url.searchParams.forEach((v, k) => {
      query[k] = v;
    });
    let body: unknown = undefined;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const call: RecordedCall = { method, path: url.pathname, query, body };
    calls.push(call);

    const key = `${method} ${url.pathname}`;
    const handler = routes[key] ?? routes[url.pathname] ?? routes["*"];
    if (!handler) {
      return new Response(`No stub for ${key}`, { status: 404, statusText: "Not Found" });
    }
    const res = handler(call);
    if (res && typeof res === "object" && ("rawText" in res || "status" in res)) {
      const r = res as { status?: number; body?: unknown; rawText?: string };
      const text = r.rawText !== undefined ? r.rawText : r.body !== undefined ? JSON.stringify(r.body) : "";
      return new Response(text, { status: r.status ?? 200 });
    }
    if (res === undefined) {
      return new Response("", { status: 200 });
    }
    return new Response(typeof res === "string" ? res : JSON.stringify(res), { status: 200 });
  }) as typeof fetch;

  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}
