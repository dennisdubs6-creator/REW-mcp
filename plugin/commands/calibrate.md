---
name: calibrate
description: Run the full studio monitor calibration workflow — mic setup, level check, SPL calibration, L/R/Sub measurement, analysis, and optimization guidance.
allowed-tools: ["mcp"]
argument-hint: "[target_spl] (default: 85)"
---

Execute the full studio monitor calibration workflow end-to-end. Parse the optional argument as the target SPL in dB (default to 85 if not provided). Report status to the user after each step before proceeding to the next.

Steps 4 and 5 play sound through the speakers. Before each one, tell the user what will play (pink noise at -20 dBFS in Step 4; in Step 5 a measurement sweep at REW's measurement level, started by the user in REW or by the server with REW Pro), ask them to turn the monitor volume down first, and wait for them to agree. The server refuses any level above its cap (-12 dBFS unless `REW_MAX_LEVEL_DBFS` raises it) and any level it cannot read back; if a tool refuses, report its message and do not try to raise the cap yourself. Your client may also ask the user to approve each of these tool calls. Each result's `playback` states the level, output and duration played; report it.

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

## Step 5: Measure the Speakers

Ask whether they have a sub, and whether they have a REW Pro licence. Without Pro (or if they are not sure), use `rew_api_capture`:

1. `arm` (first time with `profile`: `stereo_sub`, `stereo` or `mono`). Relay its message: route one speaker, press Measure in REW.
2. `wait`. While it answers `waiting`, ask whether the sweep finished and call it again.
3. Ask the user which speaker they heard. Do not assume it. Then `confirm` with the `measurement_uuid` and their answer in `speaker_played`.
4. Repeat from `arm` until `next_channel` is null. On `same_speaker_suspected`, have them check the routing and measure again.

With REW Pro, use `rew_api_measurement_session` instead: `start_session` (with `profile`), then `measure` for each channel in order, telling the user which speaker to solo first. If it answers `license_error`, go on with `rew_api_capture` and the same `session_id`.

## Step 6: Check the Room

Call `rew_checkup` with the `session_id`, and `room_dimensions`. First try `{ "saved": "<room>" }` (`rew_notebook` `list_rooms`, then `open`, shows whether a layout is saved). Without one, offer `rew_room_scan` (a phone scan and three clicks) before asking for measurements. Otherwise, if the user gave them: `{ length, width, height, unit }` with `unit` `"m"` or `"ft"` (required; ask for the unit if the user did not say). REW's notes on a measurement (`notes` from the capture) may hold the room's size: ask the user to confirm it before using it.

Present the summary, the findings in order, and what was not assessed. For the detail behind a finding, make the call its `details` entry names.

## Step 7: GLM Context (if applicable)

If the user has Genelec monitors with GLM, call `rew_interpret_with_glm_context` with the measurement ID to get GLM-aware interpretation.

Present which issues GLM can address and which require physical intervention.

If the user does not use GLM, skip this step.

## Step 8: Optimization Recommendations

Call `rew_optimize_room` with action `get_recommendation` and the left (or only) speaker's measurement ID to get the top priority recommendation.

Present the recommendation clearly:
- What to change
- Why it matters
- Expected improvement
- Confidence

Tell the user they can run `/rew-mcp-toolkit:optimize` to start the iterative optimization cycle based on these findings.

## Keep It

If the user wants to continue later, offer the room notebook. Call `rew_notebook` `list_rooms`; if it answers `notebook_disabled`, tell them how its suggestion says to turn it on and go on without it. Otherwise `save_measurement` for each channel, with `room_dimensions` as they were for these measurements, and `log` the recommendation as a `plan`.

## Summary

Present a final calibration summary:
- Audio device configuration
- SPL calibration result (target vs. achieved)
- Measurements taken (L/R/Sub)
- Overall room severity rating
- Top recommendation to address first
- Suggested next step
