# 11: Gain figures are sourced or removed

**What to build:** No output states an expected improvement in dB that was not derived from the measurement, and the boundary-gain sentence gives the right figure.

See `.scratch/comparison-findings/spec.md`: "Problem Statement" group 3.

**Blocked by:** none

**Status:** ready-for-agent

**Where:**
- `src/optimization/recommendations.ts`: `:115`, `:119`, `:129`, `:164`, `:168`.
- `src/interpretation/prioritization.ts`: `:79`, `:87`.
- `src/tools/impulse.ts`: `:253`.
- The doc comments in `src/interpretation/types.ts:40` and `src/optimization/types.ts:36`.
- Docs: `docs/analysis-rules.md`, `docs/tools/`.

- [ ] The boundary sentence no longer says "+3 dB per boundary (corner = +9 dB)". It says low-frequency level can rise by up to 6 dB for each nearby boundary, up to 18 dB in a corner, and less in a real room.
- [ ] "3-6 dB" and "6-10 dB" no longer appear as an expected improvement or reduction in any tool output, unless the number comes from that measurement.
- [ ] Where a figure was derived from the measurement (for example the phase-flip improvement), it is kept and its source is stated. Where it was a fallback string, the output says the size of the improvement cannot be predicted from this measurement.
- [ ] The docs carry no fixed improvement figures.
- [ ] The full suite and lint pass.

## Comments

- +3 dB per boundary is the rise in radiated sound power. Pressure at the listener doubles per boundary at low frequencies, which is +6 dB.
- The +6, +12 and +18 dB figures were confirmed only from a search excerpt of a Genelec manual; the physics is standard.
