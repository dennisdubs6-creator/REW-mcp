import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MeasurementStore } from "./measurement-store.js";
import { SessionStore } from "./session-store.js";

const fr = { frequencies_hz: [20, 40], spl_db: [70, 72], phase_degrees: [0, 0] };
const base = { source: "offline_ingest" as const, title: "L", timestamp: "2026-12-10T00:00:00Z", frequency_response: fr };

describe("store persistence", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "dubs-rew-mcp-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("reloads offline measurements and continues auto IDs after a restart", () => {
    const file = join(dir, "m.json");
    const a = new MeasurementStore(file);
    a.save(base);
    a.save({ ...base, id: "pre-L" });
    const b = new MeasurementStore(file);
    expect(b.get("pre-L")?.frequency_response).toEqual(fr);
    expect(b.save(base).id).toBe("local_2");
    b.delete("pre-L");
    expect(new MeasurementStore(file).has("pre-L")).toBe(false);
  });

  it("rejects a taken custom ID unless replace is set", () => {
    const store = new MeasurementStore(join(dir, "m.json"));
    store.save({ ...base, id: "pre-L" });
    expect(() => store.save({ ...base, id: "pre-L" })).toThrow(/already exists/);
    expect(store.save({ ...base, id: "pre-L", title: "new" }, { replace: true }).title).toBe("new");
    expect(store.list()).toHaveLength(1);
  });

  it("reloads sessions, keeps later mutations after persist, and continues IDs", () => {
    const file = join(dir, "s.json");
    const a = new SessionStore(file);
    const s = a.create({ baseline_measurements: { left: "L1" } });
    s.history.push({ step: 1, timestamp: "t", issue_category: "sbir_null", action: "move", before_measurement: "L1" });
    a.persist();
    const b = new SessionStore(file);
    expect(b.get("opt_1")?.history).toHaveLength(1);
    expect(b.create({ baseline_measurements: { left: "L2" } }).id).toBe("opt_2");
  });

  it("moves an unreadable file aside instead of overwriting it", () => {
    const file = join(dir, "m.json");
    writeFileSync(file, "{not json");
    const store = new MeasurementStore(file);
    expect(store.list()).toEqual([]);
    store.save(base);
    expect(readdirSync(dir).some((f) => f.startsWith("m.json.corrupt-"))).toBe(true);
  });

  it("stays memory-only without a file path", () => {
    new MeasurementStore().save(base);
    new SessionStore().create({ baseline_measurements: { left: "L1" } });
    expect(readdirSync(dir)).toEqual([]);
  });
});
