# 20: Prototype: predict a speaker move with REW's room simulator

**Type:** prototype

**Question:** With the room's dimensions and the speaker and listener positions set through REW's `/roomsim` API, does the simulated response put nulls and peaks where a measurement of the same room has them, closely enough to rank candidate speaker positions before the user moves anything?

See `.scratch/comparison-findings/spec.md`: "Solution" and "Further Notes".

**Blocked by:** 03

**Status:** ready-for-agent

**Where:**
- A throwaway script outside `src/`. No production code and no new tool.
- REW API 0.9.9 endpoints, all present on 2026-11-29: `/roomsim/room-size`, `/roomsim/absorptions`, `/roomsim/options`, `/roomsim/head-position`, `/roomsim/sources`, `/roomsim/{src}/position`, `/roomsim/{src}/configuration`, `/roomsim/{src}/frequency-response`, `/roomsim/frequency-response`.

Answer these, in this order:

- [ ] Can a room, a speaker position and a listener position be set through the API, and a simulated frequency response read back? Give the request and response shapes that worked.
- [ ] Does it need a Pro licence, and does it change anything the user would notice in REW? The script must save the simulator's settings first and restore them at the end.
- [ ] How long does one simulated position take? Is a search over, say, 50 candidate positions practical?
- [ ] For the room-model fixture from ticket 05 (5 × 4 × 2.5 m), do the simulator's null and peak frequencies below 200 Hz agree with the fixture's truth? Give the differences.
- [ ] For one real measurement with measured positions: do the simulator's deepest nulls below 200 Hz fall within the ranges the measurement shows? This step needs the user to supply a measurement and the positions it was taken at.
- [ ] Recommendation: build a "what if I move the speaker here" tool on REW's simulator, build our own forward model, or neither. Say what accuracy the answer rests on.

## Comments

- Why it matters: the server tells the user to try moving a speaker without saying where, and gives no predicted effect. REW's help describes the simulator as the rigid-boundary solution to the wave equation, modified for lossy boundaries.
- Two other REW servers expose the simulator (`KevinMeinon/rew-mcp-server` and a fork of the original by GitHub user `mattb`). Neither uses it to rank positions.
- If the real-measurement step cannot be done because none is supplied, answer the others, set the status to `needs-info` and say what is needed.
- Append the result under an `## Answer` heading.
