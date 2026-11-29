# MCP Resources

This document describes the MCP resources exposed by `rew-mcp`.

## Overview

The server exposes two kinds of resources:

- Dynamic resources returned by `resources/list`: active sessions, then the charts currently kept (newest first). Stored measurements are not listed there; read them through the `measurement://{measurement_id}` template.
- Resource templates returned by `resources/templates/list` for all supported URI schemes.

All resources are read-only. They return JSON, except `chart://{chart_id}`, which returns an SVG document (`image/svg+xml`).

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
| `chart://{chart_id}` | SVG chart drawn by an analysis tool called with `chart: true` |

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

### `chart://{chart_id}`

An SVG chart of a frequency response, drawn when a tool is called with
`chart: true`. Without that input no chart is made and the result has no
`chart` field.

| Tool | Input | Chart |
|------|-------|-------|
| `rew_analyze_room` | `chart: true` | The measured response, each `detected_issues.issues` peak and null marked at its `frequency_hz` on the curve, with a stem of `magnitude_db` to its baseline |
| `rew_compare_to_target` | `chart: true` | The measurement shifted by `alignment_offset_db` against the target over `evaluation_range_hz`; each `worst_deviations` entry marked at its `deviation_db` from the target |
| `rew_compare_measurements` | `chart: true` | Reference against comparison (the pair the bands compare), each band's `reference_avg_db` and `comparison_avg_db` as a bar across the band |
| `rew_optimize_room` | `action: "validate_adjustment"`, `chart: true` | Before against after, `before_feature` and `after_feature` marked on their curves, `target_frequency_hz` as a dashed line. `chart` with any other action is a validation error |

The result then carries:

```json
{
  "chart": {
    "uri": "chart://5b0e1c9a-3f0e-4a57-9a0c-2a7d6c1e4f10",
    "mime_type": "image/svg+xml",
    "title": "Frequency response: [l_baseline] (L, baseline)",
    "size_bytes": 21480,
    "retention": "Kept in memory until the server restarts or 20 newer charts have been made, whichever is first."
  }
}
```

and the tool response has a second content block,
`{ "type": "resource_link", "uri": "chart://…", "name": "<title>", "mimeType": "image/svg+xml" }`,
after the JSON text.

- **Drawn from the reported numbers.** Markers and bars are placed at the
  frequencies and levels in the same result.
- **Repeatability.** A measurement that carries measured repeatability
  (`rew_average_measurements` with `measurement_type: "repeats"`) is drawn with
  a ±1 standard deviation band from its third-octave bands.
- **Layout.** 800 px wide, about 440 px high (one 18 px legend row more per
  entry when there are two curves or a band). Log frequency axis with 1-2-5
  ticks in Hz, level axis in dB, a title naming the measurement(s).
- **Light and dark.** The SVG draws its own opaque background: a light palette
  by default and a dark one under `prefers-color-scheme: dark`. Curves are blue
  and orange; a target is a dashed grey line.
- **Self-contained.** No scripts, external fonts, stylesheets or links.
  Measurement names and notes are XML-escaped.
- **Size.** Dense curves are decimated to what the chart width can show
  (per pixel column, the first, lowest, highest and last point, so peaks and
  nulls survive). A typical chart is 15-25 KB.
- **Lifetime.** Charts are kept in memory only, at most 20; making another
  drops the oldest. Reading a chart that was dropped, or after a server
  restart, is a not-found error; call the tool again with `chart: true`.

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
- Missing sessions, measurements or charts return a not-found error from the resource handler.

## Notes

- Resources are read-only; use tools such as `rew_ingest_measurement`, `rew_api_get_measurement`, or `rew_api_measurement_session` to create data.
- `resources/list` lists sessions and the charts currently kept; a stored measurement is read by its ID through `measurement://{measurement_id}`.
