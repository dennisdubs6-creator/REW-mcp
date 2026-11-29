# 01: Ground-truth measurement fixtures at the tool seam

**What to build:** A shared test fixture builder that produces synthetic REW measurements with known ground truth, and a first test that ingests one and calls an analysis tool through the in-memory MCP client. Every later ticket writes its tests with this builder at this seam.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] The builder produces a frequency-response text export with any number of peaks/nulls of given frequency, depth and Q, at a chosen points-per-octave, with optional ripple and optional phase
- [x] The builder produces an impulse-response export in both documented text formats, with a given decay time, sample rate and noise floor
- [x] The builder produces before/after pairs and left/right/sub sets
- [x] One test ingests a built measurement and calls an analysis tool through the same in-memory client the server integration test uses
- [x] No production behaviour changes; the full suite and lint still pass
