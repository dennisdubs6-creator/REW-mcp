# 02: One issue list across all tools

**What to build:** The same measurement gives the same issues, at the same severity, from every analysis tool. One module owns detection thresholds, severity bands, analysed frequency ranges and the speed of sound; no tool re-derives severity. Left/right deviation and band range each have one implementation, and the quantity called 'variance' is named for what it is (range).

**Blocked by:** 01

**Status:** done

- [x] A test ingests one measurement and gets the same issue list and severities from the room analysis, optimisation recommendation, progress check and room-modes tools
- [x] The broad 12 dB dip at 83 Hz no longer gets 'relatively optimal' from one tool and 'needs work' from another
- [x] Thresholds, severity bands and the speed of sound are each defined once
- [x] The analysis-rules doc states the thresholds the code uses
- [x] Full suite and lint pass
