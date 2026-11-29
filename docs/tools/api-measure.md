# rew_api_measure

Control REW measurements via API.

## Description

Execute and configure REW measurements remotely. Supports sweep measurements, SPL measurements, and measurement configuration.

**Important**: Automated sweep measurements require a REW Pro license. SPL and level checking work without Pro.

## Prerequisites

- Connected to REW API via `rew_api_connect`
- Audio devices configured (see `rew_api_audio`)
- REW Pro license for sweep measurements

## Input Schema

```json
{
  "type": "object",
  "properties": {
    "action": {
      "type": "string",
      "enum": ["status", "sweep", "spl", "cancel", "configure", "protection", "playback_mode", "measurement_mode"],
      "description": "Measurement action to perform"
    },
    "config": {
      "type": "object",
      "properties": {
        "level_db": {
          "type": "number",
          "minimum": -60,
          "maximum": 0,
          "description": "Measurement level in dBFS. Refused above the server's cap (-12 dBFS unless REW_MAX_LEVEL_DBFS raises it)"
        },
        "start_freq_hz": {
          "type": "number",
          "minimum": 1,
          "maximum": 20000,
          "description": "Sweep start frequency in Hz"
        },
        "end_freq_hz": {
          "type": "number",
          "minimum": 100,
          "maximum": 48000,
          "description": "Sweep end frequency in Hz"
        },
        "sweep_length": {
          "type": "string",
          "enum": ["64k", "128k", "256k", "512k", "1M", "2M", "4M"],
          "description": "Sweep length as REW names it"
        },
        "notes": {
          "type": "string",
          "description": "Notes to attach to measurement"
        },
        "name_prefix": {
          "type": "string",
          "description": "Base name for new measurements (REW measurement naming title)"
        }
      }
    },
    "mode": {
      "type": "string",
      "description": "Mode value (for playback_mode or measurement_mode); omit to read the current mode"
    },
    "protection_options": {
      "description": "Protection options to set (for protection); omit to read the current options"
    }
  },
  "required": ["action"]
}
```

## Actions

### status
Get current measurement configuration and available commands.

### configure
Set measurement parameters without triggering a measurement.

### sweep
Trigger a sweep measurement at the level REW reads back, at or below the cap
(see "Level cap"). Requires REW Pro license.

### spl
Sends REW's `SPL` measure command, the same command `sweep` sends (REW 0.9.9
lists no "Measure" command), so it also plays a measurement sweep, with the
same level check. It takes no `config`.

### cancel
Cancel an in-progress measurement.

### protection
Without `protection_options`, return REW's measurement protection options as
`protection_options`; with it, set them.

### playback_mode / measurement_mode
Without `mode`, return the current mode as `playback_mode` /
`measurement_mode`; with it, set the mode.

`configure` refuses a `level_db` above the cap before sending anything.

Every action returns `action`, `success` and `message`; `sweep` and `spl`
add `playback`. An action REW does not carry out (a refused sweep, a setting
REW would not take) is an error result (`isError: true`):
`{ "status": "error", "error_type": "action_failed", "message", "details" }`,
with that report, `success: false`, in `details`. A sweep refused for lack of
a Pro license has `error_type: "license_error"` and
`details.pro_license_required: true`. A swept measurement
exists only in REW until fetched with `rew_api_get_measurement`.

## Level cap

This tool plays sound through the speakers. The server never plays above its
level cap: **-12 dBFS**, unless `REW_MAX_LEVEL_DBFS` in the MCP server's
environment sets another value (a number at or below 0; it is read on every
call). A `config.level_db` above the cap is refused before anything is sent to REW, for `configure` and `sweep`.

Before any sound starts, the tool reads back the level REW will use
(`GET /measure/level`) and refuses to play when it is above the cap, cannot be read, has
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

## Examples

### Get measurement status
```json
{
  "action": "status"
}
```

### Configure and run sweep
```json
{
  "action": "sweep",
  "config": {
    "level_db": -12,
    "start_freq_hz": 20,
    "end_freq_hz": 20000,
    "notes": "Left speaker measurement"
  }
}
```

### Cancel measurement
```json
{
  "action": "cancel"
}
```

## Related Tools

- `rew_api_connect` - Connect to REW API
- `rew_api_audio` - Configure audio devices
- `rew_api_generator` - Control signal generator
- `rew_api_spl_meter` - SPL meter for level monitoring
