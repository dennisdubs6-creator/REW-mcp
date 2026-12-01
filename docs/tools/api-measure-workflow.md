# rew_api_measure_workflow

Complete measurement workflow orchestration for automated testing.

## Description

This tool provides end-to-end measurement workflow automation. It handles:
- Device discovery and configuration
- Level checking and calibration
- Measurement execution with proper settings
- Result retrieval and verification

**Important**: Sweep measurements require a REW Pro license.

## Prerequisites

- Connected to REW API via `rew_api_connect`
- REW Pro license for automated sweep measurements

## Input Schema

```json
{
  "type": "object",
  "properties": {
    "action": {
      "type": "string",
      "enum": ["setup", "check_levels", "calibrate_level", "measure", "measure_sequence", "get_status"]
    },
    "setup": {
      "type": "object",
      "properties": {
        "input_device": { "type": "string" },
        "output_device": { "type": "string" },
        "sample_rate": { "type": "number" },
        "use_blocking": { "type": "boolean", "default": true }
      }
    },
    "measurement": {
      "type": "object",
      "properties": {
        "name": { "type": "string" },
        "level_dbfs": { "type": "number", "default": -12, "description": "Refused above the server's cap (-12 dBFS unless REW_MAX_LEVEL_DBFS raises it)" },
        "start_freq_hz": { "type": "number", "default": 20 },
        "end_freq_hz": { "type": "number", "default": 20000 },
        "target_spl_db": { "type": "number" },
        "output_channel": { "type": "string", "enum": ["left", "right", "both"], "description": "Accepted but not applied: the sweep plays on the output channel selected in REW" }
      }
    },
    "sequence": {
      "type": "object",
      "properties": {
        "measurements": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "name": { "type": "string" },
              "output_channel": { "type": "string", "description": "Accepted but not applied" },
              "notes": { "type": "string" }
            }
          }
        },
        "delay_between_ms": { "type": "number", "default": 2000 }
      }
    }
  },
  "required": ["action"]
}
```

## Actions

### get_status
Get current workflow status including device configuration, measurement count, and calibration status.

### setup
Configure audio devices for measurement. Auto-detects measurement microphones if not specified.

### check_levels
Verify signal chain levels before measurement. Sets `level_dbfs` (default
-12) as both the measurement and the generator level, reads both back against
the cap, runs REW's `Check levels`, then stops the generator, also on failure.

### calibrate_level
Auto-calibrate output level to achieve target SPL. SPL meter 1 must be running
(`rew_api_spl_meter` `start`): with no reading, or a meter that is not running,
the result is an error (`no_spl_reading`) and no level is sent. Pink noise
starts at -20 dBFS and is never raised above the cap; when the target would need
more, `target_reached` is false, and `recommendation` says so and suggests
raising the monitor gain instead. `estimated_spl_db` is the measured SPL plus
the level change made, not the target, and is not measured again. The generator
is stopped afterwards, also on failure.

### measure
Execute a single sweep measurement at the level REW reads back.

### measure_sequence
Execute multiple measurements in sequence (e.g., multiple positions). The level
is read back against the cap before every sweep. Without
`sequence.measurements` it plays two sweeps named "Sweep 1" and "Sweep 2"; it
names no speaker.

A sweep is completed only when exactly one new measurement appears in REW. The
sequence stops at the first sweep that fails, times out, or leaves no
identifiable measurement (`NO_NEW_MEASUREMENT`, `AMBIGUOUS_MEASUREMENT`), because
that sweep may still be playing. An entry with `output_channel` `left` and one
with `right` are compared: when their responses are nearly identical the later
one is not completed (`SAME_SPEAKER_SUSPECTED`) and the sequence stops. Other
nearly identical sweeps only give a warning.

### Output channel
`measurement.output_channel` and each `sequence.measurements[].output_channel`
are accepted but not applied: no request sets REW's output channel, so every
sweep plays on the output selected in REW. The entries of a sequence differ only
in name and notes, and in the left/right comparison above. To measure the left
and right speakers, select the output in REW (or, on the Java driver, with `rew_api_audio` `set_output_mapping`) and run `measure` once per speaker; a sequence
only switches speakers if someone changes the output in REW during
`delay_between_ms`.

## Level cap

This tool plays sound through the speakers. The server never plays above its
level cap: **-12 dBFS**, unless `REW_MAX_LEVEL_DBFS` in the MCP server's
environment sets another value (a number at or below 0; it is read on every
call). A `measurement.level_dbfs` above the cap is refused before anything is sent to REW, for `check_levels`, `measure` and `measure_sequence`.

Before any sound starts, the tool reads back the level REW will use
(`GET /measure/level`, and for `check_levels` and `calibrate_level` also `GET /generator/level`) and refuses to play when it is above the cap, cannot be read, has
no value, or is in a unit other than dBFS (REW's dBu, dBV and V levels depend
on the output calibration, so they cannot be compared with a dBFS cap). A
level set in REW by hand is checked the same way. A refusal has
`error_type: "level_cap"` (or `"configuration_error"` when
`REW_MAX_LEVEL_DBFS` is not a number at or below 0) and a message naming the
cap and the variable; nothing was played.

A result that played something carries `playback`: `level_dbfs` (as REW
reported it), `cap_dbfs`, `output` (REW's driver, output device and channel,
as REW reports them) and `duration`.

The tool is annotated `readOnlyHint: false`, `openWorldHint: true`, so an MCP
client that asks before running a tool that is not read-only asks before this
one. The client's permission prompt is the confirmation; the server does not
ask on its own.

## Complete Workflow Example

```javascript
// 1. Connect to REW API
await rew_api_connect({ port: 4735 });

// 2. Check current status
await rew_api_measure_workflow({ action: "get_status" });

// 3. Setup devices (auto-detect or specify)
await rew_api_measure_workflow({
  action: "setup",
  setup: {
    input_device: "UMIK-1",
    output_device: "Universal Audio Thunderbolt",
    sample_rate: 48000
  }
});

// 4. Check levels before measuring
await rew_api_measure_workflow({
  action: "check_levels",
  measurement: { level_dbfs: -12 }
});

// 5. Execute measurement
await rew_api_measure_workflow({
  action: "measure",
  measurement: {
    name: "Left Speaker - Listening Position",
    level_dbfs: -12,
    start_freq_hz: 20,
    end_freq_hz: 20000
  }
});

// 6. Or execute a sequence (every sweep plays on the output selected in REW;
//    output_channel is not applied, see "Output channel")
await rew_api_measure_workflow({
  action: "measure_sequence",
  measurement: { level_dbfs: -12 },
  sequence: {
    measurements: [
      { name: "Left, listening position" },
      { name: "Left, 30 cm forward" }
    ],
    delay_between_ms: 15000
  }
});
```

## Output Examples

### get_status
```json
{
  "action": "get_status",
  "success": true,
  "message": "Ready for measurements (2 existing)",
  "status": {
    "connected": true,
    "audio_ready": true,
    "input_device": "UMIK-1",
    "output_device": "Universal Audio Thunderbolt",
    "sample_rate": 48000,
    "blocking_mode": true,
    "current_level_dbfs": -12,
    "measurement_count": 2,
    "pro_features": true,
    "mic_calibrated": true,
    "cal_sensitivity_db": -18.5
  }
}
```

### measure
```json
{
  "action": "measure",
  "success": true,
  "message": "Measurement completed in 5234ms",
  "measurements": [{
    "success": true,
    "uuid": "abc123-def456",
    "name": "Left Speaker",
    "duration_ms": 5234
  }]
}
```

### measure_sequence
```json
{
  "action": "measure_sequence",
  "success": true,
  "message": "Completed 2/2 measurements",
  "measurements": [
    { "success": true, "uuid": "abc123", "name": "Left, listening position", "duration_ms": 5100 },
    { "success": true, "uuid": "def456", "name": "Left, 30 cm forward", "duration_ms": 5200 }
  ]
}
```

Other fields: `setup` returns `devices` (`input_devices`, `output_devices`,
`recommended_input`, `recommended_output`); `check_levels` and
`calibrate_level` return `levels` (`input_level_db`, `output_level_dbfs`,
`estimated_spl_db`, `target_reached`, `clipping`, `too_low`, `recommendation`); a failed
measurement entry carries `error`; any action may return `warnings`.

A new measurement exists only in REW. Fetch it with
`rew_api_get_measurement { measurement_uuid }` before passing it to an analysis
tool; afterwards either its UUID or the returned `measurement_id` is accepted.

## Warnings and Diagnostics

The tool provides warnings for common issues:
- No microphone calibration file loaded
- Blocking mode disabled
- Level too high (clipping risk)
- Level too low (poor SNR)
- PRO license required for measurements

## Related Tools

- `rew_api_connect` - Connect to REW API
- `rew_api_audio` - Manual audio device configuration
- `rew_api_generator` - Signal generator control
- `rew_api_spl_meter` - SPL monitoring
- `rew_api_get_measurement` - Retrieve measurement data after capture
