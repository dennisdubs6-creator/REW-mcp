# 04: Opt-in live test against a running REW

**What to build:** One command checks the client against a real REW, read-only unless told otherwise.

See `.scratch/comparison-findings/spec.md`: "Testing Decisions".

**Blocked by:** 01

**Status:** ready-for-agent

**Where:**
- New live test file, kept out of the default vitest run.
- `package.json`: a `test:live` script.
- `CONTRIBUTING.md`.

- [ ] `npm run test:live` runs only with `REW_LIVE_TEST=1`. `npm test` and CI never open a connection to REW.
- [ ] When REW is not reachable, the live test skips with a message that says so.
- [ ] By default it only reads: connect, version, list measurements, and for one loaded measurement its summary, frequency response and impulse response. It also reads the audio, generator and measure settings.
- [ ] Each read is checked against what the tools report: the count matches, names are not "Unknown", the frequency response has points.
- [ ] Anything that plays sound or changes REW runs only with `REW_ALLOW_AUDIO=1` as well.
- [ ] The test leaves REW as it found it: no measurement added or deleted in read-only mode, and any setting it changed is restored.
- [ ] `CONTRIBUTING.md` says how to run it and what each variable allows.
- [ ] The full suite and lint pass.

## Comments

- A fork of the original (GitHub user `mattb`, branch `feat/high-value-rew-api-coverage`) has the same two-variable pattern.
- REW 5.40 Beta 153 was running on the development machine on 2026-11-29 with measurements loaded.
