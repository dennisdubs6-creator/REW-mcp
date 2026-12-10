/**
 * Guided MCP Prompts for studio calibration, placement optimization,
 * subwoofer integration, and DSP/GLM transparency audits.
 * Written to work with both REW Pro (API sweeps) and free REW (manual sweeps / .mdat).
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "calibration_session",
    {
      description:
        "Complete studio monitor calibration workflow: preflight audio check, safe SPL calibration, L/R/Sub measurement, room diagnosis, and EQ/placement recommendations.",
      argsSchema: {
        targetSplDb: z.string().optional().describe("Target calibration level in dBC (default 75–85)"),
        roomDimensionsM: z
          .string()
          .optional()
          .describe("Room dimensions in metres, e.g. '3.22 x 2.58 x 2.20'"),
      },
    },
    async (args) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              "Guide me through a complete studio monitor calibration session using dubs-rew-mcp.",
              args.targetSplDb ? `Target SPL: ${args.targetSplDb} dBC.` : "",
              args.roomDimensionsM ? `Room dimensions (m): ${args.roomDimensionsM}.` : "",
              "",
              "Follow this sequence strictly, waiting for my confirmation between physical steps:",
              "1. Preflight: run `status`, `get_audio_config`, `get_measure_config`, `input_levels` (start -> read -> stop), and `get_diagnostics`. Verify mic calibration file is loaded and room noise floor is healthy.",
              "2. SPL calibration (optional): use `calibrate_spl` (start -> check -> stop). Never raise gain more than 10 dB per step.",
              "3. Capture L, R (and Sub solo if present): use `run_sweep` if REW Pro is active, otherwise guide me to trigger the sweep in REW and inspect via `list_measurements`.",
              "4. Diagnose: run `analyze_room` (with room dimensions in metres and measured midband RT60 from `get_rt60` or `analyze_decay`), plus `analyze_impulse` for early reflections.",
              "5. Separate physical fixes (SBIR nulls, modal nulls, L/R asymmetry, sub delay/polarity via `align_measurements` + `create_aligned_sum`) from EQ-fixable peaks (`auto_eq`). Never boost nulls with EQ.",
              "6. Save session with `save_all_measurements` after confirmation.",
            ]
              .filter(Boolean)
              .join("\n"),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "placement_optimization",
    {
      description:
        "Iterative physical placement optimization — fix ONE issue at a time, re-measure, and validate before moving on.",
      argsSchema: {
        measurementId: z.string().optional().describe("Baseline measurement UUID or offline ID"),
      },
    },
    async (args) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              "Run an iterative speaker/listening-position optimization loop with `optimize_room`.",
              args.measurementId ? `Baseline measurement: ${args.measurementId}.` : "First call `list_measurements` to select baseline L/R/Combined measurements.",
              "Rules:",
              "- Make ONE physical change at a time (never move speakers, desk, and sub in the same step).",
              "- Validate every change with `optimize_room(action='validate_adjustment')`.",
              "- For L/R symmetry changes, re-measure BOTH Left and Right before validating.",
              "- Keep improvements, revert regressions, and stop when `check_progress` passes or physical limits are reached.",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "subwoofer_alignment",
    {
      description:
        "Phase and delay align a subwoofer to main monitors at the crossover frequency using REW's native Alignment Tool.",
      argsSchema: {
        crossoverHz: z.string().optional().describe("Crossover frequency in Hz (e.g. 80 or 85)"),
      },
    },
    async (args) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              "Guide subwoofer-to-mains integration using REW's native Alignment Tool.",
              args.crossoverHz ? `Crossover frequency: ${args.crossoverHz} Hz.` : "Ask me for the crossover frequency first.",
              "1. Verify `get_measure_config` has an active Acoustic or Loopback timing reference (never 'None').",
              "2. Use Mains-solo and Sub-solo sweeps from the same mic position with bass management active.",
              "3. Run `align_measurements` + `create_aligned_sum` for BOTH `invertB: false` and `invertB: true`.",
              "4. Compare the two predicted sums with `compare_measurements` and `analyze_response` around ±1 octave of the crossover; pick the smoother/higher sum (prefer smaller |delay| on ties).",
              "5. Report exact delay (ms), equivalent phase (degrees), and polarity to enter in DSP, then verify with a combined re-measurement against the predicted sum.",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "glm_audit",
    {
      description:
        "Audit Genelec GLM (or other DSP room correction) by comparing pre-calibration and post-calibration sweeps.",
    },
    async () => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              "Audit DSP / Genelec GLM calibration transparency:",
              "1. Call `list_measurements` to identify pre-DSP and post-DSP measurements.",
              "2. Run `interpret_glm` on the pair to separate peaks GLM successfully tamed from persistent physical nulls (SBIR / modal) that DSP cannot fix.",
              "3. Run `compare_measurements` and `compare_to_target` to quantify actual improvement and remaining deviations.",
              "4. Recommend physical placement or acoustic fixes for the persistent nulls before re-running GLM.",
            ].join("\n"),
          },
        },
      ],
    }),
  );
}
