# rew_api_generator

Control REW's signal generator via API.

## Description

Generate test signals including sine tones, pink noise, white noise, sweeps, and more. Useful for level calibration, frequency response testing, and speaker evaluation.

## Prerequisites

- Connected to REW API via `rew_api_connect`
- Audio output device configured (see `rew_api_audio`)

## Input Schema

```json
{
  "type": "object",
  "properties": {
    "action": {
      "type": "string",
      "enum": ["status", "start", "stop", "set_signal", "set_level", "set_frequency", "list_signals"],
      "description": "Generator action to perform"
    },
    "signal": {
      "type": "string",
      "description": "Signal type (for set_signal)"
    },
    "level_db": {
      "type": "number",
      "minimum": -60,
      "maximum": 0,
      "description": "Output level in dBFS. Refused above the server's cap (-12 dBFS unless REW_MAX_LEVEL_DBFS raises it)"
    },
    "frequency_hz": {
      "type": "number",
      "minimum": 20,
      "maximum": 20000,
      "description": "Frequency in Hz (for tone signals)"
    }
  },
  "required": ["action"]
}
```

## Actions

### status
Get current generator status including signal type, level, and playing state.

### list_signals
List all available signal types.

### start
Read back the generator level, refuse above the cap, then play the current
signal until `stop`. The result carries `playback`.

### stop
Stop the signal generator.

### set_signal
Change the signal. `signal` is one of REW's signal ids from `list_signals` (e.g. `pinknoise`, `sine`, `whitenoise`); use the id, not a display name such as "Pink noise". If REW refuses a signal, the error carries REW's text.

### set_level
Set the output level in dBFS. A level above the cap is refused before it is
sent; if the generator is playing, the new level applies at once.

### set_frequency
Set the frequency for tone signals.

## Level cap

This tool plays sound through the speakers. The server never plays above its
level cap: **-12 dBFS**, unless `REW_MAX_LEVEL_DBFS` in the MCP server's
environment sets another value (a number at or below 0; it is read on every
call). `set_level` refuses a `level_db` above the cap before anything is sent to REW.

Before any sound starts, the tool reads back the level REW will use
(`GET /generator/level`) and refuses to play when it is above the cap, cannot be read, has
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

## Common Signals

REW 0.9.9's ids (`GET /generator/signals`):

- `sine` - Pure sine wave tone
- `pinknoise` - Pink noise (equal energy per octave)
- `whitenoise` - White noise (equal energy per Hz)
- `square` - Square wave
- `logsweep` - Log sweep

## Examples

### Get generator status
```json
{
  "action": "status"
}
```

### Start pink noise at -20 dBFS
```json
{
  "action": "set_signal",
  "signal": "pinknoise"
}
```
```json
{
  "action": "set_level",
  "level_db": -20
}
```
```json
{
  "action": "start"
}
```

### Generate 1kHz tone
```json
{
  "action": "set_signal",
  "signal": "sine"
}
```
```json
{
  "action": "set_frequency",
  "frequency_hz": 1000
}
```
```json
{
  "action": "start"
}
```

### Stop generator
```json
{
  "action": "stop"
}
```

## Use Cases

1. **Level Calibration**: Generate pink noise to set SPL levels
2. **Frequency Testing**: Use sine waves to check specific frequencies
3. **Room Mode Identification**: Sweep through bass frequencies to find resonances
4. **Speaker Testing**: Use test signals to evaluate speaker performance

## Related Tools

- `rew_api_connect` - Connect to REW API
- `rew_api_audio` - Configure audio devices
- `rew_api_spl_meter` - Monitor output levels
