#!/usr/bin/env node
/**
 * Record the output field names that REW-passthrough tools return against LIVE REW,
 * so the doc contract test knows REW's real fields (no outputSchema exists for them).
 *
 * Safety: calls only tools annotated readOnlyHint: true, plus the read modes in
 * readModeCases() that the contract test proves send only GETs, so it never changes
 * REW state or plays audio. Stores field names only. Failures are stored as fixed
 * categories, never as REW's error text (which can contain titles, paths or UUIDs).
 *
 * The snapshot is replaced only if REW answered `status` and every tool that the
 * previous snapshot recorded was recorded again (override with --allow-fewer).
 *
 * Usage: npm run build && REW_API_URL=http://host:4735 node scripts/record-rew-output-keys.mjs [uuidA uuidB] [--allow-fewer]
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readModeCases, readOnlyCases, REW_PASSTHROUGH_TOOLS } from "../dist/contract/read-only-cases.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const outFile = `${root}src/contract/rew-live-output-keys.json`;
const argv = process.argv.slice(2);
const allowFewer = argv.includes("--allow-fewer");
const positional = argv.filter((x) => !x.startsWith("--"));

// The SDK passes only a minimal environment to the child, so forward the REW URL explicitly.
const env = { ...getDefaultEnvironment() };
if (process.env.REW_API_URL) env.REW_API_URL = process.env.REW_API_URL;

const client = new Client({ name: "record-rew-output-keys", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [`${root}dist/index.js`], env }));

const fail = async (message) => {
  await client.close();
  console.error(`Not written: ${message}`);
  process.exit(1);
};

const readOnly = new Set(
  (await client.listTools()).tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name),
);
const text = async (name, args) => {
  const res = await client.callTool({ name, arguments: args });
  return { error: res.isError === true, text: res.content[0].text };
};
/** Fixed categories only: REW's message text may contain private titles, paths or UUIDs. */
const category = (message) =>
  /unreachable|ECONNREFUSED|fetch failed|timed out/i.test(message)
    ? "rew_unreachable"
    : /filter/i.test(message)
      ? "no_active_filters"
      : /\b404\b|not found|no measurement/i.test(message)
        ? "not_found"
        : "error";

const status = await text("status", {});
if (status.error) await fail(`REW did not answer status (${category(status.text)}).`);
console.log(`REW at ${JSON.parse(status.text).apiUrl}`);

let [a, b] = positional;
if (!a || !b) {
  const list = JSON.parse((await text("list_measurements", {})).text);
  const rew = Array.isArray(list) ? list : list.rew;
  if (!rew || rew.length < 2) await fail("need two REW measurements (or pass two UUIDs).");
  [a, b] = [rew[0].uuid, rew[1].uuid];
}

const tools = {};
const notRecorded = {};
const addPaths = (value, prefix, out) => {
  if (Array.isArray(value)) return value.slice(0, 50).forEach((v) => addPaths(v, prefix, out));
  if (value === null || typeof value !== "object") return;
  for (const [key, v] of Object.entries(value)) {
    const path = /^\d+$/.test(key) ? prefix : prefix ? `${prefix}.${key}` : key;
    if (path !== prefix) out.add(path);
    addPaths(v, path, out);
  }
};
let rewVersion;
const readModes = new Set(readModeCases(a).map(([name, args]) => `${name} ${JSON.stringify(args)}`));
for (const [name, args] of [...readOnlyCases(a, b), ...readModeCases(a)]) {
  if (!readOnly.has(name) && !readModes.has(`${name} ${JSON.stringify(args)}`)) {
    await fail(`${name} is not annotated readOnlyHint: true and is not a proven read mode; refusing to call it.`);
  }
  if (!REW_PASSTHROUGH_TOOLS.has(name)) continue;
  const res = await text(name, args);
  if (res.error) {
    const cat = category(res.text);
    if (cat === "rew_unreachable") await fail(`REW stopped answering during ${name}.`);
    notRecorded[name] = cat;
    continue;
  }
  const paths = new Set(tools[name] ?? []);
  addPaths(JSON.parse(res.text), "", paths);
  tools[name] = [...paths].sort();
  if (name === "get_measurement") rewVersion = JSON.parse(res.text).rewVersion;
}
await client.close();

if (existsSync(outFile) && !allowFewer) {
  const previous = Object.keys(JSON.parse(readFileSync(outFile, "utf8")).tools ?? {}).filter((t) =>
    REW_PASSTHROUGH_TOOLS.has(t),
  );
  const lost = previous.filter((t) => !(t in tools));
  if (lost.length > 0) await fail(`these tools were recorded before but not now: ${lost.join(", ")} (rerun with --allow-fewer to accept).`);
}

const out = {
  note: "Output field paths (names only, no values) returned by REW-passthrough tools against live REW. Regenerate with scripts/record-rew-output-keys.mjs.",
  rewVersion,
  recordedAt: new Date().toISOString().slice(0, 10),
  notRecorded,
  tools,
};
writeFileSync(`${outFile}.tmp`, `${JSON.stringify(out, null, 2)}\n`);
renameSync(`${outFile}.tmp`, outFile);
console.log(`Recorded ${Object.keys(tools).length} tools; not recorded:`, notRecorded);
