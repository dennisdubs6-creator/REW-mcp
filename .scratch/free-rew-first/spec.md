# Free REW first: capture, evidence, proof and continuity

From the council of 2026-11-29 (three independent reviews) and a read-only run of the tools on 28 real rooms in REW 5.40 Beta 153.

## Who it is for

Home-studio owners with a measurement mic and no acoustics training, most of them without a REW Pro licence.

## Evidence

- REW's API help: "All API GET methods are available whenever the API is running"; only automated sweeps need Pro. All 28 measurements, none taken through the API, were served with their impulse responses.
- With the defaults, 0 of 28 fetched an impulse response.
- No cause of 133 low-frequency features was graded `likely` (no room had positions).
- All 88 long decays asserted a cause; 67 recommendations promised a T60.
- 16 of 28 had no mic calibration file; all were stamped `high`.
- `rew_analyze_room` returned 24k-72k characters per room.

## Rule

Every feature keeps the project's rule: no cause the data does not support, no invented number, `not_measured` instead of a default.

## Tickets

1. Trust defects
2. Guided manual capture and one-call checkup
3. Treatment proof (decay and reflections before and after)
4. Discriminating experiments
5. Room notebook
6. Install: doctor, demo room, desktop bundle

## Out of scope

A one-number room score, photo-to-layout, a treatment shopping shortlist (each is confident output with no measurement behind it). Package and registry names: comparison-findings ticket 16 is `wontfix`, because this fork is not being published.
