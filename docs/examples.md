# Usage Examples

This document provides example LLM interaction patterns and expected MCP server responses.

---

## Example 1: Basic Measurement Ingestion

### User Intent
"Load my pre-GLM measurement for the left speaker"

### LLM Tool Call

```json
{
  "tool": "rew_ingest_measurement",
  "arguments": {
    "file_contents": "* Measurement data saved by REW V5.31\n* Source: Measurement 1\n...",
    "metadata": {
      "speaker_id": "L",
      "condition": "pre_glm",
      "mic_position_id": "listening_position_1",
      "notes": "Left speaker, no GLM, default placement"
    }
  }
}
```

### MCP Server Response

```json
{
  "measurement_id": "l_pre_glm",
  "summary": {
    "data_type": "frequency_response",
    "frequency_range_hz": [20, 19897],
    "data_points": 479,
    "points_per_octave": 48,
    "has_phase_data": true,
    "has_impulse_data": false,
    "overall_level_db": 75.4
  },
  "quick_stats": {
    "bass_avg_db": 76.1,
    "midrange_avg_db": 75.1,
    "treble_avg_db": 75.0,
    "range_20_200hz_db": 16.3,
    "range_200_2000hz_db": 0.4,
    "range_2000_20000hz_db": 0.0
  },
  "data_quality": { "confidence": "high", "warnings": [] },
  "parsed_file_metadata": { "measurement_name": "Measurement 1" }
}
```

---

## Example 2: Pre-GLM vs Post-GLM Comparison

### User Intent
"Compare my pre-GLM and post-GLM measurements and tell me what GLM fixed"

### LLM Tool Calls (Sequential)

**Step 1**: Compare measurements

```json
{
  "tool": "rew_compare_measurements",
  "arguments": {
    "measurement_ids": ["l_pre_glm", "l_post_glm"],
    "comparison_type": "before_after"
  }
}
```

**Response**:

```json
{
  "comparison_id": "comp_1795969154934_1",
  "comparison_type": "before_after",
  "measurements_compared": [
    { "id": "l_pre_glm", "role": "reference", "condition": "pre_glm" },
    { "id": "l_post_glm", "role": "comparison", "condition": "post_glm" }
  ],
  "frequency_band_analysis": [
    {
      "band_name": "Deep Bass",
      "frequency_range_hz": [20, 60],
      "reference_avg_db": 76.0,
      "reference_range_db": 6.7,
      "comparison_avg_db": 75.1,
      "comparison_range_db": 1.3,
      "level_delta_db": -0.9,
      "range_delta_db": -5.5,
      "assessment": "improved",
      "assessment_reason": "Range reduced by 5.5 dB - significantly smoother response"
    },
    {
      "band_name": "Bass",
      "frequency_range_hz": [60, 200],
      "reference_avg_db": 76.2,
      "reference_range_db": 16.3,
      "comparison_avg_db": 73.9,
      "comparison_range_db": 11.6,
      "level_delta_db": -2.3,
      "range_delta_db": -4.7,
      "assessment": "improved",
      "assessment_reason": "Range reduced by 4.7 dB - significantly smoother response"
    }
  ],
  "overall_assessment": {
    "verdict": "improved",
    "confidence": "high",
    "summary": { "bands_improved": 2, "bands_regressed": 0, "bands_unchanged": 4 }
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

**Step 2**: Interpret with GLM context

```json
{
  "tool": "rew_interpret_with_glm_context",
  "arguments": {
    "comparison_id": "comp_1795969154934_1"
  }
}
```

**Response**:

Abridged (`glm_behavior_notes`, `detected_issues` and each beyond-scope issue's `recommended_solutions` and `causes` omitted):

```json
{
  "interpretation_type": "pre_post_glm_comparison",
  "glm_version": "unknown",
  "analysis_confidence": "high",
  "glm_effectiveness_assessment": {
    "overall": "good",
    "score": 77,
    "peaks_scored": 2,
    "confidence": "medium"
  },
  "corrections_successfully_applied": [
    {
      "issue": "Peak at 125 Hz",
      "pre_severity": "moderate",
      "pre_deviation_db": 6.1,
      "post_severity": "negligible",
      "post_deviation_db": 1.3,
      "glm_action": "Reduced, consistent with a GLM cut filter",
      "effectiveness": "highly_effective",
      "explanation": "Peak reduced from 6.1 dB to 1.3 dB (78% of its height) (no peak detected there after GLM; level read from the post-GLM measurement at 125 Hz)"
    }
  ],
  "issues_beyond_glm_scope": [
    {
      "issue": "Deep null at 80 Hz",
      "severity": "significant",
      "measured_depth_db": 10.5,
      "why_glm_cannot_fix": {
        "reason": "deep_null_not_boosted",
        "explanation": "GLM corrects mainly with cuts and does not boost deep nulls: filling one would need excessive boost. Move the speaker or listening position, or treat the room."
      }
    }
  ],
  "residual_issues_assessment": [],
  "overall_verdict": {
    "glm_calibration_quality": "adequate",
    "remaining_issues_summary": [
      "1 deep null(s) beyond GLM scope (GLM does not boost deep nulls)",
      "Elevated bass range (11.6 dB in 20-200 Hz)"
    ],
    "system_readiness": "needs_attention",
    "primary_recommendation": "Reposition speakers or listening position to reduce deep nulls, which GLM does not boost"
  },
  "human_judgment_required": true,
  "confidence_limitations": [
    {
      "code": "single_measurement_position",
      "detail": "Based on one microphone position (l_post_glm): below the transition frequency the response changes from seat to seat, so what holds here may not hold a short distance away. A spatial average of several positions (rew_average_measurements) shows what is consistent."
    },
    {
      "code": "causes_not_confirmed",
      "detail": "No cause is confirmed for 1 of 1 peak(s)/null(s): every candidate is graded only 'possible' (speaker and listener positions were not given). Treat the causes as hypotheses to test by changing one thing and re-measuring."
    }
  ]
}
```

---

## Example 3: Room Mode Analysis

### User Intent
"Analyze my room modes and tell me what's causing the problems"

### LLM Tool Call

```json
{
  "tool": "rew_analyze_room_modes",
  "arguments": {
    "measurement_id": "l_pre_glm",
    "room_dimensions": {
      "length": 5.2,
      "width": 3.8,
      "height": 2.6,
      "unit": "m"
    }
  }
}
```

### MCP Server Response

```json
{
  "measurement_id": "l_pre_glm",
  "analysis_type": "room_mode_analysis",
  "analysis_confidence": "high",
  "detected_issues": {
    "frequency_range_hz": [20, 300],
    "thresholds": { "peak_db": 3, "null_db": -3 },
    "issues": [
      { "kind": "peak", "frequency_hz": 66, "magnitude_db": 8.7, "q_factor": 7.2, "severity": "moderate" },
      { "kind": "null", "frequency_hz": 82, "magnitude_db": 12.4, "q_factor": 9.1, "severity": "significant" },
      { "kind": "peak", "frequency_hz": 132, "magnitude_db": 5.4, "q_factor": 5.8, "severity": "minor" }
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
      "frequency_hz": 132,
      "level_db": 79.0,
      "deviation_db": 5.4,
      "q_factor": 5.8,
      "mode_correlation_assessment": {
        "status": "not_informative",
        "tolerance_percent": 3,
        "nearest_mode_hz": 131.92,
        "chance_match_probability": 0.24
      },
      "severity": "minor",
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
      "mode_correlation_assessment": {
        "status": "no_mode_nearby",
        "tolerance_percent": 3,
        "candidate_modes_in_octave": 10,
        "explanation": "No axial or low-order tangential room mode within ±3% of 82.0 Hz."
      },
      "causes": {
        "transition_frequency_hz": 152.8,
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
    }
  ],
  "theoretical_room_modes": [
    { "frequency_hz": 33.0, "mode_type": "axial", "dimension": "Length", "order": 1, "detected_in_measurement": false },
    { "frequency_hz": 45.1, "mode_type": "axial", "dimension": "Width", "order": 1, "detected_in_measurement": false },
    { "frequency_hz": 65.96, "mode_type": "axial", "dimension": "Length", "order": 2, "detected_in_measurement": true, "matched_peak_hz": 66 },
    { "frequency_hz": 65.96, "mode_type": "axial", "dimension": "Height", "order": 1, "detected_in_measurement": true, "matched_peak_hz": 66 }
  ],
  "mode_distribution_assessment": {
    "mode_spacing_quality": "poor",
    "problematic_clusters": [
      { "frequencies_hz": [65.96, 65.96], "severity": "moderate" }
    ],
    "mode_gaps": [],
    "coincident_axial_fraction": 0.54,
    "basis": "..."
  },
  "summary": {
    "total_peaks_detected": 2,
    "total_nulls_detected": 1,
    "modes_correlated": 0,
    "correlations_not_informative": 2,
    "primary_issues": ["1 significant null(s) detected"],
    "glm_addressable_issues": 2,
    "placement_sensitive_issues": 1,
    "recommended_priority": [
      {
        "priority": 1,
        "issue": "Null at 82.0 Hz (12.4 dB deep)",
        "action": "Try changing the speaker's distance from nearby walls and the floor, then re-measure to see whether the 82 Hz null moves or gets shallower; possible causes are speaker-boundary interference. Do not boost it with EQ.",
        "reasoning": "The cause of the null at 82 Hz is not determined from this measurement alone. Possible causes: speaker-boundary interference (a boundary about 3.4 ft / 1.05 m from the speaker would produce a null here)."
      }
    ]
  },
  "human_judgment_required": true,
  "confidence_limitations": [
    {
      "code": "single_measurement_position",
      "detail": "Based on one microphone position (l_pre_glm): below the transition frequency the response changes from seat to seat, so what holds here may not hold a short distance away. A spatial average of several positions (rew_average_measurements) shows what is consistent."
    },
    {
      "code": "causes_not_confirmed",
      "detail": "No cause is confirmed for 3 of 3 peak(s)/null(s): every candidate is graded only 'possible' (speaker and listener positions were not given). Treat the causes as hypotheses to test by changing one thing and re-measuring."
    },
    {
      "code": "mode_correlation_not_informative",
      "detail": "Room-mode correlation is not informative for 2 peak(s)/null(s): the room's modes are so dense there that a match is likely by chance."
    }
  ]
}
```

Each peak and null carries `causes`: a list of candidate causes, each graded `likely` or `possible` from the evidence given, never one asserted cause (docs/analysis-rules.md, "Cause attribution"). The peaks' `causes` are omitted above. With room dimensions the transition frequency is the room's Schroeder frequency; without them it is 300 Hz and `confidence_limitations` says so.

---

## Example 4: Placement Comparison

### User Intent
"I moved the speakers - compare the old and new positions"

### LLM Tool Calls

```json
{
  "tool": "rew_compare_measurements",
  "arguments": {
    "measurement_ids": ["l_placement_a", "l_placement_b"],
    "comparison_type": "placement_comparison"
  }
}
```

### MCP Server Response

The response has the same shape as any comparison: per-band level and range changes of the second measurement against the first, and an overall verdict. It does not name a better placement or track individual peaks and nulls; for what happened to a specific feature, use `rew_optimize_room` (`validate_adjustment`, or `check_progress` with `pre_measurement_id`). Abridged to two bands:

```json
{
  "comparison_id": "comp_1795969154938_2",
  "comparison_type": "placement_comparison",
  "measurements_compared": [
    { "id": "l_placement_a", "role": "reference", "condition": "placement_A" },
    { "id": "l_placement_b", "role": "comparison", "condition": "placement_B" }
  ],
  "frequency_band_analysis": [
    {
      "band_name": "Deep Bass",
      "frequency_range_hz": [20, 60],
      "reference_avg_db": 75.7,
      "reference_range_db": 4.4,
      "comparison_avg_db": 76.1,
      "comparison_range_db": 6.4,
      "level_delta_db": 0.4,
      "range_delta_db": 2.0,
      "assessment": "slightly_regressed",
      "assessment_reason": "Range increased by 2.0 dB"
    },
    {
      "band_name": "Bass",
      "frequency_range_hz": [60, 200],
      "reference_avg_db": 72.8,
      "reference_range_db": 18.0,
      "comparison_avg_db": 74.6,
      "comparison_range_db": 12.9,
      "level_delta_db": 1.8,
      "range_delta_db": -5.1,
      "assessment": "improved",
      "assessment_reason": "Range reduced by 5.1 dB - significantly smoother response"
    }
  ],
  "overall_assessment": {
    "verdict": "mixed",
    "confidence": "high",
    "summary": { "bands_improved": 1, "bands_regressed": 1, "bands_unchanged": 4 }
  },
  "analysis_confidence": "high",
  "analysis_limitations": [
    "Based on one microphone position (l_placement_b): below the transition frequency the response changes from seat to seat, so what holds here may not hold a short distance away. A spatial average of several positions (rew_average_measurements) shows what is consistent."
  ],
  "human_judgment_required": true,
  "confidence_limitations": [
    {
      "code": "single_measurement_position",
      "detail": "Based on one microphone position (l_placement_b): below the transition frequency the response changes from seat to seat, so what holds here may not hold a short distance away. A spatial average of several positions (rew_average_measurements) shows what is consistent."
    }
  ]
}
```

---

## Example 5: Early Reflection Analysis

### User Intent
"Check for problematic early reflections"

### LLM Tool Call

```json
{
  "tool": "rew_analyze_impulse",
  "arguments": {
    "measurement_id": "l_with_ir"
  }
}
```

### MCP Server Response

Illustrative values for a response with two strong early reflections (the second reflection's comb-filter and treatment fields omitted):

```json
{
  "measurement_id": "l_with_ir",
  "analysis_type": "impulse_response_analysis",
  "analysis_confidence": "high",
  "direct_sound": {
    "offset_in_data_ms": 10,
    "arrival_time": { "status": "not_measurable", "reason": "..." },
    "level_db": 0.0,
    "peak_sample_index": 480
  },
  "reflection_search": {
    "method": "samples",
    "band_limited": false,
    "upper_band_edge_hz": 22988,
    "blanking_ms": 0.5
  },
  "early_reflections": [
    {
      "delay_ms": 2.1,
      "level_relative_db": -6.7,
      "level_absolute_db": -6.7,
      "estimated_path_length_m": 0.72,
      "severity": "significant",
      "likely_source": {
        "surface": "Not identified",
        "confidence": "uncertain",
        "reasoning": "The reflection travelled 0.72 m further than the direct sound. Any surface placed to add that much (a desk, a wall, the floor, the ceiling) fits; the path length alone does not tell them apart."
      },
      "comb_filter_analysis": {
        "affected_frequencies_hz": [238, 713, 1188, 1663, 2139],
        "first_null_hz": 238,
        "pattern": "Nulls at 238 Hz and odd multiples; peaks at 475 Hz multiples"
      },
      "suggested_treatment": {
        "action": "Find the surface with a mirror at the listening position (or a blanket over the desk, then measure again) before treating anything",
        "expected_reduction_db": "The reduction cannot be predicted from this measurement: it depends on the treatment's absorption at these frequencies; re-measure after treating",
        "confidence": "uncertain"
      }
    },
    {
      "delay_ms": 4.5,
      "level_relative_db": -9.4,
      "level_absolute_db": -9.4,
      "estimated_path_length_m": 1.54,
      "severity": "significant",
      "likely_source": {
        "surface": "Not identified",
        "confidence": "uncertain",
        "reasoning": "The reflection travelled 1.54 m further than the direct sound. Any surface placed to add that much (a desk, a wall, the floor, the ceiling) fits; the path length alone does not tell them apart."
      }
    }
  ],
  "initial_time_delay_gap": {
    "itd_ms": 2.1,
    "assessment": "poor",
    "note": "First reflection too close - may cause imaging issues",
    "ideal_minimum_ms": 20,
    "impact": "May cause imaging issues and coloration"
  },
  "reflection_pattern_analysis": {
    "total_early_reflections": 2,
    "significant_reflections": 2,
    "average_level_db": -8.1,
    "reflection_density": "sparse"
  },
  "comb_filtering_risk": {
    "level": "moderate",
    "expected_audible_effect": "Mild coloration possible"
  },
  "clarity_metrics": {
    "status": "measured",
    "c50_db": 8.5,
    "c80_db": 14.4,
    "d50_percent": 87.7,
    "assessment": "Excellent clarity - well suited for critical listening"
  },
  "summary": {
    "primary_issues": ["Short ITD gap (2.1 ms)"],
    "reflection_quality": "acceptable",
    "recommended_priority": [
      {
        "priority": 1,
        "issue": "Early reflection at 2.1 ms (-6.7 dB)",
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

---

## Example 6: Decay Analysis

### User Intent
"My bass sounds boomy - check the decay"

### LLM Tool Call

```json
{
  "tool": "rew_analyze_decay",
  "arguments": {
    "measurement_id": "l_with_ir",
    "frequency_range_hz": [30, 200]
  }
}
```

### MCP Server Response

Illustrative values; abridged (cause and GLM text fields such as `possible_causes`, `glm_impact` and `dominant_problem`, and all but one recommendation, omitted). Decay times are T30 (or T20) from the impulse response, computed only above the measured noise floor; a frequency with too little decay range is listed under `not_measurable_frequencies` with its reason instead of being given a value.

```json
{
  "measurement_id": "l_with_ir",
  "analysis_type": "decay_analysis",
  "analysis_confidence": "high",
  "frequency_range_analyzed_hz": [30, 200],
  "decay_data": {
    "source": "impulse_response",
    "mode": "schroeder_integration_truncated_at_noise_floor"
  },
  "noise_floor": {
    "status": "measured",
    "level_db": -79.8,
    "truncation_time_ms": 956.4
  },
  "peak_correlation": { "status": "assessed", "peaks_considered": 2 },
  "problematic_frequencies": [
    {
      "frequency_hz": 63,
      "t60_seconds": 0.72,
      "method": "t30",
      "usable_decay_db": 52.3,
      "confidence": "high",
      "severity": "significant",
      "threshold_seconds": 0.4,
      "excess_seconds": 0.32,
      "decay_character": "very_long_decay",
      "correlated_peak": {
        "frequency_hz": 63,
        "deviation_db": 7.8,
        "correlation_confidence": "high"
      }
    }
  ],
  "acceptable_frequencies": [
    {
      "frequency_hz": 100,
      "t60_seconds": 0.32,
      "assessment": "Acceptable",
      "method": "t30",
      "usable_decay_db": 48.1,
      "confidence": "high"
    }
  ],
  "not_measurable_frequencies": [
    {
      "frequency_hz": 31.5,
      "reason": "Only 18.2 dB of decay above the noise floor at 32 Hz; T20 needs 25 dB and T30 35 dB"
    }
  ],
  "frequency_band_summary": [
    {
      "band": "Bass",
      "range_hz": [60, 200],
      "avg_t60_seconds": 0.52,
      "assessment": "Needs improvement",
      "target_t60_seconds": 0.3
    }
  ],
  "overall_assessment": {
    "quality": "needs_improvement",
    "primary_issue_hz": 63,
    "average_bass_t60_seconds": 0.52
  },
  "recommendations": [
    {
      "priority": 1,
      "target_frequency_hz": 63,
      "action": "Add bass trapping or repositioning",
      "type": "acoustic_treatment",
      "expected_improvement": "Reduce T60 from 0.72s to ~0.40s",
      "confidence": "high"
    }
  ],
  "human_judgment_required": true,
  "confidence_limitations": [
    {
      "code": "single_measurement_position",
      "detail": "Based on one microphone position (l_with_ir): below the transition frequency the response changes from seat to seat, so what holds here may not hold a short distance away. A spatial average of several positions (rew_average_measurements) shows what is consistent."
    },
    {
      "code": "decay_not_measurable",
      "detail": "No decay time at 1 of 12 analysed frequencies (32 Hz); for example: Only 18.2 dB of decay above the noise floor at 32 Hz; T20 needs 25 dB and T30 35 dB"
    }
  ]
}
```

---

## Response Structure Summary

A successful tool call returns the tool's result object as JSON text (the shapes above). The analysis tools also return it as `structuredContent` and declare its `outputSchema` in `tools/list` (docs/architecture.md, "Protocol"). Analysis tools carry `analysis_type` and `analysis_confidence`, and most carry a `recommendations` or `summary` block.

Every advice-producing tool (`rew_analyze_room`, `rew_optimize_room` in all three actions, `rew_analyze_room_modes`, `rew_analyze_decay`, `rew_analyze_impulse`, `rew_interpret_with_glm_context`, `rew_compare_to_target`, `rew_compare_measurements`) also carries two guardrail fields (docs/guardrails.md):

- `human_judgment_required: true`: the output is advice for a person to weigh, never a decision;
- `confidence_limitations`: `{ code, detail }` entries for what was missing or weak in this call (resolution below 24 points per octave, one microphone position, no room dimensions, causes graded only `possible`, no phase data, criteria not measured, an assumed sample rate, decay not measurable, GLM post-only heuristics, and so on). They are derived from the call, not a fixed list: a fully specified call lists few or none, a sparse one more. Relay them with the advice.

A failed call is marked `isError: true`, has no `structuredContent`, and returns:

```json
{
  "status": "error",
  "error_type": "measurement_not_found",
  "message": "string",
  "suggestion": "string (optional)",
  "details": "object (optional): e.g. a failed connect's diagnostics, or a REW action's own report"
}
```

A REW action that did not succeed (a refused sweep, a setting REW would not take) is an error too: `error_type` is `action_failed`, or `license_error` when REW asks for a Pro licence, and `details` holds the tool's report with `success: false`. A tool name the server does not have is a JSON-RPC error, not a result.

The LLM is responsible for:
1. Explaining these results in natural language
2. Prioritizing recommendations based on user context
3. Asking clarifying questions if needed
4. Suggesting next measurement steps
