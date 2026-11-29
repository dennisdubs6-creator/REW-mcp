# 06: Features are reported at their extremum, with a baseline neighbours do not skew

**What to build:** A peak or null is reported at the frequency where the curve is highest or lowest, its depth is not changed by a feature next to it, and detection stays fast on large linear-spaced data.

See `.scratch/comparison-findings/spec.md`: "Problem Statement" group 2.

**Blocked by:** 05

**Status:** ready-for-agent

**Where:**
- `src/analysis/peaks-nulls.ts`: the reported frequency (`:259-261`), `flankLevel` (`:103-118`) and the baseline (`:157-279`).
- `docs/analysis-rules.md`.

- [ ] In the 5 × 4 × 2.5 m modal-sum fixture, every reported peak's frequency is within 1% of a local maximum of the curve. Today the peak of the 34.3 Hz mode is reported at 33.1 Hz.
- [ ] Two peaks at 132.6 and 137.5 Hz with a dip between them are never reported at the dip's frequency. Today they are reported as one peak at 134.7 Hz.
- [ ] A +9 dB, Q 8 peak at 63 Hz reads within 1 dB of 9 dB when a 15 dB null sits at 110 Hz. Today it reads 10.9 dB.
- [ ] A symmetric parametric peak or null reads the same frequency, depth and Q as before, within the existing tolerances.
- [ ] Detection on a 32,768-point linear-spaced response finishes in under 2 s. Today it takes 16.8 s.
- [ ] The ticket-05 tests from `.scratch/trustworthy-advice/` pass unchanged.
- [ ] `docs/analysis-rules.md` says which frequency is reported.
- [ ] The full suite and lint pass.

## Comments

- The depth, dip and timing figures were measured during the comparison on the tree before `ce834ac`; `src/analysis/peaks-nulls.ts` has not changed since. The 33.1 Hz case was re-run at `ce834ac`.
- Q is still measured at half depth. Only the reported centre changes.
