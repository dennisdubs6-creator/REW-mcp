# 17: Audible actions are announced, bounded and confirmable

**What to build:** A tool that plays sound through the speakers cannot exceed a level cap, and the user gets a chance to confirm before it plays.

See `.scratch/comparison-findings/spec.md`: "Problem Statement" group 1.

**Blocked by:** 03

**Status:** needs-triage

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

- [ ] No tool input can set a sweep or generator level above the cap. The error names the cap and the variable that raises it.
- [ ] Every tool has annotations that match what it does.
- [ ] Each audible tool's result states the level, output and duration that were used.
- [ ] The generator is stopped on every failure path, as now.
- [ ] The docs and the plugin's commands describe the cap and the confirmation.
- [ ] The full suite and lint pass.

## Comments

- The original's unmerged branch has a commit bounding SPL calibration (`6e2f9d1`, "Verify REW sweep readback and bound SPL calibration"). Read it before choosing the cap.
- REW has its own limits (`splLimitAbort`, `clippingAbort`, `dBSPLLimit`) that `audio-calibration-mcp` sets and reads back before a sweep. Whether to use them belongs to this decision.
