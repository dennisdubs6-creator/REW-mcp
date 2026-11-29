# 03: Impulse-response ingest reads REW's standard export

**What to build:** An impulse response exported from REW in either documented text format is parsed correctly, at its real sample rate, and a file that yields no usable data is rejected at ingest with a reason.

**Blocked by:** 01

**Status:** done

- [x] The un-starred header format with trailing // comments parses to the full sample count
- [x] Sample rate, peak index and start time are taken from the header when present
- [x] When the header gives no sample rate, 48 kHz is assumed and the output says so
- [x] Ingest returns an error, not success, when zero samples or zero response points were parsed
- [x] A standard-format IR with a true 1.2 s decay is no longer reported as 0.3 s 'well controlled'
- [x] Full suite and lint pass
