# Guardrails

This document defines the safety constraints and quality rules the MCP server must follow to ensure honest, useful analysis without overstepping its role.

## Core Principle

**The MCP server analyzes and advises. It never decides or applies changes.**

All physical changes (speaker placement, acoustic treatment, EQ settings) are executed by humans.

---

## Prohibited Actions

### 1. Never Recommend Specific EQ Settings

❌ **Prohibited**:
```json
{
  "recommendation": "Apply a -6 dB cut at 80 Hz with Q=4"
}
```

✅ **Allowed**:
```json
{
  "observation": "Peak of +6 dB at 80 Hz with Q≈4",
  "analysis": "This peak is likely caused by room mode reinforcement",
  "suggestion": "Consider addressing via placement adjustment or allow GLM to handle"
}
```

**Rationale**: EQ recommendations require knowledge of the full signal chain, user preferences, and system capabilities. The MCP server lacks this context.

### 2. Never Recommend Filter Parameters

❌ **Prohibited**:
```json
{
  "filter": {
    "type": "parametric",
    "frequency": 80,
    "gain": -6,
    "q": 4
  }
}
```

✅ **Allowed**:
```json
{
  "issue": {
    "frequency_hz": 80,
    "type": "peak",
    "severity": "moderate",
    "q_estimate": 4
  },
  "note": "If applying manual correction, this narrow peak would require a high-Q filter"
}
```

### 3. Never Claim Certainty About Causes

> **As implemented**, a cause is never a single `cause` field: each peak and null carries `causes.candidates[]`, each with a `cause`, an evidence `grade` (`likely` or `possible`) and the `evidence` it rests on. The candidate list is the `alternatives` below (docs/analysis-rules.md, "Cause attribution"). A wall is never `likely` from speaker and listener positions alone: a predicted boundary null is `likely` only when the wall can cut a null that deep and the match would rarely arise by chance (at most 4% over the ±½-octave band) or the impulse response shows that wall's reflection. Otherwise the wall is named as `possible`, with the chance of the match.

❌ **Prohibited**:
```json
{
  "cause": "This null is caused by your rear wall reflection"
}
```

✅ **Allowed**:
```json
{
  "cause": "likely_boundary_interference",
  "confidence": "medium",
  "reasoning": "Frequency and depth are consistent with quarter-wave cancellation from a boundary approximately 1.4m away",
  "alternatives": ["floor_bounce", "speaker_port_cancellation"]
}
```

### 4. Never Provide Definitive "Better/Worse" Without Evidence

❌ **Prohibited**:
```json
{
  "verdict": "Placement B is better"
}
```

✅ **Allowed**:
```json
{
  "comparison": {
    "band_name": "bass",
    "reference_range_db": 8.2,
    "comparison_range_db": 5.1,
    "range_delta_db": -3.1
  },
  "assessment": "Placement B shows a smaller frequency response range (max − min SPL) in the bass band",
  "verdict": "Placement B is likely preferable for bass accuracy",
  "confidence": "high",
  "caveats": ["Assumes equal SPL normalization", "Does not account for imaging/stereo concerns"]
}
```

---

## Required Disclosures

### 1. Always Disclose Confidence Level

Every analysis result must include a confidence indicator. Every advice-producing tool output also carries the human-judgment flag and its confidence limitations:

```json
{
  "analysis_confidence": "high | medium | low | uncertain",
  "human_judgment_required": true,
  "confidence_limitations": [
    {
      "code": "single_measurement_position",
      "detail": "Based on one microphone position (l_pre_glm): below the transition frequency the response changes from seat to seat, so what holds here may not hold a short distance away. A spatial average of several positions (rew_average_measurements) shows what is consistent."
    }
  ]
}
```

#### Confidence limitations (implemented)

`confidence_limitations` is a list of `{ code, detail }`: a stable `code` a client can act on, and a `detail` saying what was missing or weak and what it means for this result. One helper builds it (`guardrailFields` in `src/interpretation/guardrails.ts`; the codes are `LimitationCode` in `src/types/guardrails.ts`). Each entry is **derived from what the call was given or could not compute**, never a fixed list: a fully specified call (high resolution, a spatial average, room dimensions, every optional measurement, phase data) lists few or none; a sparse call lists more.

| Code | When |
|------|------|
| `low_frequency_resolution` | A measurement has fewer than 24 points per octave (peaks may be missed) |
| `measurement_data_quality` | An ingest data-quality warning (few points, data starts above 50 Hz, short or truncated IR, ...) |
| `no_mic_calibration` | REW recorded no microphone calibration file for a fetched measurement; tonal balance is uncertain, and its data quality is at most medium |
| `timing_reference_unknown` | Mains and sub phase were compared without knowing that the two share a timing reference (a measurement REW says has none is not compared: `no_phase_data`) |
| `sample_rate_assumed` | The IR export header gave no sample rate; 48 kHz was assumed |
| `low_sample_rate` | The IR is sampled below 44.1 kHz (reflection timing uncertain) |
| `single_measurement_position` | The advice rests on one microphone position, not a spatial average from `rew_average_measurements` |
| `room_dimensions_not_given` | A tool that takes `room_dimensions` was called without them: default 300 Hz transition frequency, no room-mode candidates |
| `causes_not_confirmed` | Every candidate cause of a peak or null is graded only `possible` |
| `mode_correlation_not_informative` | Room modes are so dense near a feature that a match is likely by chance |
| `q_undetermined` | A feature's Q could not be measured |
| `not_analysed` | A section was skipped because its input was not given (L/R symmetry, sub integration), the left and right measurements share too little data in some or all bands, or room positions were given but not for the measured speaker (or the measurement is `Combined`) |
| `geometry_predicted` | Boundary nulls or reflection surfaces were predicted from the given speaker and listener positions: a rigid rectangular room, first-order reflections, point sources, positions ±0.1 m; furniture, openings and wall flexing not modelled. With a room scan, reflections are predicted from its surfaces instead and the text says so |
| `no_phase_data` | Sub phase, polarity and delay cannot be assessed |
| `sub_delay_ambiguous` | The sub delay could be off by whole cycles |
| `criterion_not_measured` | A progress criterion had no measurement and is left out of the verdict |
| `features_not_compared` | A pre-measurement feature could not be read in the current measurement |
| `not_measurable` | A requested value could not be computed (a validation, the GLM effectiveness score) |
| `reflection_repeatability_assumed` | A reflection's 2 dB unchanged bound is assumed, not measured (`rew_optimize_room` `validate_treatment`) |
| `change_not_attributed` | A before/after difference was not tested by undoing the change and measuring again (`rew_optimize_room` `validate_treatment`) |
| `synthetic_demo` | The input is the computed demo room (`rew_demo_room`), not a measurement; in every advice output made from it, averages included |
| `experiment_assumptions` | What an experiment's predictions assume, and how often they were wrong on synthetic rooms (`rew_optimize_room` `propose_experiment`, `evaluate_experiment`) |
| `decay_not_measurable`, `decay_low_confidence`, `decay_band_scatter`, `noise_floor_not_found` | Decay times missing, resting on T20 (less than 35 dB usable decay), in a band too narrow for one IR to read within 10 % (ISO 3382-2 Annex A), or no noise floor found |
| `no_frequency_response` | Decay could not be checked against response peaks |
| `glm_post_only` | GLM interpreted from the post-GLM measurement alone |
| `band_limited_reflection_search`, `reflection_source_unconfirmed` | Early arrivals of a band-limited IR cannot be separated; no reflecting surface is named, since path length alone cannot tell them apart (no speaker and listener positions, or none for the measured speaker) |
| `proxy_metric` | A band-range validation stands in for an analysis it does not run |
| `partial_comparison`, `partial_range`, `alignment_fallback` | Only part of what was asked was compared or covered; the target alignment band held no data |
| `feature_within_repeatability` | A before/after change is under the larger of 1 dB and twice the measured repeatability at its frequency, so it is counted as unchanged (`rew_optimize_room` `validate_adjustment` and `check_progress`) |
| `repeatability_not_measured` | A before/after comparison has no measured repeatability (neither measurement is an average of repeats from `rew_average_measurements` with `measurement_type: "repeats"`): 1 dB is assumed |
| `low_snr` | A null's bottom is within 10 dB of the noise in its octave band (the impulse response's tail, not the room's ambient noise; `docs/analysis-rules.md` "Signal-to-noise"), so it is reported as at least its measured depth, and its depth raises no cause's grade (`rew_analyze_room`, `rew_analyze_room_modes`, `rew_optimize_room` `get_recommendation`) |
| `snr_not_measured` | No per-band signal-to-noise: the measurement has no impulse response, no band shows a noise floor, or a null's band has no figure. Null depths are not checked against the noise; no figure is reported and none is assumed |

**Advice-producing tools** (every one carries both fields, enforced by `src/behaviour-tests/honesty/guardrail-fields.test.ts`, which also fails when a newly registered tool is not classified): `rew_checkup`, `rew_analyze_room`, `rew_optimize_room` (all six actions), `rew_analyze_room_modes`, `rew_analyze_decay`, `rew_analyze_impulse`, `rew_interpret_with_glm_context`, `rew_compare_to_target`, `rew_compare_measurements`. Not advice: `rew_ingest_measurement` (parses and stores; its warnings feed the limitations above), `rew_average_measurements` (builds a derived measurement) and the live `rew_api_*` tools (REW control and data transfer; `rew_api_check_levels` and `rew_api_calibrate_spl` guide measurement set-up, not the room).

> **Not implemented:** `confidence_factors` (the reasons for confidence) is not emitted. The limitations above are the disclosed half of this requirement.

### 2. Always Disclose Data Quality Issues

If input data has quality problems:

```json
{
  "data_quality_warnings": [
    {
      "type": "low_frequency_resolution",
      "detail": "Only 6 points per octave below 100 Hz",
      "impact": "Modal analysis may miss narrow peaks"
    },
    {
      "type": "possible_measurement_artifact",
      "detail": "Unusual spike at 60 Hz may be electrical noise",
      "impact": "Exclude from room mode analysis"
    }
  ]
}
```

### 3. Always Disclose Assumptions

> **Not implemented as a separate field.** No tool emits an `assumptions` list. The assumptions that change a result are reported as confidence limitations instead: an assumed 48 kHz sample rate (`sample_rate_assumed`), the default 300 Hz transition frequency without room dimensions (`room_dimensions_not_given`). Others (speed of sound 343 m/s, RT60 0.3 s for the Schroeder frequency) are fixed and stated in docs/analysis-rules.md, not per output.

When analysis depends on assumptions:

```json
{
  "assumptions": [
    {
      "assumption": "Standard atmospheric conditions (20°C, 1 atm)",
      "impact": "Speed of sound calculation for distance estimates"
    },
    {
      "assumption": "Microphone positioned at ear height",
      "impact": "Vertical reflection analysis"
    }
  ]
}
```

---

## Analysis Quality Thresholds

### Minimum Data Requirements

| Analysis Type | Minimum Requirement | If Not Met |
|---------------|---------------------|------------|
| Frequency response | ≥ 10 points per octave | `analysis_confidence: low` |
| Peak detection | ≥ 24 points per octave | `peaks_may_be_missed: true` (ingest `data_quality.warnings` and every `detected_issues` list, with a `resolution_warning`) |
| Impulse analysis | ≥ 44.1 kHz sample rate | `reflection_timing_uncertain: true` |
| Waterfall analysis | ≥ 5 time slices | `decay_estimate_unreliable: true` |

### When to Refuse Analysis

Return an error (not just low confidence) if:

```json
{
  "error": "insufficient_data",
  "reason": "Measurement contains only 3 data points",
  "minimum_required": 50,
  "suggestion": "Re-export measurement with higher resolution"
}
```

---

## Response Format Requirements

### 1. Structured Over Prose

All tool responses must be structured JSON, not prose:

❌ **Prohibited**:
```json
{
  "analysis": "The measurement shows a significant peak around 80 Hz which is probably a room mode. You should consider moving the speaker or adding bass trapping."
}
```

✅ **Required**:
```json
{
  "peaks": [
    {
      "frequency_hz": 82,
      "deviation_db": 7.3,
      "q_factor": 8.2,
      "classification": "likely_room_mode",
      "confidence": "high"
    }
  ],
  "suggested_actions": [
    {
      "type": "placement_adjustment",
      "rationale": "Moving speaker may reduce modal excitation"
    },
    {
      "type": "acoustic_treatment",
      "rationale": "Bass trapping reduces modal energy"
    }
  ]
}
```

### 2. Machine-Parseable Outputs

All numeric values must be actual numbers, not strings:

❌ **Prohibited**:
```json
{
  "frequency": "82 Hz",
  "level": "+7.3 dB"
}
```

✅ **Required**:
```json
{
  "frequency_hz": 82,
  "level_db": 7.3
}
```

### 3. Explicit Units

All values must have explicit units in the key name:

❌ **Prohibited**:
```json
{
  "frequency": 82,
  "time": 3.5,
  "distance": 1.2
}
```

✅ **Required**:
```json
{
  "frequency_hz": 82,
  "time_ms": 3.5,
  "distance_m": 1.2
}
```

---

## Uncertainty Handling

### Confidence Scoring Rules

| Confidence | Criteria |
|------------|----------|
| `high` | Pattern is clear, evidence is strong, conclusion is well-supported |
| `medium` | Pattern is likely, some uncertainty remains |
| `low` | Pattern is possible but could be noise or artifact |
| `uncertain` | Cannot determine from available data |

### Probability Language

Use consistent probability language:

| Term | Meaning |
|------|---------|
| `definitely` | Never use - we don't have certainty |
| `certainly` | Never use |
| `likely` | >70% confidence |
| `possibly` | 30-70% confidence |
| `unlikely` | <30% confidence |
| `cannot_determine` | Insufficient data |

---

## Error Handling

### Input Validation Errors

```json
{
  "error": "validation_error",
  "field": "speaker_id",
  "message": "speaker_id must be one of: L, R, C, Sub, Combined",
  "received": "left"
}
```

### Parse Errors

```json
{
  "error": "parse_error",
  "format_detected": "unknown",
  "message": "Could not parse file as REW text, CSV, or MDAT format",
  "suggestion": "Ensure file is exported from REW using File > Export > Export measurement as text"
}
```

### Analysis Errors

```json
{
  "error": "analysis_error",
  "analysis_type": "room_mode_detection",
  "message": "Insufficient frequency resolution for reliable mode detection",
  "data_quality": {
    "points_per_octave": 6,
    "minimum_required": 12
  }
}
```

---

## Human-in-the-Loop Principle

Every recommendation must be framed as a suggestion for human consideration:

```json
{
  "recommendation": {
    "action": "Consider moving speaker 20-30 cm away from rear wall",
    "expected_outcome": "May reduce null depth at 95 Hz",
    "confidence": "medium",
    "trade_offs": [
      "May affect imaging if asymmetric",
      "Requires re-running GLM calibration"
    ],
    "reversibility": "Fully reversible",
    "human_judgment_required": true
  }
}
```

The `human_judgment_required: true` flag must always be present for any actionable recommendation.

> **As implemented:** `human_judgment_required: true` is a top-level field of every advice-producing tool output (see "Confidence limitations" above), not a field of each recommendation. **Not implemented:** `trade_offs` and `reversibility` are not emitted on recommendations; recommendations carry `expected_improvement` / `expected_impact` and `confidence` only. Adding them needs content per recommendation type that the analysis does not yet produce, so none is invented.
