# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- **Breaking: validating `lr_symmetry` is always `not_measurable`.** It was given one
  channel, so it could log a left/right change as improved without comparing them.
- `rew_optimize_room` calls a room well optimized only when left/right and sub
  integration, if given, could be assessed. Left/right needs half the 40-200 Hz band
  in both measurements.
- Sub delay and polarity advice is kept when only the dip at the crossover could not
  be assessed; a sub that ends one grid point short of 100 Hz is no longer refused.
- A server told to stop stops the sound of its running call in REW. When the client
  closes, running calls are finished first (30 s at most).
- Generator noise and calibration noise left playing is stopped when the server closes.
- A failed reconnect to the REW that was connected ends that connection.
- A sweep REW did not answer for in time says it may still be playing.
- `rew_api_calibrate_spl` gives the step to advise as `advised_step_db`;
  `adjustment_db` is the whole distance to the target.
- A `REW_TUI_PORT` that is not a port falls back to the default.
- **Breaking: `rew_compare_measurements` no longer gives `improvement_score`.**
  It was a count of bands scaled to 0-1; the verdict and the band counts say the
  same without reading as a measured quality.
- **Decay names no cause and promises no figure.** `rew_analyze_decay` reports
  `possible_causes` (each graded `possible`) instead of `likely_cause`,
  `decay_character` values describe the measurement
  (`modal_ringing` → `long_decay_at_response_peak`, `severe_resonance` →
  `very_long_decay`), and recommendations no longer promise a T60.
- `rew_api_get_measurement` fetches the impulse response by default and goes on
  without it when REW has none.
- `rew_analyze_impulse` `direct_sound.arrival_time_ms` → `offset_in_data_ms`
  (it was the padding before the peak), with `arrival_time` reported as not
  measurable.
- A quiet `rew_api_check_levels` reading with REW's generator not playing is
  `NO_TEST_SIGNAL`: it neither blocks measurement nor advises more gain.
- **Breaking: `rew_analyze_impulse` clarity is read above the noise floor.**
  `clarity_metrics` has a `status`: it is `not_measurable` when the decay does not
  stand far enough above the noise, and `c80_db` alone can be. The noise tail no
  longer makes a dry room read as "Low clarity".
- **Breaking: `rew_analyze_room` `lr_symmetry` no longer gives `asymmetry_score`
  or `deviation_percentage`.** A percentage of a dB level means nothing. Bands the
  channels do not share are listed in `bands_not_compared`, and a pair that shares
  none is `cannot_assess`.
- **`rew_analyze_impulse` names no surface without positions.** `likely_source` is
  `Not identified` (`uncertain`) and the advice is to find the surface first, as
  `rew_checkup` says; path length alone does not tell a desk from a wall.
- **`rew_compare_to_target` grades the largest deviation**, per band and overall,
  so swings that cancel on average are not `excellent` and the grade does not
  follow RMS over unevenly spaced points. `by_band` gives `max_deviation_db`. It no
  longer advises a level adjustment or an EQ boost.
- `rew_api_spl_meter` `read`, `rew_api_calibrate_spl` `check` and
  `rew_api_measure_workflow` `calibrate_level` answer `no_spl_reading` for a meter
  that is not running or gave no reading, instead of a result. `read` leaves out
  an Leq or SEL that REW did not report.
- `rew_api_calibrate_spl` `check` gives no advice while REW's generator is not
  playing (`no_test_signal`) and advises raising the volume by at most 10 dB at a
  time.
- `rew_api_measure_workflow` `measure_sequence` names its default sweeps
  "Sweep 1" and "Sweep 2", and stops at the first sweep that fails, times out or
  leaves no identifiable new measurement.
- `rew_api_connect`: an attempt overtaken by a newer one to another address is an
  error, `superseded`.
- `rew_api_get_measurement` reports `smoothing` (asked for, and as REW reported
  it); `measurement_uuid` is REW's own UUID, also for a fetch by index, and
  absent when REW gave none.
- An impulse-only `rew_ingest_measurement` reports `quick_stats` as
  `{ status: "not_measured", reason }` and `frequency_range_hz` and
  `overall_level_db` as `null`, instead of zeros.
- `rew_average_measurements` with `vector`, `rms_phase` or `db_phase` and an
  input without phase averages magnitudes instead and says so (`method_used`,
  `warnings`). An average of inputs that do not all have phase has no phase.
- Band-range targets in `rew_optimize_room` `check_progress` are worded as a range
  (max - min), not "+-3 dB". The thresholds are the same.
- A left/right recommendation names the check that compares both channels;
  `validate_adjustment` with `lr_symmetry` no longer says ready for the next issue.
- The server exits within about 2 s of its client closing stdin; requests
  already read are answered first if they finish in that time.
- The calibration and optimization prompts and the plugin's optimize command
  measure with `rew_api_capture` when there is no REW Pro, and start the analysis
  with `rew_checkup` (prompts).
- The plugin's version is 2.0.0, as the server's.

### Added

- **Web app**: a page in the browser with the measurements, their response, the
  room, the checkup's findings and the check of a change. `rew-mcp web` runs it
  on its own; `REW_WEB_PORT` runs it beside the MCP server, on the same
  measurements. 127.0.0.1 only; it plays nothing and writes nothing
  (`docs/web-app.md`).
- **Room scan** (`rew_room_scan`): a phone scan (PLY, OBJ or GLB) and three
  clicks instead of a tape measure. Finds every flat surface at any angle and
  where it is; `rew_analyze_impulse` and `rew_checkup` match reflections to them.
- **A layout given once**: `room_dimensions: { "saved": "<room>" }` on every tool
  that takes the room, saved by `rew_room_scan` or `rew_notebook` `save_layout`,
  and refused once a change is logged after it.
- **Guided manual capture** (`rew_api_capture`), which works with free REW: the
  user presses Measure, the server finds the new measurement, the user says
  which speaker played, and a left and right that are one speaker measured twice
  are refused.
- **One-call checkup** (`rew_checkup`): response, decay, reflections, left
  against right and sub in one short list.
- **Install**: `rew-mcp doctor` (what works here and what to do about what does
  not; reads only), `rew-mcp init` (how to add the server to a client; `--write`
  adds it to Claude Desktop with a backup), and `npm run bundle` (a Claude Desktop
  bundle).
- **Demo room** (`rew_demo_room`): a computed left and right to try the tools on
  without REW or a microphone; every result made from it carries `synthetic_demo`.
- **Room notebook** (`rew_notebook`, off unless `REW_NOTEBOOK_DIR` is set):
  measurements with the layout each was taken in, changes, plans and the
  server's verdicts, kept on disk across restarts.
- **Experiments** (`rew_optimize_room` `propose_experiment` and
  `evaluate_experiment`): the smallest speaker move that tells a boundary null
  from one that stays, each prediction stated before the move, and what the
  measurement after it shows.
- **Treatment validation** (`rew_optimize_room` `validate_treatment`): whether
  decay shortened per octave band or early reflections weakened by more than the
  readings scatter, and, with the change undone and measured again, whether it
  made the difference.
- Session profiles `stereo_sub`, `stereo` and `mono`, and measuring a channel
  again, in both session tools.
- `rew_api_get_measurement` returns and stores `rew_record`: REW's title, date,
  notes, mic calibration and timing reference.
- Limitations `no_mic_calibration` and `timing_reference_unknown`.
- `rew_compare_measurements` `comparisons`: every measurement against the
  reference, not only the first.
- `rew_api_measurement_session` and `measure_sequence` refuse a left and right
  that look like one speaker measured twice (session: `accept_similar` overrides),
  and their guidance says to switch REW's output.
- `rew_api_measure_workflow` `calibrate_level` reports `target_reached`.

### Fixed

- A left/right difference in band range alone is no longer also reported as
  "Significant frequency-dependent L/R asymmetry (excellent symmetry)". It is the
  band-range finding, and the `lr_symmetry` summary says what its rating and its
  imaging impact each come from.
- `rew_api_measurement_session` no longer advances when no new measurement
  appeared, and identifies the sweep by UUID instead of taking the last in the
  list.
- A measurement without a mic calibration file is at most medium confidence.
- Sub phase, polarity and delay are not assessed from sweeps REW says were taken
  without a timing reference.
- A stopped SPL meter (REW sends -180 dB) or a missing reading no longer becomes
  advice to change the volume by 265 or NaN dB, or a level sent to REW.
- `calibrate_level` no longer reports the target as the estimated SPL when the
  level cap stopped it short.
- `measure_sequence` no longer counts a sweep as completed when no new measurement
  appeared.
- `rew_api_check_levels` reports why it failed when stopping the monitoring fails
  too.
- A sweep longer than the request timeout was reported as failed while REW was
  still playing it. The wait now follows the sweep's length, sample rate,
  repetitions and start delay.
- An answer whose body never ended was waited for without a deadline.
- A redirect from the REW host was followed without checking where it led; it is
  now refused.
- A failed `rew_api_connect` discarded a working connection, and overlapping
  attempts could report one REW's version next to the other's address.
- A measurement fetched by index was stored with the index as its UUID, so a
  lookup by UUID missed it.
- `smoothing: "none"` fetched the response with whatever smoothing the
  measurement had in REW; it now asks REW for none, and warns if REW answers
  with another.
- `rew_optimize_room` `validate_adjustment` (`sub_integration`, `lr_symmetry`) no
  longer reads a band without data as improved by 100%: the result is
  `not_measurable`, and both measurements are compared over the part they share.
- Left/right symmetry no longer grades a band one channel has no data in, or
  compares unequal parts of a band; `rew_checkup` lists it in `not_assessed`, and
  `get_recommendation` gives no `lr_deviation_db` for channels that share no data.
- The `check_progress` sub-integration zone is `not_measured` unless the mains
  and sub measurements both cover the whole 40-100 Hz band; a shorter sub trace
  was graded on the part it had.
- Sub integration makes no phase, delay, polarity or cancellation claim where
  either measurement has no data: it is `cannot_assess` with both ranges named,
  and `overlap_range_hz`, `sub_rolloff_hz` and `mains_rolloff_hz` can be null.
- `rew_interpret_with_glm_context` refuses a measurement without a frequency
  response (`insufficient_data`); an impulse-only import read as "System is well
  calibrated".
- Averaging a dense trace no longer takes a neighbour within 0.1% for the
  sample itself, which could erase a notch (and skew repeatability); long traces
  average much faster.
- A missing phase is no longer averaged as 0 degrees.
- An impulse-only measurement is left out of an average, with its weight, and
  named in the warnings; `input_measurements` counts what was averaged.
- An average of repeats is no longer described as a spatial average, so it keeps
  the `single_measurement_position` limitation.
- A frequency-response export whose comments mention an impulse response is read
  as a frequency response: its `Freq … SPL` column header decides. An impulse
  response whose time column implies a sample rate outside 8-768 kHz is refused
  instead of stored at 0 Hz.
- The server no longer stays running, holding the TUI bridge's port, after its
  client goes away; SIGTERM shuts it down cleanly, as SIGINT did.
- `rew-mcp-tui` uses `REW_TUI_PORT`, as the bridge does; the variable is documented.
- Names inherited from `Object`, such as `constructor`, are no longer taken for
  tool names.
- `rew_room_scan` refuses a PLY cut off at `end_header`; it read the header's own
  bytes as the mesh.
- The plugin gives the smoothness target as a range (max - min) of 3 dB, not ±3 dB.
- `SECURITY.md` says that `rew_api_measure` `protection` can change REW's own
  protection limits, and lists 2.x as the supported version.

### Security

- Updated `ws`, `hono`, `@hono/node-server`, `fast-uri`, `cross-spawn`, `ajv` and
  build tools with published advisories, within their major versions.

## [2.0.0] - 2026-11-29

2.0.0 is this fork's first version. Tool inputs and outputs changed incompatibly
since 1.0.0; the [migration table](#migrating-from-100) lists every change. It is
not published to npm: install it from this repository (see the README). The
`rew-mcp` package on npm is the original project's 1.0.0.

### Added

- **Speaker and listener positions.** `room_dimensions` takes an optional
  `positions: { listener, speakers: { <id>: { from_left, from_front, from_floor } } }`
  in the room's `unit`. With them, nulls are compared with the boundary nulls
  each surface predicts (`predicted_boundary_nulls`), room-mode matches use the
  modes both positions couple to (`mode_shape`, `positions_used`), and
  outputs carry `room_positions_used` and the `geometry_predicted` limitation.
- **Reflection surfaces.** `rew_analyze_impulse` takes `room_dimensions`; each
  early reflection lists the `surface_candidates` whose path predicts its delay,
  and a reflection no surface predicts is reported as unmatched.
- **Charts.** `rew_analyze_room`, `rew_compare_measurements`,
  `rew_compare_to_target` and `rew_optimize_room` `validate_adjustment` take
  `chart: true` and return an SVG chart of the response as a `chart://{chart_id}`
  resource (`image/svg+xml`).
- **Measured repeatability.** `rew_average_measurements` with
  `measurement_type: "repeats"` reports the standard deviation of repeated
  sweeps per third-octave band and stores it on the average; validation then
  treats a change under the larger of 1 dB and twice that deviation as
  unchanged, and says when 1 dB was assumed instead.
- **Signal-to-noise per octave band** (`signal_to_noise`) from the impulse
  response's tail, on `rew_ingest_measurement`, `rew_api_get_measurement`,
  `rew_analyze_room`, `rew_analyze_room_modes` and `rew_optimize_room`
  `get_recommendation`. A null within 10 dB of the noise is reported as at least
  its measured depth (`depth_is_lower_bound`, `noise_level_db`, `low_snr`).
  Without an impulse response it is `not_measured`, never 0 dB.
- **Level cap.** No tool plays above -12 dBFS. `REW_MAX_LEVEL_DBFS` in the
  server's environment sets the cap (never above 0 dBFS). Before playing, each
  audible tool reads back REW's level and refuses when it is above the cap, not
  in dBFS, or unreadable. Each audible result states the level, output and
  duration used.
- **MCP annotations on all 27 tools** (read-only, destructive, idempotent), so a
  client's permission prompt tells a read from a sweep.
- **Structured results.** The nine analysis tools and `rew_ingest_measurement`
  declare an `outputSchema` and return `structuredContent` beside the same JSON
  text. The schemas are generated from the result types (`npm run schemas`).
- **Cause grading.** Peaks and nulls carry `causes`: candidate causes with a
  `likely` or `possible` grade and the evidence for it. Room-mode matches carry
  `mode_correlation_assessment` with the chance of a match at random.
- Advice outputs carry a human-judgment flag and confidence limitations derived
  from the inputs.
- `rew_api_connect` refuses any host but 127.0.0.1, localhost and ::1 unless
  `REW_ALLOW_REMOTE_HOST=1` is set.
- The REW API paths the client may call are checked against REW API 0.9.9's own
  description (`src/api/rew-api-paths.ts`, regenerated by
  `scripts/generate-rew-api-paths.mjs`).
- An opt-in live test against a running REW (`npm run test:live`). It never runs
  in `npm test` or CI and sends no POST, PUT or DELETE.
- A CI workflow (`.github/workflows/ci.yml`) runs build, lint, the test-support
  type check and the tests on Node 20 and 22. It has not yet run on GitHub.
  There is no publish workflow.

### Changed

- `@modelcontextprotocol/sdk` 1.25.3 → 1.32.2 (MCP 2025-11-25).
- One module (`src/analysis/rules.ts`) owns detection thresholds, severity
  bands, frequency ranges and the speed of sound, so every tool reports the same
  issues for the same measurement.
- Peaks and nulls are reported at their extremum and true depth, on a baseline
  that neighbouring features do not skew.
- Room-mode matches are reported only when unlikely to be chance.
- Values that cannot be computed are reported as `not_measured`,
  `not_measurable` or `cannot_assess` with a reason, or as `null`; no default is
  substituted.
- Gain figures are derived from the measurement or removed; no fixed "3-6 dB".
- The impulse-response ingest parses REW's standard export and rejects empty
  ingests. The sub crossover is found from the data, with delay ambiguity
  flagged and sub ringing ignored.
- ESLint flat config (ESLint v10); the package ships only public-facing docs.

### Fixed

- The measurement list and connect work on current REW (5.40, API 0.9.9), which
  returns `GET /measurements` as an object keyed by index and has no
  `GET /application`.
- Every client call uses a method and path REW's API lists; 19 did not.
- Ids are validated and encoded before they reach a URL, so
  `group_id: "../measurements"` can no longer become `DELETE /measurements`.
- Decay fails closed when no noise floor is found, and octave bands no longer
  leak a mode from an octave below.

### Removed

- `calculateRT60Bands`, which had no production caller.
- The REW API actions REW does not offer (see the table).

### Migrating from 1.0.0

Grouped by tool. "Unknown keys" means an input key the schema does not list.

#### All tools and the protocol

| Change | 1.0.0 | 2.0.0 |
|--------|-------|-------|
| Unknown tool | A tool result with `error_type: internal_error` | JSON-RPC error -32602 |
| Unknown input keys on `rew_analyze_room`, `rew_analyze_room_modes`, `rew_optimize_room`, `rew_interpret_with_glm_context`, inside `room_dimensions` (all tools that take it) and inside `rew_api_eq` `defaults` | Ignored | Validation error |
| Capabilities | Declared `listChanged`, `resources.subscribe` and `logging`; answered `logging/setLevel` | Only `tools`, `prompts` and `resources` declared; `logging/setLevel` not answered |

#### Room dimensions (`rew_analyze_room`, `rew_analyze_room_modes`, `rew_optimize_room`)

| Change | 1.0.0 | 2.0.0 |
|--------|-------|-------|
| `rew_analyze_room_modes` dimensions input | `room_dimensions_m: { length, width, height }` in metres (1-100 m, height 1-20 m) | `room_dimensions: { length, width, height, unit }`, `unit` `'m'` or `'ft'` required, implausible rooms rejected |
| `rew_analyze_room` and `rew_optimize_room` dimensions input | `room_dimensions: { length, width, height }`, assumed feet | Same keys plus required `unit`; implausible rooms rejected |

#### Cause grading (`rew_analyze_room`, `rew_analyze_room_modes`, `rew_optimize_room`)

| Change | 1.0.0 | 2.0.0 |
|--------|-------|-------|
| Peak and null cause | `suggested_resolution` (free text); an `SBIR null` label from distance alone | `causes: { transition_frequency_hz, transition_basis, region, candidates: [{ cause, grade, evidence, … }], speaker_move_may_not_move_it, explanation }`; SBIR at most `possible` without positions; boundary and placement causes only below the transition frequency |
| SBIR from positions | No positions input. (Unreleased commits of this fork graded a null inside a surface's predicted range `likely`.) | `possible` unless the wall can explain the depth and the match is unlikely to be chance, or the impulse response shows the reflection; `predicted_boundary_nulls` entries gain `deepest_null_db`, `explains_depth`, `confirmed_by_impulse_response`; the SBIR candidate gains `chance_match_probability` |
| Nulls between the transition frequency and 500 Hz, with positions | No positions input; without positions, no SBIR candidate above the transition frequency | An `sbir` candidate |
| `speaker_move_may_not_move_it` | Not in 1.0.0. (Unreleased commits of this fork set it `true` for a null on any computed mode.) | `false` when the mode match is `not_informative` |
| `mode_correlation` with positions | No positions input; computed over all candidate modes | Computed over the modes the positions couple to; adds `mode_shape`, `nearest_mode_shape`, `positions_rule`, `room_modes.data.positions_used` |
| Null depth near the noise | Measured depth as given | Within 10 dB of the noise: a lower bound (`depth_is_lower_bound`) that never raises a cause's grade |

#### `rew_analyze_room`

| Change | 1.0.0 | 2.0.0 |
|--------|-------|-------|
| GLM statements | Post-only GLM heuristics for every measurement | Only with the new `glm_in_use: true` or a `pre_measurement_id` |
| `glm_comparison.data.bass_variance_20_200hz_db` | `bass_variance_20_200hz_db` | `bass_range_20_200hz_db` |
| `glm_comparison.data.overcorrection_indicators.bass_flatness.variance_db` | `variance_db` | `range_db` |
| Sub integration without phase data | Phase, polarity and delay computed from absent phase (could grade `excellent`) | `timing_recommendations`, `polarity_recommendation` and `summation_prediction` are `{ status: 'cannot_assess', reason }`; phase fields `null` |
| Recommendation severity | The section's severity | Each finding's own severity; the top item's `action` is an action, not an issue label |

#### `rew_analyze_room_modes`

See "Room dimensions" and "Cause grading".

#### `rew_analyze_decay`

| Change | 1.0.0 | 2.0.0 |
|--------|-------|-------|
| A decay that cannot be measured | 0.3 s substituted | `not_measurable` with a reason; band `avg_t60_seconds` and `average_bass_t60_seconds` are `number \| null`; band `quality` may be `not_measurable`; new `not_measurable_frequencies` |
| Which metric is reported | The first of T30, T20, EDT, T-opt that fitted, over the whole decay, else 0.3 s | T30 only with at least 35 dB of usable decay above the measured noise floor, T20 with at least 25 dB; otherwise not measurable |
| Finding `confidence` | Fixed `medium` | From the usable decay range: `high` ≥ 45 dB, `medium` ≥ 35 dB, `low` ≥ 25 dB; then the lower of that and the band's own scatter (`relative_uncertainty`, limitation `decay_band_scatter`) |
| `usable_decay_db` | A number; 300 when no noise floor was found | A number or `null`, never a placeholder; with no noise floor and a decay still falling, decay is not measurable |

#### `rew_compare_measurements`

| Change | 1.0.0 | 2.0.0 |
|--------|-------|-------|
| Band range of the reference | `frequency_band_analysis[].reference_variance_db` | `reference_range_db` |
| Band range of the comparison | `frequency_band_analysis[].comparison_variance_db` | `comparison_range_db` |
| Change in band range | `frequency_band_analysis[].variance_delta_db` | `range_delta_db` |

#### `rew_compare_to_target`

| Change | 1.0.0 | 2.0.0 |
|--------|-------|-------|
| Level alignment input | `alignment_frequency_hz`: one frequency, default 1000 | `alignment_range_hz: [min, max]`, default `[500, 2000]`; the band's average deviation is aligned to zero |
| `worst_deviations` | Top 5 points (adjacent points of one feature could fill it) | Up to 5 distinct features, one entry each at its most extreme point |
| An evaluation range with no measurement points | `acceptable` | Error, `error_type: insufficient_data` |

#### `rew_interpret_with_glm_context`

| Change | 1.0.0 | 2.0.0 |
|--------|-------|-------|
| `analysis_results` input | Accepted (any value); `interpretation_type: 'analysis_interpretation'` | Removed (an unknown key, rejected) |
| `pre_measurement_id` input | Accepted, also without `measurement_id` | Still accepted (it was already in 1.0.0); now requires `measurement_id`, the post-GLM measurement |
| `glm_effectiveness_assessment` | Optional `{ overall, score, confidence }`; with no corrected peaks the score came from the bass range | Always present: `{ overall, score, peaks_scored, confidence }` computed from matched pre/post peaks, or `{ status: 'not_measurable', reason }` |

#### `rew_ingest_measurement`, `rew_api_get_measurement`, `rew_average_measurements`

| Change | 1.0.0 | 2.0.0 |
|--------|-------|-------|
| 20-200 Hz band range | `quick_stats.variance_20_200hz_db` | `quick_stats.range_20_200hz_db` |
| 200-2000 Hz band range | `quick_stats.variance_200_2000hz_db` | `quick_stats.range_200_2000hz_db` |
| 2-20 kHz band range | `quick_stats.variance_2000_20000hz_db` | `quick_stats.range_2000_20000hz_db` |
| `rew_api_get_measurement` `data_quality.confidence` | Always `high` | From the same checks as an ingested file |

#### `rew_optimize_room`

| Change | 1.0.0 | 2.0.0 |
|--------|-------|-------|
| `session_id` input | Accepted, no effect | Removed (an unknown key, rejected) |
| `target_category` input | Any string | Enum: `peak`, `null`, `sbir`, `room_modes`, `sub_integration`, `lr_symmetry` |
| `validate_adjustment` `improvement_type` | `success`, `partial`, `unchanged`, `worsened` | `improved`, `unchanged`, `worsened`, `moved` (same depth at another frequency), `not_measurable`; an after-level is read from the after-measurement, never assumed 0 dB; "ready for next issue" only on `improved` |
| `validate_adjustment` small or shifted changes | A change of 1 dB or more within the same severity band, or a null that reappears 1/3 to 1 octave away, was `improved` | `slightly_improved` and `moved` respectively; neither is ready for the next issue |
| `validate_adjustment` `improvement_percent` | A number | A number or `null` |
| `check_progress` without L/R or sub measurements | L/R balance `good`; sub integration computed from the main measurement | `{ zone: 'not_measured', reason, message }`, excluded from the verdict; `overall_zone` may be `not_measured`; new `criteria_not_measured` |
| `check_progress` `smoothness` band range | `smoothness.variance_db` | `smoothness.range_db` |
| `check_progress` `sub_integration` band range | `sub_integration.variance_db` | `sub_integration.range_db` |
| `get_recommendation` `issue_frequency_hz` | `0` when the issue has no frequency | Omitted |
| A broadband L/R level offset | "L/R imbalance" with placement or reflection advice | "L/R level offset", category `lr_symmetry`, fixability `settings`, `lr_level_offset: { offset_db, louder }`, a level-trim recommendation |

#### REW API tools

| Change | 1.0.0 | 2.0.0 |
|--------|-------|-------|
| `measurement_uuid` (all REW API tools) | Any string, interpolated into the URL | A REW UUID or a positive index; anything else is `INVALID_ID` before a request is sent |
| REW errors | `internal_error` | `bad_request`, `pro_license_required` or `not_found` with REW's text; a setter REW answers with `false` is an error |
| A REW API action that fails | A success result with `success: false` | `isError: true`, `error_type: action_failed` or `license_error`, the old data under `details` |
| `rew_api_connect` `host` | Any host | 127.0.0.1, localhost or ::1 unless `REW_ALLOW_REMOTE_HOST=1` |
| `rew_api_connect` failure | `status: 'success'` with `data.status: 'error'` and `data.error_message` | `isError: true`, `error_type: connection_error`, `details.diagnostics` |
| `rew_api_connect` `pro_features` and `rew_version` | From `GET /application` (404 on current REW) | `pro_features` is `false` (REW's API does not report the licence); `rew_version` from `GET /version`, omitted when that fails |
| `rew_api_list_measurements` when the request fails | An empty list | An error |
| `rew_api_groups` | `remove_measurement` action; `group_id` any string | No `remove_measurement`; `group_id` must be a UUID |
| `rew_api_spl_meter` | `list_meters` action; `Impulse` filter | Neither |
| `rew_api_measurement_eq` | `filter_response` action | Removed |
| `rew_api_measure` `config.sweep_length` | A number | A length string: `64k`, `128k`, `256k`, `512k`, `1M`, `2M`, `4M` |
| `rew_api_generator` `signal` | Display name, e.g. `"Pink noise"` | REW's signal id from `list_signals`, e.g. `"pinknoise"` |
| `rew_api_import` `sweep_recording` | `file_path` | `stimulus_path` and `file_path` |
| `rew_api_eq` `defaults` | Any value | `{ equaliser, target_settings, target_level, room_curve_settings }`, unknown keys rejected |
| `rew_api_eq` `house_curve` | Any value | A file path string |
| `rew_api_measurement_commands` `parameters` | An array of strings | An object |
| Level inputs `rew_api_measure` `config.level_db`, `rew_api_generator` `level_db`, `rew_api_measure_workflow` `measurement.level_dbfs` | Up to 0 dBFS | Above the cap (-12 dBFS, or `REW_MAX_LEVEL_DBFS`): `level_cap` error |
| Any audible action (`rew_api_measure`, `rew_api_generator`, `rew_api_calibrate_spl`, `rew_api_measure_workflow`, `rew_api_measurement_session`) | Played at whatever level REW had | Refused while REW's own level is above the cap, not in dBFS, or unreadable |
| `rew_api_measure_workflow` `calibrate_level` | Raised the level up to 0 dBFS | Stops at the cap |

## [1.0.0] - 2026-01-22

The code this fork started from (its first commit, `0fbc649`). The `rew-mcp`
1.0.0 package on npm was published by the original project before its tools
were renamed, and has dot-separated tool names (`rew.analyze_room`) that Claude
Code rejects; this repository's 1.0.0 uses the underscore names below.

### Added

- **MCP Tools (27)**
  - Offline analysis: `rew_ingest_measurement`, `rew_analyze_room`,
    `rew_analyze_room_modes`, `rew_analyze_decay`, `rew_analyze_impulse`,
    `rew_compare_measurements`, `rew_compare_to_target`,
    `rew_interpret_with_glm_context`, `rew_average_measurements`,
    `rew_optimize_room`
  - REW API: `rew_api_connect`, `rew_api_list_measurements`,
    `rew_api_get_measurement`, `rew_api_measure`, `rew_api_audio`,
    `rew_api_generator`, `rew_api_spl_meter`, `rew_api_measure_workflow`,
    `rew_api_calibrate_spl`, `rew_api_check_levels`,
    `rew_api_measurement_session`, `rew_api_measurement_commands`,
    `rew_api_measurement_eq`, `rew_api_import`, `rew_api_eq`, `rew_api_groups`,
    `rew_api_rta`

- **MCP Prompts**
  - `rew_calibration_full` - Complete calibration workflow
  - `rew_gain_staging` - Standalone level calibration
  - `rew_measurement_workflow` - Session-aware L/R/Sub sequence
  - `rew_optimization_workflow` - Iterative placement optimization

- **MCP Resources**
  - `session://{id}` - Session state and measurements
  - `measurement://{id}` - Full frequency response data
  - `recommendations://{id}` - Active recommendations
  - `history://{id}` - Measurement history

- **Analysis Capabilities**
  - Room mode detection and identification
  - SBIR (Speaker Boundary Interference Response) analysis
  - Stereo symmetry evaluation
  - GLM correction transparency (before/after comparison)
  - Target curve adherence scoring

- **Documentation**
  - Architecture guide
  - GLM context explanation
  - Analysis rules documentation
  - File format specifications

### Technical

- TypeScript strict mode
- Zod schema validation of tool inputs
- Vitest test suite

[1.0.0]: https://github.com/koltyj/rew-mcp/releases/tag/v1.0.0
