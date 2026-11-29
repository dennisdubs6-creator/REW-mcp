# 01: Speaker and listener positions, and boundary-null grading

**What to build:**
- The room input takes optional speaker and listener positions.
- A null that a room surface predicts is graded as a `likely` SBIR cause, naming the surface.
- Calls without positions behave exactly as before.

See `.scratch/3d-room/spec.md`: "Coordinates and input", "Selecting the speaker", "The room model", "Cause grading" and "Guardrails".

**Blocked by:** none

**Status:** done

**Where:**
- `src/tools/room-dimensions.ts`: the schema and `roomPositionsInMetres`.
- `src/types/index.ts`: the types.
- `src/analysis/rules.ts`: the constants.
- New `src/analysis/room-geometry.ts`.
- `src/analysis/causes.ts`: the placement argument.
- `src/interpretation/peaks-nulls-interpret.ts`, `src/interpretation/guardrails.ts` and `src/types/guardrails.ts`.
- `src/tools/analyze-room.ts`, `room-modes.ts` and `optimize-room.ts`: resolve the placement from the measurement's `speaker_id`.
- Docs: `docs/analysis-rules.md`, `docs/guardrails.md`, `docs/tools/`, `plugin/`.

- [x] `room_dimensions` accepts optional `positions: { listener, speakers: { <id>: position } }`, where each position is `{ from_left, from_front, from_floor }` in the room's `unit`. `Combined` is not accepted as a key, and a `speakers` object with no entries is rejected.
- [x] A position closer than 0.05 m to a boundary, or outside the room, is rejected with its zod path. A listener closer than 0.3 m to a speaker is rejected.
- [x] A `from_left` that exceeds `width` but fits `length` gets a "did you swap from_left and from_front?" hint, and the reverse case gets the same hint.
- [x] `room-geometry.ts` returns six first-order predictions, giving for each the path difference, the delay and the reflection point. It matches the hand-computed cases in the spec: Δ = 1.714 m gives about 100 Hz, and the 6 × 4 × 3 m case gives a 5.83 ms front-wall delay. Every image path is at least as long as the direct path, and a symmetric L/R layout gives mirrored predictions.
- [x] A null inside a surface's predicted range is graded `likely` SBIR. Its candidate carries `predicted_boundary_nulls` and evidence that names the surface and the speaker. This holds through `rew_analyze_room`, `rew_analyze_room_modes` and `rew_optimize_room`.
- [x] A null that no surface predicts keeps SBIR at `possible`, with evidence saying the given positions predict no room-boundary null there.
- [x] The same layout given in metres and in feet gives the same grades and predicted frequencies, within rounding.
- [x] A measurement that is `Combined`, or whose speaker has no position, is analysed as without positions, and the limitation names the reason.
- [x] Outputs that used a placement carry the `geometry_predicted` limitation and `room_positions_used`.
- [x] "no tool takes speaker-to-boundary distances" no longer appears in any output. The missing-evidence text follows the spec.
- [x] The existing ticket-10, ticket-11 and ticket-16 tests pass unchanged.
- [x] The docs show the coordinate convention, including that `length` means front to rear, and the new input.
- [x] The full suite and lint pass.

## Comments

- Implementation choices the spec left open:
  - When the positions make SBIR `likely` and the nearby room mode is only `possible`, SBIR is listed first. `speaker_move_may_not_move_it` is false, and the advice says to change the predicted boundary's distance rather than to move the listening position.
  - Positions given but not used (a `Combined` measurement, or a speaker with no position) are reported with the existing `not_analysed` code.
  - The boundary-gain evidence for peaks now says reinforcement "is not graded from speaker positions", in place of "no speaker-to-boundary distances were given".
- Tests: `src/ticket-3d-01-positions.test.ts` at the tool seam and `src/analysis/room-geometry.test.ts` for the pure geometry. The `optimize-room.test.ts` mock measurement gained the `metadata` field that real measurements always have.
- Code review fixes (after the first commit):
  - The GLM section of `rew_analyze_room` now grades remaining nulls with the same dimensions and positions.
  - A null inside a surface's range counts as predicted even when the range's centre lies above the transition frequency.
  - Unmatched evidence names higher-order wall cancellations, which are deliberately not matched because that would widen the chance of a match, and the advice then points at nearby objects.
  - The Combined case, and tools that take no positions, each get their own limitation wording.
