# 08: Recommendations built from structured issues

**What to build:** Recommendations are generated from structured issue data and keep what the originating analysis said. The top-priority item is something to do.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] Frequency, depth, Q and kind reach the recommendation generator as data; nothing is parsed back out of prose
- [ ] The default-frequency fallbacks are gone
- [ ] Each recommendation keeps its own finding's severity, not its section's
- [ ] The top-priority item's action is an action, not an issue label
- [ ] An 'unfixable' finding keeps its own impact text and does not promise a dB improvement
- [ ] Full suite and lint pass
