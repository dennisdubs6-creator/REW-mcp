# 05: Fixtures built from a room model

**What to build:** Test fixtures whose peaks and nulls come from a rectangular room's modes and wall reflections, with the truth exposed. No analysis behaviour changes.

See `.scratch/comparison-findings/spec.md`: "Fixtures (ticket 05)" and "Layouts".

**Blocked by:** none

**Status:** ready-for-agent

**Where:**
- New pure module in `src/test-support/`, exported from `src/test-support/index.ts`.
- `src/test-support/types.ts`.
- `.scratch/trustworthy-advice/agent-brief.md`: add the new builder to "Fixture interface".

- [ ] A builder takes room dimensions, a speaker position, a listener position and a damping (or decay time), and returns the same shape as `buildFrequencyResponse`, so it can be ingested through the harness.
- [ ] It can include the modal sum, the first-order reflections, or both.
- [ ] `truth` lists each mode's frequency, type, indices and its shape value at the speaker and at the listener.
- [ ] `truth` lists each surface's path difference, delay, amplitude ratio, first-null frequency and deepest possible null.
- [ ] Single reflection, direct path 3.0 m and reflected path 4.714 m: the first null is at 100 Hz within 1%, 8.8 dB deep within 0.5 dB, with further nulls near 300 and 500 Hz.
- [ ] Modes only: the mode frequencies match the rectangular-room formula written out separately in the test, for the 5 × 4 × 2.5 m layout.
- [ ] A listener at half the room's width shows no peak at the first width mode, and `truth` gives that mode a shape value of 0 there.
- [ ] The matching impulse response for the same room and positions can be built with `buildImpulseResponse`, with each surface's reflection at its predicted delay and level.
- [ ] The same seed gives the same output. `npx tsc -p src/test-support` passes.
- [ ] The full suite and lint pass.

## Comments

- Tickets 06, 07 and 08 use these fixtures.
