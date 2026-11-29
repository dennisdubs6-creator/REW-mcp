# 07: Boundary nulls are graded likely only when unlikely to be chance

**What to build:** With positions given, a wall is graded the `likely` cause of a null only when it can produce a null that deep and the match would rarely arise by chance, or the impulse response shows that wall's reflection. Otherwise the wall is still named, as `possible`.

See `.scratch/comparison-findings/spec.md`: "Boundary-null grading (ticket 07)" and "Layouts".

**Blocked by:** 05

**Status:** done

**Where:**
- `src/analysis/causes.ts`: `matchingBoundaryNulls`, `sbirCandidate`, and the transition gate in `assessCauses` (`:268-279`).
- `src/analysis/room-geometry.ts`: the deepest null a surface can produce.
- `src/analysis/rules.ts`, `src/types/causes.ts`.
- `src/interpretation/feature-advice.ts`, `src/interpretation/peaks-nulls-interpret.ts`.
- `src/tools/analyze-room.ts`, `room-modes.ts`, `optimize-room.ts`: pass the null's depth and, when the measurement has an impulse response, the surfaces its reflections match.
- `src/ticket-3d-01-positions.test.ts`: `:97-100` asserts the behaviour this ticket removes.
- Docs: `docs/analysis-rules.md`, `docs/guardrails.md`, `README.md`.

- [x] Across the spec's four layouts, a null at a random frequency below the transition is graded `likely` SBIR at most 10% of the time. Today it is 47–59%.
- [x] The evidence for every position match states the chance: the share of the ±½-octave band around the null that the predicted ranges cover.
- [x] A null deeper than the matching surface can produce, by more than 3 dB, is not `likely` from that surface. The evidence gives both figures. Test case: 7 × 5 × 2.8 m, speaker (1.5, 1.0, 1.2), listener (2.5, 3.2, 1.2); the rear wall can cut at most 2.4 dB at 23 Hz.
- [x] On-axis case from the 3d-room spec (speaker 0.857 m from the front wall, listener 3 m in front, null at 100 Hz, 8 dB deep):
  - with positions only, SBIR is `possible` and the evidence names the front wall and its 90–113 Hz range;
  - with an impulse response showing a reflection at the front wall's predicted delay (5.0 ms), SBIR is `likely`.
- [x] A speaker 0.4 m from the front wall in a 5 × 4 × 2.5 m room, listener 2.5 m in front: the null at 214 Hz lists SBIR naming the front wall, although it is above the 155 Hz transition.
- [x] Giving room dimensions never removes an SBIR candidate that the same null gets without them.
- [x] Without positions, output is unchanged.
- [x] The docs describe the rule and no longer say a position match alone makes a boundary null `likely`.
- [x] The full suite and lint pass.

## Comments

- This narrows 3d-room ticket 01, which graded every position match `likely`. It is a default chosen without the user's answer; see the spec's "Further Notes".
- Re-run at `ce834ac` on 2026-11-29: chance rates 48%, 47%, 50% and 59% for the four layouts; the 214 Hz null gets `reflection: possible, speaker_response: possible` and no SBIR candidate.
- A stronger confirmation is left for later: after a speaker move, the null landing in the range the new positions predict.
- Done on 2026-11-29 (tests: `src/ticket-cf-07-boundary-nulls-not-by-chance.test.ts`). Chance rate after the change: 0% for all four layouts (5,000 log-uniform nulls each at the grading function, 400 through `rew_analyze_room_modes`); a position match alone never reaches the 4% bound, since the six ranges cover 15-100% of the band. True single-surface nulls from the room model (21 across the layouts): 18 `likely` with the matching impulse response, 0 without. The other 3 read deeper than `-20·log10(1 − direct/reflected) + 3 dB` because the detector measures depth from the comb's flanks, which sit up to `20·log10(1 + direct/reflected)` above the direct sound; a peak-to-trough limit would fix it, if wanted.
- "Giving room dimensions never removes an SBIR candidate" is met with positions (dimensions and positions vs none). With dimensions only, a null between the Schroeder frequency and 300 Hz still loses SBIR, as before, because "without positions, output is unchanged" was kept literally.

