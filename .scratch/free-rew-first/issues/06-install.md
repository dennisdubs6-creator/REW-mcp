# 06: Install: doctor, demo room, desktop bundle

**What to build:** Someone who does not write code can try a demo room and reach a real measurement without editing JSON.

**Blocked by:** 02

**Status:** done

- [x] `doctor` checks Node, REW, the calibration file and the notebook; it sends only GETs and says what to do.
- [x] `init` prints the configuration; `--write` adds it to Claude Desktop, with a backup, and never overwrites a file it cannot read or a different entry.
- [x] A demo room runs the whole loop without REW; every result made from it says it is synthetic.
- [x] `npm run bundle` builds a Claude Desktop bundle whose manifest is made from package.json and the built tool list.
- [x] The README leads with the ways in, and says what was and was not tried.

## Comments

- Nothing is published. Names, author and contact still come from package.json, which comparison-findings ticket 16 (`needs-info`) decides.
- The bundle was unpacked and run by its manifest over stdio; it was not installed in Claude Desktop.
