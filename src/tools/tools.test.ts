import { afterEach, describe, expect, it } from "vitest";
import { RewClient } from "../rew/client.js";
import { encodeFloats } from "../rew/codec.js";
import { installFetchStub } from "../rew/fetch-stub.js";
import { MeasurementStore } from "../store/measurement-store.js";
import { SessionStore } from "../store/session-store.js";
import { stopAllSound } from "../runtime/in-flight.js";
import { allTools } from "./index.js";

function findTool(name: string) {
  const tool = allTools.find((t) => t.name === name);
  if (!tool) throw new Error(`Tool not found: ${name}`);
  return tool;
}

function makeCtx() {
  return {
    client: new RewClient({
      baseUrl: "http://127.0.0.1:4735",
      measurementPollIntervalMs: 5,
      commandTimeoutMs: 2000,
    }),
    store: new MeasurementStore(),
    sessions: new SessionStore(),
  };
}

describe("MCP tool surface & wire contracts", () => {
  let restore: (() => void) | undefined;
  afterEach(async () => {
    await stopAllSound();
    restore?.();
    restore = undefined;
  });

  it("registers 61 unique tools including all 34 skill-referenced names verbatim", () => {
    const names = allTools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBe(61);

    for (const required of [
      "status",
      "get_audio_config",
      "set_input_calibration",
      "get_measure_config",
      "configure_measurement",
      "input_levels",
      "get_diagnostics",
      "clear_command_in_progress",
      "run_sweep",
      "list_measurements",
      "get_measurement",
      "create_group",
      "add_measurements_to_group",
      "average_measurements",
      "analyze_response",
      "room_mode_analysis",
      "get_rt60",
      "compare_measurements",
      "align_measurements",
      "create_aligned_sum",
      "list_equalisers",
      "eq_match_target_settings",
      "eq_room_curve_settings",
      "house_curve",
      "auto_eq",
      "get_target_response",
      "get_predicted_response",
      "set_eq_filters",
      "run_eq_command",
      "save_all_measurements",
      "get_filters_impulse_response",
      "read_spl",
      "generator",
      "load_measurement_files",
    ]) {
      expect(names).toContain(required);
    }
  });

  it("set_input_calibration strips read-only dBFSAt94dBSPL unless caller provided it (UMIK safe)", async () => {
    const stub = installFetchStub({
      "GET /audio/input-cal": () => ({
        calDataAllInputs: {
          calFilePath: "/old.txt",
          dBFSAt94dBSPL: -28.2,
          keepMe: true,
        },
      }),
      "PUT /audio/input-cal": () => "ok",
    });
    restore = stub.restore;

    const ctx = makeCtx();
    await findTool("set_input_calibration").handler(ctx, { calFilePath: "/new-umik.txt" });

    const put = stub.calls.find((c) => c.method === "PUT" && c.path === "/audio/input-cal");
    expect(put).toBeDefined();
    const sent = (put!.body as { calDataAllInputs: Record<string, unknown> }).calDataAllInputs;
    expect(sent.calFilePath).toBe("/new-umik.txt");
    expect(sent.keepMe).toBe(true);
    expect("dBFSAt94dBSPL" in sent).toBe(false);
  });

  it("read_spl sends showSPL/splWeighting, checks weighting mismatch, and handles NaN/-180 sentinels honestly", async () => {
    let mode: "ok" | "nan" | "stopped" | "mismatch" = "ok";
    const stub = installFetchStub({
      "POST /spl-meter/1/configuration": () => "ok",
      "POST /spl-meter/1/command": () => "ok",
      "GET /spl-meter/1/levels": () => {
        if (mode === "nan") return { rawText: '{"spl": NaN, "splWeighting": "C", "filter": "Slow"}' };
        if (mode === "stopped") return { spl: -180, splWeighting: "C", filter: "Slow" };
        if (mode === "mismatch") return { spl: 75.2, splWeighting: "A", filter: "Slow" };
        return { spl: 75.4, leq: null, splWeighting: "C", filter: "Slow" };
      },
    });
    restore = stub.restore;

    const ctx = makeCtx();
    const readSpl = findTool("read_spl");

    const ok = (await readSpl.handler(ctx, {
      meterNumber: 1,
      weighting: "C",
      filter: "Slow",
      settleSeconds: 0,
      stopAfter: true,
    })) as Record<string, unknown>;
    expect(ok.status).toBe("ok");
    expect(ok.spl).toBe(75.4);
    expect("leq" in ok).toBe(false);

    mode = "nan";
    const nanRes = (await readSpl.handler(ctx, {
      meterNumber: 1,
      weighting: "C",
      filter: "Slow",
      settleSeconds: 0,
      stopAfter: true,
    })) as Record<string, unknown>;
    expect(nanRes.status).toBe("no_spl_reading");

    mode = "stopped";
    const stoppedRes = (await readSpl.handler(ctx, {
      meterNumber: 1,
      weighting: "C",
      filter: "Slow",
      settleSeconds: 0,
      stopAfter: true,
    })) as Record<string, unknown>;
    expect(stoppedRes.status).toBe("no_spl_reading");

    mode = "mismatch";
    await expect(
      readSpl.handler(ctx, {
        meterNumber: 1,
        weighting: "C",
        filter: "Slow",
        settleSeconds: 0,
        stopAfter: true,
      }),
    ).rejects.toThrow(/Asked for C-weighting/);
  });

  it("calibrate_spl detects off generator, caps advised_step_db at +10 dB, and stops sound on shutdown", async () => {
    let playing = false;
    const stub = installFetchStub({
      "POST /generator/signal": () => "ok",
      "POST /generator/level": () => "ok",
      "POST /generator/command": (call) => {
        playing = (call.body as { command: string }).command === "Play";
        return "ok";
      },
      "GET /generator/status": () => ({ playing }),
      "POST /spl-meter/1/configuration": () => "ok",
      "POST /spl-meter/1/command": () => "ok",
      "GET /spl-meter/1/levels": () => ({ spl: 58.0, splWeighting: "C", filter: "Slow" }),
    });
    restore = stub.restore;

    const ctx = makeCtx();
    const cal = findTool("calibrate_spl");

    // Generator off -> no_test_signal
    const offRes = (await cal.handler(ctx, {
      action: "check",
      targetSplDb: 75,
      generatorLevelDbfs: -20,
      toleranceDb: 1,
      meterNumber: 1,
    })) as Record<string, unknown>;
    expect(offRes.status).toBe("no_test_signal");

    // Start -> plays pink noise
    await cal.handler(ctx, {
      action: "start",
      targetSplDb: 75,
      generatorLevelDbfs: -20,
      toleranceDb: 1,
      meterNumber: 1,
    });
    expect(playing).toBe(true);

    // Check -> distance is +17 dB, advised_step_db MUST be capped at +10 dB
    const checkRes = (await cal.handler(ctx, {
      action: "check",
      targetSplDb: 75,
      generatorLevelDbfs: -20,
      toleranceDb: 1,
      meterNumber: 1,
    })) as Record<string, unknown>;
    expect(checkRes.status).toBe("adjust");
    expect(checkRes.adjustment_db).toBe(17);
    expect(checkRes.advised_step_db).toBe(10);
    expect(checkRes.capped_for_safety).toBe(true);

    // Server shutdown stops REW generator automatically
    await stopAllSound();
    expect(playing).toBe(false);
  });

  it("rta get_capture strips the 0 Hz linear bin cleanly", async () => {
    const mags = [60, 75, 76, 75.5, 74, 75];
    const stub = installFetchStub({
      "GET /rta/captured-data": () => ({
        startFreq: 0,
        freqStep: 50,
        unit: "SPL",
        magnitude: encodeFloats(mags),
      }),
    });
    restore = stub.restore;

    const ctx = makeCtx();
    const res = (await findTool("rta").handler(ctx, {
      action: "get_capture",
      peak: false,
      maxPoints: 50,
      which: "current",
    })) as { range_hz: [number, number]; points: Array<{ hz: number }> };
    expect(res.range_hz[0]).toBe(50);
    expect(res.points.every((p) => p.hz > 0)).toBe(true);
  });

  it("full offline workflow works with zero REW HTTP calls", async () => {
    const ctx = makeCtx();
    const lines = ["* Freq(Hz) SPL(dB) Phase(degrees)"];
    for (let i = 0; i <= 240; i++) {
      const f = 20 * Math.pow(2, i / 24);
      const peak = 10 / (1 + Math.pow((f / 53.3 - 53.3 / f) * 8, 2));
      const nullDip = -11 / (1 + Math.pow((f / 140 - 140 / f) * 6, 2));
      lines.push(`${f.toFixed(2)},${(75 + peak + nullDip).toFixed(2)},0`);
    }

    const ingested = (await findTool("ingest_measurement").handler(ctx, {
      text: lines.join("\n"),
      title: "Offline Pre",
      speakerId: "L",
    })) as { id: string; format: string };
    expect(ingested.format).toBe("frequency_response");

    const analyzed = (await findTool("analyze_response").handler(ctx, {
      measurement: ingested.id,
      smoothing: "1/12",
      minDeviationDb: 3,
      maxFeatures: 24,
    })) as { source: string; peaks: Array<{ frequency_hz: number }> };
    expect(analyzed.source).toBe("offline_ingest");
    expect(analyzed.peaks.some((p) => Math.abs(p.frequency_hz - 53.3) < 2)).toBe(true);

    // IR-only ingest reports quick_stats honestly as not_measured
    const irText = ["* Sample rate 48000", "0.000\t0.0", "0.000020833\t1.0", "0.000041667\t0.5"].join("\n");
    const irIngested = (await findTool("ingest_measurement").handler(ctx, {
      text: irText,
      title: "IR Only",
    })) as { quick_stats: { status: string }; frequency_range_hz: null };
    expect(irIngested.quick_stats.status).toBe("not_measured");
    expect(irIngested.frequency_range_hz).toBeNull();
  });

  it("processing returns the measurement it created by UUID, even when REW lists it before older ones", async () => {
    const old = { uuid: "aaaaaaaa-0000-4000-8000-000000000001", title: "old" };
    const made = { uuid: "aaaaaaaa-0000-4000-8000-000000000002", title: "average" };
    let created = false;
    const stub = installFetchStub({
      "GET /measurements": () => (created ? { "1": made, "2": old } : { "1": old }),
      "POST /application/blocking": () => ({}),
      "POST /measurements/process-measurements": () => {
        created = true;
        return {};
      },
    });
    restore = stub.restore;
    const ctx = makeCtx();
    const result = (await findTool("average_measurements").handler(ctx, {
      measurements: [old.uuid, "aaaaaaaa-0000-4000-8000-000000000003"],
      method: "Vector average",
    })) as { createdMeasurements: Array<{ uuid: string }> };
    expect(result.createdMeasurements.map((m) => m.uuid)).toEqual([made.uuid]);
  });
});

describe("offline measurement store", () => {
  it("never replaces a stored measurement", () => {
    const store = new MeasurementStore();
    const fr = { frequencies_hz: [], spl_db: [], phase_degrees: [] };
    const base = { title: "x", source: "offline_ingest", frequency_response: fr } as never;
    store.save({ ...(base as object), id: "local_1" } as never);
    const auto = store.save(base);
    expect(auto.id).not.toBe("local_1");
    expect(store.get("local_1")).toBeDefined();
    expect(() => store.save({ ...(base as object), id: "local_1" } as never)).toThrow(/already exists/);
    expect(store.list()).toHaveLength(2);
  });
});
