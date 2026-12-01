# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- Tightened the npm package contents to ship only public-facing documentation.
- Updated the public docs to match the current tool and resource surface.
- Migrated ESLint to flat config format (ESLint v10 compatibility).
- Fixed lint errors across codebase.
- **Breaking:** `room_dimensions` on `rew_analyze_room` and `rew_optimize_room` now requires `unit: "m"` or `unit: "ft"`. There is no default; a call without a unit is rejected.
- **Breaking:** the SBIR boundary distance is returned as `estimated_boundary_distance_m` in metres (was `estimated_boundary_distance_ft`). Distances in prose use the unit of the supplied room dimensions, or show both metres and feet when none was supplied.

### Added

- The frequency-response analysis tools (`rew_analyze_room`, `rew_optimize_room`, `rew_compare_measurements`, `rew_compare_to_target`, `rew_average_measurements`, `rew_analyze_room_modes`, `rew_interpret_with_glm_context`) accept a REW measurement UUID wherever they accept a store ID. The measurement is fetched from REW on first use with the least smoothing REW offers (1/48 octave at 96 points per octave), whatever smoothing is selected in REW.

- `speaker_boundary_distances` on `rew_analyze_room` and `rew_optimize_room`: measured distances from the speaker to the wall behind it, the side wall, floor and ceiling. A null whose quarter wavelength matches one is confirmed as boundary interference (SBIR), naming the boundary.
- `validate_adjustment` can answer `not_validated`, and reports `band_hz`, `pre_frequency_hz`, `post_frequency_hz`, `moved_to_hz` and `new_issues` for peaks and nulls.
- Optimisation journal. `rew_optimize_room get_recommendation` returns a `recommendation_id` and the `earlier_attempts` at the same issue; `validate_adjustment` takes the `recommendation_id` and a `change_made` note and records the attempt with its result. Attempts are scoped by `setup_label` and `channel`, shown for context and never used to suppress advice. Set `REW_MCP_DATA_DIR` to keep the journal in `journal.json` across restarts.
- `recommendations://{setup_label}` returns that journal (it was a placeholder tied to a live session).
- `rew_api_measurement_session` has an `adopt` action and a `combined` channel, and successful `measure`, `adopt` and session-specific `get_status` responses report `current_measurements`, `missing_channels` and `awaiting_manual_sweep`.

### Changed

- **Breaking:** a null is no longer declared SBIR from the frequency response alone. `sbir_classification` has `status` (`confirmed`, `candidate`, `ruled_out`, `not_applicable`) and `alternatives` instead of `is_sbir`; `rew_optimize_room` reports `sbir_candidate` until a measured boundary distance confirms it, and the advice for a candidate is the check that settles it rather than a move.
- Peaks and nulls are detected on a 1/12 octave smoothed copy of the response, each reported once, and `rew_analyze_room` / `rew_optimize_room` diagnose them from 20 to 300 Hz only.
- A null's depth is measured against the octave either side of it (was 0.3 octave).
- **Breaking:** a measurement session no longer enforces left, then right, then sub. Channels are measured in any order and can be measured again; left plus right is a complete session. Without a REW Pro licence `measure` returns success with the channel under `awaiting_manual_sweep` (was a `license_error`), and `adopt` takes the sweep the user runs by hand.

### Fixed

- `rew_analyze_room` documented `room_dimensions` in feet but calculated in metres, so theoretical room modes were off by a factor of 3.28. Dimensions are now converted to metres before any calculation.
- The plugin's workflow hook matched the old dotted tool names (`rew.analyze_room`) and never fired; it now matches the underscore names.
- `/rew:analyze` no longer sends measurements fetched from the REW API to the text-export parser.
- The Q of a null was measured from 3 dB below its floor, where the response never crosses, so it came out near zero and no null could be classified. It is now measured 3 dB up from the floor.
- A typical boundary-reflection null (10.5 dB below the direct sound) measured 2.8 dB deep and was not reported at all.
- `rew_optimize_room` labelled any sharp peak as an SBIR null.
- `validate_adjustment` scored a peak or null that had only moved by more than 5 Hz as a 100% success. It now compares a fixed band around the target and says when the issue moved.
- `validate_adjustment` reported a single trace's bass variance as "L/R symmetry".
- The room dimensions given to `rew_optimize_room` were never used: a peak on an axial room mode is now a `room_modes` issue, with advice along that mode's axis (the 38% starting point for a length mode only; one axis at a time when modes of two axes coincide).
- `validate_adjustment` rejected an L/R or sub recommendation passed back as given, because its `issue_frequency_hz` is 0. A frequency is now needed for a peak or null only.
- Analysis after a capture failed with "measurement not found": sessions and `rew_api_list_measurements` hand out REW UUIDs, and the analysis tools only knew store IDs.
- On a REW without a Pro licence a measurement session failed with "Failed to set measurement notes" before it ever reached the manual-sweep path: REW refuses the label for the next sweep with the same HTTP 401 as the sweep. The label is now best effort.
- A measurement session found a new sweep by counting measurements and taking the last one in REW's list, and moved on even when no new measurement had appeared. It now compares UUIDs and records nothing it cannot identify.
- `/rew:optimize` no longer needs a measurement session, and re-measures with `rew_api_measure_workflow` (a session takes each channel only once).

## [1.0.0] - 2026-01-22

### Added

- **MCP Tools**
  - `rew.api_connect` - Connect to REW API
  - `rew.api_check_levels` - Mic input level checking with clipping detection
  - `rew.api_calibrate_spl` - Monitor level calibration to target SPL
  - `rew.api_measurement_session` - Guided L/R/Sub measurement sequence
  - `rew.analyze_room` - Full room analysis with prioritized recommendations
  - `rew.api_parse_text` - REW text export parsing
  - `rew.optimize_room` - Placement recommendations and validation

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

- TypeScript strict mode with full type coverage
- 864 passing tests (74.85% coverage)
- Zod schema validation throughout
- CI/CD with multi-version Node.js testing (18, 20, 22)
- Automated npm publishing with provenance

[1.0.0]: https://github.com/koltyj/rew-mcp/releases/tag/v1.0.0
