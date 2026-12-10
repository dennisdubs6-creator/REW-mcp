# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- `rew_api_list_measurements` and `rew_api_connect` now handle REW's `/measurements` response, which is an object keyed by measurement index rather than an array; measurement names are read from `title`.
- `rew_analyze_room` now treats `room_dimensions` as feet, as documented; it previously computed room modes and the Schroeder frequency as if they were metres.
- Peak and null detection smooths the response over 1/12 octave first, so the fine structure of an unsmoothed sweep is no longer reported as dozens of narrow peaks and nulls. This applies to every tool that detects peaks and nulls.
- Crossover detection reads speaker and sub rolloff from a smoothed response in the bass instead of from the loudest point of the whole curve. `rew_analyze_room` compares the sub against a left or right measurement taken without it when one is given, and reports low confidence when the mains measurement does not roll off.
- Peak and null detection measures a feature against the median level within an octave either side of it. The level was previously compared with a narrow average that the feature itself raised, so a 10 dB peak read as about 4 dB and was not reported.
- A peak or null is reported once. A flat top, or a ripple of less than 1 dB on a feature, was reported as two features or not at all.
- A peak or null within a third of an octave of the first or last data point is not reported; there is nothing to measure it against, and a speaker's rolloff read as a null.
- The Q of a null is the Q of its width. It was computed as if the null were a peak and came out near zero, so a narrow null above 200 Hz was never attributed to boundary interference.
- `rew_analyze_decay` measures the decay of the octave around each frequency it reports. The band filter sat about 2.2 times too high, and at 48 kHz nothing below about 57 Hz was measured.
- The decay band filter runs backwards in time, so its own ringing is not added to short decays.
- `rew_analyze_decay` lists frequencies it could not measure under `not_measured_frequencies_hz` instead of reporting 0.3 s for them, and leaves a band with no measured frequency out of `frequency_band_summary`.
- Decay analysis no longer fails on impulse responses longer than about 125,000 samples after the direct sound.

### Changed

- Calling an unknown tool is now rejected as a JSON-RPC protocol error (`-32602`) rather than returned as an `internal_error` tool result.
- Tool error messages are consistent across all tools: validation errors name the offending field, REW API errors carry the same suggestion text everywhere, and `rew_api_list_measurements` / `rew_api_get_measurement` report a missing connection as `connection_error` (previously `not_connected`).
- Every REW tool now checks that the client is connected, not only that one exists.
- All tools run through one tool runner (`src/tools/runner.ts`); each tool file exports a single descriptor.
- Tightened the npm package contents to ship only public-facing documentation.
- Updated the public docs to match the current tool and resource surface.
- Migrated ESLint to flat config format (ESLint v10 compatibility).
- Fixed lint errors across codebase.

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
