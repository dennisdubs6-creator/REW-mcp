---
name: optimize
description: Start or continue an iterative room optimization cycle — get one recommendation at a time, make changes, re-measure, validate.
allowed-tools: ["mcp"]
---

Run the iterative room optimization loop. The core principle is: one change at a time, always measure after, never stack adjustments.

## Initialization

Call `rew_api_connect` with default parameters. If connection fails, stop and tell the user to launch REW with the API enabled.

Call `rew_api_list_measurements` to see what measurements are available. Identify the most recent L/R/Sub measurements; if the names do not make it obvious which they are, ask the user. These are the baseline. Use their REW UUIDs as measurement IDs throughout: `rew_optimize_room` takes REW UUIDs directly, and no measurement session is needed.

If REW has no measurements, tell the user to run `/rew:calibrate` or to take sweeps in REW first, then stop.

## Optimization Loop

### 1. Get Recommendation

Call `rew_optimize_room` with action `get_recommendation` and the current primary measurement ID. Include `left_measurement_id`, `right_measurement_id`, and `sub_measurement_id` if available.

Present the recommendation to the user:
- **What to change**: the specific action (e.g., "Move left monitor 6 inches away from side wall")
- **Why**: the underlying issue (e.g., "Null at 125 Hz that matches the 0.7 m to the wall behind the speaker")
- **Expected improvement**: quantified when possible (e.g., "Reduce null depth by 3-6 dB")
- **Fixability**: whether this is a placement, settings, or treatment change
- **Priority rank**: N of M total issues
- **Tried before**: if `earlier_attempts` is not empty, say what was changed then and how it went. This is context for the user, not a reason to skip the recommendation.

Keep the `recommendation_id`. If the user has more than one room or layout, pass a `setup_label` on every call (and a new one after the layout changes), and pass `channel` so left and right attempts stay apart.

If the recommendation's `issue_category` is `sbir_candidate`, the null could be boundary interference or a room mode dip, and the response alone cannot tell which. Do not have the user move anything yet. Ask them to measure from the front of the speaker's woofer to the wall behind it, the nearest side wall, the floor and the ceiling, then call `get_recommendation` again with those as `speaker_boundary_distances` (with `unit`). The answer is then either `sbir`, naming the boundary to act on, or a plain `null`.

Otherwise tell the user to make this single physical change now. Wait for them to confirm they have done so.

### 2. Re-Measure

After the user confirms the change, guide a re-measurement:

1. Say which channel is being re-measured (the one affected by the change). REW sweeps through whichever output is selected in REW, so ask the user to route or solo that speaker exactly as for its baseline measurement. REW also sweeps at whatever level and range its Measure dialog currently holds, which may have changed since the baseline (for example after measuring a different speaker), so ask them to check that the level and sweep range are the ones used for that baseline and to restore them if not. Wait for them to confirm both. A sweep of the wrong speaker, or at another level or range, cannot be compared with the baseline.
2. Call `rew_api_check_levels` to verify the mic is still getting good signal. If levels have changed (e.g., mic was bumped), address before proceeding.
3. Call `rew_api_measure_workflow` with action `measure` and no `measurement` object. Leaving it out keeps the level and sweep range the user just confirmed; passing it would apply the tool's defaults (-12 dBFS, 20 Hz to 20 kHz) instead. (If a measurement session is open, its `measure` and `adopt` actions re-measure a channel too and keep the history; the same two confirmations apply.)
   - If the sweep runs, the result has `success: true` and `measurements[0].uuid` is the new measurement.
   - Without a REW Pro licence the result instead explains how to measure by hand and returns `baseline_measurement_ids`. Relay those instructions; the level and sweep range stay as the user confirmed them. Wait for them to confirm they ran exactly one sweep, then call `rew_api_measure_workflow` with action `read_manual_measurement` and the same `baseline_measurement_ids`. Its `measurements[0].uuid` is the new measurement.
   - Go on only when the result has `success: true` and a `uuid`. If no new measurement was found, nothing was captured: do not fall back to an existing measurement. Find out why the sweep did not complete, have it run again and read it back again. If more than one new measurement appeared, call `rew_api_list_measurements` and ask the user which of the new ones is this sweep.
4. Keep both UUIDs: the previous measurement of that channel is the "before", the new one is the "after" and becomes the current measurement for that channel.

### 3. Validate Adjustment

Call `rew_optimize_room` with action `validate_adjustment`. Provide:
- `measurement_id`: the REW UUID of the new (post-adjustment) measurement
- `recommendation_id`: the ID from the recommendation. It supplies the before measurement, the frequency and the category, and records the attempt in the journal.
- `change_made`: one sentence saying what the user actually did (e.g. "moved the left monitor 15 cm away from the back wall")

Without a `recommendation_id`, provide `pre_measurement_id`, `target_frequency_hz` (the recommendation's `issue_frequency_hz`) and `target_category` (its `issue_category`) instead; the attempt is then not recorded.

A peak or null is compared within a third of an octave either side of that frequency, so one that only shifted is still seen.

Present the validation result:
- **Success**: 50%+ reduction in the issue. Congratulate the user and move to the next issue.
- **Partial**: Some improvement but less than 50%. Suggest trying a larger adjustment or a different approach. Ask if the user wants to try again or move on.
- **Unchanged**: Minimal change. The adjustment may not have been large enough, or this issue may not be addressable with this approach. Suggest an alternative.
- **Worsened**: The change made things worse. Tell the user to revert to the previous position and try a different direction.
- **Not validated**: This comparison cannot measure the issue (nothing of that kind at the target in the before measurement, the sweep does not cover the range, or L/R symmetry, which needs both speakers). Report the stated reason and follow `next_action`; do not present it as a result.

`pre_frequency_hz` and `post_frequency_hz` say where the peak or null was measured before and after: report a shift even when the level is unchanged. If the result has `moved_to_hz`, nothing is left where the issue was and a new one sits nearby: it has probably moved, not gone. If it has `new_issues`, a peak or null within an octave is new or clearly stronger than before: the problem may have moved rather than gone. If the band as a whole got worse, the result is `worsened` even when the requested issue did not. Both sweeps must cover the same range around the target, without gaps or missing points; if they do not, the result is not validated and says so. A sweep that is simply louder or quieter overall is compared after that difference is taken out, and the summary says by how much. If the level differs nearly everywhere but not around the target, a level change and a real change cannot be told apart: the result is not validated and asks for a re-measurement at the same level.

### 4. Check Progress

Call `rew_optimize_room` with action `check_progress` and the latest measurement ID.

Present the progress assessment:
- Smoothness zone (how close to the +/-3 dB target)
- L/R balance status (if applicable)
- Sub integration status (if applicable)
- Whether the `should_stop` flag is set (response is in the "good" zone)

### 5. Continue or Stop

If `should_stop` is true or the user is satisfied:
- Present a final summary of all adjustments made and their results (the `recommendations://<setup_label>` resource lists every recorded attempt)
- Suggest running `/rew:analyze` for a fresh comprehensive analysis of the optimized room
- Congratulate the user

If more recommendations remain and the user wants to continue:
- Return to step 1 (Get Recommendation) for the next issue

Always let the user decide whether to continue. Never auto-proceed to the next recommendation without confirmation.

## Key Principles

- **One change at a time**: Never suggest multiple adjustments before re-measuring. Stacking changes makes it impossible to know what helped.
- **Always measure after**: Subjective impressions are unreliable. Measure to confirm.
- **Diminishing returns**: After 3-4 successful adjustments, improvements become smaller. Know when to stop.
- **Revert if worse**: If an adjustment worsens the response, go back. Do not try to compensate with another change.
