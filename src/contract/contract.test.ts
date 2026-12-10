/**
 * Doc/code contract. Fails when:
 * - a tool lacks MCP annotations, or a readOnlyHint tool sends anything but GET to REW;
 * - the measurement-reviewer `tools:` allowlist differs from the read-only tools;
 * - README.md, plugin/**\/*.md, or the server instructions backtick a tool name,
 *   parameter, enum value, or output field that the server does not have.
 *
 * Output fields come from real outputs: every read-only tool run against a fake REW
 * and offline data here, plus src/contract/rew-live-output-keys.json (field names
 * recorded from live REW by scripts/record-rew-output-keys.mjs).
 *
 * Regenerate the agent allowlist: UPDATE_REVIEWER_TOOLS=1 npx vitest run src/contract
 */

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../index.js";
import { MIN_SERVER_VERSION_FOR_PLUGIN, SERVER_VERSION } from "../version.js";
import { stopAllSound } from "../runtime/in-flight.js";
import { installFetchStub, type RecordedCall } from "../rew/fetch-stub.js";
import { fakeFrExport, FAKE_UUID_A, FAKE_UUID_B, installFakeRew } from "./fake-rew.js";
import { readModeCases, readOnlyCases, REW_PASSTHROUGH_TOOLS } from "./read-only-cases.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const AGENT_FILE = join(ROOT, "plugin/agents/measurement-reviewer.md");
const SERVER_KEY = "dubs-rew-mcp";
/** Read-only Claude Code built-ins the reviewer may use besides the MCP tools. */
const REVIEWER_BUILTINS = ["Read", "Grep", "Glob"];

interface JsonSchema {
  type?: string | string[];
  enum?: unknown[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema | JsonSchema[];
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  additionalProperties?: JsonSchema | boolean;
}
interface ListedTool {
  name: string;
  inputSchema: JsonSchema;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}

let client: Client;
let closeServer: () => Promise<void>;
let tools: ListedTool[];
let instructions: string;
const caseCalls: Array<{ tool: string; args: Record<string, unknown>; error?: string; calls: RecordedCall[] }> = [];
const readModeCalls: typeof caseCalls = [];
/** Output field paths per tool, from running the server here (fake REW and offline data). */
const outputPaths = new Map<string, Set<string>>();
/** Output field paths per tool recorded from live REW, for REW passthrough fields only. */
const livePaths = new Map<string, Set<string>>();
/** Identifier-like string values seen in outputs (band names, categories, statuses). */
const outputLabels = new Set<string>();
/** Identifier-like string values seen at each output path, for checking documented comparisons. */
const outputValues = new Map<string, Set<string>>();

function text(res: unknown): { isError: boolean; text: string } {
  const r = res as { isError?: boolean; content: Array<{ text: string }> };
  return { isError: r.isError === true, text: r.content[0].text };
}

function addPaths(tool: string, value: unknown, prefix = ""): void {
  const set = outputPaths.get(tool) ?? new Set<string>();
  outputPaths.set(tool, set);
  if (Array.isArray(value)) {
    for (const v of value.slice(0, 50)) addPaths(tool, v, prefix);
    return;
  }
  if (typeof value === "string" && /^[a-z][a-z0-9_]{1,30}$/.test(value)) {
    outputLabels.add(value);
    const values = outputValues.get(prefix) ?? new Set<string>();
    values.add(value);
    outputValues.set(prefix, values);
  }
  if (value === null || typeof value !== "object") return;
  for (const [key, v] of Object.entries(value)) {
    const path = /^\d+$/.test(key) ? prefix : prefix ? `${prefix}.${key}` : key;
    if (path !== prefix) set.add(path);
    addPaths(tool, v, path);
  }
}

async function call(tool: string, args: Record<string, unknown>) {
  const res = text(await client.callTool({ name: tool, arguments: args }));
  if (!res.isError) {
    try {
      addPaths(tool, JSON.parse(res.text));
    } catch {
      /* plain-text result */
    }
  }
  return res;
}

// Any request not answered by a stub is a bug in this test: it would reach a real REW.
const realFetch = globalThis.fetch;
const unstubbedRequests: string[] = [];

beforeAll(async () => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    unstubbedRequests.push(String(input instanceof Request ? input.url : input));
    throw new TypeError("contract test: unstubbed network request");
  }) as typeof fetch;
  const { server } = createServer({ baseUrl: "http://127.0.0.1:4735" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "contract-test", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  closeServer = () => server.close();
  tools = (await client.listTools()).tools as ListedTool[];
  instructions = client.getInstructions() ?? "";

  const fake = installFakeRew();
  try {
    for (const [tool, args] of readOnlyCases(FAKE_UUID_A, FAKE_UUID_B)) {
      const before = fake.calls.length;
      const res = await call(tool, args);
      caseCalls.push({
        tool,
        args,
        error: res.isError ? res.text : undefined,
        calls: fake.calls.slice(before),
      });
    }
    // Writing tools whose output fields the docs name; harmless here because REW is fake.
    await call("eq_state", {
      action: "restore",
      measurement: FAKE_UUID_A,
      state: JSON.parse((await call("eq_state", { action: "get", measurement: FAKE_UUID_A })).text),
    });
    for (const [tool, args] of readModeCases(FAKE_UUID_A)) {
      const before = fake.calls.length;
      const res = await call(tool, args);
      readModeCalls.push({
        tool,
        args,
        error: res.isError ? res.text : undefined,
        calls: fake.calls.slice(before),
      });
    }
  } finally {
    fake.restore();
  }

  // Offline outputs: ingest, then every tool that reads offline data. REW is simulated
  // as unreachable, so no request can reach a real REW on the test machine.
  const offline = installFetchStub({
    "*": () => {
      throw new TypeError("fetch failed (REW simulated offline by the contract test)");
    },
  });
  try {
    const l = JSON.parse((await call("ingest_measurement", { text: fakeFrExport(), title: "L", speakerId: "L" })).text).id;
    const r = JSON.parse((await call("ingest_measurement", { text: fakeFrExport(1), title: "R", speakerId: "R" })).text).id;
    await call("get_measurement", { measurement: l });
    await call("list_measurements", {});
    await call("optimize_room", { action: "start", left: l, right: r, roomDimensionsM: { length_m: 4.2, width_m: 3.4, height_m: 2.5 } });
    await call("optimize_room", { action: "recommend_next" });
    await call("optimize_room", { action: "check_progress" });
    await call("optimize_room", { action: "validate_adjustment", beforeMeasurement: l, afterMeasurement: r, category: "modal_peak" });
    await call("optimize_room", { action: "summary" });
  } finally {
    offline.restore();
  }

  const live = JSON.parse(readFileSync(join(ROOT, "src/contract/rew-live-output-keys.json"), "utf8")) as {
    tools: Record<string, string[]>;
  };
  for (const [tool, paths] of Object.entries(live.tools)) {
    if (!REW_PASSTHROUGH_TOOLS.has(tool)) continue;
    livePaths.set(tool, new Set(paths));
    const set = outputPaths.get(tool) ?? new Set<string>();
    for (const p of paths) set.add(p);
    outputPaths.set(tool, set);
  }
});

afterAll(async () => {
  await stopAllSound();
  await client?.close();
  await closeServer?.();
  globalThis.fetch = realFetch;
  expect(unstubbedRequests, "requests that would have reached a real REW").toEqual([]);
});

const readOnlyNames = () => tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name);

describe("MCP annotations", () => {
  it("every tool declares readOnlyHint and destructiveHint, and read-only tools are never destructive", () => {
    expect(tools).toHaveLength(61);
    for (const t of tools) {
      expect(typeof t.annotations?.readOnlyHint, t.name).toBe("boolean");
      expect(typeof t.annotations?.destructiveHint, t.name).toBe("boolean");
      if (t.annotations?.readOnlyHint) expect(t.annotations.destructiveHint, t.name).toBe(false);
    }
  });

  it("the cases cover every read-only tool and every enum value of its parameters", () => {
    const covered = new Set(caseCalls.map((c) => c.tool));
    expect([...covered].sort()).toEqual(readOnlyNames().sort());
    // Enum params select code paths, so every value must run. `smoothing` is only
    // forwarded to REW as a query value, so one value covers it.
    for (const t of tools.filter((x) => x.annotations?.readOnlyHint)) {
      for (const [param, schema] of Object.entries(t.inputSchema.properties ?? {})) {
        if (!schema.enum || param === "smoothing") continue;
        const used = new Set(caseCalls.filter((c) => c.tool === t.name).map((c) => c.args[param]));
        expect(schema.enum.filter((v) => !used.has(v)), `${t.name}.${param}`).toEqual([]);
      }
    }
  });

  it("read-only tools send only GET requests to REW, on every action", () => {
    for (const c of caseCalls) {
      expect(c.error, `${c.tool} ${JSON.stringify(c.args)}`).toBeUndefined();
      expect(c.calls.length, `${c.tool} made no REW request`).toBeGreaterThan(0);
      const writes = c.calls.filter((x) => x.method !== "GET").map((x) => `${x.method} ${x.path}`);
      expect(writes, `${c.tool} ${JSON.stringify(c.args)}`).toEqual([]);
    }
  });

  it("read modes of writing tools (used by the live recorder) send only GET requests", () => {
    expect(readModeCalls.length).toBe(readModeCases(FAKE_UUID_A).length);
    for (const c of readModeCalls) {
      expect(c.error, `${c.tool} ${JSON.stringify(c.args)}`).toBeUndefined();
      expect(c.calls.length, `${c.tool} made no REW request`).toBeGreaterThan(0);
      const writes = c.calls.filter((x) => x.method !== "GET").map((x) => `${x.method} ${x.path}`);
      expect(writes, `${c.tool} ${JSON.stringify(c.args)}`).toEqual([]);
    }
  });

  it("the GET-only check catches a write (input_levels start is a POST, so it is not read-only)", async () => {
    const fake = installFakeRew();
    try {
      await client.callTool({ name: "input_levels", arguments: { action: "start" } });
      expect(fake.calls.some((x) => x.method === "POST" && x.path === "/input-levels/command")).toBe(true);
    } finally {
      fake.restore();
    }
    expect(tools.find((t) => t.name === "input_levels")?.annotations?.readOnlyHint).toBe(false);
  });
});

describe("arguments are never silently dropped", () => {
  it("measurement_data rejects the removed IR-window 'settings' argument with a migration hint and sends nothing to REW", async () => {
    const fake = installFakeRew();
    try {
      const res = text(
        await client.callTool({
          name: "measurement_data",
          arguments: { action: "ir_windows", measurement: FAKE_UUID_A, settings: { rightWindowWidthms: 300 } },
        }),
      );
      expect(res.isError).toBe(true);
      expect(res.text).toContain("process_measurement(action='set_ir_windows'");
      expect(fake.calls).toEqual([]);
    } finally {
      fake.restore();
    }
  });

  it("every tool rejects an unknown argument", async () => {
    for (const t of tools) {
      const res = text(await client.callTool({ name: t.name, arguments: { notARealArgument: 1 } }));
      expect(res.isError, t.name).toBe(true);
      expect(res.text, t.name).toContain("notARealArgument");
    }
  });

  it("process_measurement set_ir_windows reads, writes the merged settings, and reads back", async () => {
    const fake = installFakeRew();
    try {
      const res = text(
        await client.callTool({
          name: "process_measurement",
          arguments: { action: "set_ir_windows", measurement: FAKE_UUID_A, irWindowSettings: { rightWindowWidthms: 300 } },
        }),
      );
      expect(res.isError, res.text).toBe(false);
      const path = `/measurements/${FAKE_UUID_A}/ir-windows`;
      expect(fake.calls.filter((c) => c.path === path).map((c) => c.method)).toEqual(["GET", "PUT", "GET"]);
      expect(fake.calls.find((c) => c.method === "PUT")?.body).toEqual({ leftWindowType: "Tukey 0.25", rightWindowWidthms: 300 });
    } finally {
      fake.restore();
    }
  });
});

describe("measurement-reviewer agent", () => {
  it("server, package and plugin versions match, and the agent gates on the minimum server version", async () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string };
    const plugin = JSON.parse(readFileSync(join(ROOT, "plugin/.claude-plugin/plugin.json"), "utf8")) as {
      version: string;
      description: string;
    };
    expect(client.getServerVersion()?.version).toBe(SERVER_VERSION);
    expect(pkg.version).toBe(SERVER_VERSION);
    expect(plugin.version).toBe(SERVER_VERSION);
    expect(plugin.description).toContain(`${MIN_SERVER_VERSION_FOR_PLUGIN} or later`);
    expect(readFileSync(AGENT_FILE, "utf8")).toContain(`lower than ${MIN_SERVER_VERSION_FOR_PLUGIN}`);
    const fake = installFakeRew();
    try {
      const status = JSON.parse(text(await client.callTool({ name: "status", arguments: {} })).text);
      expect(status.serverVersion).toBe(SERVER_VERSION);
    } finally {
      fake.restore();
    }
  });

  it("allowlists exactly the read-only tools and has no denylist", () => {
    const expected = [...REVIEWER_BUILTINS, ...readOnlyNames().map((n) => `mcp__${SERVER_KEY}__${n}`)];
    const file = readFileSync(AGENT_FILE, "utf8");
    const fm = file.match(/^---\n([\s\S]*?)\n---\n/);
    expect(fm, "frontmatter").not.toBeNull();
    const toolsLine = `tools: ${expected.join(", ")}`;
    if (process.env.UPDATE_REVIEWER_TOOLS === "1") {
      const body = fm![1]
        .split("\n")
        .filter((line) => !/^(tools|disallowedTools):/.test(line));
      writeFileSync(AGENT_FILE, file.replace(fm![0], `---\n${[...body, toolsLine].join("\n")}\n---\n`));
      return;
    }
    expect(fm![1]).not.toMatch(/^disallowedTools:/m);
    const line = fm![1].split("\n").find((x) => x.startsWith("tools:"));
    expect(line, "regenerate with UPDATE_REVIEWER_TOOLS=1 npx vitest run src/contract").toBe(toolsLine);
  });
});

// ---------------------------------------------------------------------------
// Doc contract
// ---------------------------------------------------------------------------

function docFiles(): string[] {
  const out = [join(ROOT, "README.md")];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith(".md")) out.push(p);
    }
  };
  walk(join(ROOT, "plugin"));
  return out;
}

/** Backticked spans outside fenced code blocks, with line numbers. */
function backtickSpans(markdown: string): Array<{ line: number; span: string }> {
  const spans: Array<{ line: number; span: string }> = [];
  let fenced = false;
  markdown.split("\n").forEach((line, i) => {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      return;
    }
    if (fenced) return;
    for (const m of line.matchAll(/`([^`]+)`/g)) spans.push({ line: i + 1, span: m[1] });
  });
  return spans;
}

function schemaNames(schema: JsonSchema | undefined, params: Set<string>, enums: Set<string>, prefix = "", paths?: Set<string>) {
  if (!schema) return;
  for (const v of schema.enum ?? []) if (typeof v === "string") enums.add(v);
  for (const sub of [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])]) schemaNames(sub, params, enums, prefix, paths);
  const items = Array.isArray(schema.items) ? schema.items : schema.items ? [schema.items] : [];
  for (const sub of items) schemaNames(sub, params, enums, prefix, paths);
  for (const [k, sub] of Object.entries(schema.properties ?? {})) {
    params.add(k);
    const path = prefix ? `${prefix}.${k}` : k;
    paths?.add(path);
    schemaNames(sub, params, enums, path, paths);
  }
}

function splitArgs(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let cur = "";
  for (const ch of s) {
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === "'" || ch === '"') quote = ch;
    else if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth--;
    else if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const unquote = (v: string) => (/^(['"]).*\1$/.test(v) ? v.slice(1, -1) : undefined);

function buildChecker() {
  const toolNames = new Set(tools.map((t) => t.name));
  const toolParams = new Map<string, Set<string>>();
  const paramEnums = new Map<string, Set<string>>(); // "tool.param" and "param"
  const allParams = new Set<string>();
  const allEnums = new Set<string>();
  const allParamPaths = new Set<string>();
  for (const t of tools) {
    const params = new Set<string>();
    schemaNames(t.inputSchema, params, allEnums, "", allParamPaths);
    toolParams.set(t.name, new Set(Object.keys(t.inputSchema.properties ?? {})));
    for (const p of params) allParams.add(p);
    for (const [p, s] of Object.entries(t.inputSchema.properties ?? {})) {
      const values = (s.enum ?? []).filter((v): v is string => typeof v === "string");
      if (values.length === 0) continue;
      paramEnums.set(`${t.name}.${p}`, new Set(values));
      const any = paramEnums.get(p) ?? new Set<string>();
      for (const v of values) any.add(v);
      paramEnums.set(p, any);
    }
  }
  const allOutputPaths = new Set<string>();
  const outputSegments = new Set<string>();
  for (const set of outputPaths.values()) {
    for (const p of set) {
      allOutputPaths.add(p);
      for (const seg of p.split(".")) outputSegments.add(seg);
    }
  }
  const pathKnown = (path: string, paths: Iterable<string>) => {
    for (const p of paths) if (p === path || p.endsWith(`.${path}`)) return true;
    return false;
  };
  const sourceLiterals = new Set<string>();
  const walkSrc = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walkSrc(p);
      else if (p.endsWith(".ts") && !p.endsWith(".test.ts") && !p.includes("/contract/")) {
        for (const m of readFileSync(p, "utf8").matchAll(/"([a-z][a-z0-9_]*)"/g)) sourceLiterals.add(m[1]);
      }
    }
  };
  walkSrc(join(ROOT, "src"));
  const annotationKeys = new Set(tools.flatMap((t) => Object.keys(t.annotations ?? {})));
  const vocabulary = new Set([
    ...toolNames,
    ...allParams,
    ...allEnums,
    ...outputSegments,
    ...outputLabels,
    ...annotationKeys,
  ]);

  const checkRef = (ref: string): string | undefined => {
    if (!/^[a-z_][\w]*(\.[A-Za-z_]\w*)*$/.test(ref)) return undefined; // not an API-style name
    const segs = ref.split(".");
    if (segs.length === 1) {
      if (ref.length < 3) return undefined; // formula symbols: c, d, n
      return vocabulary.has(ref) ? undefined : `unknown name \`${ref}\``;
    }
    if (toolNames.has(segs[0])) {
      // tool.field must be the exact path from the root of that tool's output.
      const rest = segs.slice(1).join(".");
      return outputPaths.get(segs[0])?.has(rest) ? undefined : `\`${segs[0]}\` returns no field \`${rest}\``;
    }
    return pathKnown(ref, allOutputPaths) || pathKnown(ref, allParamPaths) ? undefined : `unknown field path \`${ref}\``;
  };

  const checkSpan = (raw: string): string[] => {
    const span = raw.trim().replace(/\|/g, "");
    if (/^\w+:\/\//.test(span)) return []; // URL
    const callM = span.match(/^([a-z_][\w]*)\((.*)\)$/);
    if (callM) {
      const [, tool, argStr] = callM;
      if (!toolNames.has(tool)) return [`unknown tool \`${tool}\``];
      const errors: string[] = [];
      for (const arg of splitArgs(argStr)) {
        const am = arg.match(/^([A-Za-z_]\w*)\s*=\s*(.+)$/);
        if (!am) continue;
        const [, key, value] = am;
        if (!toolParams.get(tool)!.has(key)) {
          errors.push(`\`${tool}\` has no parameter \`${key}\``);
          continue;
        }
        const literal = unquote(value);
        const allowed = paramEnums.get(`${tool}.${key}`);
        if (literal !== undefined && allowed && !allowed.has(literal)) {
          errors.push(`\`${tool}.${key}\` has no value '${literal}' (allowed: ${[...allowed].join(", ")})`);
        }
      }
      return errors;
    }
    const cmpM = span.match(/^([A-Za-z_][\w.]*)\s*(===|==|:|<=|>=|<|>)\s*(.+)$/);
    if (cmpM) {
      const [, lhs, , rhs] = cmpM;
      const err = checkRef(lhs);
      if (err) return [err];
      const literal = unquote(rhs.trim());
      if (literal === undefined) return [];
      const allowed = paramEnums.get(lhs);
      if (allowed) return allowed.has(literal) ? [] : [`parameter \`${lhs}\` has no value '${literal}'`];
      // An output field compared with a string: the value must have been seen at that path.
      const segs = lhs.split(".");
      const relative = toolNames.has(segs[0]) ? segs.slice(1).join(".") : lhs;
      const seen = new Set<string>();
      for (const [path, values] of outputValues) {
        if (path === relative || path.endsWith(`.${relative}`)) for (const v of values) seen.add(v);
      }
      // Values no run produced (e.g. low-SNR states) must at least be a string literal the code can emit.
      if (seen.has(literal) || sourceLiterals.has(literal)) return [];
      return [
        `\`${lhs}\` has no value '${literal}' (seen in runs: ${[...seen].join(", ") || "none"}; not a string literal in src/)`,
      ];
    }
    const err = checkRef(span);
    return err ? [err] : [];
  };
  return checkSpan;
}

describe("documentation contract", () => {
  it("README, plugin docs and server instructions name only real tools, parameters, values and output fields", () => {
    const check = buildChecker();
    const problems: string[] = [];
    const sources = [
      ...docFiles().map((f) => ({ name: f.slice(ROOT.length), text: readFileSync(f, "utf8") })),
      { name: "server instructions (src/index.ts)", text: instructions },
    ];
    for (const { name, text: body } of sources) {
      for (const { line, span } of backtickSpans(body)) {
        for (const err of check(span)) problems.push(`${name}:${line}: ${err}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
