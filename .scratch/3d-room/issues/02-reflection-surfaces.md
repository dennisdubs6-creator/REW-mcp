# 02: Reflection surfaces from positions

**What to build:**
- `rew_analyze_impulse` takes the room input with positions.
- Each early reflection lists the room surfaces whose predicted delay matches it, with the reflection point on each.
- A reflection that no surface explains is reported as unmatched.

See `.scratch/3d-room/spec.md`: "Reflection surfaces" and "Guardrails".

**Blocked by:** 01

**Status:** done

**Where:**
- `src/tools/impulse.ts`: the input, and building `surface_candidates` from `firstOrderReflections`.
- `src/types/index.ts`: the `EarlyReflection` fields.
- `src/analysis/reflections.ts`: remove the centre-of-room estimator.
- Docs: `docs/tools/analyze-impulse.md`, `docs/examples.md`, `plugin/`.

- [x] `rew_analyze_impulse` accepts an optional `room_dimensions`, using the shared schema from ticket 01.
- [x] A synthetic IR with a spike at the predicted left-wall delay lists `left_wall` in that reflection's `surface_candidates`. The candidate carries the predicted delay, the residual, and the reflection point in the input unit.
- [x] When two surfaces' predicted delays are both within tolerance, both are listed, best residual first, and `likely_source.surface` names both. The floor and ceiling tie in the spec's 6 × 4 × 3 m layout.
- [x] A spike at a delay that no surface predicts (e.g. a 1.5 ms desk bounce) gets empty `surface_candidates`. `likely_source` then says no room surface predicts this delay with the given positions. It is never forced onto a wall.
- [x] The tolerance is `GEOMETRY_PATH_UNCERTAINTY_M / SPEED_OF_SOUND_M_S`, read from `rules.ts`, and matching uses delays relative to the direct sound only.
- [x] With a placement used, the output carries `geometry_predicted` and `room_positions_used` instead of `reflection_source_unconfirmed`. Without one, the current output and limitation are unchanged.
- [x] A `Combined` measurement, or one whose speaker has no position, falls back to the current behaviour, and the limitation says why.
- [x] `estimateSurfaceFromDelay`, which assumes a centred speaker, is removed if it is still used only by `performEnhancedReflectionAnalysis` and tests. If `performEnhancedReflectionAnalysis` is then used only by tests, it goes too.
- [x] `suggested_treatment` is otherwise unchanged. No treatment gain or reflection level comes from the room model.
- [x] The docs show the new input and an example output.
- [x] The full suite and lint pass.

## Comments

- Implementation choices the spec left open:
  - An unmatched reflection has `likely_source.surface` set to "No room surface (unmatched)" with `confidence: 'low'`. Its significant-reflection action is to find the nearer surface with a mirror before treating, not "Add absorption/diffusion on …".
  - A matched reflection's action names the surfaces in lower case, at the reflection point, after a mirror check. `expected_reduction_db` is unchanged.
  - The `reflection_source_unconfirmed` text no longer says positions "are not inputs". It says why they weren't used and how to pass them.
  - `geometry_predicted` now covers both boundary nulls and reflection surfaces.
- Removed: `estimateSurfaceFromDelay` (it assumed a centred speaker), `performEnhancedReflectionAnalysis`, `EnhancedReflectionAnalysis`, and the private `assessClarity` and `assessCombFilteringRisk` helpers. All of them were used only by tests, and their tests went with them.
- `ticket-11-room-dimensions.test.ts`: the list of tools that advertise `room_dimensions` now includes `rew_analyze_impulse`.
- Tests: `src/ticket-3d-02-reflection-surfaces.test.ts`.
