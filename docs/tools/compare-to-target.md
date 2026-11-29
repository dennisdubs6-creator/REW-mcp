# rew_compare_to_target

Compare a measurement against a target response curve.

## Description

Calculates deviation from a target curve and provides assessment.
Supports built-in curves and custom house curves.

## Built-in Target Curves

| Curve | Description |
|-------|-------------|
| `flat` | 0 dB across all frequencies |
| `rew_room_curve` | LF rise + HF fall per REW docs |
| `harman` | ~3 dB bass shelf, slight HF roll-off |
| `bk_house` | B&K studio mixing reference |
| `custom` | User-defined frequency/dB pairs |

## Input Schema

```json
{
  "type": "object",
  "properties": {
    "measurement_id": {
      "type": "string",
      "description": "ID of measurement to compare (measurement_id, or the REW UUID of a measurement fetched with rew_api_get_measurement)"
    },
    "target_type": {
      "type": "string",
      "enum": ["flat", "rew_room_curve", "harman", "bk_house", "custom"],
      "default": "flat"
    },
    "custom_curve_points": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "frequency_hz": { "type": "number", "minimum": 1, "maximum": 30000 },
          "level_db": { "type": "number", "minimum": -50, "maximum": 50 }
        }
      },
      "description": "Required for custom target type"
    },
    "alignment_range_hz": {
      "type": "array",
      "default": [500, 2000],
      "description": "Band [min, max] Hz whose average level is aligned to the target"
    },
    "evaluation_range_hz": {
      "type": "array",
      "default": [20, 20000],
      "description": "Frequency range for evaluation [min, max]. A range holding no measurement points returns a cannot-evaluate error."
    }
  },
  "required": ["measurement_id"]
}
```

## Level Alignment

The measurement is shifted so that its average deviation from the target over
`alignment_range_hz` (default 500 Hz - 2 kHz) is zero. A narrow notch or peak
inside the band moves the alignment only by its share of the band, so it does
not push every other band above or below target. If the measurement has no
points in the band (for example a subwoofer-only measurement), the whole
measurement is used.

## Output

Returns deviation analysis:
- `measurement_id`, `analysis_type: "target_comparison"`, `target_used`
- `alignment_offset_db` - Level shift applied to align the measurement to the target
- `deviation_statistics` - `average_deviation_db`, `max_positive_deviation_db`, `max_negative_deviation_db`, `rms_deviation_db`
- `by_band` - Per-band `band_name`, `range_hz`, `average_deviation_db`, `assessment`
- `worst_deviations` - `frequency_hz`, `deviation_db`, `type` (`peak`/`null`); up to 5 distinct features (one entry per contiguous run deviating at least 1 dB in the same direction, at its most extreme point), largest first
- `overall_grade` - excellent/good/acceptable/needs_work/poor
- `recommendations` - Suggested improvements

If no measurement point falls inside `evaluation_range_hz` (a range outside
the measurement, or min above max), there is nothing to grade: the tool returns
an error with `error_type: "insufficient_data"` and a "Cannot evaluate against
the target" message naming the range, never a grade.

## Reference

REW EQ Window Documentation:
https://www.roomeqwizard.com/help/help_en-GB/html/eqwindow.html
