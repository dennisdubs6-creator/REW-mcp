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

### Fixed

- `rew_analyze_room` documented `room_dimensions` in feet but calculated in metres, so theoretical room modes were off by a factor of 3.28. Dimensions are now converted to metres before any calculation.
- The plugin's workflow hook matched the old dotted tool names (`rew.analyze_room`) and never fired; it now matches the underscore names.
- `/rew:analyze` no longer sends measurements fetched from the REW API to the text-export parser.
- Analysis after a capture failed with "measurement not found": sessions and `rew_api_list_measurements` hand out REW UUIDs, and the analysis tools only knew store IDs.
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
