# 11: Room dimensions with explicit units and validated inputs

**What to build:** Every tool that takes room dimensions takes the same input with an explicit unit, implausible rooms are rejected, and tool inputs are validated at the boundary. This is a breaking change to tool inputs.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] One shared dimensions input with a unit field is used by every tool that takes dimensions
- [ ] A 4 x 3 x 2.5 m room gives the same Schroeder frequency from every tool
- [ ] Dimensions outside a plausible room size are rejected with a validation error
- [ ] The GLM-interpretation input has a real schema; malformed input gets a validation error
- [ ] The optimisation target category is an enumeration
- [ ] Optimisation inputs that had no effect, and the unreachable listening-position branch, are removed
- [ ] Tool docs and plugin references show the new input
- [ ] Full suite and lint pass
