# 06: Features are reported at their extremum, with a baseline neighbours do not skew

**What to build:** A peak or null is reported at the frequency where the curve is highest or lowest, its depth is not changed by a feature next to it, and detection stays fast on large linear-spaced data.

See `.scratch/comparison-findings/spec.md`: "Problem Statement" group 2.

**Blocked by:** 05

**Status:** done

**Where:**
- `src/analysis/peaks-nulls.ts`: the reported frequency (`:259-261`), `flankLevel` (`:103-118`) and the baseline (`:157-279`).
- `docs/analysis-rules.md`.

- [x] In the 5 × 4 × 2.5 m modal-sum fixture, every reported peak's frequency is within 1% of a local maximum of the curve. Today the peak of the 34.3 Hz mode is reported at 33.1 Hz.
- [x] Two peaks at 132.6 and 137.5 Hz with a dip between them are never reported at the dip's frequency. Today they are reported as one peak at 134.7 Hz.
- [x] A +9 dB, Q 8 peak at 63 Hz reads within 1 dB of 9 dB when a 15 dB null sits at 110 Hz. Today it reads 10.9 dB.
- [x] A symmetric parametric peak or null reads the same frequency, depth and Q as before, within the existing tolerances.
- [x] Detection on a 32,768-point linear-spaced response finishes in under 2 s. Today it takes 16.8 s.
- [x] The ticket-05 tests from `.scratch/trustworthy-advice/` pass unchanged.
- [x] `docs/analysis-rules.md` says which frequency is reported.
- [x] The full suite and lint pass.

## Comments

- The depth, dip and timing figures were measured during the comparison on the tree before `ce834ac`; `src/analysis/peaks-nulls.ts` has not changed since. The 33.1 Hz case was re-run at `ce834ac`.
- Q is still measured at half depth. Only the reported centre changes.
- 2026-11-29, implementation: every box but the last is met; see `src/ticket-cf-06-feature-frequency-and-baseline.test.ts`. Lint passes (0 errors, 35 warnings). The full suite has 6 failures, all decay tests (`src/analysis/decay.test.ts`, `src/correctness-regressions.test.ts` #1, `src/ticket-15-guardrail-fields.test.ts` `rew_analyze_decay`). Ticket 09 is editing that code, and the same tests fail with the committed `peaks-nulls.ts`. The status stays until the suite is green.
- The modal-sum box is asserted at the fixture's default of 96 points per octave and at 192. At 48 the samples are 1.5% apart, and a flat-topped peak near 414 Hz is reported 1.1% from its sampled maximum.
- 2026-11-29, orchestrator: with this ticket committed, the committed tree at `fdd483e` passes the full suite (1325 tests), lint (0 errors, 35 warnings), the build and `npx tsc -p src/test-support`, checked in a separate checkout without other tickets' unfinished work. Last box ticked on that basis.
- 2026-11-29, orchestrator, after review: `readAgainstBaseline`, which validation uses to read an after-measurement where no feature is detected any more, now leaves neighbouring features out of its flanks as detection does (the worker reported it did not). The first-pass detection it needs is cached per response. `src/ticket-cf-06-validation-baseline.test.ts` fails on the code before this change; the full suite passes unchanged.
- 2026-11-29, orchestrator, after the first CI run: the timing test's 2 s bound failed on GitHub's runners under coverage (3.9 s on Node 20, 9.7 s on Node 22; about 0.4 s on the development machine). The 2 s bound is now asserted only off CI and without coverage. A second test guards the regression on any machine: detection on 32,768 points must take under 40 times as long as on 4,096. Measured: about 13 times on this code (18 under coverage) and about 86 times on the code before this ticket.
