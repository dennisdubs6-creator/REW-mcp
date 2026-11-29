# 09: Room-mode matches that mean something

**What to build:** A reported correlation between a feature and a room mode is unlikely to be a chance match, and the mode-distribution rating tells a well-proportioned room from a poor one.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Correlation uses axial modes plus low-order tangential modes within a tolerance that keeps the chance-match rate for an arbitrary frequency low
- [ ] Where mode density makes any match likely, the output says the correlation is not informative
- [ ] Correlation confidence is derived from the match, not fixed
- [ ] A known-good room ratio (such as 1:1.4:1.9) rates better than a cube
- [ ] The analysis-rules doc describes the mode types and tolerance used
- [ ] Full suite and lint pass
