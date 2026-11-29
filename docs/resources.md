# MCP Resources

This document describes the MCP resources exposed by `rew-mcp`.

## Overview

The server exposes two kinds of resources:

- Dynamic resources returned by `resources/list` for active sessions. Stored measurements are not listed there; read them through the `measurement://{measurement_id}` template.
- Resource templates returned by `resources/templates/list` for all supported URI schemes.

All resources are read-only and return JSON payloads.

## Dynamic Resources

When sessions exist, `resources/list` returns one entry per active session:

```json
{
  "resources": [
    {
      "uri": "session://9d3a0c7f-64b2-43fb-a4c0-1618cf6d4c03",
      "name": "Session 9d3a0c7f",
      "description": "Measurement session created at 2026-03-15T14:20:11.019Z, step: measuring_left",
      "mimeType": "application/json"
    }
  ]
}
```

## Resource Templates

The server advertises these templates:

| URI Template | Purpose |
|--------------|---------|
| `session://{session_id}` | Session state and measurement progress |
| `measurement://{measurement_id}` | Stored measurement data and metadata |
| `recommendations://{session_id}` | Not implemented: always returns null/empty placeholders |
| `history://{session_id}` | Measurement history and summaries for a session |

## Resource Payloads

### `session://{session_id}`

Returns session progress without embedding full frequency-response arrays.

```json
{
  "session_id": "9d3a0c7f-64b2-43fb-a4c0-1618cf6d4c03",
  "created_at": 1742048411019,
  "sequence_step": "measuring_left",
  "measurements": [
    {
      "uuid": "8f43a5d4-4be2-45fd-a9b6-34fbcda52828",
      "name": "Left speaker",
      "channel": "left",
      "timestamp": 1742048455011
    }
  ],
  "target_spl": 85,
  "notes": "Main listening position"
}
```

### `measurement://{measurement_id}`

Returns stored frequency-response data and metadata for a measurement loaded through `rew_ingest_measurement`, `rew_api_get_measurement` or `rew_average_measurements`. The `measurement_id` is the server's ID, or the REW UUID of a measurement fetched with `rew_api_get_measurement`.

```json
{
  "id": "left_baseline",
  "metadata": {
    "speaker_id": "L",
    "condition": "baseline",
    "mic_position_id": "mlp"
  },
  "frequency_response": {
    "frequencies_hz": [20, 25, 31.5],
    "spl_db": [73.1, 74.8, 76.2],
    "phase_degrees": [0, -8.4, -15.2]
  },
  "timestamp": "2026-03-15T14:21:55.011Z"
}
```

### `recommendations://{session_id}`

**Not implemented.** Recommendations are not stored per session, so for any existing session this returns placeholders only:

```json
{
  "session_id": "9d3a0c7f-64b2-43fb-a4c0-1618cf6d4c03",
  "current_recommendation": null,
  "tried_recommendations": [],
  "validation_status": null
}
```

Do not rely on it to recall advice; call `rew_optimize_room` with `action: "get_recommendation"` on the current measurement instead.

### `history://{session_id}`

Returns the session's measurements (`measurement_id` is the REW UUID, plus `channel` and `timestamp`). A measurement's `summary` (40-200 Hz range, peak SPL, frequency range) is filled in only after it has been fetched into the server with `rew_api_get_measurement`; otherwise it is empty.

## Reading a Resource

Example request:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "resources/read",
  "params": {
    "uri": "measurement://left_baseline"
  }
}
```

## Error Behavior

- Invalid URI format returns an error.
- Unknown schemes return an error.
- Missing sessions or measurements return a not-found error from the resource handler.

## Notes

- Resources are read-only; use tools such as `rew_ingest_measurement`, `rew_api_get_measurement`, or `rew_api_measurement_session` to create data.
- `resources/list` lists sessions only; a stored measurement is read by its ID through `measurement://{measurement_id}`.
