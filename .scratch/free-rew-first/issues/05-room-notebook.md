# 05: Room notebook

**What to build:** A month after fitting panels the user says "continue", and the assistant knows the baseline, what was tried and what failed.

**Blocked by:** 03, 04

**Status:** done

- [x] Opt-in local directory; nothing is written without it.
- [x] Append-only log plus stored measurements; nothing is rewritten or deleted.
- [x] Positions are bound to the measurement they were taken with and never inherited by another (the 3d-room spec's reason for deferring storage).
- [x] Verdicts are run and recorded by the server, failed attempts included.
- [x] Damaged or newer data are reported, not guessed at.
- [x] A measurement loaded after a restart analyses exactly as before.
