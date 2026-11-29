# 12: Repeatability is measured, not assumed

**What to build:** Averaging repeated measurements of the same position reports how much they differ, and validation uses that figure in place of the assumed 1 dB.

See `.scratch/comparison-findings/spec.md`: "Repeatability and signal-to-noise (tickets 12 and 13)".

**Blocked by:** 10

**Status:** ready-for-agent

**Where:**
- New `src/analysis/repeatability.ts`.
- `src/tools/averaging.ts`, `src/analysis/averaging.ts`.
- `src/types/index.ts`: an optional field on `StoredMeasurement`.
- `src/analysis/feature-matching.ts`, `src/optimization/validation.ts`, `src/analysis/rules.ts` (`FEATURE_MATCHING.unchanged_db`).
- `src/interpretation/guardrails.ts`, `src/types/guardrails.ts`: the limitation codes.
- Docs: `docs/tools/average-measurements.md`, `docs/analysis-rules.md`, `docs/guardrails.md`.

- [ ] `rew_average_measurements` takes whether its inputs are repeats of one position or different positions. For repeats it returns the standard deviation in dB per third-octave band, computed with N − 1 on level-aligned curves, and names the worst band.
- [ ] Five copies of one curve with independent 0.5 dB noise report 0.5 dB within 0.2 dB in every band.
- [ ] Five sweeps that differ by 5 dB below 100 Hz and 0.1 dB above report about 5 dB as the worst band. A median over frequency would hide it.
- [ ] One sweep 3 dB away from four that agree is named as an outlier.
- [ ] With two measurements the result says the estimate rests on two sweeps.
- [ ] The stored average carries its repeatability. Validation and progress checks on that measurement read it.
- [ ] With repeatability known, a depth change under the larger of 1 dB and twice the standard deviation at the feature's frequency is `unchanged`, with the limitation `feature_within_repeatability`.
- [ ] Without it, 1 dB is still assumed, the output carries `repeatability_not_measured`, and no text claims a change is "more than measurement repeatability" without that caveat.
- [ ] The existing averaging tests pass unchanged for inputs that do not ask for repeatability.
- [ ] The full suite and lint pass.

## Comments

- The idea comes from `daredoole/audio-calibration-mcp`. Its version uses N, takes the median over frequency and blocks on failure; this one uses N − 1, reports the worst band and lowers confidence.
- Repeats without re-seating the microphone measure noise repeatability, not position error. The docs should say so.
- Spread across different listening positions is out of scope here.
