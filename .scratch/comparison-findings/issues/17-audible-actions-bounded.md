# 17: Audible actions are announced, bounded and confirmable

**What to build:** A tool that plays sound through the speakers cannot exceed a level cap, and the user gets a chance to confirm before it plays.

See `.scratch/comparison-findings/spec.md`: "Problem Statement" group 1.

**Blocked by:** 03

**Status:** done

Today:
- Sweep and generator level accept up to 0 dBFS (`src/tools/api-measure.ts:21`, `src/tools/api-generator.ts:21`).
- No tool carries MCP annotations, so a client cannot tell a read from a sweep.
- Nothing asks before sound plays. The plugin's hook only warns about step order and never blocks.

Decisions for the maintainer:

1. **The level cap.** Recommended: a server-side maximum (for example −12 dBFS) that a tool input cannot exceed, raised only by an environment variable.
2. **How confirmation works.** Options:
   - **Annotations only (recommended first step, small).** Mark read-only tools `readOnlyHint` and the group and measurement deletes `destructiveHint`, so the client's own permission prompt is accurate.
   - **Ask the user through MCP.** The server asks the client to confirm, stating level and output. It is the only option where a human, not the model, confirms. It works only in clients that support it, and the mechanism changed in the 2026-07-28 MCP revision.
   - **Plan, then execute.** A first call returns what will play; a second call with the plan's id plays it. `daredoole/audio-calibration-mcp` does this, and there the model sets the confirm flags itself, so it is a preview, not a human gate. If chosen, keep the plan on the server with a short id, an expiry and single use.
3. **Which actions count:** sweeps, the generator, SPL calibration, the guided session. Level changes too?

Acceptance criteria once decided (the recommended set):

- [x] No tool input can set a sweep or generator level above the cap. The error names the cap and the variable that raises it.
- [x] Every tool has annotations that match what it does.
- [x] Each audible tool's result states the level, output and duration that were used.
- [x] The generator is stopped on every failure path, as now.
- [x] The docs and the plugin's commands describe the cap and the confirmation.
- [x] The full suite and lint pass.

## Comments

- The original's unmerged branch has a commit bounding SPL calibration (`6e2f9d1`, "Verify REW sweep readback and bound SPL calibration"). Read it before choosing the cap.
- REW has its own limits (`splLimitAbort`, `clippingAbort`, `dBSPLLimit`) that `audio-calibration-mcp` sets and reads back before a sweep. Whether to use them belongs to this decision.
- Decided by the maintainer on 2026-11-29: the recommended options.
  1. The cap is a server-side maximum of −12 dBFS that no tool input can exceed, raised only by an environment variable.
  2. Confirmation is annotations only, as a first step: read-only tools carry `readOnlyHint`, the group and measurement deletes carry `destructiveHint`, and the client's own permission prompt does the asking. Asking the user through MCP and plan-then-execute are not built in this ticket.
  3. The cap applies to every tool input that sets a sweep or generator level: sweeps, the generator, SPL calibration, the guided session and plain level changes. (The maintainer chose "the recommended options"; the ticket gave no recommendation for this question, so this is the orchestrator's reading of the first acceptance box.)
- REW's own limits (`splLimitAbort`, `clippingAbort`, `dBSPLLimit`) are not set by this ticket; that was not part of the recommended set.
- Done 2026-11-29. The cap is `src/tools/level-cap.ts`: −12 dBFS, `REW_MAX_LEVEL_DBFS` read on every call (a non-number or a value above 0 refuses with `configuration_error`). A tool input above the cap is refused before anything is sent (`error_type: "level_cap"`, message names the cap and the variable). Before any sound starts the tool reads back `GET /measure/level` or `GET /generator/level` (REW answers `{value, unit}`; units dBu, dBV, V, dBFS) and refuses when the value is above the cap, missing or unreadable, or the unit is not dBFS. `getMeasureLevel`/`getGeneratorLevel` no longer invent 0 dBFS for a missing value or unit (NaN and "").
- Audible paths: `rew_api_measure` sweep and spl (same `SPL` command), `rew_api_generator` start (set_level capped), `rew_api_calibrate_spl` start, `rew_api_measure_workflow` check_levels, calibrate_level (clamped to the cap, says so), measure, measure_sequence, `rew_api_measurement_session` measure. Each success carries `playback` {level_dbfs, cap_dbfs, output, duration}.
- Annotations: every tool in `src/tools/index.ts`; multi-action tools carry their most consequential action's and say which. `openWorldHint: true` only on the five audible tools. Destructive: groups, measurement_commands (in-place commands), measurement_eq (replaces filters). Ingest, averaging and get_measurement are not read-only (they add to the server's store). `src/ticket-cf-17-audible-actions-bounded.test.ts` checks statically that no read-only tool calls a client method that sends POST, PUT or DELETE.
