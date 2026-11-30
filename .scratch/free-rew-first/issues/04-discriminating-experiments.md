# 04: Discriminating experiments

**What to build:** "Null at 88 Hz: mode or wall?" The assistant names the smallest speaker move that tells, states what each cause predicts, then reports which survived.

**Blocked by:** 02

**Status:** done

- [x] Offered only when the predicted separation exceeds the geometry, move and reading errors.
- [x] Each prediction is stated before the move.
- [x] "Neither" and "both" are results; a boundary the move could not test is never judged.
- [x] A supported boundary is likely only when it can cut that deep; a null that stays confirms no mode.
- [x] The other speaker's response is read as evidence that does not decide.
- [x] Wrong-verdict and inconclusive rates measured on the room-model fixtures and reported with the result.

## Comments

- Rates are in docs/analysis-rules.md, "Experiments". Not tried in a real room: none of the 28 rooms has positions.
- Only first cancellations are predicted; a higher one taken for a first is the main source of wrong verdicts.
