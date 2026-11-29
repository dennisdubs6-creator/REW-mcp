# 13: Signal-to-noise limits what is claimed

**What to build:** Each measurement reports its signal-to-noise per band when it can be measured, a null near the noise is reported as "at least" that deep, and a measurement fetched from REW is no longer stamped high confidence unchecked.

See `.scratch/comparison-findings/spec.md`: "Repeatability and signal-to-noise (tickets 12 and 13)".

**Blocked by:** 06, 09

**Status:** ready-for-agent

**Where:**
- `src/analysis/decay.ts`: reuse the noise-floor search from ticket 09.
- New `src/analysis/signal-to-noise.ts`.
- `src/analysis/peaks-nulls.ts`, `src/interpretation/peaks-nulls-interpret.ts`: the noise-limited flag on a null.
- `src/tools/api-get-measurement.ts` (`:144-147`), `src/api/rew-client.ts`: REW's reported figure.
- `src/interpretation/guardrails.ts`, `src/types/guardrails.ts`.
- Docs: `docs/analysis-rules.md`, `docs/guardrails.md`.

- [ ] For an impulse response with noise 40 dB below its peak, the reported signal-to-noise is within 3 dB of the truth in each octave band from 63 Hz to 4 kHz.
- [ ] A null whose bottom is within 10 dB of the noise in its band is reported as "at least" its measured depth, with the limitation `low_snr`. Its depth does not raise any cause's grade.
- [ ] A null well above the noise is reported as now.
- [ ] A measurement with no impulse response reports signal-to-noise as not measured, with `snr_not_measured`. No figure appears, and missing is never treated as 0 dB.
- [ ] A measurement fetched through the REW API gets its `data_quality.confidence` from the same checks as an ingested file, not a fixed `high`.
- [ ] When REW's measurement summary carries a signal-to-noise figure, it is recorded as REW's broadband figure, separate from the per-band one.
- [ ] The full suite and lint pass.

## Comments

- REW 0.9.9's measurement summary has a `signalToNoisedB` field. What it measures was not checked; record it, do not grade from it.
- `daredoole/audio-calibration-mcp` gates on that single broadband figure and turns a missing value into 0 dB. This ticket does neither.
