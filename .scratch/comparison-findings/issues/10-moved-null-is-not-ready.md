# 10: A moved or barely changed null is never "ready for the next issue"

**What to build:** Validation says "ready" only when the issue is gone or clearly smaller, and reports a null that reappears nearby as moved.

See `.scratch/comparison-findings/spec.md`: "Problem Statement" group 3.

**Blocked by:** none

**Status:** ready-for-agent

**Where:**
- `src/analysis/feature-matching.ts` (`:91-146`) and `FEATURE_MATCHING` in `src/analysis/rules.ts` (`:179-184`).
- `src/optimization/validation.ts`: the outcome and `nextAction` (`:286-300`).
- `src/tools/optimize-room.ts`, `src/tools/compare.ts`.
- Docs: `docs/analysis-rules.md`.

- [ ] Before: a 15 dB null at 80 Hz. After: no null at 80 Hz and a null of similar depth at 105 Hz. The outcome is `moved`, naming 105 Hz, and the next action is not "ready". Today it is "improved 93%, ready for next issue".
- [ ] The same holds for any shift up to one octave where the after-null's depth is within 25% of the before depth.
- [ ] A null that goes from 14.4 dB to 13.3 dB is not "ready for the next issue". It is reported as a small improvement, with the next action to keep working on it.
- [ ] "Ready" requires the feature to be gone, below the detection threshold, or at least one severity step lower.
- [ ] A null that moved 84 to 95 Hz is still `moved`, and a null that is gone with no new feature nearby is still `improved`.
- [ ] The ticket-06 tests from `.scratch/trustworthy-advice/` pass, or are updated where they assert the behaviour this ticket removes.
- [ ] The full suite and lint pass.

## Comments

- Both cases were measured during the comparison on the tree before `ce834ac`; `src/analysis/feature-matching.ts`, `src/analysis/rules.ts` and `src/optimization/validation.ts` have not changed since.
- The 80 to 105 Hz shift is 0.39 octave, just outside the third-octave match window.
- Ticket 12 later replaces the fixed 1 dB "unchanged" bound with measured repeatability.
