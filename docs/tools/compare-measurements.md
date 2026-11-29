# Tool: rew_compare_measurements

Compares two or more measurements to identify improvements, regressions, and unchanged characteristics. `comparisons` holds each measurement against the reference; the top-level `frequency_band_analysis` and `overall_assessment` are the first of those pairs.

## MCP Tool Definition

> **Reference**: MCP Tools Specification (Protocol Version 2025-11-25)
> https://modelcontextprotocol.io/specification/2025-11-25/server/tools
>
> The `outputSchema` below is a hand-written guide to the fields. The schema the server declares in `tools/list` is generated from `CompareResult` (`src/tools/compare.ts`); where the two differ, the declared one is right.

```json
{
  "name": "rew_compare_measurements",
  "title": "Compare REW Measurements",
  "description": "Compare two or more REW measurements to determine what improved, worsened, or stayed the same. Supports pre/post GLM comparison, placement comparisons, and L/R symmetry analysis.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "measurement_ids": {
        "type": "array",
        "items": { "type": "string" },
        "minItems": 2,
        "maxItems": 10,
        "description": "List of measurement IDs to compare (minimum 2, maximum 10): measurement_id values, or REW UUIDs of measurements fetched with rew_api_get_measurement"
      },
      "comparison_type": {
        "type": "string",
        "enum": ["before_after", "placement_comparison", "lr_symmetry", "with_without_sub"],
        "description": "Type of comparison to perform"
      },
      "reference_measurement_id": {
        "type": "string",
        "description": "Optional: ID of the reference measurement (for before_after, this is 'before'). Must be one of measurement_ids, spelled the same way; defaults to the first"
      },
      "frequency_range_hz": {
        "type": "array",
        "items": { "type": "number", "minimum": 1, "maximum": 30000 },
        "minItems": 2,
        "maxItems": 2,
        "description": "Optional: Limit analysis to frequency range [min, max] in Hz"
      },
      "chart": {
        "type": "boolean",
        "description": "Optional: also draw an SVG chart of reference against comparison (see Chart below). Off by default"
      }
    },
    "required": ["measurement_ids", "comparison_type"]
  },
  "outputSchema": {
    "type": "object",
    "properties": {
      "comparison_id": {
        "type": "string",
        "description": "Unique identifier for this comparison result"
      },
      "comparison_type": {
        "type": "string",
        "enum": ["before_after", "placement_comparison", "lr_symmetry", "with_without_sub"]
      },
      "measurements_compared": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "id": { "type": "string" },
            "role": { "type": "string" },
            "condition": { "type": "string" }
          },
          "required": ["id", "role"]
        }
      },
      "frequency_band_analysis": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "band_name": { "type": "string" },
            "frequency_range_hz": { "type": "array", "items": { "type": "number" }, "minItems": 2, "maxItems": 2 },
            "reference_avg_db": { "type": "number" },
            "reference_range_db": { "type": "number" },
            "comparison_avg_db": { "type": "number" },
            "comparison_range_db": { "type": "number" },
            "level_delta_db": { "type": "number" },
            "range_delta_db": { "type": "number" },
            "assessment": { "type": "string", "enum": ["improved", "slightly_improved", "unchanged", "slightly_regressed", "regressed"] },
            "assessment_reason": { "type": "string" }
          },
          "required": ["band_name", "frequency_range_hz", "assessment"]
        }
      },
      "overall_assessment": {
        "type": "object",
        "properties": {
          "verdict": { "type": "string", "enum": ["improved", "slightly_improved", "unchanged", "mixed", "slightly_regressed", "regressed"] },
          "confidence": { "type": "string", "enum": ["high", "low"], "description": "low when no band had data in both measurements" },
          "improvement_score": { "type": "number", "minimum": 0, "maximum": 1 },
          "summary": {
            "type": "object",
            "properties": {
              "bands_improved": { "type": "integer" },
              "bands_regressed": { "type": "integer" },
              "bands_unchanged": { "type": "integer" }
            }
          }
        },
        "required": ["verdict", "confidence"]
      },
      "analysis_confidence": {
        "type": "string",
        "enum": ["high", "medium", "low", "uncertain"]
      },
      "analysis_limitations": {
        "type": "array",
        "items": { "type": "string" },
        "description": "The detail of each confidence_limitations entry, kept for existing clients"
      },
      "human_judgment_required": {
        "type": "boolean",
        "const": true,
        "description": "Always true: the output is advice for a person to weigh, never a decision (docs/guardrails.md)"
      },
      "confidence_limitations": {
        "type": "array",
        "description": "What was missing or weak in this call (low resolution, one position, missing inputs, values not measurable), derived from its inputs and results; see docs/guardrails.md",
        "items": {
          "type": "object",
          "properties": {
            "code": { "type": "string" },
            "detail": { "type": "string" }
          },
          "required": ["code", "detail"]
        }
      }
    },
    "required": ["comparison_type", "analysis_confidence", "human_judgment_required", "confidence_limitations"]
  }
}
```

## Comparison Types

The tool compares one pair: the reference (`reference_measurement_id`, or the
first ID) against the first other ID. Further IDs are listed in
`measurements_compared` and noted in `analysis_limitations`, but not compared.
The comparison stored under `comparison_id` can be passed to
`rew_interpret_with_glm_context`.

- `before_after`, `placement_comparison`, `with_without_sub`: each band is
  judged by the change in band range (max − min SPL; smaller is smoother).
- `lr_symmetry`: each band is judged by the left/right difference in average
  level and in band range; any asymmetry is reported as `slightly_regressed`
  or `regressed`, a match as `unchanged`.

Peaks and nulls are not tracked by this tool. To see what happened to each
peak and null of the earlier measurement, use
`rew_optimize_room { action: "validate_adjustment" }` or
`rew_optimize_room { action: "check_progress", pre_measurement_id }`
(`feature_changes`).

## Chart

With `chart: true` the result also carries `chart`:
`{ uri, mime_type: "image/svg+xml", title, size_bytes, retention }`, and the
tool response a `resource_link` content block with the same URI. Read the SVG
with `resources/read` (docs/resources.md, `chart://{chart_id}`). It shows the
reference and the comparison measurement (the pair the bands compare) on a log
frequency axis, with each band's `reference_avg_db` and `comparison_avg_db`
drawn as a bar across the band, and a ±1 standard deviation band for a
measurement that carries measured repeatability. Without `chart` the result has
no `chart` field.

## Output Specification

### Success Response

```json
{
  "comparison_id": "comp_1742048455011_1",
  "comparison_type": "before_after",
  "measurements_compared": [
    {
      "id": "l_pre_glm",
      "role": "reference",
      "condition": "pre_glm"
    },
    {
      "id": "l_post_glm",
      "role": "comparison",
      "condition": "post_glm"
    }
  ],
  
  "frequency_band_analysis": [
    {
      "band_name": "Deep Bass",
      "frequency_range_hz": [20, 60],
      "reference_avg_db": 78.5,
      "reference_range_db": 6.2,
      "comparison_avg_db": 76.2,
      "comparison_range_db": 3.8,
      "level_delta_db": -2.3,
      "range_delta_db": -2.4,
      "assessment": "slightly_improved",
      "assessment_reason": "Range reduced by 2.4 dB - smoother response"
    },
    {
      "band_name": "Bass",
      "frequency_range_hz": [60, 200],
      "reference_avg_db": 77.1,
      "reference_range_db": 8.4,
      "comparison_avg_db": 74.8,
      "comparison_range_db": 4.1,
      "level_delta_db": -2.3,
      "range_delta_db": -4.3,
      "assessment": "improved",
      "assessment_reason": "Range reduced by 4.3 dB - significantly smoother response"
    }
  ],
  
  "overall_assessment": {
    "verdict": "improved",
    "confidence": "high",
    "improvement_score": 1,
    "summary": {
      "bands_improved": 2,
      "bands_regressed": 0,
      "bands_unchanged": 0
    }
  },
  
  "analysis_confidence": "high",
  "analysis_limitations": [
    "Based on one microphone position (l_post_glm): below the transition frequency the response changes from seat to seat, so what holds here may not hold a short distance away. A spatial average of several positions (rew_average_measurements) shows what is consistent."
  ],
  "human_judgment_required": true,
  "confidence_limitations": [
    {
      "code": "single_measurement_position",
      "detail": "Based on one microphone position (l_post_glm): below the transition frequency the response changes from seat to seat, so what holds here may not hold a short distance away. A spatial average of several positions (rew_average_measurements) shows what is consistent."
    }
  ]
}
```

## Analysis Algorithms

### Frequency Bands

| `band_name` | Range |
|-------------|-------|
| Deep Bass | 20-60 Hz |
| Bass | 60-200 Hz |
| Lower Midrange | 200-500 Hz |
| Midrange | 500-2000 Hz |
| Upper Midrange | 2000-6000 Hz |
| Treble | 6000-20000 Hz |

Bands outside `frequency_range_hz`, or without data in both measurements, are
skipped.

### Band Assessment

`range_delta_db` is comparison range minus reference range (range = max − min
SPL in the band).

| `range_delta_db` | `assessment` |
|------------------|--------------|
| < -3 dB | improved |
| -3 to -1.5 dB | slightly_improved |
| -1.5 to 1.5 dB | unchanged |
| 1.5 to 3 dB | slightly_regressed |
| > 3 dB | regressed |

For `lr_symmetry`: `regressed` when the level difference exceeds 3 dB or the
range difference 6 dB; `slightly_regressed` when they exceed 2 dB or 4 dB;
otherwise `unchanged`.

### Overall Assessment

With `improved` and `regressed` counting the bands assessed as (slightly)
improved and (slightly) regressed:

- `improved` when improved > 2 × regressed; `slightly_improved` when
  improved > regressed;
- `regressed` when regressed > 2 × improved; `slightly_regressed` when
  regressed > improved;
- `mixed` when both are non-zero and equal; otherwise `unchanged`.

`improvement_score` is `((improved − regressed) / bands + 1) / 2`, clamped to
0-1 (0.5 = no net change).

## Usage Examples

### Example 1: Pre vs Post GLM

```json
{
  "measurement_ids": ["meas_pre_glm_L", "meas_post_glm_L"],
  "comparison_type": "before_after"
}
```

### Example 2: Placement A vs B

```json
{
  "measurement_ids": ["meas_placement_A", "meas_placement_B"],
  "comparison_type": "placement_comparison"
}
```

### Example 3: L/R Match Check

```json
{
  "measurement_ids": ["meas_L", "meas_R"],
  "comparison_type": "lr_symmetry"
}
```

## Error Conditions

| Error | Cause | Resolution |
|-------|-------|------------|
| `measurement_not_found` | An ID is not loaded | The message lists the loaded IDs; load REW measurements with `rew_api_get_measurement` (`rew_api_list_measurements` lists the UUIDs in REW) or text exports with `rew_ingest_measurement` |
| `validation_error` | Fewer than 2 or more than 10 IDs, unknown `comparison_type`, or `reference_measurement_id` not in `measurement_ids` | Fix the input |
