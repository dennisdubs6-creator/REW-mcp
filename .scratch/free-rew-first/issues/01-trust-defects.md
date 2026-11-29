# 01: Trust defects

**What to build:** Nothing the tools say or record goes past what was measured.

**Blocked by:** none

**Status:** done

- [x] Decay asserts no cause and promises no T60.
- [x] Every measurement given to a comparison is compared.
- [x] Silence is not a gain problem, and does not block measuring.
- [x] A session step advances only on exactly one new measurement, told by UUID.
- [x] The impulse response is fetched by default; a measurement without one still loads.
- [x] No mic calibration file: at most medium confidence, and stated.
- [x] REW's title, date, notes and timing reference are kept.
- [x] Sub phase is not compared across sweeps without a timing reference.
- [x] Padding before the peak is not an arrival time.
