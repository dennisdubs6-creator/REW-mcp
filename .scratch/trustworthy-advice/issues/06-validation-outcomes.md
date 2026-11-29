# 06: Validation distinguishes improved, unchanged, worsened and moved

**What to build:** After a change, adjustment validation and the progress check report what happened to the same feature: improved, unchanged, worsened or moved. One shared feature-matching module does the pairing.

**Blocked by:** 05

**Status:** ready-for-agent

- [ ] A 12 dB null that moves from 84 to 95 Hz at the same depth is reported as moved, with advice to re-measure and reassess
- [ ] A peak that changes by 0.2 dB across the detection threshold is reported as unchanged
- [ ] When no feature is detected after the change, the after-level is read from the after-measurement at the original frequency; it is never assumed to be 0 dB
- [ ] Changes under 1 dB are unchanged
- [ ] 'Ready for next issue' appears only on improved
- [ ] Full suite and lint pass
