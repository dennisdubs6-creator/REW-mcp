---
name: calibrate
description: Run the full studio monitor calibration workflow — mic setup, level check, SPL calibration, L/R/Sub measurement, analysis, and optimization guidance.
allowed-tools: ["mcp"]
argument-hint: "[target_spl] (default: 85)"
---

Execute the full studio monitor calibration workflow end-to-end. Parse the optional argument as the target SPL in dB (default to 85 if not provided). Report status to the user after each step before proceeding to the next.

Steps 4 and 5 play sound through the speakers. Before each one, tell the user what will play (pink noise at -20 dBFS in Step 4, a measurement sweep at REW's measurement level in Step 5), ask them to turn the monitor volume down first, and wait for them to agree. The server refuses any level above its cap (-12 dBFS unless `REW_MAX_LEVEL_DBFS` raises it) and any level it cannot read back; if a tool refuses, report its message and do not try to raise the cap yourself. Your client may also ask the user to approve each of these tool calls. Each result's `playback` states the level, output and duration played; report it.

## Step 1: Connect to REW

Call `rew_api_connect` with default parameters. If the connection fails, tell the user to launch REW with the `-api` flag or enable the API in REW preferences, then stop.

Report the REW version and number of existing measurements.

## Step 2: Configure Audio Devices

Call `rew_api_audio` with action `list_devices` to enumerate available inputs and outputs.

Present the device list to the user. Ask them to confirm which input (measurement mic) and output (monitor interface) to use. Then call `rew_api_audio` with action `set_input` and `set_output` for the selected devices.

Call `rew_api_audio` with action `status` to confirm the configuration took effect.

## Step 3: Check the Room Is Quiet

Call `rew_api_check_levels` with nothing playing. `NO_TEST_SIGNAL` is expected: it reports the noise floor and is not a reason to change gain. **CLIPPING**, **HOT** or a level above about -40 dBFS means something is making noise or the gain is far too high: find it before going on.

## Step 4: Calibrate SPL

Call `rew_api_calibrate_spl` with action `start` and the target SPL from the argument (or 85). Use C-weighting.

Then call `rew_api_calibrate_spl` with action `check` to read the current SPL level and get adjustment guidance.

Report the current SPL, target SPL, and the adjustment needed. Tell the user to adjust their monitor controller volume accordingly.

After the user confirms they have adjusted, call `check` again to verify. Repeat until the calibration status shows `within_tolerance: true`.

While the pink noise still plays, call `rew_api_check_levels` to set mic gain:
- **CLIPPING** or **HOT**: Tell the user to reduce mic preamp gain by the amount indicated, then re-check.
- **OPTIMAL**: Proceed.
- **LOW** or **VERY_LOW**: Tell the user to increase mic preamp gain, then re-check. If the SPL meter was calibrated before, changing the gain changes its reading: check the SPL again.

Do not go on while the zone is CLIPPING or VERY_LOW. Once the level is right, call `rew_api_calibrate_spl` with action `stop`.

## Step 5: Measure L/R/Sub

Call `rew_api_measurement_session` with action `start_session` and notes describing this calibration session.

For each channel in order (left, right, sub):
1. Tell the user which speaker to solo or which output to route.
2. Call `rew_api_measurement_session` with action `measure` and the appropriate `channel` value (`left`, `right`, or `sub`).
3. Report the measurement result and any guidance returned.
4. Call `rew_api_measurement_session` with action `get_status` to confirm the measurement was captured.

If the user does not have a subwoofer, skip the sub measurement. Ask before assuming.

## Step 6: Analyze Room

The session's `measurements` list REW UUIDs; the analysis tools only read measurements loaded into the server. Load each one with `rew_api_get_measurement` (`measurement_uuid`, plus `metadata: { speaker_id: "L" | "R" | "Sub", condition: "baseline" }`), then pass either the UUID or the returned `measurement_id`.

Call `rew_analyze_room` with those measurement IDs. Provide:
- `measurement_id`: the primary (combined or left) measurement
- `left_measurement_id` and `right_measurement_id` for L/R symmetry analysis
- `sub_measurement_id` if a sub was measured
- `glm_in_use: true` only if the user calibrates with Genelec GLM (otherwise the analysis makes no GLM statements)
- `room_dimensions` if the user gave them: `{ length, width, height, unit }` with `unit` `"m"` or `"ft"` (required; ask for the unit if the user did not say)

Present the overall summary and severity to the user.

## Step 7: GLM Context (if applicable)

If the user has Genelec monitors with GLM, call `rew_interpret_with_glm_context` with the measurement ID to get GLM-aware interpretation.

Present which issues GLM can address and which require physical intervention.

If the user does not use GLM, skip this step.

## Step 8: Optimization Recommendations

Call `rew_optimize_room` with action `get_recommendation` and the primary measurement ID to get the top priority recommendation.

Present the recommendation clearly:
- What to change
- Why it matters
- Expected improvement
- Confidence

Tell the user they can run `/rew-mcp-toolkit:optimize` to start the iterative optimization cycle based on these findings.

## Summary

Present a final calibration summary:
- Audio device configuration
- SPL calibration result (target vs. achieved)
- Measurements taken (L/R/Sub)
- Overall room severity rating
- Top recommendation to address first
- Suggested next step
