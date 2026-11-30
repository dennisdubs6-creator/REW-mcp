# 01: Scan, place, save

**What to build:** the user scans the room with a phone, clicks three points once, and every tool knows the room from then on.

**Blocked by:** none

**Status:** done

- [x] `rew_room_scan` `import`: surfaces and the page to click on.
- [x] `rew_room_scan` `place`: the box, the positions and every surface, as `room_dimensions`.
- [x] `room_dimensions: { saved }` on every tool that takes the room; refused after a logged change.
- [x] `rew_notebook` `save_layout`, for a layout typed once.
- [x] `rew_analyze_impulse` matches reflections to scanned surfaces at any angle.
- [x] Every format, orientation and refusal tested; checked against survey laser scans.
