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
          "description": "Measurement level in dBFS"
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
Trigger a sweep measurement. Requires REW Pro license.

### spl
Trigger an SPL measurement.

### cancel
Cancel an in-progress measurement.

### protection
Without `protection_options`, return REW's measurement protection options as
`protection_options`; with it, set them.

### playback_mode / measurement_mode
Without `mode`, return the current mode as `playback_mode` /
`measurement_mode`; with it, set the mode.

Every action returns `action`, `success` and `message`. A sweep refused for
lack of a Pro license sets `pro_license_required: true`. A swept measurement
exists only in REW until fetched with `rew_api_get_measurement`.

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
