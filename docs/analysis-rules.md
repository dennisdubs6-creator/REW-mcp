# Analysis Rules

This document defines the deterministic analysis algorithms used by the MCP server. All rules are explicit, reproducible, and do not involve machine learning.

## Core Principles

1. **Deterministic**: Same input always produces same output
2. **Explainable**: Every conclusion references specific data points
3. **Conservative**: Prefer false negatives over false positives
4. **Uncertain by default**: Mark confidence levels explicitly

---

## 0. Shared Rules

Every analysis tool reads these values from one module, `src/analysis/rules.ts`. No tool re-derives a threshold or a severity of its own, so the same measurement gives the same issue list, at the same severities, from `rew_analyze_room`, `rew_analyze_room_modes`, `rew_optimize_room` (`get_recommendation` and `check_progress`) and the GLM interpretation. Those tools return the list as `detected_issues` (`frequency_range_hz`, `thresholds`, `points_per_octave`, `peaks_may_be_missed`, `resolution_warning` when that is true, and `issues[]` with `kind`, `frequency_hz`, `magnitude_db`, `q_factor`, `severity`). How peaks and nulls are found and measured is in sections 1 and 2.

### Detection thresholds

| Feature | Threshold (vs. the feature's baseline, section 1) |
|---------|-------------------------------|
| Peak | ≥ +3 dB |
| Null | ≤ −3 dB |

The thresholds equal the floor of the `minor` severity band, so every reported feature is at least `minor`. `rew_analyze_room_modes` accepts `peak_threshold_db` / `null_threshold_db` overrides; the defaults are these values.

### Severity bands

Applied to the absolute deviation of a peak or null from its baseline (lower bounds inclusive):

| Severity | Deviation |
|----------|-----------|
| `significant` | ≥ 10 dB |
| `moderate` | ≥ 6 dB |
| `minor` | ≥ 3 dB |
| `negligible` | < 3 dB |

A section's or tool's overall severity is the worst severity of its findings. GLM residual-peak assessment maps onto the same bands (`minor` or less → acceptable, `moderate` → borderline, `significant` → concerning); a "deep null" beyond GLM scope is a `significant` one.

### Frequency ranges (Hz, inclusive)

| Range | Hz | Used by |
|-------|----|---------|
| Full | 20–20,000 | Issue list in `rew_analyze_room` and `rew_optimize_room` |
| Modal | 20–300 | `rew_analyze_room_modes` default `frequency_range_hz`; 300 Hz is the default transition frequency (see Cause attribution) |
| GLM | 20–500 | GLM comparison and interpretation; `glm_addressable` |
| Smoothness | 40–200 | Progress smoothness zone, validation fallback |
| Crossover | 40–100 | Progress sub-integration zone |
| L/R balance | 40–200 | Max left/right deviation (recommendation and progress) |
| L/R level offset | 60–20,000 | Broadband left/right level offset (median of left − right) |
| Sub-bass | 20–40 | GLM over-flat check (< 2 dB range) |
| Quick stats | 20–200, 200–2,000, 2,000–20,000 | `quick_stats` band averages and ranges |

The modal and GLM tools report the same issue list restricted to their range.

### Band range

"Range" is max − min SPL inside a band. Field names before 2.0.0 called it "variance" (`quick_stats.variance_20_200hz_db` is now `range_20_200hz_db`); it is not a statistical variance. Progress zones: smoothness good ≤ 3 dB, acceptable ≤ 5 dB; crossover good ≤ 4 dB, acceptable ≤ 6 dB. These are the whole range, not ± about a mean: a response within ±2.9 dB has a 5.8 dB range and is past both smoothness zones.

Two measurements are compared over a band only on the part of it both cover (`sharedBand` in `src/analysis/band-stats.ts`), and not at all when that part is under half the band's width in octaves or either has fewer than 2 points in it (`BAND_COVERAGE`). Half is a choice, not a measured figure: less than that says more about the missing part than about the band. It governs the `validate_adjustment` band-range categories (`not_measurable`, also when the validated frequency lies in the missing part) and the L/R symmetry bands.

### Left/right deviation

One implementation: the right channel is interpolated (log-frequency) at each left-channel frequency. Max deviation (40–200 Hz) drives the progress L/R zone (good ≤ 1 dB, acceptable ≤ 2 dB) and the recommendation's L/R issue (> 2 dB; `significant` from 3 dB). Band level offset (|mean L − mean R|) drives the L/R symmetry rating (< 1 excellent, < 2 good, < 3 fair, otherwise poor). A band the channels share too little of (`BAND_COVERAGE` above) is left out and listed in `bands_not_compared`; with none left the pair is `cannot_assess`, with no rating.

A broadband level offset is separated from frequency-dependent asymmetry. The offset is the median of left − right over 60 Hz–20 kHz; from 1 dB (`LR_LEVEL_TRIM_MIN_DB`) it gets a level-trim recommendation (`settings`), never toe-in or reflection advice. Only what remains once the offset is taken out (each band's |mean L − mean R − offset|, `deviation_after_offset_db`; in `rew_optimize_room` the max |L − R − offset| over 40–200 Hz, issue from > 2 dB) is a placement question, and its candidate causes are worded as possibilities. `rew_analyze_room` reports both as `lr_symmetry.data.level_offset` and `lr_symmetry.data.frequency_dependent`.

### Before/after feature matching

`FEATURE_MATCHING` in `src/analysis/rules.ts`; implemented once in `src/analysis/feature-matching.ts` and used by `rew_optimize_room` (`validate_adjustment`, and `check_progress` given a `pre_measurement_id`) and by the GLM pre/post comparison (`rew_interpret_with_glm_context` and `rew_analyze_room` given a pre-GLM measurement, 20–500 Hz).

- **Pairing.** A before-feature is the same feature as the nearest after-feature of the same kind (peak or null) within ±1/3 octave, about what a placement change shifts a feature by. When comparing whole issue lists, pairs are one-to-one, closest first.
- **No after-feature nearby.** The after-level is read from the after-measurement at the before-frequency, against the baseline detection would draw there for a feature of the before-feature's Q (same flanks and exclusion window, see section 1). It is never assumed to be 0 dB: a peak that drops from 3.1 to 2.9 dB, just under the detection threshold, compares as 3.1 → 2.9 dB.
- **Gone here, new nearby.** When that reading shows the feature at least 1 dB smaller at its own frequency, and a *new* after-feature of the same kind and similar depth (below) lies within ±1 octave (`moved_window_octaves`), the feature has moved there; the nearest such feature wins, one-to-one when comparing whole issue lists. A new after-feature has no before-feature of its kind within ±1/3 octave, so a null that was already there is never taken for one that moved. A 15 dB null at 80 Hz that reappears at 105 Hz (0.39 octave, outside the pairing window) is *moved* to 105 Hz, not "improved 93%".
- **Outcomes.** With `change = before depth − after depth`:
  - **unchanged** — at the same frequency (within ±1/12 octave), |change| < the unchanged bound, whatever the size of the feature. The bound is the larger of 1 dB and twice the measured standard deviation at the before-feature's frequency (below, "Measured repeatability"); when neither measurement carries measured repeatability covering that frequency, 1 dB is assumed. `unchangedBoundDb(frequency, repeatability)` in `src/analysis/feature-matching.ts` is the one place it is applied; each `feature_changes` entry reports it as `unchanged_bound_db` with `repeatability_std_dev_db` (null when assumed);
  - **moved** — the matched after-feature is more than 1/12 octave away and its depth is similar: |change| < max(unchanged bound, 25% of the before depth). The measured depth of a feature that moves shifts with its baseline flanks, so "similar" is wider than repeatability;
  - **improved** / **worsened** — otherwise, change ≥ the bound / ≤ −the bound.
- **Resolved.** An *improved* feature is resolved when it is now under the 3 dB detection threshold or at least one severity step lower (severity bands, section 1: minor 3, moderate 6, significant 10 dB). Validation reports an improvement that is not resolved as **slightly_improved** ("small improvement"): a null from 14.4 to 13.3 dB is still significant.
- **Next step.** Only *improved* (resolved) says "Ready to address next issue". *Slightly improved* says to keep working on this issue: take the same adjustment further or try another, then validate again. *Moved* names the new frequency and advises re-measuring and reassessing (run `get_recommendation` on the new measurement). *Unchanged* suggests a different adjustment; *worsened*, the opposite direction.
- `check_progress` `feature_changes` and the GLM comparison use the same pairing and outcomes; `slightly_improved` is a validation outcome only (their *improved* entries carry both before and after depths).
- `target_category` is one of `peak`, `null`, `sbir`, `room_modes` (feature categories, compared as above; `room_modes` matches a peak or a null) or `sub_integration`, `lr_symmetry` (band-range categories); any other value is a validation error. `lr_symmetry` compares one measurement's bass band range, so whatever it finds, its `next_action` is to compare both channels (`rew_analyze_room` `lr_symmetry`): a level trim does not change a band range, and the recommendation of one names that check instead.
- Band-range categories compare the band range before and after under the same unchanged rule, with the largest measured standard deviation over the band's third-octave bands; they cannot be *moved*.
- **Repeatability in the output.** `validate_adjustment` reports `unchanged_bound_db`, `repeatability` (`measured` or `assumed`) and `repeatability_std_dev_db`. With measured repeatability, an *unchanged* result carries the limitation `feature_within_repeatability` (as do *unchanged* `feature_changes` in `check_progress`). Without it, the output carries `repeatability_not_measured`, and every text that compares a change with repeatability says the 1 dB was assumed ("the assumed 1 dB measurement repeatability (not measured)").

### Experiments

`EXPERIMENT` in `src/analysis/rules.ts`; implemented in `src/analysis/experiments.ts` and used by `rew_optimize_room` `propose_experiment` and `evaluate_experiment`.

- **Idea.** A boundary null's frequency follows the path difference of its reflection; a room mode's stays when the speaker moves. `propose_experiment` finds the smallest speaker move along the floor (5 cm steps, 0.3 m unless `max_move` allows more, never closer than 0.15 m to a wall along the way it moves) whose predictions do not overlap, and states each prediction before anything is moved.
- **Boundaries considered**: those whose predicted first cancellation (±0.2 m on the path difference) covers the null. None: no experiment.
- **Prediction.** The measured null fixes the path difference if that boundary made it, `c / (2f)`, and only the geometry's change of it is added, so most of the tape-measure error cancels. The range covers every combination of ±0.1 m in both positions and ±0.03 m in the move, plus 2 % for reading the frequency. `stays` is ±1/12 octave.
- **`distinguishes`**: boundaries whose range does not overlap `stays`. The others are `does_not_distinguish`, are never judged, and are said to be untested; so is one whose range the measurement after the move does not reach.
- **Outcome** of the measurement after the move: `moved_as_predicted` (the null left, and a null that was not there before and is at least half as deep is in a boundary's range), `stayed`, `neither`, `both` or `not_measurable`. A boundary is supported only when no other considered boundary's range, widened by 1/12 octave, holds the new null.
- **Causes.** A supported boundary is `likely`, or `possible` when the null is deeper than its reflection can cut or reaches the noise. A null that stayed makes the boundaries tested `unlikely` and a room mode no more than `possible`. `neither` and `both` change nothing.
- **How often it is wrong**: single reflections in the four room layouts with ±7 cm tape errors, ±2 cm move errors and 0.3 dB noise: 6 of 230 supported boundaries and 13 of 389 spoken against were wrong. Most of the wrong ones were higher cancellations, which the prediction takes for first ones. With all six reflections together, of 73 nulls tested 42 were `neither`, 24 `stayed`, 5 `moved_as_predicted` and 2 undecided between boundaries: in a small room most experiments on a crowded null will not decide. Reported as `experiment_assumptions`.

### Treatment validation

`TREATMENT_VALIDATION` in `src/analysis/rules.ts`; implemented in `src/optimization/treatment.ts` and used by `rew_optimize_room` `validate_treatment`.

- **Decay**, per octave band from 31.5 Hz to 4 kHz: the T30 (or T20) of both measurements by the same method. The band changed when the difference exceeds twice the combined standard deviation of the two readings (ISO 3382-2 Annex A per reading, √N narrower for N positions). By that rule a band that did not change is given a verdict about 1 time in 20; on synthetic rooms it was 9 of 320. With one position a T60 cut from 0.6 to 0.4 s was seen in every room from 125 Hz up, in 11 of 20 at 63 Hz and 7 of 20 at 31.5 Hz; with three positions in 20 of 20 at 63 Hz and 18 of 20 at 31.5 Hz.
- **Reflections**: those of the before-measurement down to -20 dB (the six strongest), each read at the same delay (±0.25 ms) afterwards. A change under 2 dB is unchanged; that figure is assumed (`reflection_repeatability_assumed`).
- **Undoing it.** Given a measurement taken after the change was undone, a difference is `attributed` only when the returned reading is back at the before-reading (within its bound) and the after-reading differs from it in the same direction; otherwise `not_attributed`. Without one, `not_tested` (`change_not_attributed`).
- A band or delay that cannot be read in every measurement is `not_measurable`, never unchanged. Different speakers are refused.

### Measured repeatability

`REPEATABILITY` in `src/analysis/rules.ts`; implemented in `src/analysis/repeatability.ts`, computed by `rew_average_measurements` with `measurement_type: "repeats"` and stored on the averaged measurement (`StoredMeasurement.repeatability`).

- **Level alignment.** Each sweep's mean level over `alignment_range_hz` (default 200–2,000 Hz) is aligned to the mean of all sweeps, as `align_spl` does, before the spread is taken. A broadband level change between sweeps is not counted; a change outside the alignment band is.
- **Statistic.** At each frequency of the sweeps' common grid, the sample variance across the N level-aligned sweeps (N − 1). A band's standard deviation is the square root of the mean of those variances over its points.
- **Bands.** IEC 61260 base-10 third-octave bands, nominal centres 20 Hz to 20 kHz, edges at the exact centre × 10^(±1/20); a band is reported when it holds at least 3 common points.
- **Worst band, not a median.** The worst band is reported. A median over frequency would hide a band where the sweeps disagree.
- **Outliers.** With three or more sweeps, a sweep is an outlier when, in some band, its RMS difference from the per-point median of all sweeps exceeds both 1.5 dB and three times the median of the other sweeps' differences there. It is named with that band; it is kept in the average and the statistic, and the notes suggest checking it.
- **Two sweeps.** The result says the estimate rests on two sweeps.
- **What it measures.** Repeats without re-seating the microphone measure noise and system repeatability, not position error. Spread across different listening positions is not computed.
- **In validation.** The standard deviation at a feature's frequency is that of the third-octave band holding it; with both measurements carrying repeatability, the larger. A frequency outside every band falls back to the assumed 1 dB. The unchanged bound is `max(1 dB, 2 × standard deviation)` (`FEATURE_MATCHING.repeatability_factor`).

In the GLM pre/post comparison an *improved* peak reduced by at least 50% of its pre-GLM height is listed as a correction; a smaller reduction is a partial improvement; *unchanged*, *worsened* and *moved* peaks are never corrections. The GLM effectiveness score is the mean measured reduction (0–100% of pre-GLM height) over the pre-GLM peaks that did not move; with none, it is `not_measurable` with a reason.

### Signal-to-noise

Implemented in `src/analysis/signal-to-noise.ts`; reported as `signal_to_noise` by `rew_ingest_measurement`, `rew_api_get_measurement`, `rew_analyze_room`, `rew_analyze_room_modes` and `rew_optimize_room` (`get_recommendation`).

- **What "noise" is here.** The stationary floor the impulse response decays into, found in each octave band by the same Lundeby search decay analysis uses (`searchNoiseFloor`, section 4). It is the noise in this measurement's impulse response. It is *not* the room's ambient noise measured on its own (an RTA or SPL reading with nothing playing), and it is not REW's `signalToNoisedB`.
- **Bands.** Octave bands with nominal centres 31.5 Hz to 16 kHz, edges at the centre × 2^(±½), up to 90 % of Nyquist. Each band is the impulse response through the decay band filter (6th-order Butterworth, run over the time-reversed response).
- **Signal.** The band's energy above the noise: the squared filtered response from its peak to where the decay meets the noise, less the noise energy, plus the extrapolated decay beyond that point.
- **Noise.** The noise energy per sample times the impulse response's full length: the noise a frequency response computed from the whole response holds.
- **Figure.** `snr_db = 10·log10(signal / noise)` per band. It is how far the band's frequency response stands above the noise in it. A longer impulse response holds more noise and reads lower; a frequency response REW computed from a shorter window holds less, so the figure errs low. On synthetic responses with noise 40 dB below the peak it is within 3 dB of the true band ratio from 63 Hz to 4 kHz (`src/ticket-cf-13-signal-to-noise-limits-claims.test.ts`).
- **Not measurable.** A band is `not_measurable`, with the reason, when the filter cannot settle in the response, no noise floor is found, or the decay is still falling at the end (the noise is below what the response shows). In a narrow low band a noise-dominated tail can fluctuate enough to read as still decaying; the band then has no figure. No figure is ever substituted.
- **Not measured.** Without an impulse response, or with no measurable band, `signal_to_noise` is `{ "status": "not_measured", "reason" }`: no number anywhere, never 0 dB.
- **Nulls near the noise.** A stored measurement's frequency response is taken to be the same measurement as its impulse response (as `rew_api_get_measurement` returns them), so a band's energy-mean level in the frequency response stands for the band's energy. The noise level in the frequency response's dB scale is that level less the band's `snr_db`. A null whose bottom is less than 10 dB above it (`SNR_NULL_MARGIN_DB`, a default to revisit) is noise-limited: it carries `depth_is_lower_bound: true` and `noise_level_db`, its text reads "at least N dB", and the call lists `low_snr`. Noise fills a null in, so the true null may be deeper.
- **In cause grading.** A noise-limited depth is a lower bound, never a measurement. If even the lower bound is deeper than a surface can cut (its deepest null plus 3 dB), the surface is still ruled out (`explains_depth: false`); otherwise `explains_depth` is `null` (unknown), so the depth never supports a `likely` grade.
- **REW's figure.** When REW's measurement summary carries `signalToNoisedB`, `rew_api_get_measurement` records it as `rew_signal_to_noise.broadband_db` and on the stored measurement. What REW measures with it was not verified, so nothing is graded from it; it is not the per-band figure.

### Speed of sound

c = 343 m/s (≈ 1125.3 ft/s), used for room modes, reflection path lengths and quarter-wavelength boundary distances.

### Room dimensions

Every tool that takes room dimensions (`rew_analyze_room`, `rew_analyze_room_modes`, `rew_optimize_room`, `rew_analyze_impulse`) takes the same `room_dimensions` input, `{ length, width, height, unit }` with `unit` `"m"` or `"ft"` and no default (`src/tools/room-dimensions.ts`). The tool converts it to metres once, at its boundary; every analysis works in metres. Each dimension must be a plausible room size (`ROOM_DIMENSION_LIMITS_M` in `src/analysis/rules.ts`): length and width 1.5–50 m (4.9–164 ft), height 1.8–15 m (5.9–49.2 ft). Anything outside is a validation error that states the value received, its unit and the range, and suggests the other unit when the value would fit in it (a 4 × 3 × 2.5 room labelled feet is rejected, not analysed as a 1.2 × 0.9 × 0.8 m box with a 1189 Hz Schroeder frequency).

### Speaker and listener positions

`room_dimensions` takes optional `positions`, in the room's `unit`:

```json
{
  "length": 5, "width": 4, "height": 2.5, "unit": "m",
  "positions": {
    "listener": { "from_left": 1, "from_front": 3.857, "from_floor": 1.2 },
    "speakers": { "L": { "from_left": 1, "from_front": 0.857, "from_floor": 1.2 } }
  }
}
```

- **Coordinates.** The origin is the floor at the front-left corner. "Front" is the wall behind the main speakers; "left" is as the seated listener sees it, facing the front. `from_left` runs across the `width`, `from_front` along the `length` (so `length` means front to rear), `from_floor` up the `height`.
- **What is placed.** `listener` is the microphone capsule at ear height. `speakers` is keyed by speaker id (`L`, `R`, `C`, `Sub`, `LFE`, `SL`, `SR`, `RL`, `RR`), at least one, each the speaker's acoustic centre (the woofer, for low frequencies). `Combined` has no single position and is not a key.
- **Validation.** Every position must be at least 0.05 m from every boundary (`POSITION_MIN_BOUNDARY_CLEARANCE_M`; a flush-mounted speaker is entered at 0.05 m), and the listener at least 0.3 m from every speaker (`LISTENER_MIN_SPEAKER_DISTANCE_M`). Errors carry their path (e.g. `room_dimensions.positions.speakers.L.from_left`); a `from_left` that exceeds the width but fits the length (or the reverse) adds a "did you swap from_left and from_front?" hint.
- **Which speaker.** The measurement's `speaker_id` (ingest metadata) picks the speaker position. A `Combined` measurement, or one whose speaker has no position, is graded as without positions, and a `not_analysed` limitation says why.
- **Stored only by name.** Positions describe the layout when the measurement was taken. `room_dimensions: { saved: "<room>" }` uses the layout saved last in the notebook; it is refused once a change was logged after it, unless `unmoved: true` says nothing moved. Outputs that used positions echo them as `room_positions_used`.
- **From a scan.** `rew_room_scan` gives the same input with `surfaces`, flat rectangles at any angle. `scannedReflections` then mirrors the speaker in each surface instead of the six boundaries, and keeps a reflection when both points are in front of the surface, the reflection point lies on its rectangle (0.1 m margin) and no other surface hides it. The box still serves modes and boundary nulls: thin panels do not bound the bass.

The room model (`src/analysis/room-geometry.ts`) mirrors the speaker in each of the six surfaces (first-order image sources) and predicts, per surface, the path difference Δ over the direct sound, the delay Δ / c, the point where the reflection meets the surface, and the first boundary null c / (2Δ). The null's range is c / (2(Δ ± 0.2 m)) (`GEOMETRY_PATH_UNCERTAINTY_M`, about ±0.1 m on each position). It is a rigid, empty rectangular room with first-order reflections only; every output that used it carries the `geometry_predicted` limitation. The predicted nulls grade speaker-boundary interference (below); the predicted delays match reflections in `rew_analyze_impulse` (section 5).

### Cause attribution

`src/analysis/causes.ts` (`CAUSE_ATTRIBUTION` in `src/analysis/rules.ts`) is the one implementation; `rew_analyze_room`, `rew_analyze_room_modes`, `rew_optimize_room` and the GLM deep-null mapping all use it, and their advice for a peak or null is built from it (`src/interpretation/feature-advice.ts`). docs/guardrails.md "Never Claim Certainty About Causes" governs it.

Each peak and null carries `causes`: the transition frequency used, the feature's region, and `candidates[]`, each with a `cause`, a `grade` and the `evidence` it rests on. Grades are derived from the inputs present, never fixed:

| Grade | When |
|-------|------|
| `likely` | A measured correlation supports it: a room-mode match unlikely to be chance at high confidence (section 3); or a boundary null the given positions predict from a surface that can cut that deep, when the match is unlikely to be chance or the impulse response shows that surface's reflection ("Boundary nulls from positions" below). A position match alone is never enough |
| `possible` | It fits, but the evidence that would confirm it was not given |

- **Transition frequency.** The room's Schroeder frequency, 2000·√(RT60 / V) with RT60 = 0.3 s, when dimensions are given; otherwise 300 Hz (`DEFAULT_TRANSITION_FREQUENCY_HZ`).
- **Below it**: a room mode (with dimensions, listed only when an axial or low-order tangential mode is within ±3%, graded from the match; without, `possible`), plus speaker-boundary interference (`sbir`) for a null or boundary reinforcement (`boundary_gain`) for a peak. Boundary reinforcement is at most `possible`. With positions, SBIR is graded as in "Boundary nulls from positions" below. With positions but no surface whose range covers the null, SBIR stays `possible`, `predicted_boundary_nulls` is empty, and the evidence says a nearer surface (desk, stand, console), a wall's higher-order cancellation (odd multiples of the first, which are not matched, so as not to widen the chance of a match) or another cause may produce it; the advice then points at nearby objects. The GLM section of `rew_analyze_room` grades the nulls left after GLM with the same dimensions and positions. Without positions SBIR is at most `possible`. SBIR is not offered when the quarter wavelength is longer than 2 m, unless the positions predict it. Its quarter-wave distance (`quarter_wave_distance`, "a boundary about X from the speaker would produce a null here") is information, never an instruction.
- **Boundary nulls from positions** (`BOUNDARY_NULL_GRADING` in `src/analysis/rules.ts`). A surface matches when its predicted first-null range covers the null's frequency. Frequency alone cannot grade `likely`: one surface's ±0.2 m range spans about a third of an octave, and the six surfaces together cover a third to all of the band. So:
  - **Chance.** `chance_match_probability` is the share of the ±½-octave band around the null (the band the mode test uses) covered by the union of the six surfaces' predicted ranges, and the evidence states it. It is reported whether or not a surface matches.
  - **Depth.** A reflection off a rigid surface arrives at direct / reflected path of the direct amplitude, so it cuts at most `deepest_null_db` = -20·log10(1 − direct / reflected path). A surface explains the null (`explains_depth`) when the null is no deeper than that plus 3 dB (`depth_margin_db`); otherwise the evidence gives both figures. Depth is measured on the null's flanks (section 1), which for a strong reflection sit up to 20·log10(1 + direct / reflected path) above the direct sound, so a true null from a strong reflection can read more than 3 dB deeper than this figure and be graded `possible`.
  - **Impulse response.** When the measurement has an impulse response, its reflections are detected (50 ms window, -15 dB) and matched to the surfaces' predicted delays within `GEOMETRY_DELAY_TOLERANCE_MS`, as `rew_analyze_impulse` matches them (section 5); a reflection that matches several surfaces confirms each. `confirmed_by_impulse_response` is true, false, or null without an impulse response.
  - **Grade.** `likely` when some matching surface explains the depth and either the chance is at most 4% (`max_chance_for_likely`, the mode test's `high` bound) or the impulse response confirms that surface. Otherwise `possible`: the surface is still named, with its predicted range, the chance and, when it applies, the depth it can and cannot explain. Across the four layouts of `.scratch/comparison-findings/spec.md` a position match alone grades no null `likely`; nulls at random frequencies below the transition were `likely` 47-59% of the time when every match was.
  - **Up to 500 Hz.** With positions, a null above the transition frequency and up to 500 Hz (`max_frequency_hz`) also lists SBIR, beside the reflection and speaker-response candidates, and its advice adds trying the predicted boundary's distance. Without positions nothing changes.
  - `predicted_boundary_nulls` lists each matching surface: surface, speaker, predicted frequency and range, path difference, `deepest_null_db`, `explains_depth`, `confirmed_by_impulse_response`.
- **On a computed mode**: when dimensions are given and the feature falls on a mode, the mode is listed alongside SBIR. Only a reported match (`mode.correlation` `matched`, section 3) sets `speaker_move_may_not_move_it` and makes the advice say repositioning the speaker may not move it (moving the listening position may); a `not_informative` match is listed as a possible cause and nothing more. When the positions make SBIR `likely` and the mode is only `possible`, SBIR comes first instead: `speaker_move_may_not_move_it` is false and the advice is to change the predicted boundary's distance. With positions, a null whose mode has the listener near its node says so and the advice is to move the listening position; one whose mode has only the speaker near its node leaves `speaker_move_may_not_move_it` false and the advice is to move the speaker (section 3, "Mode shapes at the given positions").
- **Above it**: no modal cause, and without positions no boundary or placement cause. The candidates are the speaker's own response and a reflection (comb filtering), both `possible` (with positions, SBIR too, up to 500 Hz); the advice is a diagnostic step (near-field measurement for a peak, moving the microphone for a null) and an EQ cut within limits for a peak.
- **Wording follows the grade**: "likely", "one candidate cause", "possible causes are …". The advice names GLM only when the caller declared GLM in use (`glm_in_use` or a pre-GLM measurement).

---

## 1. Peak and Null Detection

### Definition

A **peak** (a **null**) is a local maximum (minimum) of the frequency response
that rises above (falls below) its own baseline by at least the detection
threshold. Its depth is measured against a baseline that **excludes the
feature itself**, so it is the depth a user sees on the REW graph: a 15 dB
null reads about 15 dB, not the 11–12 dB a local average that includes the
null's own skirts gives.

The parameters below are `DETECTION_BASELINE` in `src/analysis/rules.ts`.

### Algorithm

1. **Candidates.** Smooth the response by 1/12 octave (a moving average,
   shrinking symmetrically at the ends of the data). Every local maximum
   (minimum) of the smoothed curve is a candidate. The reported level is the
   most extreme *unsmoothed* point within that 1/12-octave window. Candidates
   within 1/6 octave of either end of the data are not assessed (they have no
   flank on one side).
2. **Baseline.** Two flanks, each 1/2 octave wide, start `exclusion` octaves
   below and above the candidate. The baseline is the straight line (in log
   frequency) through the flanks' median levels, so a tilt does not bias the
   depth. Its slope is limited to 3 dB/octave: past that (a speaker's roll-off
   knee) the line pivots on the flank whose level is nearer the candidate's,
   so a peak just above a roll-off is not measured from the bottom of the slope.
   A flank leaves out every *other* peak and null's own region (its exclusion
   window, from a first detection over the whole data at the default ±3 dB
   thresholds), unless that leaves the flank empty; a region that contains the
   candidate is not left out (it is the candidate itself, or the feature it
   sits on). So a neighbour does not move the baseline: a +9 dB, Q 8 peak at
   63 Hz reads 8.9 dB with a 15 dB null at 110 Hz beside it (10.9 dB before
   neighbours were left out), 8.7 dB alone. A flank denser than 256 points (a
   linear-spaced export) takes its median over an even stride of 256 of them.
3. **Exclusion window.** The first pass excludes ±1/4 octave. Each further
   pass (3 in all) sets the exclusion to 4 × the feature's half-depth
   half-width (the wider side), between 1/4 and 2 octaves, and never so wide
   that less than 1/12 octave of flank is left inside the data. The window
   only grows while the candidate stands out by at least half the threshold,
   so a level that is not a feature never reaches for a distant baseline.
4. **Acceptance.** The deviation from the baseline must reach the threshold
   (≥ +3 dB, ≤ −3 dB), and the candidate must stand out from *each* flank by
   at least half the threshold. A smooth roll-off, a tilt or a flat response
   therefore produces no peaks or nulls.
5. **One report per feature.** Candidates are taken in order of depth; one
   that lies inside an already reported feature's half-depth band (or contains
   it) is the same feature and is dropped. Ripple on top of a peak gives one
   report, not several.
6. **Frequency.** The reported frequency is the feature's **extremum**: the
   midpoint (in log frequency) of its top, the run of points either side of
   the extreme point that lie within 15% of the feature's depth of the extreme
   level (`top_depth_fraction`), each end interpolated between points. On a
   symmetric feature that is its centre; on an asymmetric one (a room mode) it
   is where the curve is highest, not the midpoint of the half-depth points,
   which lands several percent to one side. Ripple on the top is averaged, not
   picked. The top ends early at a dip, where the curve climbs back by half of
   that 15% margin, so two close peaks are never reported at the dip between
   them; they are reported as one feature at the higher top unless one lies
   outside the other's half-depth band (step 5).

```python
def detect(f, spl, kind, threshold_db=3.0):
    smoothed = smooth_octaves(f, spl, 1/12)
    sign = +1 if kind == 'peak' else -1
    found = []
    for i in local_extrema(smoothed, sign):        # away from the data ends
        c = most_extreme_unsmoothed_near(i, 1/12)
        exclusion = clamp_to_data(0.25)
        for _ in range(3):
            line = line_through(median(flank_below(c, exclusion, 0.5)),
                                median(flank_above(c, exclusion, 0.5)),
                                max_slope_db_per_octave=3)
            deviation = spl[c] - line(f[c])
            f_lo, f_hi = half_depth_points(c, line, deviation)
            half_width = max(log2(f[c] / f_lo), log2(f_hi / f[c]))
            if min(abs(deviation), prominence(c)) < threshold_db / 2:
                break
            exclusion = clamp_to_data(clamp(4 * half_width, 0.25, 2.0))
        if sign * deviation >= threshold_db and prominence(c) >= threshold_db / 2:
            found.append(feature(top_centre(c, 0.15 * abs(deviation)), deviation, f_lo, f_hi))
    return one_per_feature(found)                   # deepest first
# Flanks leave out the regions of the peaks and nulls a first pass of
# detect() (without that step, at ±3 dB) finds elsewhere in the data.
```

### Q Factor Estimation

Q is measured at the **half-depth points**, where the response returns halfway
from the extreme to the baseline (the parametric-EQ definition, for peaks and
nulls alike). Its centre is the half-depth points' geometric mean, not the
reported frequency (step 6), so a symmetric feature's Q is unchanged:

```
Q = f_centre / (f_upper − f_lower),   f_centre = sqrt(f_lower · f_upper)
```

Q is **`"undetermined"`** (never a default number) when a half-depth point is
not resolved inside the data: the response never returns to half depth before
the data end, or the data end so close to the feature that the baseline on that
side cannot be taken at least 1.5 feature half-widths away (it would be the
feature's own skirt). A broad null near the bottom of the measured range is the
typical case; its depth is then a lower bound.

### Resolution

Points per octave is computed at ingest (`summary.points_per_octave`: the
lowest number of points in any one-octave span, so a linearly spaced export is
judged by its sparse low end) and carried on the measurement. Below 24 points
per octave (docs/guardrails.md), ingest adds a `peaks_may_be_missed` data-quality
warning and every `detected_issues` list carries `peaks_may_be_missed: true`
with a `resolution_warning`: narrow features can fall between points, so some
may be missing or read shallower than they are.

### Measured accuracy (synthetic ground truth, 48 points per octave)

| Feature | Reported |
|---------|----------|
| 15 dB null, Q 8, at 84 / 120 Hz | 14.4 / 14.5 dB, Q 8.1 / 8.3 |
| 12 dB null, Q 2, at 83 Hz | 11.5 dB |
| 10 dB peak, Q 2, at 50 Hz | 9.4 dB |
| 10 dB peak, Q 1, at 50 / 500 Hz | 8.4 / 9.5 dB |
| 12 dB peak, Q 3, with ±1.5 dB ripple | one peak, within 3.5% of its frequency, Q 2.8–5.4 |
| +9 dB peak, Q 8, at 63 Hz with a 15 dB, Q 8 null at 110 Hz | 8.9 dB at 63.0 Hz; the null 15.4 dB |
| Modal sum of a 5 × 4 × 2.5 m room (96 points per octave) | every peak within 0.5% of a local maximum of the curve |
| Peaks at 132.6 and 137.5 Hz, Q 25–40, with a dip between | each reported peak within 1% of a maximum, never at the dip |
| Symmetric peaks and nulls above | frequency within 0.5% of the centre |
| 32,768 linear-spaced points, 0.73 Hz to 24 kHz | `rew_analyze_room` in about 0.5 s (15 s before the flank median was bounded) |
| Flat, ±1–2 dB/oct tilt, LR4/Butterworth high- and low-pass | no peaks or nulls |

`src/ticket-05-true-depth-peaks-nulls.test.ts` asserts them at the tool seam
(15 dB null within 1 dB, 10 dB Q 2 peak within 1 dB, ripple case within 4% and
Q between 1.5 and 6, no features on the smooth responses);
`src/ticket-cf-06-feature-frequency-and-baseline.test.ts` asserts the
neighbour, modal-sum, close-peak and timing rows (under 2 s).

### Peak Classification

Peaks are not classified by Q. Their candidate causes come from their frequency relative to the transition frequency and, with room dimensions, from the mode match (section 0, "Cause attribution").

---

## 2. Null Classification

Nulls are found and measured exactly as peaks (section 1), mirrored.

Their candidate causes are graded as for peaks (section 0, "Cause attribution"): below the transition frequency a room mode and speaker-boundary interference (`likely` only on the evidence in "Boundary nulls from positions", otherwise at most `possible`), above it a reflection or the speaker's own response (and, with positions, speaker-boundary interference up to 500 Hz). EQ cannot fill a null; the advice is a position change or a diagnostic re-measurement.

---

## 3. Room Mode Detection

### Definition

A **room mode** is a standing wave pattern at frequencies determined by room dimensions.

### Axial Mode Formula

```python
def calculate_axial_modes(length_m: float, width_m: float, height_m: float,
                          max_freq_hz: float = 300) -> list:
    """
    Calculate theoretical axial room modes.
    
    f = (c / 2) * (n / dimension)
    where c = 343 m/s (speed of sound), n = 1, 2, 3, ...
    """
    c = 343.0  # Speed of sound in m/s
    modes = []
    
    for dimension, name in [(length_m, 'length'), 
                            (width_m, 'width'), 
                            (height_m, 'height')]:
        n = 1
        while True:
            freq = (c / 2) * (n / dimension)
            if freq > max_freq_hz:
                break
            modes.append(RoomMode(
                frequency_hz=freq,
                type='axial',
                dimension=name,
                order=n
            ))
            n += 1
    
    return sorted(modes, key=lambda m: m.frequency_hz)
```

### Mode Types Used for Correlation

The theoretical mode list reports axial, tangential and oblique modes. A
detected feature is correlated only against:

| Mode type | Used for correlation | Why |
|-----------|----------------------|-----|
| Axial (one dimension), all orders | Yes | Strongest modes |
| Tangential (two dimensions), indices (1,1), (1,2), (2,1) | Yes | Low-order tangential modes are the next strongest |
| Higher tangential and all oblique | No | Weaker, and so dense that a match with one carries no information |

### Mode Correlation

A feature frequency is compared with the nearest candidate mode:

- **Tolerance:** ±3% of the mode frequency. Real rooms are not rigid
  rectangular boxes, so measured modes sit a few percent from the computed ones.
  No candidate within ±3% → `no_mode_nearby`.
- **Chance probability:** the fraction of the octave around the feature
  (±½ octave) that lies at least as close to some candidate mode as the
  feature does. The error used is floored at 1%, about the frequency
  uncertainty of a detected feature at 48 points per octave. This is the
  probability that a frequency chosen at random would match this well.
- **Reported match:** only when the chance probability is ≤ 10%. The peak then
  carries `mode_correlation` and a room-mode classification.
- **Not informative:** within tolerance but the chance probability is above
  10%. The peak carries no `mode_correlation`; its
  `mode_correlation_assessment` has status `not_informative` and says so. In a
  typical domestic room this applies to almost everything above the lowest two
  or three axial modes (from about 50–60 Hz), well below the Schroeder frequency.
- **Confidence** comes from the chance probability: ≤ 4% high, ≤ 7% medium,
  ≤ 10% low.
- **Nulls** are correlated by the same rule (`rew_analyze_room_modes` reports
  `mode_correlation_assessment` on each null). As a cause candidate, a mode
  within tolerance is listed whether the match is `matched` or
  `not_informative`; only a high-confidence match grades it `likely`
  (section 0, "Cause attribution").
- **With positions** only some candidate modes are compared ("Mode shapes at
  the given positions" below); the tolerance, the chance rule and the
  confidence bands are the same, over the modes compared.

Measured on synthetic rooms (a 1:1.4:1.9 room, 5 × 4 × 2.5 m, 7.3 × 5.2 ×
2.9 m and a 3 m cube), an arbitrary frequency in 25–290 Hz is reported as a
match about 3% of the time (the earlier ±5% all-mode-type rule matched 95–100%
of frequencies in 80–300 Hz). `src/ticket-09-room-mode-matches.test.ts` asserts
the rate stays at or below 10%.

### Mode shapes at the given positions

`src/analysis/mode-shape.ts` (`MODE_COUPLING_THRESHOLD` in
`src/analysis/rules.ts`). When `room_dimensions.positions` places the measured
speaker and the listener, each candidate mode's pressure shape is computed at
both:

```
ψ = cos(n_w·π·x/W) · cos(n_l·π·y/L) · cos(n_h·π·z/H)
x = from_left, y = from_front, z = from_floor
```

ψ runs from -1 to 1 and is 0 on a node. **It assumes a rigid rectangular
room**: real walls absorb and flex, and a real room is rarely an exact box, so
a node is a prediction to confirm by moving and re-measuring, not a
measurement. Every output that tells the user a position sits near a node says
so.

- **Coupling threshold:** a position couples to a mode when |ψ| ≥ 0.3 there
  (about -10 dB from the antinode); below it the position sits near the node.
- **Peaks** are compared only with modes both the speaker and the listener
  couple to: a mode is barely excited, or barely heard, at its node, so it does
  not make a peak there.
- **Nulls** are compared only with modes the speaker or the listener sits near
  the node of: a mode both positions couple to makes a peak, not a null.
- Modes within ±3% of the feature that the positions rule out are listed in
  `mode_correlation_assessment.positions_rule.ruled_out_modes` with their
  shapes, and the explanation names the position that sits near the node.
- The matched (or nearest) mode carries its shape (`mode_correlation.mode_shape`,
  `mode_correlation_assessment.nearest_mode_shape`, `causes…mode.mode_shape`):
  `at_speaker`, `at_listener` and `node_at`. When two candidate modes have the
  same frequency, the one the positions couple to more strongly (|ψ_s·ψ_l|) is
  named.
- Without positions every candidate mode is compared and the output has none
  of these fields.

Fewer modes compared means a smaller chance of a match, so a true match is
reported again. Measured on the four layouts of
`.scratch/comparison-findings/spec.md` (5,000 log-uniform frequencies from
40 Hz to the transition each), a random frequency is reported as a match 5–7%
of the time for peaks and 1.5–3.7% for nulls, within the 10% bound
(`src/ticket-cf-08-positions-weight-mode-matches.test.ts`). In the 5 × 4 ×
2.5 m modal-sum fixture with its positions, the peaks on the length #2
(68.6 Hz) and height #2 (137.2 Hz) axial modes are reported as matches; without
positions none of its peaks is.

```python
def assess_mode_match(f_hz, candidates):
    nearest = min(candidates, key=lambda m: abs(f_hz - m.f) / m.f)
    error = abs(f_hz - nearest.f) / nearest.f
    if error > 0.03:
        return 'no_mode_nearby'
    half_width = max(error, 0.01)
    band = (f_hz / sqrt(2), f_hz * sqrt(2))
    chance = covered_fraction(band, [(m.f * (1 - half_width), m.f * (1 + half_width)) for m in candidates])
    if chance > 0.10:
        return 'not_informative', chance
    confidence = 'high' if chance <= 0.04 else 'medium' if chance <= 0.07 else 'low'
    return 'matched', chance, confidence
```

### Mode Distribution Rating

`mode_spacing_quality` rates how evenly the axial modes below 200 Hz are
spread, the property room-ratio guidance (Bolt, Louden, Sepmeyer) aims for:

- **Coincident axial modes:** axial modes of different dimensions within 3%
  of each other. Each group is a `problematic_clusters` entry: all three
  dimensions → significant, two → moderate.
- **Gaps:** ratio between neighbouring distinct axial modes. ≥ 1.5 minor,
  ≥ 1.7 moderate, ≥ 1.9 (about an octave) significant.
- **Rating:** poor when more than 50% of axial modes coincide or there is a
  significant gap; fair when more than 25% coincide or there is a moderate gap;
  otherwise good.

| Room (2.4 m ceiling) | Coincident axial modes | Rating |
|----------------------|------------------------|--------|
| Louden 1:1.4:1.9 | 20% | good |
| Sepmeyer 1:1.28:1.54 | 22% | good |
| 1:2:3 | 40% | fair |
| 1:2:4 | 67% | poor |
| Cube 1:1:1 | 100% | poor |

---

## 4. Decay Time Analysis

### Definition

**Decay time** measures how long sound takes to decay at specific frequencies, indicating resonance severity.

### Band Decay from the Impulse Response

`rew_analyze_decay` reads every decay time from the impulse response, in a
one-octave band at each analysed frequency (`src/analysis/decay.ts`,
`estimateDecayAtFrequency`; details in `docs/tools/analyze-decay.md`):

1. **Band filter.** A 6th-order Butterworth band-pass, 3 dB down at the octave
   edges, run three times over the time-reversed response. Its ringing falls
   before the direct sound, and a mode one octave below the band's lower edge
   is about 79 dB down, so it does not set the band's decay.
2. **Noise floor.** Lundeby's iterative search finds where the band's decay
   meets a stationary noise floor. The Schroeder integral stops there, the
   noise is subtracted and the rest of the decay is extrapolated.
3. **Decay time.** T30 with at least 35 dB of usable decay, else T20 with at
   least 25 dB.
4. **Confidence.** The lower of the usable-decay grade (high ≥ 45 dB, medium
   ≥ 35 dB, low ≥ 25 dB) and the band's statistical grade: one IR's reading
   scatters by σ/T = 0.55·√(1.052/(B·T)) for T30 (ISO 3382-2 Annex A); high
   ≤ 7.5 %, medium ≤ 10 %, otherwise low.

**When a band is not measurable.** No decay time is reported, and nothing is
substituted, when:

- no noise floor can be located and the decay is not still falling at the end
  of the IR (the decay holds less than 10 dB above the level at the end, or its
  fit meets the noise before it starts). The response is never integrated to
  its end in this case, and no usable decay is reported;
- the band holds less than 25 dB of decay above its noise floor;
- the measured decay is under twice the decay the band's own filter shows on a
  single-sample pulse (about 0.08 s at 31.5 Hz, 0.02 s at 125 Hz, 0.003 s at
  1 kHz), so the band would read the filter;
- the frequency is below 20 Hz or above 90 % of Nyquist, the IR is silent, or
  no fit lies between 0.01 and 10 s.

A decay is "still falling at the end" when the late-decay fit meets the level
of the IR's last part inside that part (a floor is met before it) and that
part keeps falling at the fitted rate, or the fit meets it only after the IR
ends. A noise-free or truncated IR is then integrated to its end.

`usable_decay_db` is the measured drop of the decay from its start to the
truncation point, without a direct sound standing above the decay, never a
placeholder.

### Decay Classification

| T60 (seconds) | Frequency Range | Classification |
|---------------|-----------------|----------------|
| < 0.2 | Bass (< 200 Hz) | Good control |
| 0.2 - 0.4 | Bass | Acceptable |
| 0.4 - 0.6 | Bass | Problematic |
| > 0.6 | Bass | Severe ringing |
| < 0.3 | Midrange | Good |
| > 0.5 | Midrange | Problematic |

---

## 5. Reflection Detection (ETC Analysis)

### Definition

**Early reflections** are sound arrivals within 20ms of the direct sound that can cause comb filtering.

### Algorithm

```python
def detect_reflections(etc_time_ms: list, etc_level_db: list,
                       direct_sound_threshold_db: float = -20.0,
                       reflection_threshold_db: float = -10.0) -> list:
    """
    Detect early reflections from Energy Time Curve.
    
    Args:
        etc_time_ms: Time values in milliseconds
        etc_level_db: Level values in dB (normalized to direct sound = 0dB)
        direct_sound_threshold_db: Level above which direct sound is detected
        reflection_threshold_db: Minimum level relative to direct sound
    
    Returns:
        List of Reflection objects
    """
    # Find direct sound (first major peak)
    direct_idx = None
    for i, level in enumerate(etc_level_db):
        if level >= direct_sound_threshold_db:
            direct_idx = i
            break
    
    if direct_idx is None:
        return []  # No direct sound found
    
    direct_time = etc_time_ms[direct_idx]
    direct_level = etc_level_db[direct_idx]
    
    reflections = []
    
    # Search for reflections (peaks after direct sound, within 50ms)
    for i in range(direct_idx + 1, len(etc_time_ms)):
        time = etc_time_ms[i]
        level = etc_level_db[i]
        
        delay_ms = time - direct_time
        
        if delay_ms > 50.0:
            break  # Beyond early reflection window
        
        relative_level = level - direct_level
        
        if is_local_maximum(etc_level_db, i) and relative_level >= reflection_threshold_db:
            reflections.append(Reflection(
                delay_ms=delay_ms,
                level_db=relative_level,
                estimated_distance_m=delay_ms * 0.343 / 2,  # Round trip
                likely_surface=estimate_surface(delay_ms)
            ))
    
    return reflections
```

### Surface Estimation

```python
def estimate_surface(delay_ms: float) -> str:
    """
    Estimate likely reflecting surface based on delay time.
    Assumes typical room dimensions and speaker/listener positions.
    """
    distance_m = delay_ms * 0.343 / 2  # Half of round trip
    
    # These are rough estimates - should be adjusted based on actual room
    if distance_m < 0.5:
        return "console/desk"
    elif distance_m < 1.0:
        return "floor_or_ceiling"
    elif distance_m < 1.5:
        return "side_wall"
    elif distance_m < 2.5:
        return "front_or_rear_wall"
    else:
        return "far_boundary"
```

This path-length estimate is used only without speaker and listener positions (`reflection_source_unconfirmed`). With them, `rew_analyze_impulse` matches each reflection's delay to the first-order delays the positions predict from the six boundaries, or from a scan's surfaces (section 0, "Speaker and listener positions"), within `GEOMETRY_DELAY_TOLERANCE_MS` (0.2 m / c, about 0.58 ms), lists every matching surface with its reflection point, and reports a reflection no surface predicts as unmatched.

---

## 6. Comparison Analysis

### Frequency Band Comparison

```python
def compare_frequency_bands(measurement_a: Measurement,
                            measurement_b: Measurement) -> ComparisonResult:
    """
    Compare two measurements across standard frequency bands.
    """
    bands = [
        ('sub_bass', 20, 60),
        ('bass', 60, 250),
        ('low_mid', 250, 500),
        ('mid', 500, 2000),
        ('high_mid', 2000, 6000),
        ('high', 6000, 20000)
    ]
    
    results = []
    
    for name, low, high in bands:
        avg_a = calculate_band_average(measurement_a, low, high)
        avg_b = calculate_band_average(measurement_b, low, high)
        
        range_a = calculate_band_range(measurement_a, low, high)  # max - min SPL
        range_b = calculate_band_range(measurement_b, low, high)
        
        delta_level = avg_b - avg_a
        delta_range = range_b - range_a
        
        results.append(BandComparison(
            band_name=name,
            freq_low_hz=low,
            freq_high_hz=high,
            level_delta_db=delta_level,
            range_delta_db=delta_range,
            assessment=assess_change(delta_level, delta_range)
        ))
    
    return ComparisonResult(bands=results)

def assess_change(level_delta: float, range_delta: float) -> str:
    """
    Assess whether change is improvement, regression, or neutral.
    
    Lower band range is generally better (smoother response).
    Level changes depend on context.
    """
    if range_delta < -1.0:
        return 'improved'  # Smoother response
    elif range_delta > 1.0:
        return 'regressed'  # Rougher response
    else:
        return 'neutral'
```

---

## 7. Confidence Scoring

### Confidence Levels

| Level | Criteria |
|-------|----------|
| `high` | Clear pattern, strong evidence, reproducible |
| `medium` | Likely pattern, moderate evidence |
| `low` | Possible pattern, weak evidence, could be noise |
| `uncertain` | Insufficient data to determine |

### Confidence Factors

```python
def calculate_analysis_confidence(measurement: Measurement) -> str:
    """
    Determine overall confidence in analysis results.
    """
    factors = []
    
    # Data point density
    points_per_octave = calculate_points_per_octave(measurement)
    if points_per_octave >= 48:
        factors.append(1.0)
    elif points_per_octave >= 24:
        factors.append(0.8)
    elif points_per_octave >= 12:
        factors.append(0.6)
    else:
        factors.append(0.3)
    
    # Frequency range coverage
    if measurement.frequencies_hz[0] <= 20 and measurement.frequencies_hz[-1] >= 20000:
        factors.append(1.0)
    elif measurement.frequencies_hz[0] <= 30:
        factors.append(0.8)
    else:
        factors.append(0.5)
    
    # Data consistency (no gaps or anomalies)
    if has_data_gaps(measurement):
        factors.append(0.5)
    else:
        factors.append(1.0)
    
    avg_confidence = sum(factors) / len(factors)
    
    if avg_confidence >= 0.8:
        return 'high'
    elif avg_confidence >= 0.6:
        return 'medium'
    elif avg_confidence >= 0.4:
        return 'low'
    else:
        return 'uncertain'
```
