# 02: Guided manual capture and one-call checkup

**What to build:** With free REW and one or two speakers, the user presses Measure and the assistant picks up each sweep, confirms which speaker played, and says what is wrong in one short list.

**Blocked by:** 01

**Status:** done

- [x] Only GETs are sent to REW; nothing is played.
- [x] Zero or several new measurements are resolved before anything is recorded.
- [x] The speaker is what the user says, never inferred.
- [x] The same speaker measured twice as left and right is refused.
- [x] Stereo-only and mono sessions complete; a channel can be measured again.
- [x] The checkup stays under 15,000 characters and confirms no cause without evidence.

## Comments

- Run read-only on 28 real rooms: 2.3k-7.9k characters per checkup, against 24k-72k for `rew_analyze_room`.
- "All API GET methods are available whenever the API is running" (REW API help); whether this machine's REW is licensed is not reported by the API.
