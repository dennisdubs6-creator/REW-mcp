# 05: Peaks and nulls reported at true depth

**What to build:** Peak and null detection reports features at the depth a user sees on the REW graph, finds broad features, and is stable under ripple.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] A 10 dB peak with Q of 1 and of 2 is detected
- [ ] A 15 dB null with Q of 8 is reported within 1 dB of 15
- [ ] A 12 dB, Q=3 peak with 1.5 dB ripple is reported once, within a few percent of its frequency, with a Q of the right order
- [ ] Q is 'undetermined' when the half-depth points are not inside the data
- [ ] Points per octave is computed at ingest; below 24 the outputs carry the documented 'peaks may be missed' warning
- [ ] The analysis-rules doc matches the baseline window used
- [ ] Full suite and lint pass
