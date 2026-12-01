# Tool: rew_ingest_measurement

Parses and stores REW measurement data for subsequent analysis.

## MCP Tool Definition

> **Reference**: MCP Tools Specification (Protocol Version 2025-11-25)
> https://modelcontextprotocol.io/specification/2025-11-25/server/tools
>
> The `outputSchema` below is a hand-written guide to the fields. The schema the server declares in `tools/list` is generated from `IngestResult` (`src/types/index.ts`); where the two differ, the declared one is right.

```json
{
  "name": "rew_ingest_measurement",
  "title": "Ingest Measurement",
  "description": "Parse and store a REW measurement export for analysis. Accepts frequency response or impulse response data in REW text export format.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "file_contents": {
        "type": "string",
        "minLength": 1,
        "description": "The complete contents of a REW export file (text format)"
      },
      "metadata": {
        "type": "object",
        "properties": {
          "speaker_id": {
            "type": "string",
            "enum": ["L", "R", "C", "Sub", "Combined", "LFE", "SL", "SR", "RL", "RR"],
            "description": "Speaker channel identifier"
          },
          "condition": {
            "type": "string",
            "pattern": "^[a-zA-Z0-9_]+$",
            "description": "Measurement condition label (e.g., 'pre_glm', 'post_glm', 'placement_A')"
          },
          "mic_position_id": {
            "type": "string",
            "description": "Identifier for the microphone/listening position"
          },
          "notes": {
            "type": "string",
            "maxLength": 1000,
            "description": "Free-form notes about this measurement"
          }
        },
        "required": ["speaker_id", "condition"]
      }
    },
    "required": ["file_contents", "metadata"]
  },
  "outputSchema": {
    "type": "object",
    "properties": {
      "measurement_id": {
        "type": "string",
        "description": "Identifier for the stored measurement: '<speaker_id>_<condition>' lower-cased, with _1, _2, ... appended when that ID is already taken. Pass it as measurement_id to the analysis tools"
      },
      "summary": {
        "type": "object",
        "properties": {
          "data_type": {
            "type": "string",
            "enum": ["frequency_response", "impulse_response", "combined"],
            "description": "Type of data in the measurement"
          },
          "frequency_range_hz": {
            "type": ["array", "null"],
            "items": { "type": "number" },
            "minItems": 2,
            "maxItems": 2,
            "description": "Frequency range as [min, max]; null without a frequency response"
          },
          "data_points": {
            "type": "integer",
            "description": "Number of data points"
          },
          "points_per_octave": {
            "type": "number",
            "description": "Frequency resolution: the lowest number of points in any one-octave span (0 without a frequency response). Carried on the measurement; below 24 a peaks_may_be_missed warning is added"
          },
          "has_phase_data": {
            "type": "boolean",
            "description": "Whether phase data is included"
          },
          "has_impulse_data": {
            "type": "boolean",
            "description": "Whether impulse response data is included"
          },
          "overall_level_db": {
            "type": ["number", "null"],
            "description": "Average SPL level; null without a frequency response"
          },
          "impulse_response": {
            "type": "object",
            "description": "Present when the export held an impulse response",
            "properties": {
              "sample_count": { "type": "integer" },
              "sample_rate_hz": { "type": "number" },
              "sample_rate_source": {
                "type": "string",
                "enum": ["header", "timestamps", "assumed"],
                "description": "Where the sample rate came from; 'assumed' means 48 kHz was used because the export gave none"
              },
              "peak_index": { "type": "integer", "description": "From the header's Peak index when present, else the largest sample" },
              "start_time_s": { "type": "number", "description": "From the header's Start time when present" },
              "duration_s": { "type": "number" }
            }
          }
        },
        "required": ["data_type", "frequency_range_hz", "data_points"]
      },
      "quick_stats": {
        "type": "object",
        "description": "Band averages; the range_* keys hold the band range (max - min SPL). Without a frequency response: { status: \"not_measured\", reason } instead",
        "properties": {
          "bass_avg_db": { "type": "number" },
          "midrange_avg_db": { "type": "number" },
          "treble_avg_db": { "type": "number" },
          "range_20_200hz_db": { "type": "number" },
          "range_200_2000hz_db": { "type": "number" },
          "range_2000_20000hz_db": { "type": "number" }
        }
      },
      "data_quality": {
        "type": "object",
        "properties": {
          "confidence": {
            "type": "string",
            "enum": ["high", "medium", "low"],
            "description": "Data quality confidence level"
          },
          "warnings": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "type": { "type": "string" },
                "message": { "type": "string" },
                "severity": { "type": "string", "enum": ["info", "warning", "error"] }
              }
            },
            "description": "Data quality warnings"
          }
        },
        "required": ["confidence", "warnings"]
      },
      "parsed_file_metadata": {
        "type": "object",
        "properties": {
          "rew_version": { "type": "string" },
          "measurement_name": { "type": "string" },
          "export_date": { "type": "string", "format": "date-time" },
          "source_description": { "type": "string" }
        }
      }
    },
    "required": ["measurement_id", "summary", "quick_stats", "data_quality"]
  }
}
```

## Input Specification

### file_contents

The complete text content of a REW export file. Supported formats:

1. **Frequency Response Text** (File → Export → Export measurement as text)
2. **Impulse Response Text** (File → Export → Export impulse response as text)

See [file-formats.md](../file-formats.md) for detailed format specifications.

### metadata

User-provided context for the measurement:

| Field | Required | Description | Examples |
|-------|----------|-------------|----------|
| `speaker_id` | Yes | Channel identifier | `"L"`, `"R"`, `"Sub"`, `"Combined"` |
| `condition` | Yes | Measurement context | `"pre_glm"`, `"post_glm"`, `"placement_test_1"` |
| `mic_position_id` | No | Listening position ID | `"main_listening_position"`, `"pos_A"` |
| `notes` | No | Free-form notes | `"Speaker 50cm from rear wall"` |

## Output Specification

On success the tool returns the result object below, as JSON text and as
`structuredContent`. On failure it returns
`{ "status": "error", "error_type", "message", "suggestion" }` with
`isError: true`.

### Success Response

```json
{
  "measurement_id": "l_pre_glm",
  "summary": {
    "data_type": "frequency_response",
    "frequency_range_hz": [20.0, 20000.0],
    "data_points": 512,
    "points_per_octave": 48,
    "has_phase_data": true,
    "has_impulse_data": false,
    "overall_level_db": 75.3
  },
  "quick_stats": {
    "bass_avg_db": 78.2,
    "midrange_avg_db": 75.1,
    "treble_avg_db": 72.8,
    "range_20_200hz_db": 8.4,
    "range_200_2000hz_db": 3.2,
    "range_2000_20000hz_db": 2.1
  },
  "data_quality": {
    "confidence": "high",
    "warnings": []
  },
  "parsed_file_metadata": {
    "rew_version": "5.31",
    "measurement_name": "Left Speaker Pre-GLM",
    "export_date": "2024-01-20T14:30:00Z",
    "source_description": "Microphone (Umik-1), Right channel"
  },
  "signal_to_noise": {
    "status": "not_measured",
    "reason": "The measurement has no impulse response, so there is no tail to read the noise from. ..."
  }
}
```

`signal_to_noise` is the per-octave-band signal-to-noise from an impulse
response's tail (`docs/analysis-rules.md` "Signal-to-noise"). For an
impulse-response export it is `{ "status": "measured", "method", "bands": [{ "center_hz", "status": "measured", "snr_db" } | { "center_hz", "status": "not_measurable", "reason" }] }`.
Without an impulse response it is `not_measured` and carries no number. The
noise is the response's own tail, not the room's ambient noise.

`rew_api_get_measurement` runs the same data-quality checks on a measurement
fetched from REW (point count, range, monotonic frequencies, phase, short
impulse response, resolution), so its `data_quality` matches ingest of the
same data instead of a fixed `high`. It also returns `signal_to_noise`
(`not_measured` with `include_ir: false` or without an impulse response in REW) and, when REW's measurement summary
carries `signalToNoisedB`, `rew_signal_to_noise: { broadband_db, note }`:
REW's own broadband figure, recorded only and not graded from.

### Error Response

```json
{
  "status": "error",
  "error_type": "parse_error",
  "message": "Impulse response export detected, but no impulse response samples could be read",
  "suggestion": "Re-export from REW with File → Export → Export impulse response as text and pass the whole file, header and sample values"
}
```

## Processing Logic

### Step 1: Format Detection and Parsing

The export is recognised as an impulse response (REW's impulse-response
header) or a frequency response. A `Freq … SPL` column header makes it a
frequency response whatever its comments mention. See [file-formats.md](../file-formats.md)
for the formats. An export that matches neither is parsed as a frequency
response with an `unknown_format` warning and `low` confidence.

### Step 2: Reject Unusable Data

The tool returns `parse_error` when the export holds no usable data: no
frequency-response points, no impulse-response samples, an impulse response
whose samples are all zero, or one whose time column implies a sample rate
outside 8-768 kHz (the column is not time in seconds).

### Step 3: Data Quality Warnings

Frequency-response exports can carry these `data_quality.warnings`:

| `type` | When | `severity` | Confidence |
|--------|------|------------|------------|
| `insufficient_data` | Fewer than 10 points | error | low |
| `low_resolution` | Fewer than 100 points | warning | medium |
| `limited_bass_range` | Data starts above 50 Hz | warning | |
| `limited_treble_range` | Data ends below 10 kHz | info | |
| `non_monotonic` | Frequencies not strictly increasing | error | low |
| `missing_phase` | A phase column that is all zero | info | |
| `peaks_may_be_missed` | Fewer than 24 points per octave | warning | |

Impulse-response exports can carry `assumed_sample_rate`,
`response_length_mismatch`, `invalid_peak_index` and `short_ir`.

### Step 4: Calculate Quick Stats

`bass_avg_db`, `midrange_avg_db` and `treble_avg_db` are the average SPL over
20-200 Hz, 200-2000 Hz and 2-20 kHz. Despite their names, the
`range_20_200hz_db`, `range_200_2000hz_db` and
`range_2000_20000hz_db` keys hold the band range (max − min SPL) of the
same bands. An impulse-response-only export measured no level: `quick_stats` is
`{ "status": "not_measured", "reason" }`, and `summary.frequency_range_hz` and
`summary.overall_level_db` are `null`.

### Step 5: Store Measurement

The measurement is stored under `measurement_id` with the parsed data, the
metadata, the parsed file metadata, a timestamp and the data-quality result.

## Usage Examples

### Example 1: Ingest Pre-GLM Measurement

**Input**:
```json
{
  "file_contents": "* Freq(Hz) SPL(dB) Phase(degrees)\n* Measurement: Left Pre-GLM\n20.0 68.5 45.2\n...",
  "metadata": {
    "speaker_id": "L",
    "condition": "pre_glm",
    "mic_position_id": "main_lp",
    "notes": "Default speaker placement before calibration"
  }
}
```

**Output**:
```json
{
  "measurement_id": "l_pre_glm",
  "summary": {
    "data_type": "frequency_response",
    "frequency_range_hz": [20.0, 20000.0],
    "data_points": 512,
    "points_per_octave": 48,
    "has_phase_data": true,
    "overall_level_db": 75.8
  },
  "data_quality": {
    "confidence": "high",
    "warnings": []
  }
}
```

### Example 2: Low-Quality Data Warning

**Output**:
```json
{
  "measurement_id": "r_test",
  "summary": {
    "data_type": "frequency_response",
    "frequency_range_hz": [60.0, 15000.0],
    "data_points": 64,
    "points_per_octave": 6,
    "has_phase_data": false,
    "overall_level_db": 72.1
  },
  "data_quality": {
    "confidence": "medium",
    "warnings": [
      {
        "type": "low_resolution",
        "message": "Only 64 data points - consider higher resolution export",
        "severity": "warning"
      },
      {
        "type": "limited_bass_range",
        "message": "Data starts at 60.0 Hz - bass analysis may be limited",
        "severity": "warning"
      },
      {
        "type": "peaks_may_be_missed",
        "message": "Peaks may be missed: the measurement has 6 points per octave, below the 24 needed to resolve narrow peaks and nulls; some may be absent or shallower than they are. Re-export from REW at a higher resolution (e.g. 1/48 octave).",
        "severity": "warning"
      }
    ]
  }
}
```

### Impulse Response Summary

For an impulse-response export the summary adds:

```json
"impulse_response": {
  "sample_count": 131072,
  "sample_rate_hz": 48000,
  "sample_rate_source": "header",
  "peak_index": 48000,
  "start_time_s": -1.0,
  "duration_s": 2.7306458333333334
}
```

When the export gives no sample rate (a one-column file without its `Sample interval` line), `sample_rate_source` is `"assumed"`, `sample_rate_hz` is 48000, and `data_quality.warnings` contains an `assumed_sample_rate` entry. A `response_length_mismatch` warning means fewer samples were read than the header's `Response length`.

## Error Conditions

| Error Type | Cause | User Action |
|------------|-------|-------------|
| `parse_error` | No usable data: zero frequency-response points, zero impulse-response samples, an all-zero impulse response, or a time column that implies a sample rate outside 8-768 kHz | Re-export from REW as text |
| `validation_error` | Empty `file_contents` or invalid metadata values | Check speaker_id and condition values |

Too few points (fewer than 10) or non-increasing frequencies are not errors:
the measurement is stored with an `error`-severity warning and `low`
confidence.
