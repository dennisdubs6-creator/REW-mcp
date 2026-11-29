# 04: Opt-in live test against a running REW

**What to build:** One command checks the client against a real REW, read-only unless told otherwise.

See `.scratch/comparison-findings/spec.md`: "Testing Decisions".

**Blocked by:** 01

**Status:** done

**Where:**
- New live test file, kept out of the default vitest run.
- `package.json`: a `test:live` script.
- `CONTRIBUTING.md`.

- [x] `npm run test:live` runs only with `REW_LIVE_TEST=1`. `npm test` and CI never open a connection to REW.
- [x] When REW is not reachable, the live test skips with a message that says so.
- [x] By default it only reads: connect, version, list measurements, and for one loaded measurement its summary, frequency response and impulse response. It also reads the audio, generator and measure settings.
- [x] Each read is checked against what the tools report: the count matches, names are not "Unknown", the frequency response has points.
- [x] Anything that plays sound or changes REW runs only with `REW_ALLOW_AUDIO=1` as well.
- [x] The test leaves REW as it found it: no measurement added or deleted in read-only mode, and any setting it changed is restored.
- [x] `CONTRIBUTING.md` says how to run it and what each variable allows.
- [x] The full suite and lint pass.

## Comments

- A fork of the original (GitHub user `mattb`, branch `feat/high-value-rew-api-coverage`) has the same two-variable pattern.
- REW 5.40 Beta 153 was running on the development machine on 2026-11-29 with measurements loaded.

- Done 2026-11-29. The test is `src/ticket-cf-04-live-rew.live.test.ts`, run by `npm run test:live` (`vitest.live.config.ts`). `vitest.config.ts` excludes `src/**/*.live.test.ts`, so `npm test` and CI (`npm run test:coverage`) never load it, with or without `REW_LIVE_TEST=1` (checked with `vitest list`); `tsc` excludes `*.test.ts`, so it is not in `dist/`. Without `REW_LIVE_TEST=1` it prints that it is skipped and opens no connection.
- Read-only by construction: `globalThis.fetch`, the only HTTP route the client uses, is wrapped before any tool runs. Unless `REW_ALLOW_AUDIO=1`, any method other than GET, and any origin other than `http://127.0.0.1:<port>`, is refused before it reaches `fetch`; a guard test checks that POST, PUT and DELETE never reach the real `fetch`, and every step asserts nothing was refused.
- `rew_api_connect` sends only GETs: `/doc.json` (twice: health check, then connect), `/measurements`, `/version`, `/application/blocking`. Nothing to avoid.
- Read-only run against REW 5.40 Beta 153, API 0.9.9 on this machine (28 measurements loaded): all 9 checks passed, 37 GET requests, 0 refused, the same measurement ids at the end as at the start. Connect and list count 28, the same ids in index order, no name "Unknown", every name equal to REW's title. Measurement 1: frequency response 1289 points, equal to REW's magnitude array; impulse response read (REW sent 1,048,576 samples); phase present. Measure, generator and audio status all read without error and agree with the raw `/measure/level`, `/measure/sweep/configuration`, `/generator/status` and `/audio/status`. No disagreement between the tools and REW was found.
- `GET /measure/commands` on this REW: SPL, Filtered SPL, Impedance, Impedance open cal, Impedance short cal, Impedance ref cal, Check levels, Cancel. `rew_api_measure` status reports the same list.
- Not exercised: the `REW_ALLOW_AUDIO=1` block (written, never run here, no POST/PUT/DELETE was sent). It sets the generator to -40 dBFS pink noise, starts it for 2 s, stops it, and restores signal and level; then runs one sweep through `rew_api_measure` `sweep` at -30 dBFS (so it uses whatever command the tool sends), waits up to 90 s for a new measurement, deletes it with `DELETE /measurements/{id}` (no tool deletes a measurement), and restores the measure level and sweep settings. Each tool's answer, including REW's refusal text and `pro_license_required`, is printed. A maintainer running it learns whether REW accepts these mutating bodies, which ticket 03 checked only on paper.
- 2026-11-29, orchestrator, after review: the audible block deleted every id that was new after its sweep, and a new entry without a `uuid` was read as an empty string, which would have sent `DELETE /measurements/` (REW documents `DELETE /measurements` as deleting every measurement). The request guard now refuses any DELETE except `/measurements/{uuid}` for a UUID the run's own sweep added, in every mode, and an added entry without a UUID is reported and left in REW. A guard test covers `/measurements`, `/measurements/`, an index and an existing UUID. Read-only run repeated after the change: 10 passed, 4 skipped, 37 requests, all GET, 28 measurements before and after. The audible block is still unexercised.
