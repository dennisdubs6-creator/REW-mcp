# 08: Positions make room-mode matches informative

**What to build:** With positions given, only the modes the speaker and listener positions can excite or cancel are candidates, so a true mode match is reported again without raising the chance of a false one.

See `.scratch/comparison-findings/spec.md`: "Mode matching with positions (ticket 08)" and "Layouts".

**Blocked by:** 05, 06, 07

**Status:** ready-for-agent

**Where:**
- `src/analysis/room-modes.ts`: the candidate modes and the chance estimate (`:285-371`).
- `src/analysis/causes.ts`: `roomModeCandidate` and `speaker_move_may_not_move_it` (`:288-290`).
- `src/analysis/room-geometry.ts` or a new module: the mode shape at a point.
- `src/interpretation/room-modes-interpret.ts`, `src/interpretation/feature-advice.ts`.
- Docs: `docs/analysis-rules.md`, `docs/tools/analyze-room-modes.md`.

- [ ] In the 5 × 4 × 2.5 m modal-sum fixture with its positions, a peak on an axial mode that both positions couple to is reported as a mode match naming that mode. Today none of the six detected peaks is.
- [ ] A mode whose shape is near zero at the speaker or at the listener is not offered as the cause of a peak. The evidence says which position sits on its node.
- [ ] A null at the first width mode's frequency, with the listener at half the room's width, names that mode and says the listener sits on its node. The advice is to move the listening position.
- [ ] Across the spec's four layouts, a random frequency below the transition is reported as a mode match at most 10% of the time, for peaks and for nulls. This keeps the guarantee of trustworthy-advice ticket 09.
- [ ] `speaker_move_may_not_move_it` is true only when the mode match is itself reported. Today a `not_informative` match sets it.
- [ ] Without positions, output is unchanged.
- [ ] The docs describe the mode-shape rule and its rigid-rectangular-room assumption.
- [ ] The full suite and lint pass.

## Comments

- Pulls forward "position-dependent mode strength", deferred in `.scratch/3d-room/spec.md` "Out of Scope".
- Re-run at `ce834ac`: the six peaks read `no_mode_nearby` or `not_informative`, and a null exactly on the first length mode (34.3 Hz) is `room_mode: possible`.
- The coupling threshold is this ticket's to choose, bounded by the 10% criterion. Report the value chosen.
