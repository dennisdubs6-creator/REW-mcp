# rew_analyze_sub_integration

Analyze subwoofer integration with main speakers.

## Description

Evaluates phase alignment, timing, and polarity at the crossover region.
Provides delay and polarity recommendations for optimal summation.

## Input Schema

```json
{
  "type": "object",
  "properties": {
    "mains_measurement_id": {
      "type": "string",
      "description": "Measurement ID for main speakers only (no sub)"
    },
    "sub_measurement_id": {
      "type": "string",
      "description": "Measurement ID for subwoofer only (no mains)"
    },
    "combined_measurement_id": {
      "type": "string",
      "description": "Optional: Measurement ID for mains + sub combined"
    },
    "crossover_hz": {
      "type": "number",
      "minimum": 40,
      "maximum": 200,
      "description": "Crossover frequency. If omitted, will estimate."
    },
    "current_sub_delay_ms": {
      "type": "number",
      "default": 0,
      "description": "Current delay applied to subwoofer"
    },
    "current_sub_polarity": {
      "type": "string",
      "enum": ["normal", "inverted"],
      "default": "normal"
    }
  },
  "required": ["mains_measurement_id", "sub_measurement_id"]
}
```

## Output

Returns analysis with:
- `crossover_analysis` - Detected crossover, phase alignment quality
- `timing_recommendations` - Delay adjustment, or the alternatives when it is ambiguous
- `polarity_recommendation` - Whether to invert polarity
- `summation_prediction` - Expected improvement at crossover
- `recommendations` - Human-readable action items

### Crossover

Without `crossover_hz`, the crossover is where the sub and mains responses
intersect (sub minus mains, 1/6-octave smoothed, crossing from positive to
negative below 500 Hz; with several crossings, the one with the sub clearly
above below it and the mains clearly above above it wins), so a null in the
mains away from the crossover does not move it. `crossover_source` is
`intersection`, `specified`, or `rolloff` (the responses never cross: the
geometric mean of the -6 dB roll-off points, with a warning and low
confidence). `overlap_range_hz` is the band around the crossover where sub
and mains are within 12 dB of each other; `mains_rolloff_hz` and
`sub_rolloff_hz` are -3 dB points relative to each side's own passband median.

### Delay and polarity

Phase at the crossover is matched by a family of settings one period apart,
and, with the sub polarity flipped, the same family shifted by half a period
(6.25 ms apart at 80 Hz). The phase slope of sub relative to mains across the
overlap band (their relative group delay, `group_delay_difference_ms`) picks
one, so delay and polarity are decided together:

- `timing_recommendations.status: "assessed"` - the slope is within a quarter
  of the spacing of one setting (and fits a straight line to within 30° RMS).
  `adjustment_needed_ms`, `optimal_delay_ms` and `invert_polarity` give that
  setting; `polarity_recommendation` follows it. A negative `optimal_delay_ms`
  means delaying the mains instead.
- `timing_recommendations.status: "ambiguous"` - the slope could not be fitted,
  does not fit a straight line, or falls between two settings. No single delay
  is given: `alternatives` lists the settings that align phase at the
  crossover (nearest the slope first, each with `invert_polarity`), `reason`
  says why, `polarity_recommendation` is `cannot_assess` (it depends on the
  alternative), and `summation_prediction.predicted_dip_after_optimization_db`
  and `improvement_db` are `null`. The advice is to try the first alternatives
  and keep the one whose combined measurement is smoothest through the
  crossover.

Phase alignment, timing, polarity and summation need phase data in both the
mains and the sub measurement (REW writes 0.0 for every phase value when it has
none). Without it, `phase_alignment_quality` is `cannot_assess`, the phase
values are `null`, and `timing_recommendations`, `polarity_recommendation` and
`summation_prediction` are `{ "status": "cannot_assess", "reason": "..." }`.
No delay, polarity or alignment advice is given. In `rew_analyze_room` the
sub section then has severity `cannot_assess` and does not count towards the
overall severity.

## Workflow

1. Measure mains solo (sub off)
2. Measure sub solo (mains off)
3. Call this tool with both measurement IDs
4. Apply recommended delay and polarity
5. Verify with combined measurement
