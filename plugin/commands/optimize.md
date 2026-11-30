---
name: optimize
description: Start or continue an iterative room optimization cycle — get one recommendation at a time, make changes, re-measure, validate.
allowed-tools: ["mcp"]
---

Run the iterative room optimization loop. The core principle is: one change at a time, always measure after, never stack adjustments.

## Initialization

Call `rew_api_connect` with default parameters. If connection fails, stop and tell the user to launch REW with the API enabled.

Check for an active measurement session by calling `rew_api_measurement_session` with action `get_status`. If a session exists, use it. If not, tell the user to run `/rew-mcp-toolkit:calibrate` or `/rew-mcp-toolkit:analyze` first so measurements are available, then stop.

Call `rew_api_list_measurements` to see what measurements are available. Identify the most recent L/R/Sub measurements (their REW UUIDs, also listed in the session's `measurements`).

Load each one into the server with `rew_api_get_measurement` (`measurement_uuid`, plus `metadata: { speaker_id, condition }`, e.g. `speaker_id: "L"`). The analysis tools only see measurements loaded this way; afterwards pass either the REW UUID or the returned `measurement_id`.

## Optimization Loop

### 1. Get Recommendation

Call `rew_optimize_room` with action `get_recommendation` and the current primary measurement ID. Include `left_measurement_id`, `right_measurement_id`, and `sub_measurement_id` if available, and `room_dimensions` (`{ length, width, height, unit: "m" | "ft" }`) if known: the causes of each peak and null are then graded against the room.

Present the recommendation to the user:
- **What to change**: the specific action (e.g., "Move left monitor 6 inches away from side wall")
- **Why**: `reason`, the candidate causes at their grades (e.g., "Possible causes: a room mode; speaker-boundary interference"). Never present a `possible` cause as the cause; when `causes.speaker_move_may_not_move_it` is true, say that repositioning the speaker may not move it
- **Expected improvement**: `expected_improvement`, as the originating analysis stated it
- **Confidence**: `confidence` (high / medium / low)
- **Priority rank**: `priority_rank` of `total_issues`

Tell the user to make this single physical change now. Wait for them to confirm they have done so.

### 2. Re-Measure

After the user confirms the change, guide a re-measurement:

1. Call `rew_api_check_levels` to verify the mic is still getting good signal. If levels have changed (e.g., mic was bumped), address before proceeding.
2. Call `rew_api_measurement_session` with action `measure` for the relevant channel(s). At minimum, re-measure the channel affected by the change.
3. Call `rew_api_measurement_session` with action `get_status` to confirm the new measurement was captured.
4. Load the new measurement with `rew_api_get_measurement` (its UUID from the session's `measurements`) so the optimisation tools can read it.

### 3. Validate Adjustment

Call `rew_optimize_room` with action `validate_adjustment`. Provide:
- `measurement_id`: the new (post-adjustment) measurement ID
- `pre_measurement_id`: the previous measurement ID (before the adjustment)
- `target_frequency_hz`: the frequency of the issue that was addressed
- `target_category`: the recommendation's `issue_category` (one of peak, null, sbir, room_modes, sub_integration, lr_symmetry; anything else is a validation error)

Present the validation result (`improvement_type`), which compares the same feature before and after:
- **Improved**: the feature is at least 1 dB smaller and resolved (under the 3 dB detection threshold, or at least one severity step lower). Tell the user how much (`pre_value_db` → `post_value_db`) and move to the next issue.
- **Slightly improved** (`slightly_improved`): at least 1 dB smaller but still in the same severity band. A small improvement, not done: keep working on this issue (take the same adjustment further or try another) and validate again.
- **Unchanged**: less than the unchanged bound (`unchanged_bound_db`): 1 dB assumed, or twice the measured repeatability when the pre-measurement is an average of repeats (`rew_average_measurements` with `measurement_type: "repeats"`). `repeatability_not_measured` in the limitations means the 1 dB was assumed. The adjustment may not have been large enough, or this issue may not be addressable with this approach. Suggest an alternative.
- **Worsened**: the feature is at least 1 dB larger. Tell the user to revert to the previous position and try a different direction.
- **Moved**: the feature is still there at about the same depth, at a different frequency up to an octave away (`after_feature.frequency_hz`). It has shifted, not gone. Re-measure to confirm, then go back to step 1 with the new measurement to reassess.
- **not_measurable**: the measurements have no data at the issue frequency; give the `reason` and re-measure.

When a null could be a boundary's reflection or a room mode, and the user can give the room's size and the speaker and listener positions, offer an experiment: action `propose_experiment`. Tell the user every prediction before they move anything. After the move and a new measurement of the same speaker, call `evaluate_experiment` with `moved_to` as measured. `neither` and `both` are results: report them as undecided, do not pick a cause.

If the notebook is on, `rew_notebook` `log` each change when the user makes it, and use `record_verdict` with the validation's arguments instead of calling the validation alone, so the result (a failure too) is kept.

For treatment (traps, panels) use action `validate_treatment` with `pre_measurement_id` and `measurement_id` instead: it compares decay per octave band and each early reflection. Suggest a trial first: measure, put a borrowed or temporary absorber in, measure, take it out, measure again (`return_measurement_id`). Report `not_measurable` and `unchanged` as they are; an unchanged band may have changed by less than its bound.

When `after_feature.detected` is false, no feature is detected near the original frequency any more; `post_value_db` is the level the new measurement actually has there.

### 4. Check Progress

Call `rew_optimize_room` with action `check_progress` and the latest measurement ID.

Present the progress assessment:
- Smoothness zone (how close to the +/-3 dB target)
- L/R balance status (needs both left and right measurements)
- Sub integration status (needs a sub measurement with phase data)
- Any criteria listed in `criteria_not_measured`, with their `reason`: say they were not measured, not that they passed
- Whether the `should_stop` flag is set (every measured criterion is in the "good" zone)

### 5. Continue or Stop

If `should_stop` is true or the user is satisfied:
- Present a final summary of all adjustments made and their results
- Suggest running `/rew-mcp-toolkit:analyze` for a fresh comprehensive analysis of the optimized room
- Congratulate the user

If more recommendations remain and the user wants to continue:
- Return to step 1 (Get Recommendation) for the next issue

Always let the user decide whether to continue. Never auto-proceed to the next recommendation without confirmation.

## Key Principles

- **One change at a time**: Never suggest multiple adjustments before re-measuring. Stacking changes makes it impossible to know what helped.
- **Always measure after**: Subjective impressions are unreliable. Measure to confirm.
- **Diminishing returns**: After 3-4 successful adjustments, improvements become smaller. Know when to stop.
- **Revert if worse**: If an adjustment worsens the response, go back. Do not try to compensate with another change.
