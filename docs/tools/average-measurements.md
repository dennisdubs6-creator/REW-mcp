# rew_average_measurements

Create a spatial average from multiple measurement positions.

## Description

Implements REW's averaging methods for combining multiple measurements:
- **RMS** (incoherent) - Recommended for spatial averaging from different positions
- **dB** - Simple arithmetic average in dB domain
- **Vector** (coherent) - Requires phase data, best for same-position measurements
- **Hybrid** methods - rms_phase, db_phase

Vector and the hybrid methods need phase in every input. When one has none
(REW writes 0.0 for every point), the magnitude average is used instead (`rms`
for `vector` and `rms_phase`, `db` for `db_phase`): `method_used` names it,
`warnings` says why, and the average's confidence is at most `medium`. With any
method, an average of inputs that do not all have phase has no phase.

## Input Schema

```json
{
  "type": "object",
  "properties": {
    "measurement_ids": {
      "type": "array",
      "items": { "type": "string" },
      "minItems": 2,
      "maxItems": 16,
      "description": "IDs of measurements to average (2-16 measurements): measurement_id values, or REW UUIDs of measurements fetched with rew_api_get_measurement"
    },
    "method": {
      "type": "string",
      "enum": ["rms", "db", "vector", "rms_phase", "db_phase"],
      "default": "rms",
      "description": "Averaging method"
    },
    "measurement_type": {
      "type": "string",
      "enum": ["positions", "repeats"],
      "default": "positions",
      "description": "\"positions\": different microphone positions (a spatial average). \"repeats\": repeated sweeps of one position; also measures their repeatability, stored on the average for validation"
    },
    "align_spl": {
      "type": "boolean",
      "default": true,
      "description": "Align SPL levels before averaging"
    },
    "alignment_range_hz": {
      "type": "array",
      "items": { "type": "number" },
      "minItems": 2,
      "maxItems": 2,
      "default": [200, 2000],
      "description": "Frequency range for SPL alignment [min, max] Hz"
    },
    "weights": {
      "type": "array",
      "items": { "type": "number", "minimum": 0, "maximum": 1 },
      "description": "Optional per-measurement weights (0-1)"
    },
    "store_result": {
      "type": "boolean",
      "default": true,
      "description": "Store the averaged measurement for further analysis"
    },
    "result_metadata": {
      "type": "object",
      "description": "Metadata for the stored average",
      "properties": {
        "speaker_id": { "type": "string", "enum": ["L", "R", "C", "Sub", "Combined", "LFE", "SL", "SR", "RL", "RR"], "default": "Combined" },
        "condition": { "type": "string", "pattern": "^[a-zA-Z0-9_]+$", "default": "averaged" },
        "notes": { "type": "string", "maxLength": 1000 }
      }
    }
  },
  "required": ["measurement_ids"]
}
```

## Output

Returns averaged measurement with:
- `averaged_measurement_id` - ID of the stored average, usable as `measurement_id` in the analysis tools; `null` when `store_result` is false
- `method_used` - Averaging method applied; differs from `method` when an input has no phase (see above)
- `input_measurements` - Number of measurements averaged. An input without a frequency response (an impulse-only import) is left out, with its weight, and named in `warnings`; fewer than two with one is an `insufficient_data` error
- `frequency_range_hz` - Frequency range of the average
- `spl_alignment_applied` - Whether SPL alignment was applied
- `alignment_offsets_db` - SPL alignment offsets applied, one per averaged measurement
- `quick_stats` - Bass/mid/treble statistics
- `source_measurements` - `id`, `speaker_id` and `condition` of each averaged measurement
- `repeatability` - only with `measurement_type: "repeats"` (see below); `null` when no third-octave band held enough common points
- `warnings` - Any issues detected

### Repeatability (`measurement_type: "repeats"`)

How much repeated sweeps of one position differ (docs/analysis-rules.md, "Measured repeatability"):

- `statistic` - always `"sample_std_dev_db"`: the sample standard deviation (N − 1), in dB
- `sweeps` - how many sweeps the estimate rests on
- `source_measurement_ids` - the sweeps
- `level_alignment_range_hz` - each sweep's mean level is aligned over `alignment_range_hz` before the spread is taken (whatever `align_spl` says), so a broadband level difference is not counted
- `bands` - per IEC third-octave band, 20 Hz to 20 kHz, that holds at least 3 common points: `center_hz` (nominal), `low_hz`, `high_hz`, `std_dev_db`, `points`
- `worst_band` - `center_hz` and `std_dev_db` of the band where the sweeps differ most. It is the figure to read, not a median over frequency: five sweeps that differ by 5 dB below 100 Hz and 0.1 dB above report about 5 dB
- `outliers` - sweeps that differ from the per-point median of all sweeps by more than 1.5 dB and three times the other sweeps' median difference in some band, each with that band and its RMS difference; needs three or more sweeps
- `notes` - with two sweeps, that the estimate rests on two sweeps; each outlier; and that repeats without re-seating the microphone measure noise and system repeatability, not position error

The average is stored with these figures (`repeatability` on the stored measurement, without `notes`). `rew_optimize_room` (`validate_adjustment`, and `check_progress` with a `pre_measurement_id`) and the GLM pre/post comparison read them: a change under the larger of 1 dB and twice the standard deviation at a feature's frequency is unchanged. Take three to five repeats for a useful figure.

An average of repeats still rests on one microphone position: the analysis tools keep the
`single_measurement_position` limitation on it, which an average of positions does not carry.

The default, `"positions"`, reports no repeatability: spread across listening positions is a different quantity and is not used to judge before/after changes.

An unknown ID returns `error_type: "measurement_not_found"`; the message
lists the loaded IDs and the suggestion names the tools that load or list
measurements.

## Reference

Based on REW All SPL Graph documentation:
https://www.roomeqwizard.com/help/help_en-GB/html/graph_allspl.html
