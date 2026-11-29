# Tool: rew_analyze_room_modes

Detects peaks, nulls, and correlates them with theoretical room modes.

## MCP Tool Definition

> **Reference**: MCP Tools Specification (Protocol Version 2025-11-25)
> https://modelcontextprotocol.io/specification/2025-11-25/server/tools
>
> The `outputSchema` below is a hand-written guide to the fields. The schema the server declares in `tools/list` is generated from `RoomModesResult` (`src/tools/room-modes.ts`); where the two differ, the declared one is right.

```json
{
  "name": "rew_analyze_room_modes",
  "title": "Analyze Room Modes",
  "description": "Analyze a measurement for room modes, peaks, and nulls. Optionally correlates detected issues with theoretical room modes based on room dimensions.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "measurement_id": {
        "type": "string",
        "minLength": 1,
        "description": "Measurement ID from rew_ingest_measurement / rew_api_get_measurement, or the REW UUID of a measurement fetched with rew_api_get_measurement"
      },
      "room_dimensions": {
        "type": "object",
        "properties": {
          "length": { "type": "number", "description": "Room length in `unit` (plausible: 1.5-50 m)" },
          "width": { "type": "number", "description": "Room width in `unit` (plausible: 1.5-50 m)" },
          "height": { "type": "number", "description": "Room height in `unit` (plausible: 1.8-15 m)" },
          "unit": { "type": "string", "enum": ["m", "ft"], "description": "Unit of length, width and height. Required, no default." }
        },
        "required": ["length", "width", "height", "unit"],
        "additionalProperties": false,
        "description": "Optional: room dimensions with an explicit unit, for theoretical mode calculation. The same input as rew_analyze_room and rew_optimize_room."
      },
      "analysis_options": {
        "type": "object",
        "properties": {
          "peak_threshold_db": {
            "type": "number",
            "default": 3.0,
            "minimum": 1.0,
            "maximum": 20.0,
            "description": "Minimum dB above the feature's baseline to flag as peak (default: the shared detection threshold, see analysis-rules.md)"
          },
          "null_threshold_db": {
            "type": "number",
            "default": -3.0,
            "minimum": -30.0,
            "maximum": -1.0,
            "description": "Minimum dB below the feature's baseline to flag as null (default: the shared detection threshold, see analysis-rules.md)"
          },
          "frequency_range_hz": {
            "type": "array",
            "items": { "type": "number", "minimum": 1, "maximum": 1000 },
            "minItems": 2,
            "maxItems": 2,
            "default": [20, 300],
            "description": "Frequency range for mode analysis [min, max] (default: the shared modal range)"
          }
        }
      }
    },
    "required": ["measurement_id"],
    "additionalProperties": false
  },
  "outputSchema": {
    "type": "object",
    "$defs": {
      "mode_shape": {
        "type": "object",
        "description": "A mode's pressure shape at the given positions in a rigid rectangular room, -1 to 1 (0 on a node)",
        "properties": {
          "at_speaker": { "type": "number" },
          "at_listener": { "type": "number" },
          "node_at": { "type": "array", "items": { "type": "string", "enum": ["speaker", "listener"] }, "description": "Positions with |shape| below 0.3" }
        }
      }
    },
    "properties": {
      "measurement_id": { "type": "string" },
      "analysis_type": { "type": "string", "const": "room_mode_analysis" },
      "analysis_confidence": { "type": "string", "enum": ["high", "medium", "low", "uncertain"] },
      "detected_issues": {
        "type": "object",
        "description": "The shared issue list (same as rew_analyze_room and rew_optimize_room report), restricted to frequency_range_hz",
        "properties": {
          "frequency_range_hz": { "type": "array", "items": { "type": "number" }, "minItems": 2, "maxItems": 2 },
          "thresholds": {
            "type": "object",
            "properties": { "peak_db": { "type": "number" }, "null_db": { "type": "number" } }
          },
          "issues": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "kind": { "type": "string", "enum": ["peak", "null"] },
                "frequency_hz": { "type": "number" },
                "magnitude_db": { "type": "number", "description": "Peak height or null depth, positive" },
                "q_factor": { "oneOf": [{ "type": "number" }, { "const": "undetermined" }], "description": "Parametric-EQ Q from the half-depth points; 'undetermined' when they are not inside the data" },
                "severity": { "type": "string", "enum": ["significant", "moderate", "minor", "negligible"] }
              }
            }
          }
        }
      },
      "detected_peaks": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "frequency_hz": { "type": "number" },
            "level_db": { "type": "number" },
            "deviation_db": { "type": "number" },
            "q_factor": { "oneOf": [{ "type": "number" }, { "const": "undetermined" }], "description": "Parametric-EQ Q from the half-depth points; 'undetermined' when they are not inside the data" },
            "classification": {
              "type": "object",
              "properties": {
                "type": { "type": "string" },
                "confidence": { "type": "string", "enum": ["high", "medium", "low"] },
                "reasoning": { "type": "string" }
              }
            },
            "causes": { "type": "object", "description": "Candidate causes graded from the evidence given (see Candidate Causes)" },
            "mode_correlation": {
              "type": "object",
              "description": "Present only when the match is unlikely to be chance (status 'matched')",
              "properties": {
                "theoretical_mode_hz": { "type": "number" },
                "mode_type": { "type": "string", "enum": ["axial", "tangential"] },
                "dimension": { "type": "string" },
                "order": { "type": "integer", "description": "Axial: mode number. Tangential: n1*10 + n2" },
                "match_error_percent": { "type": "number" },
                "chance_match_probability": { "type": "number", "description": "0-1: how often a random frequency in the octave around the peak matches this closely" },
                "confidence": { "type": "string", "enum": ["high", "medium", "low"], "description": "From chance_match_probability: <=0.04 high, <=0.07 medium, <=0.10 low" },
                "mode_shape": { "$ref": "#/$defs/mode_shape", "description": "Only with speaker and listener positions" }
              }
            },
            "mode_correlation_assessment": {
              "type": "object",
              "description": "Present on every peak when room_dimensions is given",
              "properties": {
                "status": { "type": "string", "enum": ["matched", "not_informative", "no_mode_nearby"] },
                "tolerance_percent": { "type": "number", "const": 3 },
                "nearest_mode_hz": { "type": "number" },
                "match_error_percent": { "type": "number" },
                "chance_match_probability": { "type": "number" },
                "candidate_modes_in_octave": { "type": "integer", "description": "With positions, only the modes the positions make a candidate" },
                "nearest_mode_shape": { "$ref": "#/$defs/mode_shape", "description": "Only with positions, when a mode is within tolerance" },
                "positions_rule": {
                  "type": "object",
                  "description": "Only with speaker and listener positions: peaks are compared with modes both positions couple to, nulls with modes the speaker or the listener sits near the node of (rigid rectangular room)",
                  "properties": {
                    "feature": { "type": "string", "enum": ["peak", "null"] },
                    "coupling_threshold": { "type": "number", "const": 0.3 },
                    "ruled_out_modes": {
                      "type": "array",
                      "description": "Modes within tolerance the positions rule out",
                      "items": {
                        "type": "object",
                        "properties": {
                          "frequency_hz": { "type": "number" },
                          "mode_type": { "type": "string", "enum": ["axial", "tangential"] },
                          "dimension": { "type": "string" },
                          "order": { "type": "integer" },
                          "mode_shape": { "$ref": "#/$defs/mode_shape" }
                        }
                      }
                    }
                  }
                },
                "explanation": { "type": "string" }
              }
            },
            "severity": { "type": "string", "enum": ["significant", "moderate", "minor", "negligible"] },
            "glm_addressable": { "type": "boolean" }
          },
          "required": ["frequency_hz", "deviation_db", "severity"]
        }
      },
      "detected_nulls": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "frequency_hz": { "type": "number" },
            "level_db": { "type": "number" },
            "depth_db": { "type": "number", "description": "Depth below the baseline, positive" },
            "q_factor": { "oneOf": [{ "type": "number" }, { "const": "undetermined" }], "description": "Parametric-EQ Q from the half-depth points; 'undetermined' when they are not inside the data" },
            "severity": { "type": "string", "enum": ["significant", "moderate", "minor", "negligible"] },
            "glm_addressable": { "type": "boolean" },
            "mode_correlation": { "type": "object", "description": "As for peaks: present only for a match unlikely to be chance (with room dimensions)" },
            "mode_correlation_assessment": { "type": "object", "description": "As for peaks (with room dimensions)" },
            "causes": { "type": "object", "description": "Candidate causes graded from the evidence given (see Candidate Causes)" }
          },
          "required": ["frequency_hz", "depth_db", "severity"]
        }
      },
      "theoretical_room_modes": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "frequency_hz": { "type": "number" },
            "mode_type": { "type": "string", "enum": ["axial", "tangential", "oblique"] },
            "dimension": { "type": "string" },
            "order": { "type": "integer" },
            "detected_in_measurement": { "type": "boolean" },
            "matched_peak_hz": { "type": "number" }
          },
          "required": ["frequency_hz", "mode_type"]
        }
      },
      "mode_distribution_assessment": {
        "type": "object",
        "properties": {
          "mode_spacing_quality": { "type": "string", "enum": ["good", "fair", "poor"] },
          "problematic_clusters": {
            "type": "array",
            "description": "Coincident axial modes (within 3%) from different dimensions",
            "items": {
              "type": "object",
              "properties": {
                "frequencies_hz": { "type": "array", "items": { "type": "number" } },
                "severity": { "type": "string", "enum": ["significant", "moderate"] }
              }
            }
          },
          "mode_gaps": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "range_hz": { "type": "array", "items": { "type": "number" } },
                "severity": { "type": "string", "enum": ["significant", "moderate", "minor"] }
              }
            }
          },
          "coincident_axial_fraction": { "type": "number" },
          "basis": { "type": "string" }
        }
      },
      "summary": {
        "type": "object",
        "properties": {
          "total_peaks_detected": { "type": "integer" },
          "total_nulls_detected": { "type": "integer" },
          "modes_correlated": { "type": "integer" },
          "correlations_not_informative": { "type": "integer", "description": "Peaks near a mode where mode density makes a chance match likely" },
          "primary_issues": { "type": "array", "items": { "type": "string" } },
          "glm_addressable_issues": { "type": "integer" },
          "placement_sensitive_issues": { "type": "integer" },
          "recommended_priority": { "type": "array", "items": { "type": "object" } }
        },
        "required": ["total_peaks_detected", "total_nulls_detected"]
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
    "required": ["measurement_id", "analysis_type", "analysis_confidence", "human_judgment_required", "confidence_limitations"]
  }
}
```

## Room Dimensions Input

`room_dimensions` is the one room-dimensions input shared by every tool that
takes dimensions (`rew_analyze_room_modes`, `rew_analyze_room`,
`rew_optimize_room`). The unit is required and has no default:

```json
{ "length": 5, "width": 4, "height": 2.5, "unit": "m" }
{ "length": 16.4, "width": 13.1, "height": 8.2, "unit": "ft" }
```

The tool converts it to metres once; the same room in either unit gives the
same modes and Schroeder frequency. Each dimension must be a plausible room
size: length and width 1.5–50 m (4.9–164 ft), height 1.8–15 m (5.9–49.2 ft).
Anything else (and a missing or unknown unit, or an unknown key such as the
removed `room_dimensions_m`) is a `validation_error`, for example:

```
Invalid input: room_dimensions.length: 4 ft (1.22 m) is outside the plausible room length of 1.5-50 m (4.9-164.0 ft). If the value is in metres, pass unit 'm'.
```

Optional `positions` place the listener and the speakers, in the same unit,
from the floor at the front-left corner (`from_left` across the width,
`from_front` along the length, `from_floor` up). The measured speaker's
position (by its `speaker_id`) then grades speaker-boundary interference:

```json
{
  "length": 5, "width": 4, "height": 2.5, "unit": "m",
  "positions": {
    "listener": { "from_left": 1, "from_front": 3.857, "from_floor": 1.2 },
    "speakers": { "L": { "from_left": 1, "from_front": 0.857, "from_floor": 1.2 } }
  }
}
```

The rules and validation are in
[analysis-rules.md, "Speaker and listener positions"](../analysis-rules.md#speaker-and-listener-positions).

## Room Mode Physics

### Axial Mode Formula

Room modes occur at frequencies determined by room dimensions:

```
f = (c / 2) × (n / L)

where:
  f = mode frequency (Hz)
  c = speed of sound (343 m/s at 20°C)
  n = mode order (1, 2, 3, ...)
  L = room dimension (meters)
```

### Mode Shapes and Positions

With `positions`, each candidate mode's pressure shape is computed at the
measured speaker and at the listener, `ψ = cos(n_w·π·x/W)·cos(n_l·π·y/L)·cos(n_h·π·z/H)`
in a rigid rectangular room (0 on a node). A peak is compared only with modes
both positions couple to (|ψ| ≥ 0.3 at each); a null only with modes the
speaker or the listener sits near the node of. The chance rule is unchanged,
over the modes compared, so a true match is reported again without raising the
chance of a false one. `mode_shape` is
`{ "at_speaker": number, "at_listener": number, "node_at": ["speaker" | "listener"] }`.
See [analysis-rules.md, "Mode shapes at the given positions"](../analysis-rules.md#mode-shapes-at-the-given-positions).

### Mode Types

| Type | Description | Formula |
|------|-------------|---------|
| Axial | One dimension | `f = c/2 × (p/L or q/W or r/H)` |
| Tangential | Two dimensions | `f = c/2 × √((p/L)² + (q/W)²)` |
| Oblique | Three dimensions | `f = c/2 × √((p/L)² + (q/W)² + (r/H)²)` |

Axial modes are typically strongest and most problematic.

## Output Specification

```json
{
  "measurement_id": "meas_L_pre_glm",
  "analysis_type": "room_mode_analysis",
  "analysis_confidence": "high",

  "signal_to_noise": { "status": "not_measured", "reason": "The measurement has no impulse response, ..." },

  "detected_issues": {
    "frequency_range_hz": [20, 300],
    "thresholds": { "peak_db": 3, "null_db": -3 },
    "issues": [
      { "kind": "peak", "frequency_hz": 33.2, "magnitude_db": 10.5, "q_factor": 9.4, "severity": "significant" },
      { "kind": "peak", "frequency_hz": 66, "magnitude_db": 8.7, "q_factor": 7.2, "severity": "moderate" },
      { "kind": "null", "frequency_hz": 82, "magnitude_db": 12.4, "q_factor": 9.1, "severity": "significant" },
      { "kind": "null", "frequency_hz": 21, "magnitude_db": 4.2, "q_factor": "undetermined", "severity": "minor" }
    ]
  },

  "detected_peaks": [
    {
      "frequency_hz": 66,
      "level_db": 82.3,
      "deviation_db": 8.7,
      "q_factor": 7.2,
      "mode_correlation_assessment": {
        "status": "not_informative",
        "tolerance_percent": 3,
        "nearest_mode_hz": 65.96,
        "match_error_percent": 0.06,
        "chance_match_probability": 0.18,
        "candidate_modes_in_octave": 8,
        "explanation": "Near the Length mode #2 at 66.0 Hz (0.1% error), but mode correlation is not informative here: with 8 axial and low-order tangential modes in the octave around 66.0 Hz, a random frequency lands this close to one about 18% of the time."
      },
      "severity": "moderate",
      "glm_addressable": true
    },
    {
      "frequency_hz": 33.2,
      "level_db": 84.1,
      "deviation_db": 10.5,
      "q_factor": 9.4,
      "classification": {
        "type": "Room mode (axial)",
        "confidence": "medium",
        "reasoning": "Matches the Length mode #1 at 33.0 Hz (0.7% error); with 2 axial and low-order tangential modes in the octave around 33.2 Hz, a random frequency lands this close to one about 7% of the time, so a chance match is unlikely."
      },
      "mode_correlation": {
        "theoretical_mode_hz": 32.98,
        "mode_type": "axial",
        "dimension": "Length",
        "order": 1,
        "match_error_percent": 0.66,
        "chance_match_probability": 0.07,
        "confidence": "medium"
      },
      "mode_correlation_assessment": {
        "status": "matched",
        "tolerance_percent": 3,
        "nearest_mode_hz": 32.98,
        "match_error_percent": 0.66,
        "chance_match_probability": 0.07,
        "candidate_modes_in_octave": 2,
        "explanation": "Matches the Length mode #1 at 33.0 Hz (0.7% error); with 2 axial and low-order tangential modes in the octave around 33.2 Hz, a random frequency lands this close to one about 7% of the time, so a chance match is unlikely."
      },
      "severity": "significant",
      "glm_addressable": true
    }
  ],
  
  "detected_nulls": [
    {
      "frequency_hz": 82,
      "level_db": 61.2,
      "depth_db": 12.4,
      "q_factor": 9.1,
      "severity": "significant",
      "glm_addressable": false,
      "causes": {
        "transition_frequency_hz": 115.5,
        "transition_basis": "schroeder",
        "region": "below_transition",
        "candidates": [
          {
            "cause": "sbir",
            "grade": "possible",
            "evidence": "A boundary about 3.4 ft (1.05 m) from the speaker would produce a null at 82 Hz (quarter-wave cancellation); speaker and listener positions were not given, so this cannot be confirmed.",
            "quarter_wave_distance": { "metres": 1.05, "feet": 3.43 }
          }
        ],
        "speaker_move_may_not_move_it": false,
        "explanation": "The cause of the null at 82 Hz is not determined from this measurement alone. Possible causes: speaker-boundary interference (a boundary about 3.4 ft / 1.05 m from the speaker would produce a null here)."
      }
    },
    {
      "frequency_hz": 21,
      "level_db": 70.3,
      "depth_db": 4.2,
      "q_factor": "undetermined",
      "severity": "minor",
      "glm_addressable": false,
      "causes": { "...": "as above" }
    }
  ],

  // With an impulse response in the measurement (rew_api_get_measurement fetches it by default),
  // signal_to_noise is measured per octave band and a null whose bottom is within 10 dB of
  // the noise in its band adds "depth_is_lower_bound": true and "noise_level_db": it is at
  // least depth_db deep, the call lists low_snr, and its depth raises no cause's grade
  // (docs/analysis-rules.md "Signal-to-noise"). Without one, snr_not_measured is listed.
  
  "theoretical_room_modes": [
    {
      "frequency_hz": 33.0,
      "mode_type": "axial",
      "dimension": "length",
      "order": 1,
      "detected_in_measurement": false
    },
    {
      "frequency_hz": 45.1,
      "mode_type": "axial", 
      "dimension": "width",
      "order": 1,
      "detected_in_measurement": false
    },
    {
      "frequency_hz": 65.9,
      "mode_type": "axial",
      "dimension": "length", 
      "order": 2,
      "detected_in_measurement": true,
      "matched_peak_hz": 66
    },
    {
      "frequency_hz": 66.0,
      "mode_type": "axial",
      "dimension": "height",
      "order": 1,
      "detected_in_measurement": true,
      "matched_peak_hz": 66
    }
  ],
  
  "mode_distribution_assessment": {
    "mode_spacing_quality": "poor",
    "problematic_clusters": [
      { "frequencies_hz": [65.96, 65.96], "severity": "moderate" },
      { "frequencies_hz": [131.92, 131.92, 135.39], "severity": "significant" },
      { "frequencies_hz": [197.88, 197.88], "severity": "moderate" }
    ],
    "mode_gaps": [],
    "coincident_axial_fraction": 0.54,
    "basis": "54% of the 13 axial modes below 200 Hz coincide (within 3%) with another dimension's axial mode (good ≤ 25%, fair ≤ 50%); widest gap between neighbouring axial modes is a ratio of 1.46."
  },
  
  "summary": {
    "total_peaks_detected": 2,
    "total_nulls_detected": 2,
    "modes_correlated": 1,
    "correlations_not_informative": 1,
    "primary_issues": [
      "1 significant peak(s) detected",
      "1 significant null(s) detected"
    ],
    "glm_addressable_issues": 2,
    "placement_sensitive_issues": 1,
    "recommended_priority": [
      {
        "priority": 1,
        "issue": "Peak at 33.2 Hz (10.5 dB)",
        "action": "...",
        "reasoning": "..."
      },
      {
        "priority": 2,
        "issue": "Null at 82.0 Hz (12.4 dB deep)",
        "action": "...",
        "reasoning": "The cause of the null at 82 Hz is not determined from this measurement alone. Possible causes: ..."
      }
    ]
  },
  "human_judgment_required": true,
  "confidence_limitations": [
    {
      "code": "single_measurement_position",
      "detail": "Based on one microphone position (meas_L_pre_glm): below the transition frequency the response changes from seat to seat, so what holds here may not hold a short distance away. A spatial average of several positions (rew_average_measurements) shows what is consistent."
    },
    {
      "code": "causes_not_confirmed",
      "detail": "No cause is confirmed for 3 of 4 peak(s)/null(s): every candidate is graded only 'possible' (speaker and listener positions were not given). Treat the causes as hypotheses to test by changing one thing and re-measuring."
    },
    {
      "code": "mode_correlation_not_informative",
      "detail": "Room-mode correlation is not informative for 1 peak(s)/null(s): the room's modes are so dense there that a match is likely by chance."
    }
  ]
}
```

## Analysis Algorithms

### Peak and Null Detection

Detection is shared: `rew_analyze_room`, `rew_optimize_room` and this tool
report the same `detected_issues` for the same measurement and range. The
authoritative description, with pseudo-code, is
[analysis-rules.md, section 1](../analysis-rules.md#1-peak-and-null-detection).
In short:

1. **Candidates** are local extrema of the response smoothed by 1/12 octave;
   the reported level is the most extreme unsmoothed point near the extremum.
2. **Flank baseline.** The deviation is measured against a baseline that
   excludes the feature itself: the straight line (in log frequency) through
   the median levels of two 1/2-octave flanks that start an *exclusion window*
   below and above the candidate. The window starts at ±1/4 octave and is
   widened to 4 × the feature's half-depth half-width (up to 2 octaves), so a
   broad feature is measured at its true depth rather than against its own
   skirts. The flanks leave out the other peaks and nulls, so a neighbour does
   not change the depth.
3. **Acceptance.** The deviation must reach the threshold (default ≥ +3 dB for
   a peak, ≤ −3 dB for a null; overridable with `analysis_options`), and the
   candidate must stand out from each flank by at least half the threshold. A
   smooth roll-off, a tilt or a flat response produces no peaks or nulls.
4. **Q** is the parametric-EQ Q from the half-depth points. When a half-depth
   point is not resolved inside the data, `q_factor` is `"undetermined"` and
   the depth is a lower bound; no bandwidth is assumed.
5. **Frequency** (`frequency_hz`) is the extremum: the middle of the feature's
   top (the points within 15% of its depth of the extreme level), not the
   midpoint of the half-depth points.

### Theoretical Mode Calculation

```python
def calculate_axial_modes(length_m: float, width_m: float, 
                          height_m: float, max_freq: float = 300) -> list:
    """Calculate theoretical axial room modes."""
    SPEED_OF_SOUND = 343.0  # m/s at 20°C
    
    modes = []
    
    dimensions = [
        (length_m, 'length'),
        (width_m, 'width'),
        (height_m, 'height')
    ]
    
    for dim_value, dim_name in dimensions:
        order = 1
        while True:
            freq = (SPEED_OF_SOUND / 2) * (order / dim_value)
            if freq > max_freq:
                break
            
            modes.append({
                'frequency_hz': round(freq, 1),
                'mode_type': 'axial',
                'dimension': dim_name,
                'order': order
            })
            order += 1
    
    return sorted(modes, key=lambda m: m['frequency_hz'])
```

### Mode Correlation

Peaks are correlated against axial modes and the low-order tangential modes
(1,1), (1,2), (2,1) only, within ±3% of the mode frequency. A match is reported
(`mode_correlation`, status `matched`) only when a random frequency in the
octave around the peak would match as closely at most 10% of the time; above
that, the peak's `mode_correlation_assessment` has status `not_informative`
and no `mode_correlation` is set. Confidence comes from that chance
probability. In a typical room only the lowest two or three axial modes can
produce a reported match. See [analysis-rules.md](../analysis-rules.md#mode-correlation)
for the chance estimate and the mode-distribution rating.

Nulls are correlated by the same rule and carry the same
`mode_correlation_assessment`.

## Candidate Causes

Every detected peak and null carries `causes` (`cause_assessment` below), and
each `recommended_priority` entry's `action` and `reasoning` come from it. No
cause is asserted: each candidate has a `grade` (`likely` or `possible`)
derived from the inputs given. Without `room_dimensions` the transition
frequency is 300 Hz and room modes are only `possible`; with them it is the
room's Schroeder frequency, and a feature on a computed mode lists that mode
alongside speaker-boundary interference with "repositioning the speaker may
not move it". With speaker and listener positions, a null a room surface
predicts names that surface (and the output carries `room_positions_used` and
the `geometry_predicted` limitation); speaker-boundary interference is `likely`
only when that surface can cut the null's depth and the match is unlikely to be
chance or the measurement's impulse response shows the surface's reflection,
otherwise at most `possible`. Above the transition frequency no modal cause is
offered, and a boundary cause only with positions, up to 500 Hz. The full rules are in
[analysis-rules.md, "Cause attribution"](../analysis-rules.md#cause-attribution).

```json
"cause_assessment": {
  "transition_frequency_hz": "number - Schroeder frequency with room dimensions (RT60 0.3 s), else 300",
  "transition_basis": "'schroeder' | 'default'",
  "region": "'below_transition' | 'above_transition'",
  "candidates": [{
    "cause": "'room_mode' | 'sbir' | 'boundary_gain' | 'speaker_response' | 'reflection'",
    "grade": "'likely' | 'possible'",
    "evidence": "string - what the grade rests on and what is missing",
    "quarter_wave_distance": "{ metres, feet } - sbir only: a boundary this far from the speaker would produce the null (information, not an instruction)",
    "mode": "{ frequency_hz, mode_type, dimension, order, match_error_percent, correlation } - room_mode with dimensions",
    "predicted_boundary_nulls": "[{ surface, speaker_id, predicted_hz, predicted_range_hz: { low_hz, high_hz }, path_difference_m, deepest_null_db, explains_depth: boolean | null, confirmed_by_impulse_response: boolean | null }] - sbir, only when positions were used: the surfaces predicting this null (empty when none does)",
    "chance_match_probability": "number 0-1 - sbir, only when positions were used: share of the ±½-octave band around the null covered by the six surfaces' predicted ranges"
  }],
  "speaker_move_may_not_move_it": "boolean - the feature falls on a computed room mode (false when the positions make SBIR likely and the mode is only possible)",
  "explanation": "string - the candidates in a sentence, worded to their grades"
}
```

## Schroeder Frequency

The Schroeder frequency marks the transition from modal to statistical acoustic behavior:

```python
def calculate_schroeder_frequency(rt60_seconds: float, 
                                   volume_m3: float) -> float:
    """
    Calculate Schroeder frequency.
    
    f_s = 2000 × √(RT60 / V)
    
    Below this frequency, room modes dominate.
    Above this frequency, statistical reverberant field dominates.
    """
    return 2000 * (rt60_seconds / volume_m3) ** 0.5
```

Typical values for small rooms: 150-300 Hz. The tools use RT60 = 0.3 s, so a
4 × 3 × 2.5 m room (30 m³) has a Schroeder frequency of 200 Hz whether its
dimensions are given in metres or in feet.

## External References

- Room mode calculation: https://www.roomeqwizard.com/help/help_en-GB/html/modalsim.html
- Acoustic theory: F. Alton Everest, "Master Handbook of Acoustics"
- SBIR: https://www.soundonsound.com/techniques/studio-sos-guide-monitoring-bass
