# Tool: rew_analyze_decay

Analyzes the impulse response of a stored measurement to identify frequencies with problematic decay times.

## MCP Tool Definition

> **Reference**: MCP Tools Specification (Protocol Version 2025-11-25)
> https://modelcontextprotocol.io/specification/2025-11-25/server/tools
>
> The `outputSchema` below is a hand-written guide to the fields. The schema the server declares in `tools/list` is generated from `DecayResult` (`src/tools/decay.ts`); where the two differ, the declared one is right.

```json
{
  "name": "rew_analyze_decay",
  "title": "Analyze Decay Times",
  "description": "Analyze decay characteristics from impulse response data to identify frequencies with excessive ringing or resonance. Each frequency reports ISO 3382 T30 (or T20 when less decay lies above the noise floor) from a Schroeder curve truncated at the measured noise floor, with confidence from the usable dynamic range and the band's statistical uncertainty. A band is not measurable when no noise floor can be located, when it holds too little decay above the noise, or when its decay is under twice the band filter's own.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "measurement_id": {
        "type": "string",
        "minLength": 1,
        "description": "ID of a stored measurement with impulse response data (measurement_id, or the REW UUID of a measurement fetched with rew_api_get_measurement)"
      },
      "frequency_range_hz": {
        "type": "array",
        "items": { "type": "number", "minimum": 1, "maximum": 2000 },
        "minItems": 2,
        "maxItems": 2,
        "default": [20, 500],
        "description": "Frequency range to analyze [min, max]"
      },
      "decay_threshold_seconds": {
        "type": "number",
        "default": 0.4,
        "minimum": 0.1,
        "maximum": 2.0,
        "description": "T60 threshold above which decay is flagged as problematic"
      }
    },
    "required": ["measurement_id"]
  },
  "outputSchema": {
    "type": "object",
    "properties": {
      "measurement_id": { "type": "string" },
      "analysis_type": { "type": "string", "const": "decay_analysis" },
      "analysis_confidence": { "type": "string", "enum": ["high", "medium", "low", "uncertain"] },
      "frequency_range_analyzed_hz": {
        "type": "array",
        "items": { "type": "number" },
        "minItems": 2,
        "maxItems": 2
      },
      "decay_data": {
        "type": "object",
        "properties": {
          "source": { "type": "string", "enum": ["impulse_response", "waterfall", "computed"], "description": "Always impulse_response today" },
          "mode": { "type": "string", "description": "schroeder_integration_truncated_at_noise_floor" }
        }
      },
      "noise_floor": {
        "description": "Broadband noise floor measured at the end of the impulse response, or why none was found",
        "oneOf": [
          {
            "type": "object",
            "properties": {
              "status": { "const": "measured" },
              "level_db": { "type": "number", "description": "Noise RMS relative to the IR peak, dB" },
              "truncation_time_ms": { "type": "number", "description": "Where the broadband decay meets the noise floor, ms after the peak" }
            }
          },
          {
            "type": "object",
            "properties": {
              "status": { "const": "not_measurable" },
              "reason": { "type": "string" }
            }
          }
        ]
      },
      "peak_correlation": {
        "description": "Whether long decays were checked against frequency-response peaks (modal ringing)",
        "oneOf": [
          {
            "type": "object",
            "properties": {
              "status": { "const": "assessed" },
              "peaks_considered": { "type": "integer" }
            }
          },
          {
            "type": "object",
            "properties": {
              "status": { "const": "cannot_assess" },
              "reason": { "type": "string" }
            }
          }
        ]
      },
      "problematic_frequencies": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "frequency_hz": { "type": "number" },
            "t60_seconds": { "type": "number" },
            "method": { "type": "string", "enum": ["t30", "t20"], "description": "Metric the decay time came from" },
            "usable_decay_db": { "type": "number", "description": "Measured decay range above the band's noise floor, dB" },
            "relative_uncertainty": { "type": "number", "description": "Expected scatter of one IR's reading in this band, fraction of t60_seconds (1σ, ISO 3382-2 Annex A)" },
            "confidence": { "type": "string", "enum": ["high", "medium", "low"], "description": "The lower of the confidence from usable_decay_db and from relative_uncertainty" },
            "severity": { "type": "string", "enum": ["significant", "moderate", "minor"] },
            "threshold_seconds": { "type": "number" },
            "excess_seconds": { "type": "number" },
            "decay_character": { "type": "string", "enum": ["long_decay_at_response_peak", "very_long_decay", "extended_decay", "normal_decay"] },
            "correlated_peak": {
              "type": "object",
              "description": "Largest frequency-response peak inside the analysed octave band; absent when there is none or no frequency response",
              "properties": {
                "frequency_hz": { "type": "number" },
                "deviation_db": { "type": "number" },
                "correlation_confidence": { "type": "string", "enum": ["high", "medium"] }
              }
            },
            "possible_causes": { "type": "array", "description": "room_mode (below 300 Hz) and insufficient_absorption, each graded possible with its evidence; a decay time confirms neither" },
            "glm_impact": { "type": "string" }
          },
          "required": ["frequency_hz", "t60_seconds", "severity"]
        }
      },
      "acceptable_frequencies": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "frequency_hz": { "type": "number" },
            "t60_seconds": { "type": "number" },
            "assessment": { "type": "string" },
            "method": { "type": "string", "enum": ["t30", "t20"] },
            "usable_decay_db": { "type": "number" },
            "relative_uncertainty": { "type": "number" },
            "confidence": { "type": "string", "enum": ["high", "medium", "low"] }
          }
        }
      },
      "not_measurable_frequencies": {
        "type": "array",
        "description": "Frequencies where no decay time could be measured, each with the reason",
        "items": {
          "type": "object",
          "properties": {
            "frequency_hz": { "type": "number" },
            "reason": { "type": "string" }
          }
        }
      },
      "frequency_band_summary": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "band": { "type": "string" },
            "range_hz": { "type": "array", "items": { "type": "number" }, "minItems": 2, "maxItems": 2 },
            "avg_t60_seconds": { "type": ["number", "null"], "description": "Mean of the measured decay times; null (assessment 'Not measurable') when none was measurable" },
            "assessment": { "type": "string" },
            "target_t60_seconds": { "type": "number" }
          }
        }
      },
      "overall_assessment": {
        "type": "object",
        "properties": {
          "quality": { "type": "string", "enum": ["good", "acceptable", "needs_improvement", "poor", "not_measurable"] },
          "primary_issue_hz": { "type": "number" },
          "dominant_problem": { "type": "string" },
          "average_bass_t60_seconds": { "type": ["number", "null"] }
        },
        "required": ["quality"]
      },
      "recommendations": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "priority": { "type": "integer", "minimum": 1 },
            "target_frequency_hz": { "type": "number" },
            "action": { "type": "string" },
            "type": { "type": "string" },
            "expected_improvement": { "type": "string" },
            "confidence": { "type": "string", "enum": ["high", "medium", "low"], "description": "The target frequency's decay confidence" },
            "note": { "type": "string" }
          }
        }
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

## Noise Floor and Usable Decay

Each frequency is analysed in a one-octave band centred on it. The band
filter is a 6th-order Butterworth band-pass run three times over the
time-reversed response ("reverse filtering"), with each pass widened so the
cascade is 3 dB down at the octave edges. Run backwards, the filter's own
ringing falls before the direct sound instead of adding to the decay, and its
skirts fall 54 dB per octave: a mode one octave below the band's lower edge is
about 79 dB down. The start of the response is padded so none of the band's
energy is lost, and the end where the filter has not settled is dropped.

The band's Schroeder decay curve is integrated only over the part of the
response above its noise floor:

1. The noise floor and the point where the decay meets it are found with
   Lundeby's iterative method (Lundeby et al., 1995): the squared response is
   averaged in intervals, the noise is estimated from the tail past the
   crossing point (at least the last 10 % of the IR), and the late decay just
   above the noise is fitted. The fit starts at least 5 dB below the peak, so a
   direct sound is not part of it, and its range is placed with the previous
   iteration's line, so one dipping interval does not end it.
2. The mean noise energy is subtracted, integration stops at the crossing
   point, and the decay beyond it is extrapolated from the late-decay fit
   (tail compensation).
3. The search fails closed. A floor is accepted only when the late decay can
   be fitted, meets the noise after it starts, and the region past the
   crossing is stationary. An IR is "still decaying" (noise-free or cut short)
   only when the fit meets the level of its last part inside that part and
   that part keeps falling at the fitted rate, or the fit meets it only after
   the IR ends; it is then integrated to its end. Anything else is no floor
   found, and the band is not measurable: nothing is integrated to the end.

`usable_decay_db` is the measured drop of the decay from its start to the
crossing point (or to the end of an IR still decaying there). It leaves out
the energy of a direct sound standing more than 3 dB above the extended late
decay, and is at most 3 dB above the fit's own range (the fitted level at the
peak minus the noise level). When the noise level rests on fewer than 20
independent samples (band width × duration of the noise region, as in a narrow
low band of a short IR), `usable_decay_db` is lowered by two standard
deviations of that level.

The band's decay time is T30 when the usable decay is at least 35 dB, otherwise
T20 when it is at least 25 dB; below 25 dB the frequency is not measurable.

Confidence is the lower of two:

- from the usable decay: `high` from 45 dB (ISO 3382-1's 10 dB margin below
  T30's -35 dB limit), `medium` from 35 dB, `low` from 25 dB;
- from `relative_uncertainty`, how far one IR's reading scatters in the band
  (ISO 3382-2:2008 Annex A, one IR counted as 10 averaged decays):
  σ(T30)/T = 0.55·√(1.052/(B·T)), σ(T20)/T = 0.88·√(1.19/(B·T)), with B the
  band width in Hz. `high` up to 7.5 %, `medium` up to 10 % (a reading 30 % off
  is then a three-sigma event), otherwise `low`. A 0.3 s room is `low` at
  125 Hz and below, however quiet the measurement.

`analysis_confidence` is the lowest of the measurement's data-quality
confidence and every measured frequency's confidence.

`noise_floor` reports the broadband floor of the whole IR (noise RMS re IR
peak). It is the measured floor, not the Schroeder curve's tail.

**Accuracy.** On synthetic diffuse decays, octave bands from 250 Hz up read
within 5 % on average, and one IR within 5 % at 1 kHz and above. Low bands are
limited by the band's bandwidth × T60 (ISO 3382-2 Annex A): at 31.5 Hz a 0.3 s
room has B·T ≈ 7, so a single IR scatters by roughly ±35 %; the mean over
several IRs is within 20 % at 31.5 Hz and 15 % at 63 Hz. Over 0.3 and 0.6 s
decays with the tail 10–30 dB below the direct sound and noise 25–60 dB below
the peak, no T20 or T30 at `high` or `medium` confidence is more than 30 % from
the true decay. With a 0.20 s decay and a 45 Hz mode ringing for 1.0 s, the
125 and 250 Hz bands read the 0.20 s decay, not the mode.

**Usable decay in narrow bands.** The broadband `usable_decay_db` stays within
1 dB of the true range on those decays. A narrow band's reading scatters by a
few dB around it; where the tail is 30 dB below the direct sound, the direct
sound cannot always be told apart from the start of the decay, and a band can
read up to about 9 dB over the true range. Those readings are T20 at `low`
confidence.

## Long Decay at a Response Peak

`decay_character` describes what was measured and names no cause. It is
`long_decay_at_response_peak` only when the measurement also carries a
frequency response (for example a measurement fetched from the REW API with
both) and the shared peak detection finds a peak inside the analysed octave
band, at a frequency below 200 Hz with T60 above 0.5 s. The peak is reported as
`correlated_peak`. Without a frequency response, `peak_correlation` is
`cannot_assess` with the reason and that character is never reported. A peak in
the band fits a room mode but does not confirm one: `possible_causes` grades it
`possible`.

## Not Measurable

A frequency where no decay time can be computed is listed in
`not_measurable_frequencies` with a reason, and appears in neither
`problematic_frequencies` nor `acceptable_frequencies`. No default time is
substituted. This happens when:

- the frequency is below 20 Hz or above 90% of Nyquist;
- the impulse response is silent (every sample zero, or nothing in the band);
- no noise floor can be located and the decay is not still falling at the
  end of the IR (the reason says so and why: the decay holds less than 10 dB,
  or its fit meets the noise before it starts); nothing is integrated to the
  end and no usable decay is reported;
- the band has less than 25 dB of decay above its noise floor (the reason
  gives the usable range);
- the band's decay is under twice the decay its own filter shows on a
  single-sample pulse (the reason names the band filter and both times): the
  band would read the filter, not the room. A 31.5 Hz band filter reads about
  0.08 s, a 125 Hz one about 0.02 s;
- no decay fit falls between 0.01 s and 10 s (for example an anechoic impulse
  with no room decay).

When no analysed frequency is measurable, `overall_assessment.quality` is
`not_measurable` and `average_bass_t60_seconds` is `null`.

## Waterfall Data

The tool does not read waterfall or spectrogram data; every decay time comes
from the impulse response. `decay_data.source` is always `impulse_response`.

## Output Specification

```json
{
  "measurement_id": "meas_L_pre_glm",
  "analysis_type": "decay_analysis",
  "analysis_confidence": "low",
  "frequency_range_analyzed_hz": [20, 500],
  
  "decay_data": {
    "source": "impulse_response",
    "mode": "schroeder_integration_truncated_at_noise_floor"
  },

  "noise_floor": { "status": "measured", "level_db": -72.4, "truncation_time_ms": 512.0 },
  "peak_correlation": { "status": "assessed", "peaks_considered": 6 },
  
  "problematic_frequencies": [
    {
      "frequency_hz": 63,
      "t60_seconds": 0.72,
      "method": "t30",
      "usable_decay_db": 47.3,
      "relative_uncertainty": 0.1,
      "confidence": "medium",
      "severity": "moderate",
      "threshold_seconds": 0.4,
      "excess_seconds": 0.32,
      "decay_character": "long_decay_at_response_peak",
      "correlated_peak": {
        "frequency_hz": 64.2,
        "deviation_db": 7.8,
        "correlation_confidence": "high"
      },
      "possible_causes": [
        { "cause": "room_mode", "grade": "possible", "evidence": "..." },
        { "cause": "insufficient_absorption", "grade": "possible", "evidence": "..." }
      ],
      "glm_impact": "GLM cannot address decay time - requires physical room treatment"
    },
    {
      "frequency_hz": 125,
      "t60_seconds": 0.52,
      "method": "t20",
      "usable_decay_db": 31.0,
      "relative_uncertainty": 0.142,
      "confidence": "low",
      "severity": "minor",
      "threshold_seconds": 0.4,
      "excess_seconds": 0.12,
      "decay_character": "long_decay_at_response_peak",
      "correlated_peak": {
        "frequency_hz": 118.0,
        "deviation_db": 4.2,
        "correlation_confidence": "medium"
      },
      "possible_causes": [
        { "cause": "room_mode", "grade": "possible", "evidence": "..." },
        { "cause": "insufficient_absorption", "grade": "possible", "evidence": "..." }
      ],
      "glm_impact": "GLM cannot address decay time - requires physical room treatment"
    }
  ],
  
  "acceptable_frequencies": [
    {
      "frequency_hz": 40,
      "t60_seconds": 0.38,
      "assessment": "Acceptable",
      "method": "t30",
      "usable_decay_db": 41.2,
      "relative_uncertainty": 0.172,
      "confidence": "low"
    },
    {
      "frequency_hz": 200,
      "t60_seconds": 0.28,
      "assessment": "Well controlled",
      "method": "t30",
      "usable_decay_db": 52.6,
      "relative_uncertainty": 0.09,
      "confidence": "medium"
    }
  ],

  "not_measurable_frequencies": [
    {
      "frequency_hz": 20,
      "reason": "Only 18.4 dB of decay above the noise floor at 20 Hz; T20 needs 25 dB and T30 35 dB"
    }
  ],
  
  "frequency_band_summary": [
    {
      "band": "Deep Bass",
      "range_hz": [20, 60],
      "avg_t60_seconds": 0.55,
      "assessment": "Needs improvement",
      "target_t60_seconds": 0.35
    },
    {
      "band": "Bass",
      "range_hz": [60, 200],
      "avg_t60_seconds": 0.42,
      "assessment": "Needs improvement",
      "target_t60_seconds": 0.3
    },
    {
      "band": "Low-Mid",
      "range_hz": [200, 500],
      "avg_t60_seconds": 0.27,
      "assessment": "Acceptable",
      "target_t60_seconds": 0.25
    }
  ],
  
  "overall_assessment": {
    "quality": "acceptable",
    "primary_issue_hz": 63,
    "dominant_problem": "0.72 s at 63 Hz, over the 0.40 s threshold",
    "average_bass_t60_seconds": 0.48
  },
  
  "recommendations": [
    {
      "priority": 1,
      "target_frequency_hz": 63,
      "action": "Add absorption that works at 63 Hz (thick or tuned bass traps), then re-measure",
      "type": "acoustic_treatment",
      "expected_improvement": "The reduction cannot be predicted from this measurement: it depends on the absorber, its size and where it goes; re-measure after treating",
      "confidence": "medium",
      "note": "A room mode is possible at this frequency; ..."
    },
    {
      "priority": 2,
      "target_frequency_hz": 125,
      "action": "Add absorption that works at 125 Hz (thick or tuned bass traps), then re-measure",
      "type": "acoustic_treatment",
      "expected_improvement": "The reduction cannot be predicted from this measurement: ...",
      "confidence": "low",
      "note": "A room mode is possible at this frequency; ..."
    }
  ],
  "human_judgment_required": true,
  "confidence_limitations": [
    {
      "code": "single_measurement_position",
      "detail": "Based on one microphone position (meas_L_pre_glm): below the transition frequency the response changes from seat to seat, so what holds here may not hold a short distance away. A spatial average of several positions (rew_average_measurements) shows what is consistent."
    },
    {
      "code": "decay_low_confidence",
      "detail": "Decay at 125 Hz rests on less than 35 dB of usable decay above the noise floor (T20, low confidence); a louder sweep or a quieter room gives more usable range."
    },
    {
      "code": "decay_band_scatter",
      "detail": "Decay at 40 Hz, 125 Hz is low confidence: one impulse response's reading in so narrow a band scatters by more than 10 % (1σ, ISO 3382-2 Annex A); averaging decays from several measurements narrows it."
    }
  ]
}
```

## Analysis Algorithms

### T60 Estimation from Waterfall

> Not implemented: the tool measures decay from the impulse response as described
> in [Noise Floor and Usable Decay](#noise-floor-and-usable-decay). The sketch below
> is kept for a future waterfall source.

```python
def estimate_t60_at_frequency(waterfall: WaterfallData, 
                               target_freq_hz: float) -> dict:
    """
    Estimate T60 (time for 60 dB decay) at a specific frequency.
    
    Uses linear regression on the decay curve.
    If 60 dB decay is not measurable, extrapolates from T30 or T20.
    """
    # Find frequency bin closest to target
    freq_idx = find_nearest_index(waterfall.frequencies_hz, target_freq_hz)
    
    # Extract decay curve at this frequency
    times_ms = waterfall.time_slices_ms
    levels_db = [slice_data[freq_idx] for slice_data in waterfall.levels_db]
    
    # Normalize to initial level
    initial_level = levels_db[0]
    normalized_levels = [l - initial_level for l in levels_db]
    
    # Find usable decay range (above noise floor)
    # Assume noise floor is approximately -60 dB from peak
    noise_floor = -60
    valid_points = [(t, l) for t, l in zip(times_ms, normalized_levels) 
                    if l > noise_floor]
    
    if len(valid_points) < 5:
        return {'t60_seconds': None, 'confidence': 'insufficient_data'}
    
    # Linear regression on dB decay
    times = [p[0] for p in valid_points]
    levels = [p[1] for p in valid_points]
    
    slope, intercept = linear_regression(times, levels)
    
    if slope >= 0:
        return {'t60_seconds': None, 'confidence': 'not_decaying'}
    
    # T60 = time to decay 60 dB
    # slope is dB/ms, so T60 = -60 / slope (in ms)
    t60_ms = -60 / slope
    t60_seconds = t60_ms / 1000
    
    # Also calculate T30 for cross-check
    t30_ms = -30 / slope
    t30_seconds = t30_ms / 1000
    
    # Assess quality of fit
    r_squared = calculate_r_squared(times, levels, slope, intercept)
    confidence = 'high' if r_squared > 0.9 else 'medium' if r_squared > 0.7 else 'low'
    
    return {
        't60_seconds': round(t60_seconds, 2),
        't30_seconds': round(t30_seconds, 2),
        'slope_db_per_second': round(slope * 1000, 1),
        'r_squared': round(r_squared, 3),
        'confidence': confidence
    }
```

### Severity

Severity comes from the excess over `decay_threshold_seconds`: `significant`
from 0.4 s over, `moderate` from 0.2 s, `minor` from 0.1 s. A frequency less
than 0.1 s over the threshold (or under it) is listed in
`acceptable_frequencies` (`Well controlled` below 80 % of the threshold,
otherwise `Acceptable`).

`overall_assessment.quality` is `good` with no problematic frequency,
`acceptable` with none `significant`, `needs_improvement` with one or two
`significant`, `poor` with more, and `not_measurable` when nothing was
measurable.

### Decay Character

```
long_decay_at_response_peak  T60 > 0.5 s, below 200 Hz, and a correlated frequency-response peak
very_long_decay              T60 > 0.8 s
extended_decay               T60 > 0.4 s
normal_decay                 otherwise
```

### Correlated Peak

`correlated_peak` is the largest peak from the shared peak detection within
half an octave of the analysed frequency (the analysed octave band).
`correlation_confidence` is `high` within a sixth of an octave, otherwise
`medium`.

## Target Decay Times

### Small Control Room Standards

| Frequency Range | Target T60 | Acceptable Range |
|-----------------|------------|------------------|
| 20-80 Hz | 0.35-0.45 s | 0.3-0.5 s |
| 80-200 Hz | 0.30-0.40 s | 0.25-0.45 s |
| 200-500 Hz | 0.25-0.35 s | 0.2-0.4 s |
| 500-2000 Hz | 0.20-0.30 s | 0.15-0.35 s |

### Band Summary Targets

`frequency_band_summary` uses these targets, and reports a band as
`Needs improvement` when its mean T60 exceeds the target by more than 30 %:

| Band | Range | Target T60 |
|------|-------|------------|
| Deep Bass | 20-60 Hz | 0.35 s |
| Bass | 60-200 Hz | 0.30 s |
| Low-Mid | 200-500 Hz | 0.25 s |

The table above is general guidance; the tool does not read it.

## Treatment Recommendations

### Bass Trapping Effectiveness

| Trap Type | Effective Range | Depth Required |
|-----------|-----------------|----------------|
| Porous absorber | > 100 Hz | ≥ 10 cm for 100 Hz |
| Membrane trap | 40-100 Hz | Varies by design |
| Helmholtz resonator | Specific frequency | Tuned design |
| Corner bass trap | 40-200 Hz | Large, floor-to-ceiling |

### GLM Limitation Note

From Genelec GLM documentation:
- GLM applies magnitude-only correction
- EQ cannot reduce decay time
- Reducing peak level makes decay less audible but doesn't eliminate it

## External References

- RT60 measurement: https://www.roomeqwizard.com/help/help_en-GB/html/graph_rt60.html
- Waterfall generation: https://www.roomeqwizard.com/help/help_en-GB/html/graph_waterfall.html
- REW API waterfall: https://www.roomeqwizard.com/help/help_en-GB/html/api.html#waterfall
- Acoustic treatment: F. Alton Everest, "Master Handbook of Acoustics"
