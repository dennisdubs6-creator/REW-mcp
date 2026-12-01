# MCP Prompts

This document describes the prompts exposed by the REW MCP server (source: `src/prompts/`).

> **Reference**: MCP Prompts Specification (Protocol Version 2025-11-25)
> https://modelcontextprotocol.io/specification/2025-11-25/server/prompts
>
> The server declares the `prompts` capability without `listChanged`: the four prompts are fixed and no `notifications/prompts/list_changed` is sent.

## Overview

Prompts are goal-oriented workflow templates. They state objectives, when to pause for the user, and when to work autonomously; they do not script exact tool calls. The LLM interprets the prompt and makes the tool calls itself.

The server exposes four prompts:

| Name | Title | Arguments |
|------|-------|-----------|
| `rew_calibration_full` | Full Calibration Workflow | `target_spl_db` (optional, default 85), `room_dimensions` (optional, `"LxWxH unit"` string, e.g. `"4x3x2.5 m"`; passed to the tools as `room_dimensions` with that unit) |
| `rew_gain_staging` | Gain Staging Only | `target_spl_db` (optional, default 85) |
| `rew_measurement_workflow` | Measurement Sequence | `session_id` (required) |
| `rew_optimization_workflow` | Room Optimization | `session_id` (required; the session must have measurements) |

## Prompts

### rew_calibration_full

Complete studio calibration: gain staging, L/R/Sub measurement, room analysis and optimization guidance. Measures with `rew_api_capture` (free REW: you press Measure) or, with REW Pro, the session tool; then `rew_checkup`. Returns one user message with objectives, pause/autonomy guidance, session management and the one-change-at-a-time method.

### rew_gain_staging

Calibrates monitor output to the target SPL with pink noise and the SPL meter (`rew_api_calibrate_spl` start / check / stop). Standalone: no measurement session required.

### rew_measurement_workflow

Guided L/R/Sub measurement for an existing session (`rew_api_measurement_session`). The first message embeds the session state as a `session://{session_id}` resource; the second lists the remaining channels and the measurement guidance. Fails if `session_id` is missing or the session does not exist.

### rew_optimization_workflow

Iterative placement optimization with measurement validation (`rew_checkup` and `rew_analyze_room`, then `rew_optimize_room` get_recommendation / validate_adjustment / check_progress). The first message embeds the session state, including each measurement's REW `uuid`, as a `session://{session_id}` resource. Fails if the session does not exist or has no measurements.

Session measurements live in REW. One taken with `rew_api_capture` is loaded already; load every other one into the server with `rew_api_get_measurement` (`measurement_uuid`) before analysis; the analysis and optimisation tools then accept that UUID or the returned `measurement_id`.

## Usage Examples

### List Prompts

```json
{ "jsonrpc": "2.0", "id": 1, "method": "prompts/list" }
```

### Get Prompt

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "prompts/get",
  "params": {
    "name": "rew_gain_staging",
    "arguments": { "target_spl_db": "79" }
  }
}
```

The result has the prompt's `description` and its `messages`. An unknown prompt name returns an error.
