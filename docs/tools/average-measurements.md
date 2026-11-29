# rew_average_measurements

Create a spatial average from multiple measurement positions.

## Description

Implements REW's averaging methods for combining multiple measurements:
- **RMS** (incoherent) - Recommended for spatial averaging from different positions
- **dB** - Simple arithmetic average in dB domain
- **Vector** (coherent) - Requires phase data, best for same-position measurements
- **Hybrid** methods - rms_phase, db_phase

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
- `method_used` - Averaging method applied
- `input_measurements` - Number of measurements averaged
- `frequency_range_hz` - Frequency range of the average
- `spl_alignment_applied` - Whether SPL alignment was applied
- `alignment_offsets_db` - SPL alignment offsets applied, one per input
- `quick_stats` - Bass/mid/treble statistics
- `source_measurements` - `id`, `speaker_id` and `condition` of each input
- `warnings` - Any issues detected

An unknown ID returns `error_type: "measurement_not_found"`; the message
lists the loaded IDs and the suggestion names the tools that load or list
measurements.

## Reference

Based on REW All SPL Graph documentation:
https://www.roomeqwizard.com/help/help_en-GB/html/graph_allspl.html
