# 12: Decay respects the noise floor

**What to build:** Decay times are computed only from the part of the response above the noise floor, and confidence reflects the usable dynamic range.

**Blocked by:** 03, 04

**Status:** ready-for-agent

- [ ] A 0.3 s room with white noise 60 dB below peak reads about 0.3 s at 31.5 and 63 Hz
- [ ] The reported noise floor is the measured noise floor
- [ ] T30 is reported only with at least 35 dB of usable decay and T20 with at least 25 dB; otherwise 'not measurable'
- [ ] Confidence is derived from usable dynamic range
- [ ] The modal-ringing path is wired to real peak correlation or removed
- [ ] Full suite and lint pass
