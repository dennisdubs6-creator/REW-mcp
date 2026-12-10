# dubs-rew-mcp

Unified MCP server for **Room EQ Wizard (REW 5.40+)** combining the best parts of `room-eq-wizard-mcp` (`rew-wizard`) and `rew-mcp`.

## What It Combines

- **Live-verified REW 5.40+ wire layer** (from `room-eq-wizard-mcp`): direct `RewClient`, bare `NaN`/`Infinity` JSON parser, big-endian float32 codec, automatic blocking mode, read-merge-write settings updates, async `202 Accepted` sweep waiter, and no manual connect step.
- **Complete REW API coverage**: audio preflight & mic cal, live input levels, sweeps & impedance, native Alignment Tool, full EQ / house curve / target / filter IR, native `get_rt60` / distortion / group delay / IR windows, RTA, Room Simulator, stepped THD/IMD, groups, `.mdat` save/load, diagnostics, and `run_rew_command` escape hatch.
- **Upgraded local DSP & acoustics** (from `rew-mcp` + benchmark fixes):
  - Median-baseline peak/null detector (log-resampled 48 PPO, 1/3-octave edge guard eliminating 20–24 Hz fake nulls, 1 dB hysteresis, real null Q, no 1/3-octave axial mode merging, explicit truncation reporting).
  - Complete rectangular room modes in metres (axial + tangential + oblique, Schroeder-gated correlation, never hardcodes RT60 = 0.3 s).
  - ISO 3382-1:2009 decay analysis: reverse-filtered 4th-order Butterworth bands, Lundeby noise-floor truncation + tail extrapolation, exposed broadband + band EDT/T20/T30/Topt, honest `not_measured_frequencies_hz`.
  - Early reflection & clarity analysis: diffuse-tail MAD prominence rejection, Hilbert envelope for band-limited sub IRs, noise-floor-gated C50/C80/D50, honest `offset_in_data_ms` and `Not identified` surface labels.
  - Before/after comparison that separates broadband level offset from shape changes, locates every changed band, and avoids repeat-measurement false regressions.
  - Plain-language room diagnosis (`analyze_room`), SBIR diagnosis, offset-separated L/R symmetry, Genelec GLM transparency (`interpret_glm`), max-deviation target-curve grading (`compare_to_target`), stateful placement optimization (`optimize_room`), safety-capped SPL calibration (`calibrate_spl`), and offline `.txt` ingestion (`ingest_measurement`).
- **Shutdown audio safety**: stops active REW signal generator / sweeps automatically on `SIGINT`, `SIGTERM`, or transport close.

## Requirements

- Node.js 20+
- REW 5.40+ with API enabled (`open -a REW.app --args -api` or Preferences → API) — optional when analyzing offline `.txt` exports via `ingest_measurement`.
- REW Pro license only for API-triggered sweeps (`run_sweep`, `measure_impedance`).

## Build & Test

```bash
npm install
npm run typecheck
npm run build
npm test
```

`npm test` includes a contract test (`src/contract/`). It starts the server against a fake REW and fails when a backticked tool, parameter or output field in `README.md`, `plugin/**/*.md` or the server instructions does not exist, when a read-only tool sends anything but GET, or when the reviewer agent's `tools:` allowlist drifts from the read-only annotations (`UPDATE_REVIEWER_TOOLS=1 npx vitest run src/contract` rewrites it). Tools that pass REW's JSON through unchanged get their field names from `src/contract/rew-live-output-keys.json`; every other field must come from running the current code. To refresh that file against live REW, run `npm run build && node scripts/record-rew-output-keys.mjs` (it honours `REW_API_URL`). It calls only read-only tools and the read modes the test proves are GET-only, stores field names and fixed error categories, never values, and refuses to overwrite the file if REW is unreachable or fewer tools were recorded than before.

## Claude Code Configuration

```json
{
  "mcpServers": {
    "dubs-rew-mcp": {
      "command": "node",
      "args": ["/path/to/dubs-rew-mcp/dist/index.js"]
    }
  }
}
```

Offline measurements from `ingest_measurement` and `optimize_room` sessions are saved to `~/.dubs-rew-mcp/` (`offline-measurements.json`, `optimization-sessions.json`) and reloaded on start, so placement work can span days. Set `DUBS_REW_MCP_DATA_DIR` to use another folder. To reuse a custom offline ID, pass `replace: true` to `ingest_measurement`; to start fresh, delete the files while the server is stopped. Two servers running at once share the files and the last write wins.

Override REW's API URL with `REW_API_URL` (defaults to `http://127.0.0.1:4735`). Keep the server key named `dubs-rew-mcp` if you also install the included Claude Code plugin (`plugin/`), because the `measurement-reviewer` agent allowlists `mcp__dubs-rew-mcp__*` read-only tools. The plugin needs server 1.1.0 or later: on older servers `measurement_data` could write IR windows, so rebuild the server when you update the plugin. The agent checks `serverVersion` from `status` and stops on older servers.

## Tool Surface (61 tools)

61 tools organized by area. Every tool carries MCP annotations: 22 are `readOnlyHint` (they only read from REW), 9 add state without destroying any (they start a REW process or create a group, measurement or session), and 30 are `destructiveHint` (at least one action can overwrite settings, filters or measurements, or play audio). Every tool rejects unknown arguments instead of ignoring them. `measurement_data` only reads; IR windows are changed with `process_measurement(action='set_ir_windows')`. Before EQ work, `eq_state(action='get')` snapshots every EQ setting and `eq_state(action='restore')` puts it back.

- **Status & Lifecycle (5)**: `status`, `get_diagnostics`, `clear_command_in_progress`, `application`, `run_rew_command`
- **Audio Preflight (4)**: `get_audio_config`, `configure_audio`, `set_input_calibration`, `input_levels`
- **Measuring (5)**: `run_sweep`, `get_measure_config`, `configure_measurement`, `set_measurement_protection`, `measure_impedance`
- **Measurements & Groups (8)**: `list_measurements`, `get_measurement`, `save_all_measurements`, `load_measurement_files`, `manage_measurement`, `create_group`, `add_measurements_to_group`, `manage_groups`
- **Native REW Data & Processing (6)**: `get_frequency_response`, `get_rt60`, `get_impulse_response`, `measurement_data`, `average_measurements`, `process_measurement`
- **Alignment & EQ (15)**: `align_measurements`, `create_aligned_sum`, `alignment_tool`, `list_equalisers`, `eq_state`, `eq_match_target_settings`, `eq_room_curve_settings`, `house_curve`, `auto_eq`, `get_target_response`, `get_predicted_response`, `get_eq_filters`, `set_eq_filters`, `run_eq_command`, `get_filters_impulse_response`
- **Generator, SPL & Power Tools (7)**: `generator`, `read_spl`, `spl_meter_config`, `import_measurement`, `rta`, `room_simulator`, `stepped_measurement`
- **Acoustic Analysis, Diagnosis & Coaching (11)**: `analyze_response`, `compare_measurements`, `room_mode_analysis`, `analyze_decay`, `analyze_impulse`, `compare_to_target`, `analyze_room`, `interpret_glm`, `optimize_room`, `calibrate_spl`, `ingest_measurement`

## Credits

Combines work from [brandon-fryslie/room-eq-wizard-mcp](https://github.com/brandon-fryslie/room-eq-wizard-mcp) and [koltyj/REW-mcp](https://github.com/koltyj/REW-mcp) / [fl0zan0/rew-mcp](https://github.com/fl0zan0/rew-mcp).
