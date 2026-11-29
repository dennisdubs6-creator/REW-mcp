# 04: 'Not measured' replaces fabricated values

**What to build:** When a value cannot be computed or its input is absent, the tools say so with a reason. No plausible default is substituted.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Decay reports 'not measurable' with a reason where it used to fall back to 0.3 s (silent IR, out-of-range frequency, implausible fit)
- [ ] Sub integration with no phase data reports 'cannot assess' for phase, polarity and delay, and never 'excellent'
- [ ] The progress check lists left/right symmetry and sub integration as 'not measured' when those measurements are absent, and excludes them from the overall verdict
- [ ] The stop-optimising signal depends on every criterion that was measured
- [ ] Target comparison over an empty evaluation range returns an error state, not 'acceptable'
- [ ] Full suite and lint pass
