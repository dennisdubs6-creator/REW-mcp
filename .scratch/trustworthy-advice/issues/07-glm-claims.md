# 07: GLM claims only for GLM users, scored from data

**What to build:** GLM statements appear only when the caller says GLM is in use or supplies a pre/post pair. The pre/post comparison uses the shared feature matching, and its effectiveness score is computed from matched features.

**Blocked by:** 06

**Status:** ready-for-agent

- [ ] A flat measurement with no GLM declared produces no GLM statements from the room analysis
- [ ] A 9 dB peak that moved from 60 to 68 Hz is not credited to GLM as a correction
- [ ] A 0.2 dB threshold crossing is not reported as a 'highly effective' filter
- [ ] With nothing to score, effectiveness is 'not available'; no fixed score is returned
- [ ] Statements about GLM boosting agree with the GLM context doc, and any quoted manufacturer text is in the references doc or removed
- [ ] Full suite and lint pass
