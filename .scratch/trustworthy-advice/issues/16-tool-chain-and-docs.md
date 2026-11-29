# 16: Working tool chain and honest docs

**What to build:** The documented tool chain runs without identifier errors, and the README, tool docs and plugin describe only what the server does.

**Blocked by:** 01

**Status:** ready-for-agent

- [x] A measurement identifier returned by the session status tool is accepted by the optimisation tools
- [x] The measurement-not-found error names a tool that lists valid identifiers
- [x] The plugin workflow reference and the analyze command describe the working chain for API-fetched measurements
- [x] The README headline example is output the server can produce, and the decay capability line matches what the tool emits
- [x] The recommendations resource either returns real state or is documented as not implemented
- [ ] Full suite and lint pass (lint: 0 errors. Suite: 17 failures remain, all in ticket 10's in-flight modules, src/interpretation/index.test.ts and src/optimization/recommendations.test.ts; everything else passes, including this ticket's tests)
