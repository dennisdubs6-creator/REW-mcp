# Tool: rew_interpret_with_glm_context

Interprets analysis results through the lens of Genelec GLM behavior and capabilities.

## MCP Tool Definition

> **Reference**: MCP Tools Specification (Protocol Version 2025-11-25)
> https://modelcontextprotocol.io/specification/2025-11-25/server/tools
>
> The `outputSchema` below is a hand-written guide to the fields. The schema the server declares in `tools/list` is generated from `GLMInterpretResult` (`src/tools/glm-interpret.ts`); where the two differ, the declared one is right.

```json
{
  "name": "rew_interpret_with_glm_context",
  "title": "Interpret with GLM Context",
  "description": "Interpret measurement analysis results considering Genelec GLM's capabilities and limitations. Explains what GLM can address, what requires physical solutions, and provides calibration-aware recommendations.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "comparison_id": {
        "type": "string",
        "description": "ID from rew_compare_measurements: its reference is the pre-GLM measurement, its comparison the post-GLM one"
      },
      "measurement_id": {
        "type": "string",
        "description": "Post-GLM measurement to interpret (alternative to comparison_id): measurement_id, or the REW UUID of a measurement fetched with rew_api_get_measurement"
      },
      "pre_measurement_id": {
        "type": "string",
        "description": "Pre-GLM measurement; with measurement_id, runs the pre/post comparison"
      },
      "glm_version": {
        "type": "string",
        "enum": ["glm3", "glm4", "unknown"],
        "default": "unknown",
        "description": "GLM software version if known"
      }
    },
    "additionalProperties": false,
    "anyOf": [
      { "required": ["comparison_id"] },
      { "required": ["measurement_id"] }
    ]
  },
  "outputSchema": {
    "type": "object",
    "properties": {
      "interpretation_type": {
        "type": "string",
        "enum": ["pre_post_glm_comparison", "single_measurement"]
      },
      "glm_version": { "type": "string", "enum": ["glm3", "glm4", "unknown"] },
      "analysis_confidence": { "type": "string", "enum": ["high", "medium", "low", "uncertain"] },
      "glm_effectiveness_assessment": {
        "description": "Computed from the matched pre/post peaks, or not measurable (post-only mode, or no pre-GLM peak to score)",
        "oneOf": [
          {
            "type": "object",
            "properties": {
              "overall": { "type": "string", "enum": ["excellent", "good", "adequate", "limited", "poor"] },
              "score": { "type": "number", "minimum": 0, "maximum": 100, "description": "Mean measured reduction of the scored peaks, % of pre-GLM height" },
              "peaks_scored": { "type": "integer", "description": "Pre-GLM peaks the score is computed from (moved peaks are not scored)" },
              "confidence": { "type": "string", "enum": ["high", "medium", "low"] }
            },
            "required": ["overall", "score", "peaks_scored", "confidence"]
          },
          {
            "type": "object",
            "properties": {
              "status": { "const": "not_measurable" },
              "reason": { "type": "string" }
            },
            "required": ["status", "reason"]
          }
        ]
      },
      "corrections_successfully_applied": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "issue": { "type": "string" },
            "pre_severity": { "type": "string" },
            "pre_deviation_db": { "type": "number" },
            "post_severity": { "type": "string" },
            "post_deviation_db": { "type": "number" },
            "glm_action": { "type": "string" },
            "effectiveness": { "type": "string", "enum": ["highly_effective", "effective", "partially_effective", "minimal_effect"] },
            "explanation": { "type": "string" }
          },
          "required": ["issue", "glm_action", "effectiveness"]
        }
      },
      "issues_beyond_glm_scope": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "issue": { "type": "string" },
            "severity": { "type": "string" },
            "measured_depth_db": { "type": "number", "description": "Null depth below the local baseline, dB (positive)" },
            "why_glm_cannot_fix": {
              "type": "object",
              "properties": {
                "reason": { "type": "string" },
                "explanation": { "type": "string" },
                "reference": { "type": "string", "description": "Only set when the source is listed in docs/references.md" }
              },
              "required": ["reason", "explanation"]
            },
            "recommended_solutions": {
              "type": "array",
              "items": {
                "type": "object",
                "properties": {
                  "type": { "type": "string" },
                  "action": { "type": "string" },
                  "expected_improvement": { "type": "string" },
                  "confidence": { "type": "string", "enum": ["high", "medium", "low"] },
                  "reversible": { "type": "boolean" },
                  "cost": { "type": "string" }
                },
                "required": ["type", "action", "confidence"]
              }
            }
          },
          "required": ["issue", "severity", "why_glm_cannot_fix"]
        }
      },
      "residual_issues_assessment": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "issue": { "type": "string" },
            "residual_deviation_db": { "type": "number" },
            "assessment": { "type": "string", "enum": ["acceptable", "borderline", "concerning"] },
            "within_target": { "type": "boolean" },
            "explanation": { "type": "string" }
          }
        }
      },
      "glm_behavior_notes": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "observation": { "type": "string" },
            "explanation": { "type": "string" },
            "is_expected": { "type": "boolean" }
          },
          "required": ["observation", "explanation", "is_expected"]
        }
      },
      "detected_issues": {
        "type": "object",
        "description": "The shared issue list of the post-GLM measurement in the GLM range (20-500 Hz), the same entries rew_analyze_room reports",
        "properties": {
          "frequency_range_hz": { "type": "array", "items": { "type": "number" } },
          "thresholds": { "type": "object", "properties": { "peak_db": { "type": "number" }, "null_db": { "type": "number" } } },
          "points_per_octave": { "type": "number" },
          "peaks_may_be_missed": { "type": "boolean" },
          "resolution_warning": { "type": "string" },
          "issues": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "kind": { "type": "string", "enum": ["peak", "null"] },
                "frequency_hz": { "type": "number" },
                "magnitude_db": { "type": "number" },
                "q_factor": { "type": ["number", "string"], "description": "A number, or 'undetermined' when the half-depth points are not inside the data" },
                "severity": { "type": "string" }
              }
            }
          }
        }
      },
      "overall_verdict": {
        "type": "object",
        "properties": {
          "glm_calibration_quality": { "type": "string", "enum": ["excellent", "good", "adequate", "limited", "poor"] },
          "remaining_issues_summary": { "type": "array", "items": { "type": "string" } },
          "system_readiness": { "type": "string", "enum": ["ready", "ready_with_caveats", "needs_attention", "not_ready"] },
          "primary_recommendation": { "type": "string" },
          "acceptance_note": { "type": "string" }
        },
        "required": ["glm_calibration_quality", "system_readiness"]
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
    "required": ["interpretation_type", "analysis_confidence", "human_judgment_required", "confidence_limitations"]
  }
}
```

## Genelec GLM Reference

> **Reference**: Genelec GLM Software documentation
> https://www.genelec.com/glm

### GLM Core Principles (from Genelec documentation)

1. **Cut-only correction**: GLM applies cuts, not boosts (with minor exceptions in HF)
2. **Focus on low frequencies**: Primary correction below ~500 Hz
3. **In-room target**: Targets flat in-room response, not anechoic
4. **Conservative approach**: Avoids aggressive correction of deep nulls

## Output Specification

A measurement without a frequency response (an impulse-only import) is refused with `insufficient_data`, whether it is the measurement to interpret or the pre-GLM one: it holds no levels to interpret.

```json
{
  "interpretation_type": "pre_post_glm_comparison",
  "glm_version": "glm4",
  "analysis_confidence": "high",
  
  "glm_effectiveness_assessment": {
    "overall": "good",
    "score": 78,
    "peaks_scored": 2,
    "confidence": "medium"
  },
  
  "corrections_successfully_applied": [
    {
      "issue": "Room mode peak at 63 Hz",
      "pre_severity": "significant",
      "pre_deviation_db": 8.5,
      "post_severity": "minor",
      "post_deviation_db": 2.1,
      "glm_action": "Reduced, consistent with a GLM cut filter",
      "effectiveness": "highly_effective",
      "explanation": "GLM effectively reduced this modal peak by 6.4 dB. This is within GLM's primary operating range and demonstrates typical good correction."
    },
    {
      "issue": "Bass buildup around 125 Hz",
      "pre_severity": "moderate",
      "pre_deviation_db": 5.8,
      "post_severity": "minor",
      "post_deviation_db": 1.9,
      "glm_action": "Reduced, consistent with a GLM cut filter",
      "effectiveness": "effective",
      "explanation": "Broad modal region successfully smoothed. This type of correction is GLM's strength."
    }
  ],
  
  "issues_beyond_glm_scope": [
    {
      "issue": "Deep null at 80 Hz",
      "severity": "significant",
      "measured_depth_db": 12.4,
      "why_glm_cannot_fix": {
        "reason": "deep_null_not_boosted",
        "explanation": "GLM corrects mainly with cuts and does not boost deep nulls: filling one would need excessive boost. Move the speaker or listening position, or treat the room."
      },
      "recommended_solutions": [
        {
          "type": "placement",
          "action": "Reposition speaker or listening position to avoid room mode null",
          "expected_improvement": "Nulls cannot be boosted with EQ, only avoided through repositioning; a position change may make it shallower or move it - re-measure to see",
          "confidence": "medium",
          "reversible": true,
          "cost": "free"
        }
      ]
    }
  ],
  
  "residual_issues_assessment": [
    {
      "issue": "Mild peak at 200 Hz",
      "residual_deviation_db": 2.8,
      "assessment": "acceptable",
      "within_target": true,
      "explanation": "±3 dB deviation is within acceptable range for calibrated systems. GLM intentionally allows small variations to avoid over-processing."
    }
  ],
  
  "glm_behavior_notes": [
    {
      "observation": "Peak at 63 Hz reduced but not eliminated",
      "explanation": "GLM applies conservative correction. Complete elimination might over-correct and cause issues at adjacent frequencies.",
      "is_expected": true
    },
    {
      "observation": "Deep null at 80 Hz unchanged",
      "explanation": "GLM does not boost deep nulls, so they remain. This is by design, not a limitation - boosting deep nulls creates more problems than it solves.",
      "is_expected": true
    }
  ],
  
  "overall_verdict": {
    "glm_calibration_quality": "good",
    "remaining_issues_summary": [
      "Deep null at 80 Hz (requires physical solution)",
      "Minor residual variation (acceptable)"
    ],
    "system_readiness": "ready_with_caveats",
    "primary_recommendation": "Consider speaker or listening position adjustment to address 80 Hz null",
    "acceptance_note": "Current state is acceptable for most work. The 80 Hz null may affect bass accuracy in that specific frequency region."
  },
  "human_judgment_required": true,
  "confidence_limitations": [
    {
      "code": "single_measurement_position",
      "detail": "Based on one microphone position (meas_L_post_glm): below the transition frequency the response changes from seat to seat, so what holds here may not hold a short distance away. A spatial average of several positions (rew_average_measurements) shows what is consistent."
    },
    {
      "code": "causes_not_confirmed",
      "detail": "No cause is confirmed for 1 of 1 peak(s)/null(s): every candidate is graded only 'possible' (speaker and listener positions were not given). Treat the causes as hypotheses to test by changing one thing and re-measuring."
    }
  ]
}
```

## How the pre/post comparison is scored

Pre- and post-GLM peaks and nulls (20–500 Hz) are paired by the shared feature matching used by `rew_optimize_room` validation (`docs/analysis-rules.md`, "Before/after feature matching"): same kind within 1/3 octave; when no post-GLM feature is detected nearby, the post level is read from the measurement at the pre-GLM frequency, never assumed to be 0 dB.

- **Corrections** (`corrections_successfully_applied`): *improved* peaks reduced by at least 50% of their pre-GLM height. `effectiveness` grades the reduction: ≥ 75% highly effective, ≥ 50% effective.
- **Behaviour notes**: partial improvements (≥ 1 dB but < 50%), *unchanged* peaks (< 1 dB change, or twice the measured repeatability when a measurement is an average of repeats, whatever their size), *worsened* peaks, and *moved* peaks (similar height at a different frequency — not credited to GLM; re-measure and reassess).
- **Effectiveness score**: the mean measured reduction, 0–100% of pre-GLM height, over the pre-GLM peaks that did not move. With no peak to score (none detected, or all moved), or in post-only mode, `glm_effectiveness_assessment` is `{ "status": "not_measurable", "reason": "..." }`. No fixed score is ever substituted.
- **Beyond GLM scope**: deep (≥ 10 dB) nulls in the post-GLM measurement.

Post-only mode (`measurement_id` alone) lists no corrections and reports `analysis_confidence: "medium"`.

## GLM Behavior Rules

### What GLM Fixes Well

| Issue | GLM Response | Typical Improvement |
|-------|--------------|---------------------|
| Room mode peaks | Cut filter | Peak reduced; the pre/post comparison measures by how much |
| Broad bass buildup | Broadband cut | Smoother bass; measured by the pre/post comparison |
| Level mismatch L/R | Gain adjustment | Match to ±0.5 dB |
| Subwoofer integration | Level + delay | Improved crossover |
| HF roll-off (minor) | Small boost | ≤3 dB |

### What GLM Cannot Fix

| Issue | Why | Solution |
|-------|-----|----------|
| Deep nulls (>10 dB) | Would require excessive boost | Move speaker/listener |
| Comb filtering | Time-domain problem | Treat reflections |
| SBIR nulls | Cancellation physics | Reposition speaker |
| Modal decay/ringing | EQ affects level, not time | Bass trapping |
| Flutter echo | Time-domain | Diffusion/absorption |

### GLM Decision Logic

> Illustrative sketch, not the tool's code. The tool classifies peaks and nulls
> as described in "How the pre/post comparison is scored".

```python
def interpret_glm_action(issue: dict) -> dict:
    """
    Determine what GLM would do with a given issue.
    """
    issue_type = issue['type']
    severity_db = abs(issue.get('deviation_db', 0))
    
    if issue_type == 'peak':
        if severity_db > 3:
            return {
                'glm_action': 'apply_cut',
                'confidence': 'high'
            }
        else:
            return {
                'glm_action': 'minor_correction_or_ignore',
                'confidence': 'medium'
            }
    
    elif issue_type == 'null':
        if severity_db > 10:  # Deep null
            return {
                'glm_action': 'no_correction',
                'reason': 'Deep null - boosting would cause problems',
                'confidence': 'high'
            }
        elif severity_db > 6:
            return {
                'glm_action': 'minimal_boost_or_none',
                'confidence': 'medium'
            }
        else:
            return {
                'glm_action': 'minor_boost_possible',
                'confidence': 'low'
            }
    
    return {'glm_action': 'unknown', 'confidence': 'low'}
```

## Interpretation Categories

> These categories describe how to read the tool's output. The tool does not
> return objects with these fields; see the Output Specification above.

### Category 1: GLM Success

When a peak is reduced post-GLM:

```json
{
  "category": "glm_success",
  "observation": "Peak at 80 Hz reduced from +8 dB to +2 dB",
  "interpretation": "GLM correctly identified and addressed this room mode",
  "user_action": "None required",
  "confidence": "high"
}
```

### Category 2: Expected GLM Limitation

When a null persists post-GLM:

```json
{
  "category": "expected_limitation",
  "observation": "Null at 63 Hz remains at -12 dB post-GLM",
  "interpretation": "GLM correctly did NOT attempt to boost this null. Boosting deep nulls is counterproductive.",
  "is_glm_failure": false,
  "user_action": "Physical solution required (placement or treatment)",
  "confidence": "high"
}
```

### Category 3: Residual Issue (Acceptable)

When small deviation remains:

```json
{
  "category": "residual_acceptable",
  "observation": "Mild 2.5 dB peak at 125 Hz remains",
  "interpretation": "Within ±3 dB target. GLM intentionally uses conservative correction.",
  "is_problem": false,
  "user_action": "None required - within acceptable tolerance",
  "confidence": "high"
}
```

### Category 4: Physical Problem

When issue is beyond any EQ:

```json
{
  "category": "physical_problem",
  "observation": "Comb filtering pattern from 2ms reflection",
  "interpretation": "This is a reflection-induced time-domain problem. No EQ (including GLM) can address it.",
  "glm_relevance": "none",
  "user_action": "Treat reflecting surface or reposition",
  "confidence": "high"
}
```

## GLM Version Differences

### GLM 3 vs GLM 4

| Feature | GLM 3 | GLM 4 |
|---------|-------|-------|
| Measurement points | Single | Multiple (GRADE) |
| Algorithm | Basic AutoCal | Advanced learning |
| Subwoofer control | Basic | Enhanced |
| User presets | Limited | Extensive |

For MCP server purposes, treat both versions similarly for interpretation - the core physics limitations are the same.

## Validation Against GLM Philosophy

Every interpretation should align with GLM's documented philosophy:

1. **Conservative correction**: GLM doesn't over-correct
2. **Cut-preferred**: Boosts are rare and small
3. **Physics respect**: GLM doesn't fight acoustics
4. **Flat target**: In-room flat, not anechoic flat

If an interpretation suggests GLM "should have" boosted a deep null or eliminated all variation, that interpretation is incorrect.

## External References

- Genelec GLM overview: https://www.genelec.com/glm
- Genelec SAM technology: https://www.genelec.com/sam
- GLM calibration principles: Genelec white papers on room calibration
- "The Limits of EQ": https://www.roomeqwizard.com/help/help_en-GB/html/iseqtheanswer.html
