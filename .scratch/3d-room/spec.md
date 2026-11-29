# Spec: 3D Room (speaker and listener positions)

Status: ready-for-agent
Source: council decision (Claude Opus 5.5, GPT-6.2 Sol, Gemini 4 Neon) on how to implement a "3D Room", 2026-11-29. Builds on `.scratch/trustworthy-advice/`.

## Problem Statement

I give the server my room's dimensions, but it still can't tell me which wall is causing a problem:

- Every speaker-boundary interference (SBIR) cause is capped at "possible". The output says "no speaker-to-boundary distances were given" (`src/analysis/causes.ts`), and the confidence limitation says "no tool takes speaker-to-boundary distances" (`src/interpretation/guardrails.ts`).
- Each reflection's `likely_source` is guessed from its path length alone, as "Side or rear wall" and similar (`src/tools/impulse.ts`). I can't tell where to put a panel, or where to hold a mirror to check.
- The unused `estimateSurfaceFromDelay` assumes the speaker and listener sit in the middle of the room.

The missing input is where the speakers and the listener are.

## Solution

The room input gains optional 3D positions for the speakers and the listener (the mic position). With them, the server predicts each speaker's first reflection off each of the six room surfaces:

- **A null** that falls where a surface predicts one is graded a `likely` SBIR cause. The evidence names the surface and gives the predicted frequency range.
- **A reflection** in the impulse response whose delay matches a surface's predicted delay lists that surface as a candidate, with the reflection point: where to check with a mirror and where treatment would go.

Every value from the room model is labelled as a prediction from a rigid rectangular room, with stated assumptions. A prediction can raise a cause to `likely` and never higher. When several surfaces fit, all of them are listed.

## User Stories

1. As a studio owner, I want to enter where my speakers and listening position are, in the same unit as my room dimensions, so that the advice is about my layout.
2. As a studio owner, I want a mistyped position (outside the room, or with length and width swapped) rejected with a message that says what is wrong, so that I don't get advice for a room I don't have.
3. As a studio owner, I want a null that my front-wall distance predicts graded as a likely SBIR cause, naming the front wall, so that I know moving the speaker is worth trying.
4. As a studio owner, I want a null that no room surface predicts to say so, so that I look for a nearer surface (desk, stand, console) or another cause.
5. As a studio owner, I want each early reflection to list the room surfaces whose predicted delay matches it, with the reflection point on each, so that I can confirm with a mirror and place treatment.
6. As a studio owner, I want a reflection that no surface explains reported as unmatched, not forced onto a wall.
7. As a studio owner, I want every output that used my positions to echo them back and state the model's assumptions, so that I can spot a wrong number and know how far to trust the prediction.
8. As an existing user, I want calls without positions to behave exactly as they do now.

## Implementation Decisions

Coordinates and input

- Positions are an optional `positions` object inside the existing `room_dimensions` input (`src/tools/room-dimensions.ts`). Positions use the same required `unit` as the dimensions. The input is not renamed, so nothing breaks.
- The origin is the floor at the front-left corner:
  - "Front" is the wall behind the main speakers.
  - "Left" is as the seated listener sees it, facing the front.
- Each position is `{ from_left, from_front, from_floor }`:
  - `from_left` runs across `width`;
  - `from_front` runs along `length`;
  - `from_floor` runs up `height`.
- The keys are named after walls so that an LLM or a user does not swap axes. The schema descriptions and `docs/analysis-rules.md` state this, including that `length` now means front to rear.
- `positions` has two parts:
  - `listener`: one position, the mic capsule at ear height.
  - `speakers`: an object keyed by speaker id (`L`, `R`, `C`, `Sub`, `LFE`, `SL`, `SR`, `RL`, `RR`), at least one, each the speaker's acoustic centre.
- `Combined` is not a key, because it has no single position. Keying by id rules out duplicates by construction.
- Validation, with each error carrying its zod path (e.g. `positions.speakers.L.from_left`):
  - Every position is at least 0.05 m from every boundary. A flush-mounted speaker is entered at 0.05 m.
  - The listener is at least 0.3 m from every speaker.
  - When a coordinate exceeds its own axis but would fit the other horizontal axis, the error includes a swap hint, in the style of the existing unit hint.
- Positions are converted to metres once, by a new `roomPositionsInMetres` next to `roomDimensionsInMetres`. Its type sits beside `RoomDimensions` in `src/types/index.ts`.
- Internally a point is `{ x, y, z }` in metres: x = from_left, y = from_front, z = from_floor.
- Positions are passed with each call and never stored. Speakers move during placement work, so stored positions would go stale. Saving the layout with each measurement is deferred.

Selecting the speaker

- A measurement's `speaker_id` (ingest metadata) selects which speaker position is used. The listener position is the mic position for that measurement.
- When the measurement is `Combined`, or its speaker has no position, the analysis runs as if no positions were given, and the limitation says why.

The room model

- One pure module, `src/analysis/room-geometry.ts`. It takes metres and has no tool or zod imports.
- `firstOrderReflections(source, listener, dimensions)` returns six predictions, one per surface (`front_wall`, `rear_wall`, `left_wall`, `right_wall`, `floor`, `ceiling`). Each prediction has:
  - the image-source position;
  - the direct path, the reflected path and the path difference Δ, in metres;
  - the delay relative to the direct sound, Δ / c;
  - the reflection point on the surface (where the image-to-listener line crosses it).
- The predicted first boundary null for a surface is `c / (2Δ)`. Its range comes from Δ ± `GEOMETRY_PATH_UNCERTAINTY_M` (0.2 m, which allows about ±0.1 m on each of the speaker and listener positions).
- The reflection-delay tolerance is derived from the same constant: `GEOMETRY_PATH_UNCERTAINTY_M / c`, about 0.58 ms. Both constants live in `src/analysis/rules.ts` and use `SPEED_OF_SOUND_M_S`.

Cause grading (ticket 01)

- `assessCauses` takes an optional third argument, the speaker's placement: speaker id, source point and listener point, all in metres.
- Without a placement, its output is unchanged.
- With a placement, for a null below the transition frequency:
  - When the null's frequency falls inside the predicted range of one or more surfaces, SBIR is graded `likely`.
    - The candidate gets `predicted_boundary_nulls`: each matching surface with its predicted frequency, predicted range and path difference.
    - The evidence names the surfaces and the speaker.
    - The candidate is listed even when its quarter wavelength exceeds `sbir_max_quarter_wave_m`, because the positions show the boundary is there.
  - When no surface's range covers it, SBIR stays `possible`. The evidence says the given positions predict no room-boundary null near that frequency, so a nearer surface (desk, stand, console) or another cause is more plausible. `quarter_wave_distance` is still given.
- Boundary gain (peaks) and anything above the transition frequency are unchanged.
- A matching room mode and a matching boundary null can both be `likely`. The explanation lists both, as it does now.

Reflection surfaces (ticket 02)

- `rew_analyze_impulse` takes the same optional `room_dimensions` input.
- With a placement, each detected reflection gets `surface_candidates`: every surface whose predicted delay is within tolerance of the measured delay, best match first. Each candidate has the predicted delay, the residual, and the reflection point in the input unit (`from_left`/`from_front`/`from_floor`).
  - `likely_source.surface` names the candidates ("Left wall or ceiling").
  - With no candidate, it says no room surface predicts this delay with the given positions.
  - Delays are relative to the direct sound only. REW's absolute timing is not used.
- Without a placement, the current path-length estimate and its `reflection_source_unconfirmed` limitation stay as they are.
- Arrivals inside the band-limited blanking period are already not detected, so they are not matched.

Guardrails

- A new limitation code, `geometry_predicted`, goes on every output that used a placement. Its text states the assumptions:
  - a rigid rectangular room with first-order reflections only;
  - point sources at the acoustic centre;
  - the positions as given, ±0.1 m;
  - furniture, openings and wall flexing are not modelled.
- The `causes_not_confirmed` limitation's missing-evidence text changes:
  - Without positions it says "speaker and listener positions were not given".
  - When positions were given but not for this speaker, it says "no position was given for speaker <id>".
  - With a placement used, the phrase is omitted.
  - The string "no tool takes speaker-to-boundary distances" is removed.
- Every output that used a placement echoes it as `room_positions_used`: speaker id, speaker position and listener position, in the unit given.
- Nothing from the room model is reported as measured. No EQ values, treatment gains or reflection levels are derived from it.

## Testing Decisions

- Follow `.scratch/trustworthy-advice/spec.md` "Testing Decisions":
  - test at the MCP tool seam with synthetic fixtures (`src/test-support/`);
  - assert on what the user is told: grades, named surfaces, errors, limitations.
- Ground truth is analytic and hand-computed:
  - **On-axis boundary null:** a speaker 0.857 m from the front wall, with the listener 3 m directly in front of it at the same height and distance from the left wall, gives Δ = 1.714 m and a front-wall null at about 100 Hz. Pick dimensions where that null is not on a computed room mode, or assert both causes.
  - **Reflection delay:** in a 6 × 4 × 3 m room, a speaker at (from_left 1, from_front 1, from_floor 1.5) with the listener at (1, 3, 1.5) gives a 2 m direct path. The front-wall image path is 4 m, so the predicted delay is 5.83 ms. The floor and ceiling predictions tie in this layout.
- Unit tests for `room-geometry.ts` are allowed, because the module is pure and its numbers are the contract:
  - every image path is at least as long as the direct path;
  - a symmetric L/R layout gives mirrored predictions.
- Legacy behaviour is locked by the existing ticket-10, ticket-11 and ticket-16 tests passing unchanged.

## Out of Scope

- Any visualization: a 3D viewer, three.js, ASCII 3D in the TUI, or an SVG. If one is wanted later, the council's choice is a two-view SVG (plan and side elevation) served as an MCP resource.
- Position-dependent mode strength (whether a speaker excites a mode, or the seat sits in its null). Deferred to a later ticket.
- Storing positions: a room store, a `rew_set_room_geometry` tool, or a layout saved with each measurement.
- Boundary-gain grading for peaks, and predicted-geometry output on `rew_analyze_room_modes`.
- Non-rectangular rooms, second and later reflections, ray tracing or wave solvers, absorption materials, furniture or desk objects.
- Automatic placement search or recommended target positions.
- Renaming `room_dimensions`.

## Further Notes

- Order: ticket 01, then 02. Ticket 02 reuses the input and the geometry module from 01.
- Agents follow "How to work" in `.scratch/trustworthy-advice/agent-brief.md`, with tests in `src/ticket-3d-NN-*.test.ts`.
- Defaults chosen without the user's answer, to revisit if wrong:
  - no visual in this release;
  - every speaker id can be placed;
  - the input keeps the name `room_dimensions`.
