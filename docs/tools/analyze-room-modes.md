# Tool: rew_analyze_room_modes

Detects peaks, nulls, and correlates them with theoretical room modes.

## MCP Tool Definition

> **Reference**: MCP Tools Specification (Protocol Version 2025-06-18)
> https://modelcontextprotocol.io/specification/2025-06-18/server/tools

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
        "description": "ID of the measurement to analyze"
      },
      "room_dimensions_m": {
        "type": "object",
        "properties": {
          "length": { "type": "number", "minimum": 1, "maximum": 100, "description": "Room length in meters" },
          "width": { "type": "number", "minimum": 1, "maximum": 100, "description": "Room width in meters" },
          "height": { "type": "number", "minimum": 1, "maximum": 20, "description": "Room height in meters" }
        },
        "description": "Optional: Room dimensions for theoretical mode calculation"
      },
      "analysis_options": {
        "type": "object",
        "properties": {
          "peak_threshold_db": {
            "type": "number",
            "default": 3.0,
            "minimum": 1.0,
            "maximum": 20.0,
            "description": "Minimum dB above local average to flag as peak (default: the shared detection threshold, see analysis-rules.md)"
          },
          "null_threshold_db": {
            "type": "number",
            "default": -3.0,
            "minimum": -30.0,
            "maximum": -1.0,
            "description": "Minimum dB below local average to flag as null (default: the shared detection threshold, see analysis-rules.md)"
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
    "required": ["measurement_id"]
  },
  "outputSchema": {
    "type": "object",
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
                "q_factor": { "type": "number" },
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
            "q_factor": { "type": "number" },
            "classification": {
              "type": "object",
              "properties": {
                "type": { "type": "string" },
                "confidence": { "type": "string", "enum": ["high", "medium", "low"] },
                "reasoning": { "type": "string" }
              }
            },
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
                "confidence": { "type": "string", "enum": ["high", "medium", "low"], "description": "From chance_match_probability: <=0.04 high, <=0.07 medium, <=0.10 low" }
              }
            },
            "mode_correlation_assessment": {
              "type": "object",
              "description": "Present on every peak when room_dimensions_m is given",
              "properties": {
                "status": { "type": "string", "enum": ["matched", "not_informative", "no_mode_nearby"] },
                "tolerance_percent": { "type": "number", "const": 3 },
                "nearest_mode_hz": { "type": "number" },
                "match_error_percent": { "type": "number" },
                "chance_match_probability": { "type": "number" },
                "candidate_modes_in_octave": { "type": "integer" },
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
            "depth_db": { "type": "number" },
            "q_factor": { "type": "number" },
            "classification": { "type": "object" },
            "severity": { "type": "string", "enum": ["significant", "moderate", "minor", "negligible"] },
            "glm_addressable": { "type": "boolean" },
            "suggested_resolution": { "type": "string" }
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
      "error": { "type": "string" },
      "message": { "type": "string" }
    },
    "required": ["measurement_id", "analysis_type", "analysis_confidence"]
  }
}
```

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
      "depth_db": -12.4,
      "q_factor": 9.1,
      "classification": {
        "type": "sbir",
        "confidence": "medium",
        "reasoning": "Deep narrow null consistent with speaker-boundary interference",
        "estimated_boundary_distance_m": 2.1
      },
      "severity": "significant",
      "glm_addressable": false,
      "suggested_resolution": "placement_adjustment"
    }
  ],
  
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
      "matched_peak_hz": 66,
      "note": "Overlaps with length mode - problematic clustering"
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
    "total_nulls_detected": 1,
    "modes_correlated": 1,
    "correlations_not_informative": 1,
    "primary_issues": [
      "Strong modal buildup at 66 Hz (length + height mode overlap)",
      "Deep SBIR null at 82 Hz"
    ],
    "glm_addressable_issues": 2,
    "placement_sensitive_issues": 1,
    "recommended_priority": [
      {
        "priority": 1,
        "issue": "82 Hz null",
        "action": "Consider speaker or listener repositioning",
        "reasoning": "Cannot be addressed by EQ"
      },
      {
        "priority": 2,
        "issue": "66 Hz mode cluster",
        "action": "GLM will reduce peak; consider bass trapping for decay",
        "reasoning": "Peak addressable, but decay may persist"
      }
    ]
  }
}
```

## Analysis Algorithms

### Peak Detection

```python
def detect_peaks(frequencies: list, spl: list,
                 threshold_db: float = 3.0,
                 window_octaves: float = 0.5) -> list:
    """
    Detect peaks in frequency response.
    
    A peak is a local maximum exceeding threshold above local average.
    """
    peaks = []
    
    for i in range(1, len(frequencies) - 1):
        freq = frequencies[i]
        level = spl[i]
        
        # Check if local maximum
        if spl[i-1] >= level or spl[i+1] >= level:
            continue
        
        # Calculate local average (within window)
        local_avg = calculate_local_average(
            frequencies, spl, freq, window_octaves
        )
        
        deviation = level - local_avg
        
        if deviation >= threshold_db:
            q = estimate_q_factor(frequencies, spl, i)
            peaks.append({
                'frequency_hz': freq,
                'level_db': round(level, 1),
                'deviation_db': round(deviation, 1),
                'q_factor': round(q, 1) if q else None
            })
    
    return peaks


def calculate_local_average(freq: list, spl: list, 
                            center_freq: float, 
                            window_octaves: float) -> float:
    """Calculate average SPL within octave window around center frequency."""
    low_freq = center_freq / (2 ** (window_octaves / 2))
    high_freq = center_freq * (2 ** (window_octaves / 2))
    
    values = [s for f, s in zip(freq, spl) if low_freq <= f <= high_freq]
    return sum(values) / len(values) if values else 0
```

### Null Detection

```python
def detect_nulls(frequencies: list, spl: list,
                 threshold_db: float = -3.0,
                 window_octaves: float = 0.5) -> list:
    """
    Detect nulls (dips) in frequency response.
    
    A null is a local minimum falling below threshold from local average.
    """
    nulls = []
    
    for i in range(1, len(frequencies) - 1):
        freq = frequencies[i]
        level = spl[i]
        
        # Check if local minimum
        if spl[i-1] <= level or spl[i+1] <= level:
            continue
        
        # Calculate local average
        local_avg = calculate_local_average(
            frequencies, spl, freq, window_octaves
        )
        
        deviation = level - local_avg  # Will be negative for nulls
        
        if deviation <= threshold_db:
            q = estimate_q_factor_null(frequencies, spl, i)
            nulls.append({
                'frequency_hz': freq,
                'level_db': round(level, 1),
                'depth_db': round(deviation, 1),
                'q_factor': round(q, 1) if q else None
            })
    
    return nulls
```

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

### SBIR (Speaker-Boundary Interference Response) Detection

```python
def classify_null_as_sbir(null: dict, 
                          speaker_distances: dict = None) -> dict:
    """
    Classify if a null is likely SBIR (speaker-boundary interference).
    
    SBIR occurs at: f = c / (4 × d)
    where d is distance from speaker to boundary.
    """
    SPEED_OF_SOUND = 343.0
    freq = null['frequency_hz']
    
    # Calculate what boundary distance would cause this null
    estimated_distance = SPEED_OF_SOUND / (4 * freq)
    
    # SBIR characteristics:
    # - Deep, narrow nulls (high Q)
    # - Typically 50-150 Hz for typical room setups
    # - Quarter-wave cancellation pattern
    
    is_likely_sbir = (
        null['q_factor'] and null['q_factor'] > 5 and
        null['depth_db'] < -8 and
        50 <= freq <= 200 and
        0.4 <= estimated_distance <= 3.0  # Reasonable room distances
    )
    
    if is_likely_sbir:
        return {
            'type': 'sbir',
            'confidence': 'medium',
            'reasoning': 'Deep narrow null consistent with speaker-boundary interference',
            'estimated_boundary_distance_m': round(estimated_distance, 2)
        }
    
    return {
        'type': 'cancellation',
        'confidence': 'low',
        'reasoning': 'Null may be caused by various interference patterns'
    }
```

## Classification Guidelines

### Peak Classifications

| Q Factor | Depth | Classification | Confidence |
|----------|-------|----------------|------------|
| Q > 8 | > +6 dB | Room mode | High |
| 5 < Q ≤ 8 | > +5 dB | Room mode or boundary | Medium |
| 3 < Q ≤ 5 | > +4 dB | Broad modal region | Medium |
| Q ≤ 3 | Any | Room gain / speaker response | Low |

### Null Classifications

| Q Factor | Depth | Classification | Typical Cause |
|----------|-------|----------------|---------------|
| Q > 8 | < -10 dB | SBIR | Speaker too close to boundary |
| Q > 8 | -6 to -10 dB | Comb filtering | Reflection interference |
| Q ≤ 8 | < -10 dB | Modal null zone | Listener at mode null |
| Any | < -15 dB | Severe cancellation | Multiple sources |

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

Typical values for small rooms: 150-300 Hz.

## External References

- Room mode calculation: https://www.roomeqwizard.com/help/help_en-GB/html/modalsim.html
- Acoustic theory: F. Alton Everest, "Master Handbook of Acoustics"
- SBIR: https://www.soundonsound.com/techniques/studio-sos-guide-monitoring-bass
