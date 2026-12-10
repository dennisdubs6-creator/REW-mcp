/**
 * Deep acoustic diagnosis, coaching, calibration, and offline ingestion tools
 * (the strengths of rew-mcp, rebuilt cleanly on top of the direct REW client
 * and fixed DSP / honesty rules).
 */

import { z } from "zod";
import { analyzeDecay } from "../analysis/decay.js";
import { analyzeImpulse } from "../analysis/reflections.js";
import {
  BUILTIN_TARGETS,
  compareToTargetCurve,
  type TargetCurve,
} from "../analysis/target-curves.js";
import { interpretGlmComparison } from "../interpretation/glm-comparison.js";
import { diagnoseRoom } from "../interpretation/room-diagnosis.js";
import {
  buildNextRecommendation,
  checkOptimizationProgress,
  validateAdjustment,
} from "../optimization/engine.js";
import { parseRewTextExport } from "../parser/rew-text.js";
import { splValuesSchema, unknownSchema } from "../rew/types.js";
import { registerSoundStop, unregisterSoundStop } from "../runtime/in-flight.js";
import {
  resolveFrequencyResponse,
  resolveImpulseResponse,
} from "../store/measurement-store.js";
import { defineTool, measurementIdInput, ADDITIVE, DESTRUCTIVE, READ_ONLY } from "../runtime/registry.js";

const roomDimsSchema = z.object({
  length_m: z.number().positive().describe("Room length in metres"),
  width_m: z.number().positive().describe("Room width in metres"),
  height_m: z.number().positive().describe("Room height in metres"),
});

export const acousticsTools = [
  defineTool({
    name: "analyze_decay",
    annotations: READ_ONLY,
    description:
      "Local ISO 3382-1:2009 decay analysis from an impulse response (works on live REW UUIDs or offline IR exports): broadband & per-band EDT/T20/T30/Topt using reverse-filtered 4th-order Butterworth bands and Lundeby noise-floor truncation. Reports unmeasurable bands honestly under not_measured_frequencies_hz and flags modal ringing.",
    inputSchema: {
      measurement: measurementIdInput,
      octaveFraction: z.enum(["1", "3"]).default("1").describe("'1' = octave, '3' = third-octave"),
      frequenciesHz: z
        .array(z.number().positive())
        .optional()
        .describe("Optional explicit center frequencies to evaluate"),
    },
    handler: async ({ client, store }, args) => {
      const resolved = await resolveImpulseResponse(client, store, args.measurement, {
        includeFr: true,
        smoothing: "1/12",
      });
      const result = analyzeDecay(resolved.ir, {
        octaveFraction: args.octaveFraction === "3" ? 3 : 1,
        frequenciesHz: args.frequenciesHz,
        frequencyResponse: resolved.fr,
      });
      return {
        measurement: args.measurement,
        source: resolved.source,
        sample_rate_hz: resolved.ir.sample_rate_hz,
        duration_s: Math.round(resolved.ir.duration_s * 1000) / 1000,
        ...result,
      };
    },
  }),
  defineTool({
    name: "analyze_impulse",
    annotations: READ_ONLY,
    description:
      "Analyze an impulse response for discrete early reflections (diffuse-tail rejection + exact delay/level), comb-filtering risk, ITD gap, and noise-floor-gated C50/C80/D50 clarity. Works on live REW UUIDs or offline IR exports.",
    inputSchema: {
      measurement: measurementIdInput,
      maxTimeMs: z.number().positive().max(200).default(50),
      thresholdDb: z.number().max(0).default(-20),
      minSeparationMs: z.number().positive().default(0.5),
    },
    handler: async ({ client, store }, args) => {
      const resolved = await resolveImpulseResponse(client, store, args.measurement);
      const result = analyzeImpulse(resolved.ir, {
        maxTimeMs: args.maxTimeMs,
        thresholdDb: args.thresholdDb,
        minSeparationMs: args.minSeparationMs,
      });
      return {
        measurement: args.measurement,
        source: resolved.source,
        sample_rate_hz: resolved.ir.sample_rate_hz,
        ...result,
      };
    },
  }),
  defineTool({
    name: "compare_to_target",
    annotations: READ_ONLY,
    description:
      "Compare a measurement against a target curve ('flat', 'studio_monitor', 'bk_house', 'harman', or custom points). Grades each band and overall by largest deviation (not canceling averages), with no bogus level/boost advice.",
    inputSchema: {
      measurement: measurementIdInput,
      target: z
        .enum(["flat", "studio_monitor", "bk_house", "harman", "custom"])
        .default("flat"),
      customPoints: z
        .array(z.object({ frequency_hz: z.number().positive(), level_db: z.number() }))
        .optional()
        .describe("Required when target='custom'"),
      alignmentRangeHz: z.tuple([z.number().positive(), z.number().positive()]).optional(),
      evaluationRangeHz: z.tuple([z.number().positive(), z.number().positive()]).optional(),
    },
    handler: async ({ client, store }, args) => {
      let curve: TargetCurve;
      if (args.target === "custom") {
        if (!args.customPoints || args.customPoints.length < 2) {
          throw new Error("target='custom' requires at least 2 customPoints");
        }
        curve = {
          name: "Custom Target",
          description: "User-defined target curve",
          points: [...args.customPoints].sort((a, b) => a.frequency_hz - b.frequency_hz),
        };
      } else {
        curve = BUILTIN_TARGETS[args.target];
      }
      const resolved = await resolveFrequencyResponse(client, store, args.measurement, {
        smoothing: "1/12",
        ppo: 96,
      });
      return {
        measurement: args.measurement,
        source: resolved.source,
        ...compareToTargetCurve(resolved.fr, curve, {
          alignmentRangeHz: args.alignmentRangeHz,
          evaluationRangeHz: args.evaluationRangeHz,
        }),
      };
    },
  }),
  defineTool({
    name: "analyze_room",
    annotations: READ_ONLY,
    description:
      "Comprehensive plain-language room acoustics diagnosis across Left, Right, Sub, and/or Combined measurements: peaks/nulls, SBIR boundary diagnosis, complete rectangular room modes (metres, Schroeder-gated), offset-separated L/R symmetry, sub crossover/phase analysis, and prioritized physical-vs-EQ fixes.",
    inputSchema: {
      measurement: measurementIdInput.optional().describe("Primary / combined measurement"),
      left: measurementIdInput.optional().describe("Left speaker measurement"),
      right: measurementIdInput.optional().describe("Right speaker measurement"),
      sub: measurementIdInput.optional().describe("Subwoofer solo measurement"),
      mainsWithoutSub: measurementIdInput
        .optional()
        .describe("Mains measured without sub (for reliable crossover/phase detection)"),
      roomDimensionsM: roomDimsSchema.optional().describe("Room dimensions in metres"),
      rt60Seconds: z.number().positive().optional().describe("Measured midband RT60 in seconds"),
      crossoverHz: z.number().positive().optional().describe("Known sub crossover frequency, Hz"),
    },
    handler: async ({ client, store }, args) => {
      const primaryId = args.measurement ?? args.left ?? args.right ?? args.sub;
      if (!primaryId) {
        throw new Error("Provide at least one measurement (measurement, left, right, or sub)");
      }
      const fetchOpt = (id: string | undefined) =>
        id
          ? resolveFrequencyResponse(client, store, id, { smoothing: "1/12", ppo: 96 })
          : Promise.resolve(undefined);

      const [primaryRes, leftRes, rightRes, subRes, mainsRes] = await Promise.all([
        fetchOpt(primaryId),
        args.left && args.left !== primaryId ? fetchOpt(args.left) : Promise.resolve(undefined),
        args.right && args.right !== primaryId ? fetchOpt(args.right) : Promise.resolve(undefined),
        args.sub && args.sub !== primaryId ? fetchOpt(args.sub) : Promise.resolve(undefined),
        args.mainsWithoutSub ? fetchOpt(args.mainsWithoutSub) : Promise.resolve(undefined),
      ]);

      const primary = primaryRes!.fr;
      const left = args.left === primaryId ? primary : leftRes?.fr;
      const right = args.right === primaryId ? primary : rightRes?.fr;
      const sub = args.sub === primaryId ? primary : subRes?.fr;

      const localSmooth =
        primaryRes!.source === "offline_ingest" && !primaryRes!.smoothingApplied ? 12 : 0;

      return diagnoseRoom({
        primary,
        left,
        right,
        sub,
        mainsWithoutSub: mainsRes?.fr,
        roomDimensionsM: args.roomDimensionsM,
        rt60Seconds: args.rt60Seconds,
        crossoverHz: args.crossoverHz,
        smoothingOctaveFraction: localSmooth,
      });
    },
  }),
  defineTool({
    name: "interpret_glm",
    annotations: READ_ONLY,
    description:
      "Compare pre-DSP vs post-DSP (Genelec GLM, Dirac, Sonarworks, etc.) measurements to show what DSP successfully tamed (modal peaks) versus persistent physical nulls (SBIR/modes) that require placement or acoustic treatment.",
    inputSchema: {
      preCalibration: measurementIdInput.describe("Measurement BEFORE DSP/GLM calibration"),
      postCalibration: measurementIdInput.describe("Measurement AFTER DSP/GLM calibration"),
      dspSystem: z.string().default("Genelec GLM"),
    },
    handler: async ({ client, store }, args) => {
      const [pre, post] = await Promise.all([
        resolveFrequencyResponse(client, store, args.preCalibration, {
          smoothing: "1/12",
          ppo: 96,
        }),
        resolveFrequencyResponse(client, store, args.postCalibration, {
          smoothing: "1/12",
          ppo: 96,
        }),
      ]);
      return interpretGlmComparison(pre.fr, post.fr, args.dspSystem);
    },
  }),
  defineTool({
    name: "optimize_room",
    annotations: ADDITIVE,
    description:
      "Stateful iterative placement optimization — ONE physical change at a time, measured and validated before/after. Actions: 'start', 'recommend_next', 'validate_adjustment', 'check_progress', 'summary'.",
    inputSchema: {
      action: z.enum([
        "start",
        "recommend_next",
        "validate_adjustment",
        "check_progress",
        "summary",
      ]),
      sessionId: z.string().optional().describe("Session ID (defaults to most recent session)"),
      roomDimensionsM: roomDimsSchema.optional(),
      targetType: z.string().default("flat"),
      left: measurementIdInput.optional(),
      right: measurementIdInput.optional(),
      sub: measurementIdInput.optional(),
      combined: measurementIdInput.optional(),
      beforeMeasurement: measurementIdInput.optional(),
      afterMeasurement: measurementIdInput.optional(),
      beforeRightMeasurement: measurementIdInput.optional(),
      afterRightMeasurement: measurementIdInput.optional(),
      category: z.string().optional().describe("Issue category being validated (e.g. 'sbir_null', 'lr_symmetry')"),
      targetFrequencyHz: z.number().positive().optional(),
      notes: z.string().optional(),
    },
    handler: async ({ client, store, sessions }, args) => {
      if (args.action === "start") {
        const baseline = {
          left: args.left,
          right: args.right,
          sub: args.sub,
          combined: args.combined,
        };
        if (!baseline.left && !baseline.right && !baseline.sub && !baseline.combined) {
          throw new Error("start requires at least one baseline measurement (left, right, sub, or combined)");
        }
        const session = sessions.create({
          room_dimensions_m: args.roomDimensionsM,
          target_type: args.targetType,
          baseline_measurements: baseline,
        });
        const primaryId = baseline.combined ?? baseline.left ?? baseline.right ?? baseline.sub!;
        const [p, l, r, s] = await Promise.all([
          resolveFrequencyResponse(client, store, primaryId, { smoothing: "1/12", ppo: 96 }),
          baseline.left && baseline.left !== primaryId
            ? resolveFrequencyResponse(client, store, baseline.left, { smoothing: "1/12", ppo: 96 })
            : Promise.resolve(undefined),
          baseline.right && baseline.right !== primaryId
            ? resolveFrequencyResponse(client, store, baseline.right, { smoothing: "1/12", ppo: 96 })
            : Promise.resolve(undefined),
          baseline.sub && baseline.sub !== primaryId
            ? resolveFrequencyResponse(client, store, baseline.sub, { smoothing: "1/12", ppo: 96 })
            : Promise.resolve(undefined),
        ]);
        const diag = diagnoseRoom({
          primary: p.fr,
          left: baseline.left === primaryId ? p.fr : l?.fr,
          right: baseline.right === primaryId ? p.fr : r?.fr,
          sub: baseline.sub === primaryId ? p.fr : s?.fr,
          roomDimensionsM: session.room_dimensions_m,
        });
        const next = buildNextRecommendation(session, diag);
        sessions.persist();
        return { session_id: session.id, diagnosis: diag.overall_assessment, ...next };
      }

      const session = args.sessionId ? sessions.get(args.sessionId) : sessions.getLatest();
      if (!session) {
        throw new Error("No optimization session found — call optimize_room(action='start') first");
      }

      if (args.action === "summary") {
        return session;
      }

      if (args.action === "recommend_next" || args.action === "check_progress") {
        const cur = {
          left: args.left ?? session.current_measurements.left,
          right: args.right ?? session.current_measurements.right,
          sub: args.sub ?? session.current_measurements.sub,
          combined: args.combined ?? session.current_measurements.combined,
        };
        const primaryId = cur.combined ?? cur.left ?? cur.right ?? cur.sub;
        if (!primaryId) throw new Error("Session has no active measurement");
        const [p, l, r, s] = await Promise.all([
          resolveFrequencyResponse(client, store, primaryId, { smoothing: "1/12", ppo: 96 }),
          cur.left && cur.left !== primaryId
            ? resolveFrequencyResponse(client, store, cur.left, { smoothing: "1/12", ppo: 96 })
            : Promise.resolve(undefined),
          cur.right && cur.right !== primaryId
            ? resolveFrequencyResponse(client, store, cur.right, { smoothing: "1/12", ppo: 96 })
            : Promise.resolve(undefined),
          cur.sub && cur.sub !== primaryId
            ? resolveFrequencyResponse(client, store, cur.sub, { smoothing: "1/12", ppo: 96 })
            : Promise.resolve(undefined),
        ]);
        const leftFr = cur.left === primaryId ? p.fr : l?.fr;
        const rightFr = cur.right === primaryId ? p.fr : r?.fr;
        const subFr = cur.sub === primaryId ? p.fr : s?.fr;

        if (args.action === "check_progress") {
          return {
            session_id: session.id,
            steps_completed: session.history.length,
            ...checkOptimizationProgress({
              primary: p.fr,
              left: leftFr,
              right: rightFr,
              sub: subFr,
            }),
          };
        }

        const diag = diagnoseRoom({
          primary: p.fr,
          left: leftFr,
          right: rightFr,
          sub: subFr,
          roomDimensionsM: session.room_dimensions_m,
        });
        const next = buildNextRecommendation(session, diag);
        sessions.persist();
        return { session_id: session.id, ...next };
      }

      // validate_adjustment
      const beforeId =
        args.beforeMeasurement ??
        session.current_measurements.combined ??
        session.current_measurements.left ??
        session.current_measurements.right;
      const afterId = args.afterMeasurement;
      if (!beforeId || !afterId) {
        throw new Error("validate_adjustment requires beforeMeasurement and afterMeasurement");
      }
      const category = args.category ?? session.active_recommendation?.category ?? "general";
      const targetFreq = args.targetFrequencyHz ?? session.active_recommendation?.frequency_hz;

      const [beforeRes, afterRes, beforeRRes, afterRRes] = await Promise.all([
        resolveFrequencyResponse(client, store, beforeId, { smoothing: "1/12", ppo: 96 }),
        resolveFrequencyResponse(client, store, afterId, { smoothing: "1/12", ppo: 96 }),
        args.beforeRightMeasurement
          ? resolveFrequencyResponse(client, store, args.beforeRightMeasurement, {
              smoothing: "1/12",
              ppo: 96,
            })
          : Promise.resolve(undefined),
        args.afterRightMeasurement
          ? resolveFrequencyResponse(client, store, args.afterRightMeasurement, {
              smoothing: "1/12",
              ppo: 96,
            })
          : Promise.resolve(undefined),
      ]);

      const validation = validateAdjustment({
        category,
        targetFrequencyHz: targetFreq,
        before: beforeRes.fr,
        after: afterRes.fr,
        beforeRight: beforeRRes?.fr,
        afterRight: afterRRes?.fr,
      });

      session.history.push({
        step: session.history.length + 1,
        timestamp: new Date().toISOString(),
        issue_category: category,
        frequency_hz: targetFreq,
        action: session.active_recommendation?.action ?? "Manual placement adjustment",
        before_measurement: beforeId,
        after_measurement: afterId,
        outcome: validation.status,
        delta_db: validation.delta_db,
        notes: args.notes,
      });
      if (validation.status === "improved") {
        if (session.current_measurements.combined === beforeId) {
          session.current_measurements.combined = afterId;
        } else if (session.current_measurements.left === beforeId) {
          session.current_measurements.left = afterId;
        }
        if (args.afterRightMeasurement && session.current_measurements.right) {
          session.current_measurements.right = args.afterRightMeasurement;
        }
      }
      session.updated_at = new Date().toISOString();
      sessions.persist();

      return { session_id: session.id, step: session.history.length, ...validation };
    },
  }),
  defineTool({
    name: "calibrate_spl",
    annotations: DESTRUCTIVE,
    description:
      "Safe guided pink-noise SPL calibration workflow: 'start' (plays pink noise at safe level & starts C-Slow meter), 'check' (reads SPL, detects no_test_signal or no_spl_reading, caps advised_step_db at ±10 dB max per step), or 'stop' (silences generator & stops meter).",
    inputSchema: {
      action: z.enum(["start", "check", "stop"]),
      targetSplDb: z.number().min(50).max(95).default(75).describe("Target SPL in dBC (75–85 typical)"),
      generatorLevelDbfs: z.number().min(-40).max(-6).default(-20).describe("Safe pink-noise level for 'start'"),
      toleranceDb: z.number().positive().default(1.0),
      meterNumber: z.number().int().min(1).max(4).default(1),
    },
    handler: async ({ client }, args) => {
      const meter = `/spl-meter/${args.meterNumber}`;
      if (args.action === "stop") {
        await Promise.allSettled([
          client.post("/generator/command", { command: "Stop" }),
          client.post(`${meter}/command`, { command: "Stop" }),
        ]);
        unregisterSoundStop("calibrate-spl");
        return { status: "stopped" };
      }

      if (args.action === "start") {
        await client.post("/generator/signal", { signal: "pinknoise" });
        await client.post("/generator/level", { value: args.generatorLevelDbfs, unit: "dBFS" });
        await client.post(`${meter}/configuration`, {
          showSPL: true,
          splWeighting: "C",
          filter: "Slow",
        });
        registerSoundStop("calibrate-spl", async () => {
          await Promise.allSettled([
            client.post("/generator/command", { command: "Stop" }),
            client.post(`${meter}/command`, { command: "Stop" }),
          ]);
        });
        await client.post("/generator/command", { command: "Play" });
        await client.post(`${meter}/command`, { command: "Start" });
        return {
          status: "started",
          signal: "pinknoise",
          generator_level_dbfs: args.generatorLevelDbfs,
          target_spl_dbc: args.targetSplDb,
          next_step: "Call calibrate_spl(action='check') to read the level and step safely toward target.",
        };
      }

      // action === 'check'
      const genStatus = (await client.get("/generator/status", unknownSchema)) as
        | { playing?: boolean; status?: string }
        | string;
      const isPlaying =
        typeof genStatus === "string"
          ? /play|run/i.test(genStatus)
          : genStatus?.playing === true ||
            (typeof genStatus?.status === "string" && /play|run/i.test(genStatus.status));

      if (!isPlaying) {
        return {
          status: "no_test_signal",
          reason:
            "REW's signal generator is not playing — start pink noise with calibrate_spl(action='start') before adjusting monitor gain.",
        };
      }

      const levels = await client.get(`${meter}/levels`, splValuesSchema);
      const spl = levels.spl;
      if (spl === null || spl === undefined || spl <= -179) {
        return {
          status: "no_spl_reading",
          reason:
            "SPL meter returned no valid reading — check that the meter is running and microphone input is active.",
        };
      }

      const adjustmentDb = Math.round((args.targetSplDb - spl) * 10) / 10;
      const withinTolerance = Math.abs(adjustmentDb) <= args.toleranceDb;
      // Safety cap: never advise raising gain by more than +10 dB in a single step
      const MAX_STEP_DB = 10;
      const advisedStepDb = withinTolerance
        ? 0
        : Math.max(-MAX_STEP_DB, Math.min(MAX_STEP_DB, adjustmentDb));

      return {
        status: withinTolerance ? "calibrated" : "adjust",
        current_spl_dbc: Math.round(spl * 10) / 10,
        target_spl_dbc: args.targetSplDb,
        adjustment_db: adjustmentDb,
        advised_step_db: advisedStepDb,
        capped_for_safety: Math.abs(adjustmentDb) > MAX_STEP_DB,
        instruction: withinTolerance
          ? `Calibrated at ${spl.toFixed(1)} dBC (within ±${args.toleranceDb} dB of ${args.targetSplDb} dBC). Call calibrate_spl(action='stop') when done.`
          : advisedStepDb > 0
            ? `Raise monitor volume by +${advisedStepDb} dB${Math.abs(adjustmentDb) > MAX_STEP_DB ? ` (total distance +${adjustmentDb} dB — stepped at +10 dB max for safety)` : ""}, then call calibrate_spl(action='check') again.`
            : `Lower monitor volume by ${advisedStepDb} dB, then call calibrate_spl(action='check') again.`,
      };
    },
  }),
  defineTool({
    name: "ingest_measurement",
    annotations: ADDITIVE,
    description:
      "Ingest a REW text export (.txt frequency response or impulse response — tab, space, semicolon, or comma delimited) into the local offline store so every analysis tool works offline without REW running. Ingested measurements are saved to disk and survive server restarts. Reports quick_stats honestly as not_measured for IR-only files.",
    inputSchema: {
      text: z.string().min(1).describe("Raw contents of the REW exported .txt file"),
      title: z.string().default("Ingested Measurement"),
      speakerId: z.string().optional().describe("e.g. 'L', 'R', 'Sub', 'Combined'"),
      condition: z.string().optional().describe("e.g. 'pre-GLM', 'post-GLM', 'pos-1'"),
      id: z.string().optional().describe("Optional custom ID (auto-assigned if omitted)"),
      replace: z
        .boolean()
        .default(false)
        .describe("Overwrite an existing offline measurement with the same custom `id` instead of failing"),
    },
    handler: async ({ store }, args) => {
      const parsed = parseRewTextExport(args.text);
      const saved = store.save({
        id: args.id,
        source: "offline_ingest",
        title: args.title,
        timestamp: new Date().toISOString(),
        speaker_id: args.speakerId,
        condition: args.condition,
        frequency_response: parsed.frequency_response,
        impulse_response: parsed.impulse_response,
        metadata: parsed.metadata,
      }, { replace: args.replace });

      if (parsed.format === "impulse_response" && parsed.impulse_response) {
        return {
          id: saved.id,
          title: saved.title,
          format: "impulse_response",
          sample_rate_hz: parsed.impulse_response.sample_rate_hz,
          sample_count: parsed.impulse_response.samples.length,
          duration_s: Math.round(parsed.impulse_response.duration_s * 1000) / 1000,
          frequency_range_hz: null,
          overall_level_db: null,
          quick_stats: {
            status: "not_measured",
            reason: "Impulse-response-only export has no frequency response table.",
          },
          warnings: parsed.warnings,
        };
      }

      const fr = parsed.frequency_response!;
      let sum = 0;
      for (const db of fr.spl_db) sum += db;
      return {
        id: saved.id,
        title: saved.title,
        format: "frequency_response",
        point_count: fr.frequencies_hz.length,
        has_phase: parsed.metadata.has_phase,
        frequency_range_hz: [
          Math.round(fr.frequencies_hz[0] * 10) / 10,
          Math.round(fr.frequencies_hz[fr.frequencies_hz.length - 1] * 10) / 10,
        ],
        overall_level_db: Math.round((sum / fr.spl_db.length) * 10) / 10,
        smoothing: fr.smoothing,
        warnings: parsed.warnings,
      };
    },
  }),
];
