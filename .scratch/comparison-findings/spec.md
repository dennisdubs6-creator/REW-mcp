# Spec: Comparison findings (original, similar projects, methodology)

Status: done, except ticket 20 (`needs-info`: a real measurement with positions) and ticket 16 (`wontfix`: not publishing). Tickets 17 and 19 were decided on 2026-11-29; see their Comments.
Source: comparison of this fork with the original (`koltyj/REW-mcp`, `upstream/main` at 1d1f754), with `daredoole/audio-calibration-mcp` and other REW servers, and an acoustics review, 2026-11-29. Builds on `.scratch/trustworthy-advice/` and `.scratch/3d-room/`.

## Problem Statement

The fork analyses measurements more correctly than the original, but the comparison found four groups of problems.

How each finding was checked:
- **(L)** against the REW running on this machine (5.40 Beta 153, API 0.9.9), read-only.
- **(H)** by running the code at HEAD `ce834ac`.
- **(C)** measured during the comparison on the tree before `ce834ac`; the files involved have not changed since.
- **(R)** read in the code, not exercised.

All (H) and (C) numbers come from synthetic signals, not real rooms.

**1. The live REW path does not work on current REW.**
- `GET /measurements` returns an object keyed by index (`{"1": {"title": …, "uuid": …}}`). `listMeasurements` requires an array and returns an empty list (`src/api/rew-client.ts:429`). Connect counts 0 measurements (`:321`). (L)
- `GET /application` returns 404; connect calls it for the version (`:326`). (L)
- 19 call sites use a method and path that REW's own API description (`GET /doc.json`, 384 paths, 608 operations) does not list. See "REW API mismatches" below. (L)
- The original has the same faults. Its maintainer has an unmerged fix branch, `upstream/fix/rew-reliability`, and four other forks fixed the measurement list independently.
- Ids are interpolated into mutating URLs without validation or encoding: `group_id: "../measurements"` becomes `DELETE /measurements`, which REW documents as deleting every measurement (`src/api/rew-client.ts:2136`, `src/tools/api-groups.ts:164`). (R)
- `rew_api_connect` takes any `host` (`src/tools/api-connect.ts:19`). (R)
- Sweep and generator level can be set up to 0 dBFS with no confirmation (`src/tools/api-measure.ts:21`, `src/tools/api-generator.ts:21`). No tool carries MCP annotations. (R)

**2. Cause grading has new false positives and lost true positives.**
- With positions given, a null at a random frequency below the transition is graded `likely` SBIR, naming a wall, 47–59% of the time across four layouts ("Layouts" below). The mode match beside it allows 10%. (H)
- There is no depth check. A rear wall whose reflection arrives at 0.25 of the direct amplitude can cut at most 2.4 dB, yet any null at its predicted frequency is graded `likely`. `src/ticket-3d-01-positions.test.ts:97-100` asserts a 15 dB null is `likely` from a reflection that can produce at most 8.8 dB. (H)
- A boundary null above the assumed Schroeder frequency is never offered. A speaker 0.4 m from the front wall in a 5 × 4 × 2.5 m room has a true null at 214 Hz; with dimensions and positions the output says wall placement is "not the usual cause". Without dimensions SBIR is offered. (H)
- Room-mode attribution is close to switched off. In a modal-sum simulation of a 5 × 4 × 2.5 m room, where every peak is a mode by construction, none of the six detected peaks is reported as a mode match. (H)
- A null on a computed mode still says "repositioning the speaker may not move it" when the match itself is `not_informative` (`src/analysis/causes.ts:288-290`). (H)
- The reported frequency of a peak is the geometric mean of its half-depth points (`src/analysis/peaks-nulls.ts:259-261`). On an asymmetric modal peak it lands 2.4–3.7% low (33.1 Hz for a 34.3 Hz mode), outside the ±3% mode tolerance. Two peaks at 132.6 and 137.5 Hz are reported as one at 134.7 Hz, which is the dip between them. (C, H)
- A neighbouring feature skews the baseline: a +9 dB peak at 63 Hz reads 10.9 dB with a null at 110 Hz present, 8.7 dB alone. (C)
- Detection on 32,768 linear-spaced points takes 16.8 s; the original takes 0.28 s (`flankLevel`, `src/analysis/peaks-nulls.ts:103-118`). (C)

**3. Decay and validation still give confident wrong answers.**
- When the noise-floor search fails, the whole impulse response is integrated and `usable_decay_db` is 300 (`src/analysis/decay.ts:382-384, 418`). A 0.3 s room whose decay is 5–20 dB above the noise reads 3.8–8.5 s at `high` confidence. (H)
- The band filter is one second-order section run forward and backward (`src/analysis/decay.ts:751-807`). With a true 0.20 s decay and one 45 Hz mode ringing for 1.0 s, the 125 Hz band reads 0.62 s at `high` confidence. (C)
- `calculateRT60Bands` has no production caller and reads its own filter ringing: 0.47 s at 20 Hz for a single-sample pulse. (C)
- A null that moves from 80 to 105 Hz is "improved 93%, ready for next issue". A null that goes from 14.4 to 13.3 dB is also "ready". (C)
- Repeatability is assumed to be 1 dB (`FEATURE_MATCHING.unchanged_db`, `src/analysis/rules.ts:182`), while outputs say a change is "more than measurement repeatability". Nothing measures it. (R)
- No signal-to-noise figure limits any claim. A measurement fetched through the API is stamped `confidence: 'high'` with no checks (`src/tools/api-get-measurement.ts:145`). (R)
- "+3 dB per boundary (corner = +9 dB)" (`src/optimization/recommendations.ts:168`) is the sound-power figure. Low-frequency pressure at the listener rises by up to 6 dB per boundary. (R)
- "3-6 dB" expected gains are fixed strings with no source (`src/optimization/recommendations.ts:115,119,129,164`, `src/interpretation/prioritization.ts:79,87`, `src/tools/impulse.ts:253`). (R)

**4. The fork still presents itself as the original and has lost its checks.**
- `package.json` is `rew-mcp` 1.0.0 with the original's `mcpName`, author and repository. The README's install commands (`npx -y rew-mcp`) install the original's 1.0.0 from npm, which has dot-named tools that Claude Code rejects. (R)
- `CHANGELOG.md` records none of the breaking changes, lists dot-named tools and a tool that does not exist, and claims CI and npm publishing. (R)
- There is no `.github/` directory. The original has CI on Node 20 and 22. (R)
- Every tool result is JSON text. No `outputSchema`, `structuredContent` or chart. The server declares `listChanged`, `resources.subscribe` and `logging` and implements none (`src/index.ts:32-41`). (R)

## Solution

Twenty tickets in four groups:

- **Live REW path (01–04):** the client matches REW's own API description, ids and host cannot redirect a request, and an opt-in test runs against a real REW.
- **Grading (05–08):** fixtures built from a room model, feature frequencies at the true extremum, boundary nulls graded only on evidence that is unlikely to be chance, and positions used to make mode matches informative again.
- **Measurement trust (09–13):** decay that fails closed, validation that never calls a moved null ready, sourced gain figures, measured repeatability and per-band signal-to-noise.
- **Project and protocol (14–20):** changelog and version, CI, package identity, bounded audible actions, structured results, charts, and a prototype of REW's room simulator.

## User Stories

1. As a studio owner with a current REW, I want the server to see the measurements I have loaded, so that I do not have to export text files.
2. As a studio owner, I want a wall named as the likely cause of a null only when the evidence would rarely arise by chance, so that I do not move speakers for nothing.
3. As a studio owner, I want a peak that sits on a room mode my positions excite to be called one, so that I know EQ or treatment is the right tool.
4. As a studio owner, I want a decay time I cannot trust reported as not measurable, not as 6 seconds at high confidence.
5. As a studio owner, I want "ready for the next issue" only when the issue is gone or clearly smaller, measured against how repeatable my measurements are.
6. As a studio owner, I want the server never to play a signal louder than a stated cap, and never to send a request to anything but REW.
7. As a new user, I want the install instructions to install this fork.
8. As a maintainer, I want every push built, linted and tested.

## Implementation Decisions

REW API mismatches (ticket 03)

Call sites in `src/api/rew-client.ts` whose method and path are absent from REW API 0.9.9:

| Line | Call | Note |
|---|---|---|
| 326 | `GET /application` | no such path; `GET /version` exists |
| 626 | `GET /measurements/{id}/waterfall` | no such path |
| 901 | `GET /audio` | no such path |
| 1103 | `PUT /generator/signal` | path takes `GET` and `POST` |
| 1477 | `POST /measurements/arithmetic` | no such path |
| 1609 | `GET /measurements/{id}/eq/predicted-response` | no such path |
| 1623 | `GET /measurements/{id}/eq/filter-response` | no such path |
| 1637 | `POST /measurements/{id}/eq/match-target` | no such path |
| 1645 | `GET /measurements/{id}/groups` | no such path |
| 1857 | `GET /measure/sweep/lengths` | no such path |
| 1914 | `GET /spl-meter/meters` | no such path |
| 1925 | `GET /spl-meter/{id}/weightings` | no such path |
| 1936 | `GET /spl-meter/{id}/filters` | no such path |
| 1951 | `POST /import/frequency-response-file` | no such path |
| 1979 | `POST /import/impulse-response-file` | no such path |
| 2014 | `POST /import/sweep-recording` | no such path |
| 2052, 2063 | `GET`, `POST /eq/defaults` | no such path |
| 2163 | `DELETE /groups/{id}/measurements/{id}` | no such path |

- Only methods and paths were compared. Request bodies and response shapes were not; ticket 03 checks them.
- REW's description is the source of truth: `GET http://127.0.0.1:4735/doc.json` on a running REW. The repo keeps a list of its method and path pairs, not the whole document.
- `upstream/fix/rew-reliability` covers the same ground and can be read for reference (`git fetch upstream`). The histories are unrelated, so it cannot be merged.

Request safety (ticket 02)

- An id that goes into a URL path is a REW UUID or a positive integer index. Anything else is rejected before a request is sent. Accepted ids are still passed through `encodeURIComponent`.
- `host` accepts `127.0.0.1`, `localhost` and `::1`. Any other host needs `REW_ALLOW_REMOTE_HOST=1` in the server's environment.
- The WebSocket bridge refuses a connection that carries a browser `Origin` header.

Fixtures (ticket 05)

- A new pure module in `src/test-support/` builds a frequency response from a rectangular room: a damped modal sum, first-order image-source reflections, or both.
- It returns the same shape as `buildFrequencyResponse`, plus `truth`:
  - each mode's frequency, type, indices and its shape value at the source and at the listener;
  - each surface's path difference, delay, amplitude ratio, first-null frequency and deepest possible null.
- The existing parametric fixtures stay. Every current fixture is a symmetric EQ-shaped feature on a flat baseline, which is why the grading faults pass the suite.

Layouts (tickets 07 and 08)

Positions are `(from_left, from_front, from_floor)` in metres; rooms are length × width × height.

| Room | Speaker | Listener | `likely` SBIR by chance today |
|---|---|---|---|
| 5 × 4 × 2.5 | (1.0, 0.8, 1.2) | (2.0, 3.0, 1.2) | 48% |
| 4.2 × 3.3 × 2.4 | (0.9, 0.6, 1.1) | (1.65, 2.4, 1.2) | 47% |
| 6 × 4.5 × 2.7 | (1.3, 1.0, 1.2) | (2.25, 3.4, 1.2) | 50% |
| 3.6 × 3.0 × 2.4 | (0.8, 0.5, 1.0) | (1.5, 2.0, 1.2) | 59% |

The chance figure is the share of 5,000 null frequencies, log-uniform from 40 Hz to the transition frequency, graded `likely` SBIR.

Boundary-null grading (ticket 07)

- Why frequency alone cannot grade `likely`: one surface with a path difference of 1.714 m ± 0.2 m predicts 90–113 Hz, a third of an octave. Six surfaces cover about half the band.
- The chance of a match is the share of the ±½-octave band around the null (the band the mode test uses) covered by any surface's predicted range. It is reported in the evidence.
- A position match grades `likely` only when both hold:
  - the surface can produce the depth: the null is no deeper than `-20·log10(1 − direct path / reflected path)` plus 3 dB;
  - the match is unlikely to be chance (the mode test's `high` bound, 4%), or the same measurement's impulse response shows a reflection matched to that surface (3d-room ticket 02's matching).
- Otherwise the grade is `possible`. The surface is still named, with its predicted range, the chance figure and, when it applies, the depth it can and cannot explain.
- A boundary null is considered up to 500 Hz whatever the transition frequency. Above the transition it is listed beside the reflection and speaker-response candidates.
- This narrows 3d-room ticket 01, which graded every match `likely`.

Mode matching with positions (ticket 08)

- A mode's pressure shape at a point is `cos(nx·π·x/W) · cos(ny·π·y/L) · cos(nz·π·z/H)`.
- With positions, the candidate modes for a peak are those both the speaker and the listener couple to (shape magnitude above a threshold at both). Fewer candidates lower the chance of a match, so true matches become informative. The chance rule itself does not change.
- For a null, a mode is a candidate when the listener or the speaker sits near its node.
- `speaker_move_may_not_move_it` is set only from a mode match that is itself reported.
- This pulls forward "position-dependent mode strength", deferred in the 3d-room spec.

Decay (ticket 09)

- When no noise floor can be located and the decay is not still falling at the end of the impulse response, decay is not measurable. Nothing is integrated to the end.
- `usable_decay_db` is the measured drop from the peak to the truncation point, never a placeholder.
- Each band's filter is tested on a single-sample pulse. A band whose measured decay is under twice its filter's own decay is `not_measurable`, with that reason.
- The band filter is steep enough that a mode one octave below the band does not set its decay.

Repeatability and signal-to-noise (tickets 12 and 13)

- Repeatability is the sample standard deviation (N − 1) in dB, per third-octave band, across level-aligned measurements of the same position. The worst band is reported, not a median.
- `rew_average_measurements` computes it and stores it on the averaged measurement. Validation reads it from there.
- With repeatability known, "unchanged" means a change under the larger of 1 dB and twice the standard deviation at the feature's frequency. Without it, 1 dB is assumed and the output says it was assumed.
- Signal-to-noise per octave band comes from the impulse response's tail when there is one. A null whose bottom is within 10 dB of the noise is reported as "at least" that deep.
- A measurement with no impulse response reports signal-to-noise as not measured. Missing is never treated as zero.

Project and protocol (tickets 14–20)

- Version 2.0.0, because inputs and outputs changed incompatibly since 1.0.0.
- CI runs build, lint, the test-support type check and the tests on Node 20 and 22. No publish workflow until ticket 16 is answered.
- Analysis tools return `structuredContent` with an `outputSchema`, and keep the JSON text for clients that read only text.
- The server declares only the capabilities it implements.

## Testing Decisions

- Follow `.scratch/trustworthy-advice/spec.md` "Testing Decisions": test at the MCP tool seam with fixtures from `src/test-support/`, and assert on what the user is told.
- Grading and decay tickets use the room-model fixtures from ticket 05, with truth computed independently in the test.
- Chance rates are asserted as an upper bound over a seeded sample, across the four layouts.
- REW client tests mock the shapes REW 0.9.9 returns. Captured responses are trimmed and use made-up titles and notes; nothing from a user's measurements is checked in.
- The live test (ticket 04) is opt-in and never runs in `npm test` or CI.
- Tests go in new files in `src/behaviour-tests/`, named after the behaviour.

## Out of Scope

Found in the comparison and not ticketed here:

- Driving repeat sweeps from `rew_api_measurement_session`, non-blocking measurement with MCP progress and cancellation, restoring REW's blocking mode, and session retry or skip. These follow once tickets 01–04 are done.
- Spread across listening positions (the same statistic as ticket 12, over different positions) and using it in cause grading.
- EQ: cut-only PEQ proposals, REW's match-target with limits, filter export to Equalizer APO, CamillaDSP or miniDSP.
- A minimum-phase or excess-group-delay check of what EQ can correct.
- The transition frequency from measured decay. It is computed from an assumed 0.3 s (`CAUSE_ATTRIBUTION.schroeder_rt60_s`).
- Target comparison per third-octave band against the EBU Tech 3276 / ITU-R BS.1116 tolerance, and statistics weighted per octave, not per point.
- Reflection level from a 1–8 kHz envelope, and the "−10 dB within 15 ms" criterion.
- Shorter output. `rew_analyze_room` returns 9.8k characters against the original's 3.5k for the same input.
- Recording the smoothing, window and timing reference REW applied to a fetched measurement. Asking for smoothing `none` omits the parameter (`src/tools/api-get-measurement.ts:82`), so REW returns whatever smoothing the measurement currently shows.
- A one-page room report in the style of Genelec's GRADE.

## Further Notes

- Order, set by which files each ticket edits:
  - 01, 02, then 03 and 04 (`src/api/rew-client.ts`);
  - 05, then 06, 07, 08 in that order (07 and 08 both edit `src/analysis/causes.ts`);
  - 10 before 12 (`src/analysis/feature-matching.ts`, `src/optimization/validation.ts`);
  - 06 and 09 before 13 (`src/analysis/peaks-nulls.ts`, `src/analysis/decay.ts`);
  - 17 and 20 after 03;
  - 11, 14, 15, 18 and 19 are independent. 14 and 18 both touch `src/index.ts`, a few lines each.
- Agents follow "How to work" in `.scratch/trustworthy-advice/agent-brief.md`.
- Ticket 20 is a prototype: it answers a question and ships no production code.
- Defaults chosen without the user's answer, to revisit if wrong:
  - a position match alone no longer grades a boundary null `likely` (ticket 07);
  - the 3 dB depth margin, the 500 Hz ceiling for boundary nulls and the 4% chance bound (ticket 07);
  - the coupling threshold for mode candidates is left to the ticket, bounded by the chance criterion (ticket 08);
  - twice the standard deviation as the "unchanged" bound, and the 10 dB noise margin (tickets 12 and 13);
  - a peak's reported frequency is its extremum (ticket 06);
  - version 2.0.0 (ticket 14).
- Not verified:
  - request and response bodies of the mismatched endpoints;
  - whether REW answers 401 or 403 to a Pro-only command (the code tests for 403; the original's fix branch says 401);
  - the semantics of REW's `signalToNoisedB` summary field;
  - the WebSocket bridge and the URL normalisation of `../` were read, not exercised;
  - every acoustic figure against a real room.
- References: REW API help (`https://www.roomeqwizard.com/help/help_en-GB/html/api.html`), EBU Tech 3276 (`https://tech.ebu.ch/docs/tech/tech3276.pdf`), ITU-R BS.1116-3, Toole, JAES 63(7/8), 2015.
