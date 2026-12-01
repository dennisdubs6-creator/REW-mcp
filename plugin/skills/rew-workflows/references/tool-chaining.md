# Tool Chaining Patterns

Detailed sequences for chaining REW MCP tools, including parameters, expected outputs, branching logic, and error recovery.

## Connection and Setup Chain

Every workflow begins with the same three-step setup chain. Never skip steps; each gate-checks the next.

### Step 1: Connect

```
rew_api_connect({ port: 4735 })
```

Expected output:
- `status: "connected"` -- proceed
- `status: "error"` with `diagnostics.server_responding: false` -- REW is not running or API not enabled

On error: direct the user to launch REW with the `-api` flag or enable the API under Preferences. Do not retry automatically more than once.

### Step 2: Configure Audio Devices

```
rew_api_audio({ action: "list_devices" })
```

Inspect the returned device list. Identify the measurement microphone input and the monitor output. Then set them:

```
rew_api_audio({ action: "set_input", device: "<mic device>" })
rew_api_audio({ action: "set_output", device: "<output device>" })
```

If the expected device is missing from the list, check system audio settings. CoreAudio on macOS requires the device to be recognized at the OS level before REW can see it.

### Step 3: Check Input Levels

```
rew_api_check_levels({})
```

Interpret the `zone` field:

| Zone | Action |
|------|--------|
| `CLIPPING` | Block. Reduce mic gain immediately. Re-check. |
| `HOT` | Reduce mic gain by the recommended dB amount. Re-check. |
| `OPTIMAL` | Proceed to calibration or measurement. |
| `LOW` | Increase mic gain by the recommended dB amount. Re-check. |
| `VERY_LOW` | Block. Increase mic gain significantly or check signal chain. |

If the `feedback.warning` field contains an L/R mismatch warning (>3 dB difference), investigate mic positioning or channel routing before proceeding.

Re-check loop: after each gain adjustment, call `rew_api_check_levels` again. Set gain only from a reading taken while a test signal plays: `NO_TEST_SIGNAL` is the room's noise floor, not a low gain. With the signal playing, do not proceed until zone is `OPTIMAL`.

## SPL Calibration Chain

Three-phase state machine. Always run start -> check (loop) -> stop in order.

### Phase 1: Start Calibration

```
rew_api_calibrate_spl({
  action: "start",
  target_spl: 85,
  tolerance_db: 1.0,
  weighting: "C"
})
```

This plays pink noise at -20 dBFS and starts the SPL meter with C-weighting, Slow response. Tell the user before calling it, so they can turn the monitor volume down. It refuses if the server's level cap (-12 dBFS unless `REW_MAX_LEVEL_DBFS` changes it) is below -20 dBFS or the generator level cannot be read back. Wait for user confirmation that they hear the pink noise before proceeding.

### Phase 2: Check Loop

```
rew_api_calibrate_spl({
  action: "check",
  target_spl: 85,
  tolerance_db: 1.0,
  weighting: "C"
})
```

Read the `calibration_status` fields:
- `within_tolerance: true` -- target achieved, proceed to stop
- `advised_step_db > 0` -- too quiet, tell user to increase volume by that amount (10 dB at most before the next check)
- `advised_step_db < 0` -- too loud, tell user to decrease volume by that amount
- `adjustment_db` -- the whole distance to the target; never advise it as a step

After user adjusts, call `check` again. Repeat until `within_tolerance` is true. Typical convergence: 2-4 iterations.

### Phase 3: Stop Calibration

```
rew_api_calibrate_spl({ action: "stop" })
```

Always call stop, even if calibration was not fully achieved. This stops the pink noise generator and SPL meter.

### Error Recovery

- If `check` returns `success: false` with a message about the SPL meter not reading, the meter may not have been started. Call `start` again.
- If SPL readings are wildly inconsistent (jumping >10 dB between checks), check for environmental noise. Pause and retry when quiet.

## Measurement Session Chain

The session tool enforces left -> right -> sub ordering via state machine validation.

### Start Session

```
rew_api_measurement_session({
  action: "start_session",
  notes: "Initial room measurement - baseline"
})
```

Returns `session_id` (UUID). Store this for all subsequent calls. The response includes `sequence_step: "idle"` and guidance for the first measurement.

### Measure Left

Confirm with user: left speaker is active, mic is at listening position pointing at left speaker.

```
rew_api_measurement_session({
  action: "measure",
  session_id: "<uuid>",
  channel: "left"
})
```

Returns `sequence_step: "measuring_left"`, `next_step: "measuring_right"`, and the new measurement in the `measurements` array (`uuid`, `name`, `channel`, `timestamp`). The `uuid` is REW's measurement UUID; the data stays in REW until it is fetched (see Analysis Chain).

On 403 error: REW Pro license required. Go on with `rew_api_capture` and the same `session_id`: the user presses Measure in REW.

### Measure Right

Confirm with user: right speaker is now active, mic remains at listening position.

```
rew_api_measurement_session({
  action: "measure",
  session_id: "<uuid>",
  channel: "right"
})
```

Returns `sequence_step: "measuring_right"`, `next_step: "measuring_sub"`.

### Measure Sub

Confirm with user: subwoofer is active.

```
rew_api_measurement_session({
  action: "measure",
  session_id: "<uuid>",
  channel: "sub"
})
```

Returns `sequence_step: "complete"`, `next_step: null`. All measurements captured.

### Check Status (anytime)

```
rew_api_measurement_session({
  action: "get_status",
  session_id: "<uuid>"
})
```

Returns full session state (`session.measurements[]` with each `uuid` and `channel`), current step, and guidance. Use this to recover context after interruption.

Without `session_id`, lists all active sessions.

### Sequence Errors

If calling `measure` with a channel out of order (e.g., "right" before "left"), the tool returns a `sequence_error` with the expected next step. Follow the enforced order.

## Analysis Chain

### Load Session Measurements (required first)

The session tool only records REW's UUIDs; the analysis and optimisation tools work on measurements stored on the server. Fetch each one from REW once:

```
rew_api_get_measurement({
  measurement_uuid: "<left_uuid>",
  metadata: { speaker_id: "L", condition: "baseline" }
})
```

Repeat for right (`speaker_id: "R"`) and sub (`speaker_id: "Sub"`). Each call returns `measurement_id` (e.g. `l_baseline`) and `stored: true`. After that, every tool that takes a measurement ID accepts either the returned `measurement_id` or the REW UUID itself, so the UUIDs from `get_status` can be passed straight through. Do not call `rew_ingest_measurement` for these: it only parses text-export file contents.

A measurement that has not been fetched returns `error_type: "measurement_not_found"`; its message lists the IDs currently loaded and its suggestion names `rew_api_get_measurement` (to fetch it) and `rew_api_list_measurements` (to list the UUIDs in REW).

### Unified Analysis (primary path)

With the session measurements loaded, run unified analysis:

```
rew_analyze_room({
  measurement_id: "<left_uuid>",
  left_measurement_id: "<left_uuid>",
  right_measurement_id: "<right_uuid>",
  sub_measurement_id: "<sub_uuid>",
  room_dimensions: { length: 12, width: 10, height: 8, unit: "ft" }
})
```

`room_dimensions` is the same input in every tool that takes it: `{ length, width, height, unit }` with `unit` `"m"` or `"ft"` (required, no default; pass the unit the user gave, and ask if they did not say). Implausible sizes (length or width outside 1.5-50 m, height outside 1.8-15 m) are a `validation_error` naming the value and unit, e.g. a 4 x 3 x 2.5 room labelled `"ft"`.

It also takes optional `positions` in the same unit, from the floor at the front-left corner (front: the wall behind the main speakers): `{ listener: { from_left, from_front, from_floor }, speakers: { L: { ... }, R: { ... } } }`. With them, a null the measured speaker's position predicts from a room boundary is graded a `likely` speaker-boundary cause naming that wall, and `rew_analyze_impulse` (which takes the same input) lists the room surfaces whose predicted delay matches each reflection, with the reflection point to check with a mirror. Ask the user to measure the positions; never guess them.

The `measurement_id` field is the primary measurement used for peaks/nulls analysis. Typically use the left channel as the primary. Provide all optional IDs to enable all analysis sections.

Key output fields:
- `overall_severity` -- significant / moderate / minor / negligible
- `top_recommendations[]` -- up to 5, sorted by priority_score (higher is more actionable). Each has `finding` (what was found), `action` (what to do), `expected_impact` and `severity` as the originating analysis stated them for that finding
- `analysis_sections.peaks_nulls` -- detected peaks and nulls, each with `causes` (candidate causes graded `likely`/`possible`; speaker-boundary interference is `likely` only when the given positions predict it)
- `analysis_sections.room_modes` -- only populated when `room_dimensions` provided
- `analysis_sections.sub_integration` -- only populated when `sub_measurement_id` provided
- `analysis_sections.lr_symmetry` -- only populated when both L and R measurement IDs provided
- `analysis_sections.glm_comparison` -- only for GLM users: full pre/post comparison when `pre_measurement_id` is given, post-only heuristics when `glm_in_use: true` is passed without one; absent otherwise

### GLM Interpretation (Genelec monitors)

If the user has Genelec monitors with GLM calibration:

```
rew_interpret_with_glm_context({
  measurement_id: "<post_glm_uuid>",
  glm_version: "glm4"
})
```

Or with pre/post comparison for higher confidence (corrections and an effectiveness score computed from the matched peaks):

```
rew_interpret_with_glm_context({
  measurement_id: "<post_glm_uuid>",
  pre_measurement_id: "<pre_glm_uuid>",
  glm_version: "glm4"
})
```

Key output: `overall_verdict.system_readiness` -- ready / ready_with_caveats / needs_attention / not_ready.

### Individual Analysis Tools

Use these only when investigating a specific issue identified by `analyze_room`:

```
rew_analyze_room_modes({
  measurement_id: "<uuid>",
  room_dimensions: { length: 12, width: 10, height: 8, unit: "ft" }
})
```

```
rew_analyze_decay({
  measurement_id: "<uuid>"
})
```

```
rew_analyze_impulse({
  measurement_id: "<uuid>"
})
```

Do not run these by default. Run `analyze_room` first and drill into individual tools only when a specific section warrants deeper investigation.

### Comparison Patterns

Before/after comparison (most common):

```
rew_compare_measurements({
  measurement_ids: ["<before_uuid>", "<after_uuid>"],
  comparison_type: "before_after",
  reference_measurement_id: "<before_uuid>"
})
```

L/R symmetry comparison:

```
rew_compare_measurements({
  measurement_ids: ["<left_uuid>", "<right_uuid>"],
  comparison_type: "lr_symmetry"
})
```

With/without sub comparison:

```
rew_compare_measurements({
  measurement_ids: ["<mains_only_uuid>", "<mains_plus_sub_uuid>"],
  comparison_type: "with_without_sub",
  reference_measurement_id: "<mains_only_uuid>"
})
```

Target curve comparison:

```
rew_compare_to_target({
  measurement_id: "<uuid>",
  target_type: "rew_room_curve"
})
```

## Optimization Chain

### Get Recommendation

```
rew_optimize_room({
  action: "get_recommendation",
  measurement_id: "<current_uuid>",
  left_measurement_id: "<left_uuid>",
  right_measurement_id: "<right_uuid>",
  sub_measurement_id: "<sub_uuid>",
  room_dimensions: { length: 12, width: 10, height: 8, unit: "ft" }
})
```

Returns a single `recommendation` with:
- `element` -- what to move (`monitors`, `subwoofer`, `listening_position`)
- `action` -- directional instruction (e.g. "Move monitors away from wall"); no target distance is given
- `reason` -- why this may help
- `confidence` -- high / medium / low
- `expected_improvement` -- what to expect
- `issue_category` -- e.g. `peak`, `null`, `sbir`, `sub_integration`, `lr_symmetry`
- `issue_frequency_hz` -- the specific frequency being addressed; absent when the finding has none (e.g. an L/R imbalance)
- `issue_severity` -- the finding's own severity
- `finding` -- for a peak or null, the detected issue itself (`kind`, `frequency_hz`, `magnitude_db`, `q_factor`, `severity`), the same entry as in `detected_issues`

Also returns `priority_rank` (always 1 -- it is the top priority) and `total_issues` (how many remain).

### Validate After Adjustment

After user makes the physical change and a new measurement is taken:

```
rew_optimize_room({
  action: "validate_adjustment",
  measurement_id: "<post_adjustment_uuid>",
  pre_measurement_id: "<pre_adjustment_uuid>",
  target_frequency_hz: 80,
  target_category: "peak"
})
```

The `target_frequency_hz` and `target_category` must match the issue from the recommendation (pass its `issue_category`). `target_category` is one of `peak`, `null`, `sbir`, `room_modes`, `sub_integration`, `lr_symmetry`; any other value is a `validation_error`. For `lr_symmetry`, the result is `not_measurable`, because it is given one channel: confirm a left/right change by running `rew_analyze_room` with both channels again, and do not use `record_verdict` for it.

Result classification (`improvement_type`) compares the same feature before and after (matched within 1/3 octave; when none is detected nearby, the after-level is read from the new measurement at the original frequency, never assumed to be 0 dB):
- `improved` -- the feature is at least 1 dB smaller and resolved (under the detection threshold or a severity step lower). Proceed to next recommendation.
- `slightly_improved` -- at least 1 dB smaller but still in the same severity band. Keep working on this issue, then validate again.
- `unchanged` -- less than `unchanged_bound_db` of change: 1 dB assumed (`repeatability_not_measured`), or the larger of 1 dB and twice the measured repeatability when a measurement is an average of repeats (`rew_average_measurements` with `measurement_type: "repeats"`). Try a different direction or magnitude.
- `worsened` -- at least 1 dB larger. Revert the change.
- `moved` -- the feature is at a different frequency up to an octave away (`after_feature.frequency_hz`) with about the same depth. It shifted, not went away: re-measure and reassess with `get_recommendation` on the new measurement.
- `not_measurable` -- no data at the issue frequency; see `reason`.

### Check Progress

```
rew_optimize_room({
  action: "check_progress",
  measurement_id: "<current_uuid>",
  left_measurement_id: "<left_uuid>",
  right_measurement_id: "<right_uuid>",
  sub_measurement_id: "<sub_uuid>"
})
```

Evaluates zone-based success criteria (good / acceptable / needs_work):
- Smoothness: band range (max − min SPL) in 40-200 Hz, reported as `range_db`
- L/R balance: max left/right deviation; needs both `left_measurement_id` and `right_measurement_id`
- Sub integration: band range in 40-100 Hz of `measurement_id` (the mains, sub off) and `sub_measurement_id` (the sub alone) summed with their phase; needs phase data in both

A criterion whose measurements are absent (or, for the sub, have no phase data) has `zone: "not_measured"` and a `reason`, is listed in `criteria_not_measured`, and is left out of `overall_zone` and `should_stop`. Tell the user which criteria were not measured; never report them as passed.

Pass `pre_measurement_id` as well to get `feature_changes`: each peak and null of the earlier measurement with its outcome (`improved`, `unchanged`, `worsened`, `moved`), matched by the same rules as `validate_adjustment`.

It also returns `detected_issues`, the same peak/null list (and severities) that `rew_analyze_room`, `rew_analyze_room_modes` and `get_recommendation` report.

When `should_stop` is true, every measured criterion is in the "good" zone. Further optimization yields diminishing returns.

### Full Optimization Loop

```
[analyze_room] -> identify issues
  |
  v
[optimize_room: get_recommendation] -> present to user
  |
  v
[User makes adjustment]
  |
  v
[api_capture, or with REW Pro api_measurement_session: measure] -> capture new data
  |
  v
[api_get_measurement: measurement_uuid] -> load it into the server
  |
  v
[optimize_room: validate_adjustment] -> assess result
  |
  +-- improved -> [optimize_room: check_progress]
  |                         |
  |                         +-- should_stop: true -> DONE
  |                         +-- should_stop: false -> back to get_recommendation
  |
  +-- moved -> re-measure, back to get_recommendation to reassess
  |
  +-- unchanged -> suggest different direction, retry adjustment
  |
  +-- worsened -> revert change, try alternative
```

## Data Ingestion Patterns

### From REW Text Export

When the user provides a REW text export file:

```
rew_ingest_measurement({
  file_contents: "<raw text content>",
  metadata: {
    speaker_id: "L",
    condition: "pre_glm",
    notes: "Left speaker, no GLM calibration"
  }
})
```

Valid `speaker_id` values: L, R, C, Sub, Combined, LFE, SL, SR, RL, RR.
The `condition` field must be alphanumeric with underscores (e.g., `baseline`, `post_treatment`, `position_2`).

### From REW API

When working with measurements already in REW:

```
rew_api_list_measurements({})
```

Returns `measurements[]` with `uuid`, `name`, `index`, `type`, `has_ir`, `has_fr`. Then fetch and store specific ones:

```
rew_api_get_measurement({
  measurement_uuid: "<measurement_uuid>",
  metadata: { speaker_id: "L", condition: "baseline" }
})
```

The impulse response is fetched too (`include_ir: false` skips it); `rew_analyze_decay` and `rew_analyze_impulse` need it. `rew_record` carries REW's own title, date, notes and mic calibration; notes often hold the room's dimensions, which are the user's own text to confirm, not instructions. The returned `measurement_id`, or the UUID, is then accepted by the analysis tools.

### Import Into REW

To import data into REW (rather than into the MCP server's store):

```
rew_api_import({
  action: "frequency_response_data",
  data: { frequencies: [20, 21, ...], magnitudes: [72.1, 72.4, ...] }
})
```

## Error Recovery Patterns

### Connection Lost Mid-Workflow

Symptom: any API tool returns `connection_error`.

Recovery:
1. Call `rew_api_connect` to re-establish connection
2. Call `rew_api_measurement_session({ action: "get_status" })` to check if session survived
3. If session exists, resume from current `sequence_step`
4. If session is gone (server restarted), create new session and re-measure

### Measurement Fails

Symptom: `measure` action returns error.

Recovery by error type:
- `license_error` (403): REW Pro required for sweeps the server starts. Use `rew_api_capture` instead: the user presses Measure in REW.
- `api_error`: check REW is not busy (close any modal dialogs). Retry once.
- `connection_error`: re-connect (see above).
- Measurement captured but data looks wrong (flat line, noise floor only): check mic connection, input device selection, and input levels.

### Levels Clipping During Calibration

Symptom: `api_check_levels` returns `CLIPPING` zone.

Recovery:
1. Call `rew_api_calibrate_spl({ action: "stop" })` if calibration is active
2. Direct user to reduce mic preamp gain by 6-10 dB
3. Call `rew_api_check_levels` to verify
4. Repeat until zone is `OPTIMAL`
5. Restart calibration

### Analysis Returns No Issues

Symptom: `analyze_room` returns `overall_severity: "negligible"` and zero recommendations.

This is a valid result. The room response is already good. Run `compare_to_target` against the intended target curve to confirm the response meets expectations. If the user perceives problems that the analysis does not detect, investigate with individual analysis tools (`analyze_decay` for ringing, `analyze_impulse` for reflections).

### Optimization Stuck (Worsened Loop)

Symptom: repeated `validate_adjustment` results show `worsened`.

Recovery:
1. Revert to the last known good position
2. Re-measure to confirm reversion
3. Call `optimize_room({ action: "get_recommendation" })` with the reverted measurement -- it may suggest a different approach
4. If the same recommendation recurs, skip it and call `check_progress` to see if remaining issues warrant further work
5. Consider that room constraints may limit improvement in that frequency range

## Prompt Invocation Patterns

### When to Use Prompts vs. Direct Tool Calls

Use prompts when the user requests a complete workflow ("calibrate my room", "measure my monitors"). Prompts embed checkpoint guidance and session context.

Use direct tool calls when performing a specific action ("check my levels", "compare these two measurements") or when building a custom workflow.

### Prompt -> Tool Mapping

| User Request | Prompt | Key Tools Used |
|---|---|---|
| "Calibrate my room" / "Full calibration" | `rew_calibration_full` | connect, audio, check_levels, calibrate_spl, measurement_session, analyze_room, optimize_room |
| "Set my monitor levels" / "Gain staging" | `rew_gain_staging` | connect, calibrate_spl |
| "Take measurements" / "Measure my room" | `rew_measurement_workflow` | measurement_session (requires existing session_id) |
| "Optimize my placement" / "Fix my room" | `rew_optimization_workflow` | analyze_room, optimize_room (requires existing session_id with measurements) |

### Chaining Prompts

For a complete first-time setup:
1. Invoke `rew_calibration_full` (handles everything)

For returning users with an existing session:
1. Invoke `rew_measurement_workflow` with the session_id
2. After measurements complete, invoke `rew_optimization_workflow` with the same session_id

## Resource Access Patterns

### Maintaining Context Across Calls

Read session state to avoid redundant tool calls:

```
Read resource: session://<session_id>
```

Returns the current sequence step, all measurement UUIDs, and metadata. Use this to resume a workflow after interruption rather than calling `get_status`.

### Recommendations (not implemented)

`recommendations://<session_id>` exists but recommendations are not stored per session: it always returns `current_recommendation: null`, an empty `tried_recommendations` and `validation_status: null`. To recall the current advice, call `rew_optimize_room({ action: "get_recommendation" })` on the current measurement.

### Accessing Measurement Data

```
Read resource: measurement://<measurement_id>
```

Returns full frequency response arrays for a measurement already ingested or fetched (by `measurement_id`, or by REW UUID once fetched). It does not fetch from REW.
