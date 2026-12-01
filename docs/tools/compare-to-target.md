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
    },
    "chart": {
      "type": "boolean",
      "description": "Optional: also draw an SVG chart (see Chart below). Off by default"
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
- `by_band` - Per-band `band_name`, `range_hz`, `average_deviation_db`, `max_deviation_db` (largest absolute deviation), `assessment` (see Grades)
- `worst_deviations` - `frequency_hz`, `deviation_db`, `type` (`peak`/`null`); up to 5 distinct features (one entry per contiguous run deviating at least 1 dB in the same direction, at its most extreme point), largest first
- `overall_grade` - excellent/good/acceptable/needs_work/poor (see Grades)
- `recommendations` - Suggested improvements
- `chart` - Only with `chart: true`: `{ uri, mime_type, title, size_bytes, retention }` (see Chart below)
- `human_judgment_required` - Always `true` (docs/guardrails.md)
- `confidence_limitations` - `{ code, detail }` entries for what was missing or weak in this call: low resolution, one microphone position, `alignment_fallback` (no measurement points in `alignment_range_hz`, so the whole measurement was used), `partial_range` (the measurement covers less of `evaluation_range_hz` than asked, by more than a sixth of an octave at either end). Derived from the call; an averaged, high-resolution measurement covering the range gives an empty list.

Example (a 12 points-per-octave subwoofer measurement, 20-190 Hz, against the default ranges):

```json
{
  "human_judgment_required": true,
  "confidence_limitations": [
    { "code": "low_frequency_resolution", "detail": "sub_meas: Peaks may be missed: the measurement has 12 points per octave, below the 24 needed to resolve narrow peaks and nulls; some may be absent or shallower than they are. Re-export from REW at a higher resolution (e.g. 1/48 octave)." },
    { "code": "single_measurement_position", "detail": "Based on one microphone position (sub_meas): below the transition frequency the response changes from seat to seat, so what holds here may not hold a short distance away. A spatial average of several positions (rew_average_measurements) shows what is consistent." },
    { "code": "alignment_fallback", "detail": "The measurement has no points in the alignment band 500-2000 Hz, so its level was aligned on the whole measurement instead; above/below-target readings then depend on its overall balance. Choose an alignment_range_hz inside the measured range." },
    { "code": "partial_range", "detail": "Only 20-190 Hz of the requested 20-20000 Hz evaluation range is measured; the grade covers that part only." }
  ]
}
```

If no measurement point falls inside `evaluation_range_hz` (a range outside
the measurement, or min above max), there is nothing to grade: the tool returns
an error with `error_type: "insufficient_data"` and a "Cannot evaluate against
the target" message naming the range, never a grade.

## Grades

A band's `assessment` grades its `max_deviation_db`, and `overall_grade` the
largest deviation in the whole evaluation range, in the level-aligned response:

| Largest deviation | Grade |
|-------------------|-------|
| ≤ 2 dB | `excellent` |
| ≤ 4 dB | `good` |
| ≤ 6 dB | `acceptable` |
| ≤ 10 dB | `needs_work` |
| > 10 dB | `poor` |

A mean would let swings either side of the target cancel, and an RMS over the
points would change with their spacing (linear or log); neither is graded.
`average_deviation_db` and `rms_deviation_db` are reported per point and do
change with the spacing. One narrow null therefore sets the grade of its band;
`worst_deviations` names it.

Recommendations never advise a level adjustment (the response is already
level-aligned) or an EQ boost.

## Chart

With `chart: true` the tool also draws an SVG chart and returns its URI in
`chart.uri` (and as a `resource_link` content block); read it with
`resources/read` (docs/resources.md, `chart://{chart_id}`). The chart shows the
measurement shifted by the reported `alignment_offset_db` against the target
(dashed) over `evaluation_range_hz`, on a log frequency axis. Each
`worst_deviations` entry is marked at its `frequency_hz`, `deviation_db` from
the target, with a stem to the target. A measurement that carries measured
repeatability (`rew_average_measurements`, `measurement_type: "repeats"`) gets
a ±1 standard deviation band.

## Reference

REW EQ Window Documentation:
https://www.roomeqwizard.com/help/help_en-GB/html/eqwindow.html
