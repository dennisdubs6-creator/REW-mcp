# Tool: rew_analyze_impulse

Analyzes the impulse response of a stored measurement to detect early reflections.

## MCP Tool Definition

> **Reference**: MCP Tools Specification (Protocol Version 2025-11-25)
> https://modelcontextprotocol.io/specification/2025-11-25/server/tools
>
> The `outputSchema` below is a hand-written guide to the fields. The schema the server declares in `tools/list` is generated from `ImpulseResult` (`src/tools/impulse.ts`); where the two differ, the declared one is right.

```json
{
  "name": "rew_analyze_impulse",
  "title": "Analyze Impulse Response",
  "description": "Analyze impulse response data to detect early reflections, estimate reflection paths, and assess their impact on sound quality. With room_dimensions including speaker and listener positions, each reflection lists the room surfaces whose predicted delay matches it, with the reflection point.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "measurement_id": {
        "type": "string",
        "minLength": 1,
        "description": "ID of a stored measurement with impulse response data (measurement_id, or the REW UUID of a measurement fetched with rew_api_get_measurement)"
      },
      "analysis_options": {
        "type": "object",
        "properties": {
          "max_reflection_time_ms": {
            "type": "number",
            "default": 50,
            "minimum": 10,
            "maximum": 200,
            "description": "Maximum time window for early reflection analysis"
          },
          "reflection_threshold_db": {
            "type": "number",
            "default": -15,
            "minimum": -40,
            "maximum": -3,
            "description": "Minimum level relative to the direct sound for a peak to be reported as a reflection"
          }
        }
      },
      "room_dimensions": {
        "type": "object",
        "description": "The shared room_dimensions input (see analyze-room-modes.md, Room Dimensions Input); with positions, each reflection is matched to the room surfaces whose predicted delay fits it"
      }
    },
    "required": ["measurement_id"]
  },
  "outputSchema": {
    "type": "object",
    "properties": {
      "measurement_id": { "type": "string" },
      "analysis_type": { "type": "string", "const": "impulse_response_analysis" },
      "analysis_confidence": { "type": "string", "enum": ["high", "medium", "low", "uncertain"] },
      "direct_sound": {
        "type": "object",
        "properties": {
          "offset_in_data_ms": { "type": "number", "description": "From the first sample of the data to the peak; not an arrival time" },
          "arrival_time": { "type": "object", "description": "not_measurable, with the reason" },
          "level_db": { "type": "number" },
          "peak_sample_index": { "type": "integer" }
        },
        "required": ["offset_in_data_ms", "arrival_time", "level_db"]
      },
      "early_reflections": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "delay_ms": { "type": "number" },
            "level_relative_db": { "type": "number" },
            "level_absolute_db": { "type": "number" },
            "estimated_path_length_m": { "type": "number" },
            "surface_candidates": {
              "type": "array",
              "description": "Only when speaker and listener positions were used: every room surface whose predicted delay is within 0.58 ms of this reflection, best match first (empty when none is)",
              "items": {
                "type": "object",
                "properties": {
                  "surface": { "type": "string", "enum": ["front_wall", "rear_wall", "left_wall", "right_wall", "floor", "ceiling"] },
                  "predicted_delay_ms": { "type": "number" },
                  "residual_ms": { "type": "number", "description": "Measured minus predicted delay" },
                  "reflection_point": {
                    "type": "object",
                    "description": "Where the predicted reflection meets the surface, in the input's unit",
                    "properties": { "from_left": { "type": "number" }, "from_front": { "type": "number" }, "from_floor": { "type": "number" } }
                  },
                  "unit": { "type": "string", "enum": ["m", "ft"] }
                }
              }
            },
            "likely_source": {
              "type": "object",
              "properties": {
                "surface": { "type": "string" },
                "confidence": { "type": "string", "enum": ["high", "medium", "low", "uncertain"] },
                "reasoning": { "type": "string" }
              }
            },
            "severity": { "type": "string", "enum": ["severe", "significant", "moderate", "minor", "negligible"] },
            "comb_filter_analysis": {
              "type": "object",
              "properties": {
                "affected_frequencies_hz": { "type": "array", "items": { "type": "number" } },
                "first_null_hz": { "type": "number" },
                "pattern": { "type": "string" }
              }
            },
            "suggested_treatment": {
              "type": "object",
              "properties": {
                "action": { "type": "string" },
                "expected_reduction_db": { "type": "string" },
                "confidence": { "type": "string", "enum": ["high", "medium", "low", "uncertain"] }
              }
            }
          },
          "required": ["delay_ms", "level_relative_db", "severity"]
        }
      },
      "reflection_search": {
        "type": "object",
        "description": "How reflections were searched for (see Band-limited measurements)",
        "properties": {
          "method": { "type": "string", "enum": ["samples", "envelope"] },
          "band_limited": { "type": "boolean" },
          "upper_band_edge_hz": { "type": ["number", "null"] },
          "blanking_ms": { "type": "number" },
          "note": { "type": "string" }
        },
        "required": ["method", "band_limited", "blanking_ms"]
      },
      "initial_time_delay_gap": {
        "type": "object",
        "properties": {
          "itd_ms": { "type": "number" },
          "assessment": { "type": "string", "enum": ["excellent", "good", "acceptable", "short", "poor"] },
          "note": { "type": "string" },
          "ideal_minimum_ms": { "type": "number" },
          "impact": { "type": "string" }
        },
        "required": ["itd_ms", "assessment"]
      },
      "reflection_pattern_analysis": {
        "type": "object",
        "properties": {
          "total_early_reflections": { "type": "integer" },
          "significant_reflections": { "type": "integer" },
          "average_level_db": { "type": "number" },
          "reflection_density": { "type": "string", "enum": ["sparse", "moderate", "dense"] }
        }
      },
      "comb_filtering_risk": {
        "type": "object",
        "properties": {
          "level": { "type": "string", "enum": ["severe", "moderate", "low", "minimal"] },
          "primary_concern": {
            "type": "object",
            "description": "Present only when level is severe: the strongest severe reflection",
            "properties": {
              "source": { "type": "string" },
              "first_null_frequency_hz": { "type": "number" },
              "affected_range": { "type": "string" }
            }
          },
          "expected_audible_effect": { "type": "string" }
        },
        "required": ["level"]
      },
      "clarity_metrics": {
        "type": "object",
        "description": "Early to late energy, from the decay above the noise floor (see Clarity Metrics). When it cannot be read: { status: \"not_measurable\", reason }",
        "properties": {
          "status": { "type": "string", "enum": ["measured", "not_measurable"] },
          "c50_db": { "type": "number" },
          "c80_db": { "description": "A number, or { status: \"not_measurable\", reason } when the decay is too close to the noise at 80 ms" },
          "d50_percent": { "type": "number" },
          "assessment": { "type": "string" }
        }
      },
      "summary": {
        "type": "object",
        "properties": {
          "primary_issues": { "type": "array", "items": { "type": "string" } },
          "reflection_quality": { "type": "string", "enum": ["excellent", "good", "acceptable", "needs_improvement", "poor"] },
          "recommended_priority": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "priority": { "type": "integer", "minimum": 1 },
                "issue": { "type": "string" },
                "action": { "type": "string" },
                "impact": { "type": "string" }
              }
            }
          }
        },
        "required": ["reflection_quality"]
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

## REW Impulse Response Data

> **Reference**: REW impulse response documentation
> https://www.roomeqwizard.com/help/help_en-GB/html/impulseresponse.html

### Data Format (from REW IR text export)

```
Impulse Response data saved by REW V5.19
IR is normalised
...
48000 // Peak index
131072 // Response length
2.0833333333333333E-5 // Sample interval (seconds)
-1.0 // Start time (seconds)

<sample values, one per line>
```

### Key Parameters

| Parameter | Description |
|-----------|-------------|
| Peak index | Sample number of direct sound arrival |
| Response length | Total samples in IR |
| Sample interval | 1 / sample_rate |
| Start time | Time offset of first sample |

## Output Specification

```json
{
  "measurement_id": "l_with_ir",
  "analysis_type": "impulse_response_analysis",
  "analysis_confidence": "high",
  
  "direct_sound": {
    "offset_in_data_ms": 1000.0,
    "arrival_time": { "status": "not_measurable", "reason": "..." },
    "level_db": 0.0,
    "peak_sample_index": 48000
  },
  
  "early_reflections": [
    {
      "delay_ms": 2.1,
      "level_relative_db": -8.2,
      "level_absolute_db": -8.2,
      "estimated_path_length_m": 0.72,
      "likely_source": {
        "surface": "Not identified",
        "confidence": "uncertain",
        "reasoning": "The reflection travelled 0.72 m further than the direct sound. Any surface placed to add that much (a desk, a wall, the floor, the ceiling) fits; the path length alone does not tell them apart."
      },
      "severity": "significant",
      "comb_filter_analysis": {
        "affected_frequencies_hz": [238, 714, 1190, 1667, 2143],
        "first_null_hz": 238,
        "pattern": "Nulls at 238 Hz and odd multiples; peaks at 476 Hz multiples"
      },
      "suggested_treatment": {
        "action": "Find the surface with a mirror at the listening position (or a blanket over the desk, then measure again) before treating anything",
        "expected_reduction_db": "The reduction cannot be predicted from this measurement: it depends on the treatment's absorption at these frequencies; re-measure after treating",
        "confidence": "uncertain"
      }
    },
    {
      "delay_ms": 4.8,
      "level_relative_db": -12.5,
      "level_absolute_db": -12.5,
      "estimated_path_length_m": 1.65,
      "likely_source": {
        "surface": "Not identified",
        "confidence": "uncertain",
        "reasoning": "The reflection travelled 1.65 m further than the direct sound. Any surface placed to add that much (a desk, a wall, the floor, the ceiling) fits; the path length alone does not tell them apart."
      },
      "severity": "minor",
      "comb_filter_analysis": {
        "affected_frequencies_hz": [104, 313, 521, 729, 938],
        "first_null_hz": 104,
        "pattern": "Nulls at 104 Hz and odd multiples; peaks at 208 Hz multiples"
      },
      "suggested_treatment": {
        "action": "Monitor - may not require treatment",
        "expected_reduction_db": "The reduction cannot be predicted from this measurement: it depends on the treatment's absorption at these frequencies; re-measure after treating",
        "confidence": "uncertain"
      }
    }
  ],

  "reflection_search": {
    "method": "samples",
    "band_limited": false,
    "upper_band_edge_hz": 18500,
    "blanking_ms": 0.5
  },
  
  "initial_time_delay_gap": {
    "itd_ms": 2.1,
    "assessment": "poor",
    "note": "First reflection too close - may cause imaging issues",
    "ideal_minimum_ms": 20,
    "impact": "May cause imaging issues and coloration"
  },
  
  "reflection_pattern_analysis": {
    "total_early_reflections": 2,
    "significant_reflections": 1,
    "average_level_db": -10.35,
    "reflection_density": "sparse"
  },
  
  "comb_filtering_risk": {
    "level": "moderate",
    "expected_audible_effect": "Mild coloration possible"
  },
  
  "clarity_metrics": {
    "status": "measured",
    "c50_db": 12.5,
    "c80_db": 18.2,
    "d50_percent": 94.7,
    "assessment": "Excellent clarity - well suited for critical listening"
  },
  
  "summary": {
    "primary_issues": [
      "Short ITD gap (2.1 ms)"
    ],
    "reflection_quality": "acceptable",
    "recommended_priority": [
      {
        "priority": 1,
        "issue": "Early reflection at 2.1 ms (-8.2 dB)",
        "action": "Find the surface with a mirror at the listening position (or a blanket over the desk, then measure again) before treating anything",
        "impact": "Reduce comb filtering and improve clarity"
      }
    ]
  },
  "human_judgment_required": true,
  "confidence_limitations": [
    {
      "code": "reflection_source_unconfirmed",
      "detail": "No surface is named for a reflection (speaker and listener positions were not given): its path length alone does not tell a desk from a wall. Find it, for example with a mirror, before treating anything, or pass room_dimensions with positions to match reflections to the room surfaces."
    }
  ]
}
```

`suggested_treatment.action` for a severe or significant reflection is to find
its surface first, as `rew_checkup` says (with positions, see below), otherwise
`Monitor - may not require treatment`. `expected_reduction_db` states no dB
figure: how much treatment lowers a reflection depends on the absorber and its
coverage at the reflection's frequencies, which the impulse response does not
give, so it says the reduction cannot be predicted from this measurement. `recommended_priority` lists up to three severe or
significant reflections, strongest first. `reflection_quality` is `excellent`
with no significant reflection and an excellent ITD gap, `good` with no severe
reflection and an ITD gap better than poor, then `acceptable` (one severe),
`needs_improvement` (two) and `poor` (more).

## Analysis Algorithms

> The sketches below are simplified. For a full-range measurement the tool
> searches peaks of |sample| (not the ETC); for a band-limited one, the Hilbert
> envelope. See [Band-limited measurements](#band-limited-measurements-eg-a-sub).

### Energy Time Curve (ETC) Generation

```python
def generate_etc(ir_samples: list, sample_rate: int) -> tuple:
    """
    Generate Energy Time Curve from impulse response.
    
    ETC = 20 * log10(|Hilbert(IR)|)
    """
    import numpy as np
    from scipy.signal import hilbert
    
    # Get analytic signal via Hilbert transform
    analytic = hilbert(ir_samples)
    envelope = np.abs(analytic)
    
    # Convert to dB, avoid log(0)
    etc_db = 20 * np.log10(envelope + 1e-10)
    
    # Generate time axis
    time_ms = np.arange(len(ir_samples)) / sample_rate * 1000
    
    return time_ms, etc_db
```

### Direct Sound Detection

```python
def find_direct_sound(etc_db: list, time_ms: list,
                      threshold_db: float = -20) -> dict:
    """
    Find the direct sound arrival in the ETC.
    
    Direct sound is the first significant peak.
    """
    # Find first sample above threshold
    for i, level in enumerate(etc_db):
        if level >= threshold_db:
            # Find actual peak in this region
            peak_idx = i
            while peak_idx < len(etc_db) - 1 and etc_db[peak_idx + 1] > etc_db[peak_idx]:
                peak_idx += 1
            
            return {
                'index': peak_idx,
                'time_ms': time_ms[peak_idx],
                'level_db': etc_db[peak_idx]
            }
    
    return None
```

### Reflection Detection

```python
def detect_reflections(etc_db: list, time_ms: list,
                       direct_sound: dict,
                       max_time_ms: float = 50,
                       threshold_db: float = -15) -> list:
    """
    Detect early reflections after direct sound.
    
    Reflections are local maxima within the time window
    that exceed the threshold relative to direct sound.
    """
    reflections = []
    direct_time = direct_sound['time_ms']
    direct_level = direct_sound['level_db']
    
    # Search window: direct sound + 1ms to max_time_ms
    for i in range(len(time_ms)):
        time = time_ms[i]
        delay = time - direct_time
        
        if delay < 0.5:  # blanking_ms of a full-range measurement
            continue
        if delay > max_time_ms:
            break
        
        level = etc_db[i]
        relative_level = level - direct_level
        
        # Check if local maximum
        if i > 0 and i < len(etc_db) - 1:
            if etc_db[i-1] < level > etc_db[i+1]:
                if relative_level >= threshold_db:
                    reflections.append({
                        'delay_ms': round(delay, 1),
                        'level_relative_db': round(relative_level, 1),
                        'index': i
                    })
    
    return reflections
```

### Path Length Estimation

```python
SPEED_OF_SOUND = 343.0  # m/s at 20°C

def estimate_path_length(delay_ms: float) -> float:
    """
    Estimate reflection path length from delay time.
    
    path = (delay / 1000) * speed_of_sound
    
    Note: This is the ADDITIONAL path length beyond the direct path.
    For a single reflection, total path = direct_path + extra_path.
    """
    return (delay_ms / 1000) * SPEED_OF_SOUND
```

### Surfaces Without Positions

The extra path length alone cannot tell a desk from a wall: a 1 m longer path
fits a desk, a side wall, the floor and the ceiling. Without usable positions
`likely_source.surface` is therefore `Not identified` with `confidence:
"uncertain"`, and the output carries `reflection_source_unconfirmed`.

### Comb Filter Analysis

For a reflection delayed by `t` seconds, `first_null_hz` is `1 / (2t)` and
`affected_frequencies_hz` lists the first five nulls (odd multiples of
`first_null_hz`) below 20 kHz.

### Clarity Metrics

C50 and C80 are the energy in the first 50 or 80 ms after the peak over the
energy after it, in dB; D50 is the energy in the first 50 ms as a percentage of
the whole. They are read off the same decay curve as the decay times
([analyze-decay.md](analyze-decay.md)): the noise is subtracted, and the
integration stops where the decay meets the noise floor. Summed to the end of a
long response, the noise tail would count as late energy and a dry room would
read as a reverberant one.

A window is measurable when the decay falls at least another 10 dB between the
window's end and the point where it meets the noise floor (or the response
ends), so at most a tenth of the late energy is extrapolated. On synthetic rooms
(0.1-1.5 s, noise at -60 to -30 dB) such figures were within 0.5 dB of the
noise-free ones. Otherwise:

- `clarity_metrics` is `{ "status": "not_measurable", "reason" }` when 50 ms
  fails that test, or no decay stands above the noise;
- `c80_db` alone is `{ "status": "not_measurable", "reason" }` when only 80 ms
  fails it. The assessment then rests on C50, which C80 is never below.

Either adds a `not_measurable` limitation, and `primary_issues` never lists low
clarity from a figure that is not measurable.

### Band-limited measurements (e.g. a sub)

A sub-only (or otherwise band-limited) impulse response rings for several
periods of its own upper band edge; searched sample by sample, those lobes look
like early reflections. The tool therefore estimates the measurement's upper
band edge (the highest frequency within 20 dB of the 1/3-octave-smoothed
spectrum's maximum, from a 200 ms window starting 5 ms before the peak):

- **Full range** (band edge at or above a quarter of Nyquist):
  `reflection_search.method` is `samples`; reflections are local maxima of
  |sample| from 0.5 ms after the direct sound.
- **Band-limited** (band edge below a quarter of Nyquist):
  `reflection_search.method` is `envelope`; reflections are local maxima of
  the Hilbert envelope, levels are relative to the direct sound's envelope
  peak, the blanking period is three periods of the band edge
  (`blanking_ms`, about 21 ms for an 80 Hz sub) and reflections closer than
  one period are merged. Arrivals inside the blanking period cannot be
  separated from the direct sound's own ringing; they show up as peaks and
  nulls in the frequency response instead. `reflection_search.note` and the
  ITD note say so.

## Reflection Severity Classification

Severity depends on level relative to the direct sound and on delay:

| Level (rel. to direct) | Delay | Classification |
|------------------------|-------|----------------|
| > -6 dB | < 10 ms | Severe |
| > -10 dB | < 15 ms | Significant |
| > -12 dB | < 20 ms | Moderate |
| > -15 dB | any | Minor |
| otherwise | | Negligible |

## Initial Time Delay Gap (ITD Gap)

| ITD Gap | Assessment |
|---------|------------|
| ≥ 30 ms | Excellent |
| 20-30 ms | Good |
| 10-20 ms | Acceptable |
| 5-10 ms | Short |
| < 5 ms | Poor |

With no reflection above the threshold in the window, `itd_ms` is
`max_reflection_time_ms` and the assessment is `excellent`.

## External References

- REW Impulse Response: https://www.roomeqwizard.com/help/help_en-GB/html/impulseresponse.html
- REW IR graph: https://www.roomeqwizard.com/help/help_en-GB/html/graph_impulse.html
- ETC analysis: https://www.roomeqwizard.com/help/help_en-GB/html/graph_filtedir.html
- Clarity metrics (ISO 3382): International standard for room acoustics

## Matching Reflections to Room Surfaces

With `room_dimensions` including `positions`, the measured speaker's position
(by its `speaker_id`) and the listener's predict the six first-order
reflections of a rigid rectangular room (the image-source rules are in
[analysis-rules.md, "Speaker and listener positions"](../analysis-rules.md#speaker-and-listener-positions)).
Each detected reflection then gets `surface_candidates`: every surface whose
predicted delay after the direct sound is within 0.58 ms of the measured delay
(0.2 m of path uncertainty), best match first. Absolute timing is not used.

- **Matched:** `likely_source.surface` names the candidates ("Floor or
  ceiling" when their delays tie), with `confidence: "medium"` and each
  reflection point in the reasoning. A severe or significant reflection's
  action is `Add absorption/diffusion at the reflection point on the <surfaces>,
  after confirming it with a mirror`.
- **Unmatched:** `surface_candidates` is empty and `likely_source` says no room
  surface predicts the delay with the given positions, so a nearer object
  (desk, console, stand) or a second-order reflection may cause it
  (`confidence: "low"`). The action is to find that surface with a mirror before
  treating.
- **Labelled:** the output carries `room_positions_used` and the
  `geometry_predicted` limitation in place of `reflection_source_unconfirmed`.
  `expected_reduction_db` is unchanged; nothing about level or treatment gain
  comes from the room model.

A `Combined` measurement, or one whose speaker has no position, gets no
surface, with `reflection_source_unconfirmed` and a `not_analysed` limitation
that says why.

```json
{
  "delay_ms": 2.42,
  "level_relative_db": -4.0,
  "severity": "severe",
  "surface_candidates": [
    {
      "surface": "left_wall",
      "predicted_delay_ms": 2.415,
      "residual_ms": 0.002,
      "reflection_point": { "from_left": 0, "from_front": 2, "from_floor": 1.5 },
      "unit": "m"
    }
  ],
  "likely_source": {
    "surface": "Left wall",
    "confidence": "medium",
    "reasoning": "Measured 2.42 ms after the direct sound; the given positions predict the left wall at 2.42 ms (reflection point from_left 0.00, from_front 2.00, from_floor 1.50 m). A prediction from a rigid rectangular room: confirm with a mirror at the reflection point before treating it."
  },
  "suggested_treatment": {
    "action": "Add absorption/diffusion at the reflection point on the left wall, after confirming it with a mirror",
    "expected_reduction_db": "The reduction cannot be predicted from this measurement: it depends on the treatment's absorption at these frequencies; re-measure after treating",
    "confidence": "medium"
  }
}
```
