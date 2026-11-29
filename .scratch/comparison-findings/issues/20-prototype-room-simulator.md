# 20: Prototype: predict a speaker move with REW's room simulator

**Type:** prototype

**Question:** With the room's dimensions and the speaker and listener positions set through REW's `/roomsim` API, does the simulated response put nulls and peaks where a measurement of the same room has them, closely enough to rank candidate speaker positions before the user moves anything?

See `.scratch/comparison-findings/spec.md`: "Solution" and "Further Notes".

**Blocked by:** 03

**Status:** needs-info

**Where:**
- A throwaway script outside `src/`. No production code and no new tool.
- REW API 0.9.9 endpoints, all present on 2026-11-29: `/roomsim/room-size`, `/roomsim/absorptions`, `/roomsim/options`, `/roomsim/head-position`, `/roomsim/sources`, `/roomsim/{src}/position`, `/roomsim/{src}/configuration`, `/roomsim/{src}/frequency-response`, `/roomsim/frequency-response`.

Answer these, in this order:

- [x] Can a room, a speaker position and a listener position be set through the API, and a simulated frequency response read back? Give the request and response shapes that worked.
- [x] Does it need a Pro licence, and does it change anything the user would notice in REW? The script must save the simulator's settings first and restore them at the end.
- [x] How long does one simulated position take? Is a search over, say, 50 candidate positions practical?
- [x] For the room-model fixture from ticket 05 (5 × 4 × 2.5 m), do the simulator's null and peak frequencies below 200 Hz agree with the fixture's truth? Give the differences.
- [ ] For one real measurement with measured positions: do the simulator's deepest nulls below 200 Hz fall within the ranges the measurement shows? This step needs the user to supply a measurement and the positions it was taken at.
- [x] Recommendation: build a "what if I move the speaker here" tool on REW's simulator, build our own forward model, or neither. Say what accuracy the answer rests on.

## Comments

- Why it matters: the server tells the user to try moving a speaker without saying where, and gives no predicted effect. REW's help describes the simulator as the rigid-boundary solution to the wave equation, modified for lossy boundaries.
- Two other REW servers expose the simulator (`KevinMeinon/rew-mcp-server` and a fork of the original by GitHub user `mattb`). Neither uses it to rank positions.
- If the real-measurement step cannot be done because none is supplied, answer the others, set the status to `needs-info` and say what is needed.
- Append the result under an `## Answer` heading.

## Answer

Run on 2026-11-29 against REW 5.40 Beta 153, API 0.9.9, on the user's machine. Script and raw results: `.scratch/comparison-findings/prototype-20-roomsim/` (`roomsim-probe.mjs`, `roomsim-results.json`). The two snapshots of the user's own simulator settings (`roomsim-settings-saved.json`, `roomsim-settings-after-restore.json`, identical) are in the same directory on the development machine and are not checked in. The fixture was compiled to a temporary directory outside the repo and imported, so the truth is `buildRoomResponse` itself, not a copy.

**1. Set a room, speaker and listener; read a response back: yes.**

- Every write is a POST that answers `200 {"message": "..."}`:
  - `/roomsim/room-size`: `{"unit":"metres","length":5,"width":4,"height":2.5}`
  - `/roomsim/head-position` and `/roomsim/Left/position`: `{"unit":"metres","fromRear":2.0,"fromLeft":2.0,"fromFloor":1.2}`
  - `/roomsim/absorptions`: `{front,back,left,right,ceiling,floor}`, each a coefficient
  - `/roomsim/sources`: `{"sources":["Left"]}`
  - `/roomsim/options`: the full `RoomSimOptions` object
  - `/roomsim/room-is-sealed`: a bare `true`
  - `/roomsim/Left/configuration`: `{lfMinus3dBHz,enclosureType,invert,delayms,gaindB}`
- Read: `GET /roomsim/Left/frequency-response?micposition=Main` (the summed `/roomsim/frequency-response` needs the same parameter; without it the answer is 400 "must have a query parameter for the mic position"). It returns `{message:"Source: Left at Main", unit:"SPL", smoothing:"None", startFreq:20, ppo:192, magnitude, phase}`. `magnitude` and `phase` are base64 big-endian float32 arrays: 751 points, 20 to 299.9 Hz, log-spaced at 192 points per octave.
- REW's axes differ from the fixture's. REW measures `fromRear` from the rear wall. Its own default puts the speakers at `fromRear` 4.0 in a 5 m room, so the front wall is the speakers' wall. The conversion used is `fromRear = length − from_front`. `fromLeft` and `fromFloor` map directly. A rectangular room's modal response does not change when both points are mirrored, so the response cannot confirm this mapping. Only per-surface absorption would expose a mistake.
- REW clamps `lfMinus3dBHz` to at least 5 Hz (1 was accepted and read back as 5). `enclosureType` is `Sealed` or `Ported` (an invalid value answers 400 with `validValues`).
- Two hazards, both found by a first run that was then discarded:
  - A position written straight after a room-size change was later rescaled by new size / old size. For example, the head was written at `fromLeft` 1.65 in a 3.3 m wide room and read back as 1.36125, the value scaled from the 4 m room before it. The fix is to wait about 1 s after a room-size write, then write the positions and read them back.
  - Responses read during that window were stale.
  - Once the script waited and read each write back, every position held (50 of 50).

**2. Pro licence and side effects: no Pro licence was needed.** Every `/roomsim` call above answered 200 and none returned a licence message.

- `/doc.json` describes every `/roomsim` write as setting a simulator value. None generates a measurement. The help's "Generate … response" buttons are not in the API.
- The user's measurement list had 28 entries before the run and 28 after.
- What the user could notice: while the script ran (about 25 s), an open Room Simulator window would have shown a different room, one source, crossover off, room sealed, and moving speaker positions.
- Afterwards every `/roomsim` setting was written back and read back. That covers room size, absorptions, options, head position, mic offsets, sealed flag, the source list, and the position and configuration of all ten source names. All of them match the saved file, including re-reading a few minutes later.

**3. Time per position: about 3 ms. A 50-position search is practical.**

- Method: `performance.now()` in Node on the same machine, from sending `POST /roomsim/Left/position` to the first `GET …/frequency-response` that returns the final response. The response was polled every 10 ms; "final" means unchanged for the next 300 ms, and that hold is not counted.
- Results over 50 candidates: median 2.9 ms, 90th percentile 4.6 ms, maximum 7.4 ms. The response had always changed by the first poll (1–3 ms).
- The 50 positions took 16 s of wall time, almost all of it the deliberate 300 ms holds. Without them a 50-position search takes well under a second.
- Room-size changes are the slow step, because of the rescale above. Do them once per search, not per candidate.

**4. Fixture 5 × 4 × 2.5 m against the simulator, below 200 Hz: they agree to within about 1%.**

- Setup:
  - Fixture side: `include: 'modes'` (a modal sum; T60 0.4 s), sampled at REW's own frequencies.
  - REW side: the same room and positions, uniform absorption 0.237 (Sabine for T60 0.4 s), room sealed, a single `Left` source (Sealed, −3 dB at 5 Hz), crossover off.
- Feature detection on both curves: a null or peak is a local extremum with ≥ 3 dB prominence within ±⅓ octave. Each fixture feature is matched to the nearest REW feature within ±⅙ octave.

| Fixture null (Hz, depth) | REW null (Hz, depth) | Δ Hz | Δ % |
|---|---|---|---|
| 43.6, 7.4 dB | 44.1, 11.7 dB | +0.5 | +1.1 |
| 108.0, 12.8 dB | 106.8, 14.6 dB | −1.2 | −1.1 |
| 145.1, 9.9 dB | 145.1, 8.6 dB | 0 | 0 |
| 165.9, 6.9 dB | 165.3, 7.3 dB | −0.6 | −0.4 |
| 178.9, 9.0 dB | 178.9, 9.6 dB | 0 | 0 |
| 198.0, 14.0 dB | 198.0, 14.4 dB | 0 | 0 |

| Fixture peak (Hz) | REW peak (Hz) | Δ % |
|---|---|---|
| 68.5 | 68.5 | 0 |
| 138.5 | 139.5 | +0.7 |
| 153.8 | 153.8 | 0 |
| 173.9 | 174.5 | +0.3 |
| 184.9 | 184.9 | 0 |

- Nulls: 6 of 6 matched, mean |Δ| 0.4 Hz (0.4%), maximum 1.1%.
- Peaks: 5 of 5 matched, mean |Δ| 0.2%, maximum 0.7%.
- REW's peaks are within 1.4% of a coupled mode in `truth.modes`: 34.0 Hz against (1,0,0) at 34.3 Hz, 68.5 against (2,0,0) at 68.6, 139.5 against (1,0,2) at 141.4, and 153.8 against (2,0,2) at 153.4. The one exception is a 3 dB bump at 102.3 Hz, which lies between modes.
- The 20–200 Hz curves correlate at r = 0.986, with an RMS difference of 1.65 dB after matching levels.
- Depths differ by up to 4 dB (the 44 Hz null is 11.7 dB deep in REW and 7.4 dB in the fixture). Frequencies agree; depths agree only roughly.
- The other three spec layouts give the same picture at Sabine absorption:

| Room | Nulls matched | Mean / max error | Peaks matched | Mean / max error | Curve r |
|---|---|---|---|---|---|
| 4.2 × 3.3 × 2.4 m | 6/6 | 0.2% / 0.4% | 6/6 | 1.0% / 4.9% | 0.983 |
| 6 × 4.5 × 2.7 m | 9/9 | 0.5% / 1.4% | 10/10 | 0.5% / 1.4% | 0.971 |
| 3.6 × 3 × 2.4 m | 4/4 | 0.4% / 0.7% | 4/4 | 0.1% / 0.3% | 0.984 |

- With absorption 0.1 instead of Sabine, frequencies stay within 3.8% but the curve fit drops (r 0.905–0.958, RMS 2.7–4.8 dB). Absorption matters for levels, not for where the features fall.
- Ranking the 50 candidate speaker positions (5 × 4 × 2.5 m room, listener fixed) by the flatness of the 20–200 Hz response (its standard deviation):
  - The two models' rankings correlate at Spearman 0.81. Across all 50 candidates, 405 of 405 fixture nulls matched a REW null, with a mean error of 0.8%.
  - Their top picks differ. The fixture's best is (0.7 m from left, 0.3 m from front) at 6.15 dB SD; REW ranks it 3rd, at 7.13 dB. REW's best is (1.9, 1.5) at 6.09 dB; the fixture gives it 8.18 dB.
  - So two independent models of the same physics agree on where nulls fall, and broadly on which positions are better, but not on which position is best by a fraction of a dB.

**5. Real measurement with measured positions: not done, needs info.** No measurement with measured positions was supplied. This step needs:
- One existing REW measurement (its ID in REW's list) of a single speaker, without EQ, taken at the main listening position.
- The room's inside length, width and height in metres. Length runs from the wall the speakers face away from (the front wall, behind the speakers) to the rear wall.
- The speaker's acoustic centre (the centre of its front face, which is how REW places sources) and the microphone tip, each given as metres from the front wall, metres from the left side wall as seen from the listening seat facing the speakers, and metres above the floor.
- Optionally, the room's measured T60 or a description of its surfaces, so the absorption can be set from the room rather than from Sabine.

**6. Recommendation: build the "what if I move the speaker here" tool on REW's simulator, when REW is running. Do not build our own forward model for it now.**

- What this rests on:
  - Against an independent modal model, REW puts nulls and peaks below 200 Hz within about 1% (at most 4.9% on one peak, across four rooms).
  - It answers in about 3 ms per position, so a 50–500 position search is cheap.
  - It needs no Pro licence.
  - It changes only simulator settings, which can be saved and restored exactly.
- The fixture already is a forward model of the same physics. Its agreement with REW is what makes either one credible, so it should stay a test oracle rather than become a second predictor.
- What it does not rest on: any real room. Question 5 is open.
- Until question 5 is answered:
  - The tool may claim "moves the predicted nulls from X Hz to Y Hz in an idealised rectangular room".
  - It must not claim a dB improvement, or a single "best" position.
  - Depths differ by up to 4 dB between models, and the best-ranked position depends on the model even when the rankings correlate at 0.81.
- The tool must:
  - save and restore the simulator's settings;
  - wait for a room-size change to settle before writing positions;
  - read every position back;
  - convert from-front to REW's `fromRear`.
