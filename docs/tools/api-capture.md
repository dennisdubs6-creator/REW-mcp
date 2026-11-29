# Tool: rew_api_capture

Captures a measurement the user takes by pressing Measure in REW. It only reads REW (`GET`), so it needs no REW Pro licence, and it plays nothing.

A measurement is recorded only when it was not in REW before `arm` and the user said which speaker played. Nothing is inferred from its place in REW's list.

| Action | Input | What it does |
|--------|-------|--------------|
| `arm` | `session_id` or (new session) `profile`; `channel` | Notes what REW holds now. `profile`: `stereo_sub` (default), `stereo`, `mono`. `channel` defaults to the next one not measured; a measured one is measured again and replaced |
| `wait` | `session_id`, `wait_seconds` (0-50, default 20) | Looks for a new measurement. `state`: `waiting` (call again), `candidate` (exactly one), `ambiguous` (several: the user chooses) |
| `confirm` | `session_id`, `measurement_uuid`, `speaker_played`, `condition`, `accept_similar` | Fetches it with its impulse response and records it under the speaker the user heard. `unsure` and `both` record nothing |
| `cancel` | `session_id` | Stops waiting; what was recorded is kept |

Sessions are the ones `rew_api_measurement_session` uses. When every channel is measured, call `rew_checkup` with the `session_id`.

## Errors

- `not_a_candidate`: the UUID was in REW before `arm`, or is not in REW.
- `same_speaker_suspected`: the new left or right is nearly identical to the other one. After removing a level offset, their difference over 100 Hz-8 kHz has a standard deviation under 0.5 dB, about what repeated sweeps of one speaker show. Nothing is recorded; `accept_similar: true` records it anyway. The check can miss a wrong speaker and does not prove one.
- `not_armed`, `sequence_error`, `sequence_complete`, `session_error`, `connection_error`.
