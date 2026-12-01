# Tool: rew_checkup

One call over a set of speakers. It adds no analysis: every finding comes from the shared analysis the detailed tools run, and `details` names those calls.

**Input:** `session_id` (its latest measurement of each channel), or `left_measurement_id`, `right_measurement_id`, `mono_measurement_id` and `sub_measurement_id`; `room_dimensions`; `max_findings` (default 8).

**Findings**, most severe first, then easiest to change:

| `kind` | From |
|--------|------|
| `peak`, `null` | The shared detection, 20-500 Hz. The same one on both speakers (within 1/12 octave) is one finding; a cause is `likely` only where it is on every speaker that shows it |
| `long_decay` | `rew_analyze_decay`: the longest decay per speaker, with the other frequencies over the threshold |
| `reflection` | `rew_analyze_impulse`: `severe` and `significant` early reflections. A surface is named only when the given positions predict it |
| `left_right` | The left/right symmetry analysis, over the bands both channels cover; bands left out are in `not_assessed` |
| `sub_integration` | The sub integration analysis, against each main speaker |

`findings_total` is how many there are before `max_findings`. `not_assessed` lists what could not be checked and why; it is never read as "fine". A measurement given as a speaker it is not labelled as is refused.
