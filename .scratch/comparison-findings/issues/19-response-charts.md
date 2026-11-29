# 19: A chart of the response with the analysis

**What to build:** The user and the model can look at the same picture: the measured curve with its detected peaks and nulls, and before against after.

See `.scratch/comparison-findings/spec.md`: "Solution".

**Blocked by:** none

**Status:** done

Decision for the maintainer: how the chart is delivered.

- **SVG as an MCP resource (recommended).** No new dependency. It matches the 3d-room council's choice for a later room drawing ("a two-view SVG … served as an MCP resource"). Whether a given client shows it inline is not known.
- **PNG as image content in the tool result.** Shown inline by more clients, and the model can read it. Needs a rasteriser dependency.
- **Both:** SVG resource always, PNG when a rasteriser is installed.

Acceptance criteria once decided:

- [x] `rew_analyze_room` offers a chart of the measured response on a log frequency axis, with each reported peak and null marked at its reported frequency and depth.
- [x] `rew_compare_to_target` offers the measurement against the target, aligned as the comparison aligns them.
- [x] `rew_compare_measurements` and the validation step of `rew_optimize_room` offer before against after.
- [x] When the measurement carries repeatability (ticket 12), the chart shows a ±1 standard deviation band.
- [x] The chart is built from the same numbers the tool reports. A test checks that a marked feature's coordinates match the result.
- [x] Axes are labelled with units, and the chart is readable in light and dark clients.
- [x] A chart is produced only when asked for, so results do not grow by default.
- [x] The full suite and lint pass.

## Comments

- No competing REW server returns a chart to the model. `daredoole/audio-calibration-mcp` writes SVG and HTML reports to disk and returns the paths.
- Genelec's GRADE report is the reference for a later one-page room report; that is out of scope here.
- Decided by the maintainer on 2026-11-29: the recommended option, SVG served as an MCP resource. No PNG and no rasteriser dependency.
- 2026-11-29, implementation: everything is done except the last box. Lint has 0 errors and 35 warnings, the same as the baseline. `npm test`: 1372 pass and 16 fail, all outside this ticket. They are in the REW API tool tests (`api-measure`, `api-generator`, `api-measure-workflow`, `api-calibrate-spl`, and correctness-regressions #9: ticket 03, in progress) and in `rew_analyze_decay` in ticket-15-guardrail-fields (ticket 09, in progress). Every chart test and every resource, integration, optimize-room and target test passes. Tick the box and set the status to done once those tickets land green.
- 2026-11-29, orchestrator: with this ticket committed, the committed tree at `fdd483e` passes the full suite (1325 tests), lint (0 errors, 35 warnings), the build and `npx tsc -p src/test-support`, checked in a separate checkout without other tickets' unfinished work. Last box ticked on that basis.
