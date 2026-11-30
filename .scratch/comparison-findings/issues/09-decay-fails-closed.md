# 09: Decay fails closed and bands do not leak

**What to build:** A decay time is reported only when the decay was measured above the noise, and a band's decay is not set by energy outside the band or by the band filter itself.

See `.scratch/comparison-findings/spec.md`: "Decay (ticket 09)".

**Blocked by:** none

**Status:** done

**Where:**
- `src/analysis/decay.ts`: `searchNoiseFloor` (`:289`), the fallbacks in `analyzeDecayCurve` (`:381-384`, `:418`), `applyBandpassFilter` (`:751-807`), `calculateRT60Bands`.
- `src/tools/decay.ts`.
- Docs: `docs/analysis-rules.md`, `docs/tools/analyze-decay.md`.

- [x] For impulse responses with a 0.3 s or 0.6 s decay, `tailLevelDb` −10 to −30 and `noiseFloorDb` −25 to −60, no T20 or T30 at `high` or `medium` confidence is more than 30% from the truth, broadband or in any band. Today 161 of 456 such estimates are.
- [x] When no noise floor can be located and the decay is not still falling at the end, T20 and T30 are `not_measurable` with that reason.
- [ ] `usable_decay_db` never exceeds the fixture's `truth.decayDynamicRangeDb` by more than 5 dB. Today it is 300 when the search fails.
- [x] A noise-free impulse response still reads its true decay, as now.
- [x] With a true 0.20 s decay and one 45 Hz mode ringing for 1.0 s, the 125 Hz and 250 Hz bands read within 25% of 0.20 s. Today 125 Hz reads 0.62 s at `high` confidence.
- [x] Each band's filter is run on a single-sample pulse. A band whose measured decay is under twice its filter's own decay is `not_measurable`, and the reason names the filter.
- [x] `calculateRT60Bands` has the same guard and a production caller, or is removed.
- [x] The ticket-12 tests from `.scratch/trustworthy-advice/` pass unchanged.
- [x] The docs state when a band is not measurable.
- [x] The full suite and lint pass.

## Comments

- Re-run at `ce834ac`: a 0.3 s room with the decay 5–20 dB above the noise reads 3.8–8.5 s at `high` confidence, with `usable_decay_db` 300 and the noise floor `not_measurable`.
- The band-leak figures were measured during the comparison against the built `dist/`; `src/analysis/decay.ts` has not changed since.
- REW can compute band decay itself ("Generate RT60", with a filter order and reverse filtering). Using it is left for later because it needs the live path.
- Implementation (ticket 09 agent): every box is met except the `usable_decay_db` bound, which holds broadband (within 1 dB of `truth.decayDynamicRangeDb` over the grid) and at `high`/`medium` confidence in every band, but not for 5 of 437 `low`-confidence band readings, which exceed it by 5.8–8.6 dB (46 and 162 Hz, 0.3 s decay, tail 30 dB under the direct sound, noise -50 to -60 dB). In a narrow band the direct sound cannot be told apart from the start of a decay that weak; against each band's own range, computed from the fixture's tail and noise separately, the worst excess is about 5.5 dB. Conservative margins that would close it break the unchanged ticket-12 test at 250 Hz, whose band range for seed 1 is already 2 dB under the broadband truth. `src/ticket-cf-09-decay-fails-closed.test.ts` asserts the broadband bound, the bound at `high`/`medium`, and under 10 dB everywhere.
- Closed on 2026-11-30 with the `usable_decay_db` box left unticked: the user left the decision to the agent, which accepted the limit. The bound holds broadband and at `high`/`medium` confidence; the 5 of 437 exceptions are all at `low` confidence, and closing them would break the unchanged ticket-12 test. `src/ticket-cf-09-decay-fails-closed.test.ts` holds them under 10 dB.
