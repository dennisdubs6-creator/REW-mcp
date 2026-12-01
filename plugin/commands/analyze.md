---
name: analyze
description: Analyze existing room measurements with prioritized recommendations. Works with both live REW data and imported text exports.
allowed-tools: ["mcp", "Read"]
argument-hint: "[measurement_file_path] (optional — uses live REW data if not specified)"
---

Analyze room measurements and present prioritized recommendations. Determine the data source based on whether an argument (file path) is provided.

## Branch A: File Import (argument provided)

If the user provides a file path as the argument:

1. Read the file contents from disk.
2. Call `rew_ingest_measurement` with the file contents and appropriate metadata. Ask the user for the speaker ID (L, R, Sub, Combined) and condition label if not obvious from the filename.
3. Note the returned measurement ID for analysis.
4. Proceed to the Analysis section below.

## Branch B: Live REW Data (no argument)

If no argument is provided:

1. Call `rew_api_connect` with default parameters. If connection fails, tell the user to launch REW with the API enabled.
2. Call `rew_api_list_measurements` to enumerate available measurements.
3. Present the measurement list to the user with names and indices.
4. Ask the user to select which measurement(s) to analyze. Accept one primary measurement and optionally L/R/Sub designations.
5. For each selected measurement, call `rew_api_get_measurement` with `measurement_uuid` set to its UUID and `metadata` (`speaker_id`: L, R, Sub, ...; `condition`: e.g. `baseline`) inferred from the REW measurement name. This fetches the data from REW and stores it on the server (`stored: true`); do not call `rew_ingest_measurement` for it, that tool only parses text-export file contents.
6. Use the returned `measurement_id`, or the same REW UUID, as the measurement ID in the analysis tools.
7. Proceed to the Analysis section below.

## Analysis

Call `rew_analyze_room` with the collected measurement IDs:
- `measurement_id`: the primary measurement
- `left_measurement_id` and `right_measurement_id`: if L and R measurements are available
- `sub_measurement_id`: if a subwoofer measurement is available
- `glm_in_use: true`: only if the user calibrates with Genelec GLM (without it, or a `pre_measurement_id`, the analysis makes no GLM statements)
- `room_dimensions`: First try `{ "saved": "<room>" }` (`rew_notebook` `list_rooms`, then `open`, shows whether a layout is saved). Without one, offer `rew_room_scan` (a phone scan and three clicks) before asking for measurements. Otherwise ask the user for room dimensions (length, width, height) and their unit if not previously provided, and pass `{ length, width, height, unit }` with `unit` `"m"` or `"ft"` as the user gave them (required, never assumed). If the user declines, omit this parameter -- the analysis still works without it but skips room mode correlation and grades causes against the default 300 Hz transition frequency. A `validation_error` about an implausible size usually means the wrong unit: check with the user. If the user can measure them, also pass `positions` (speaker and listener, from the floor at the front-left corner, in the same unit) so speaker-boundary interference can be checked against the room's walls; never guess positions.

Present the analysis results:

### Overall Assessment
- Overall severity rating and summary
- Number of analysis sections completed

### Prioritized Recommendations
Present each recommendation from the `top_recommendations` array as a numbered list:
1. Priority rank
2. What was found (`finding`) and its `severity`
3. Action to take (`action`)
4. Expected impact (`expected_impact`, as the analysis stated it; an `unfixable` item is informational and promises no improvement)
5. Fixability category (placement, settings, treatment, unfixable)
6. Why this is ranked where it is (priority score context)

### Section Details
For each completed analysis section (peaks/nulls, room modes, sub integration, L/R symmetry, GLM comparison), present:
- Summary
- Severity
- Key data points

## Target Curve Comparison

Call `rew_compare_to_target` with the primary measurement ID. Default to `rew_room_curve` target type for studio monitoring. Present the deviation statistics and whether the response falls within acceptable limits.

## GLM Context (conditional)

If the analysis results include GLM comparison data with persistent issues, or if the user mentions Genelec/GLM, call `rew_interpret_with_glm_context` with the primary measurement ID.

Present:
- What GLM successfully corrected
- What remains beyond GLM scope
- Calibration quality verdict

## Next Steps

Based on the analysis results, recommend the appropriate next action:
- If significant issues found: suggest `/rew-mcp-toolkit:optimize` to start iterative correction
- If moderate issues: suggest targeted adjustments from the recommendations list
- If minor/negligible: congratulate the user -- the room is well-calibrated
