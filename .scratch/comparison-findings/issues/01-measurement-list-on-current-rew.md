# 01: Measurement list and connect work on current REW

**What to build:** `rew_api_connect` and `rew_api_list_measurements` return the measurements a current REW has loaded.

See `.scratch/comparison-findings/spec.md`: "Problem Statement" group 1 and "Testing Decisions".

**Blocked by:** none

**Status:** ready-for-agent

**Where:**
- `src/api/rew-client.ts`: `connect` (around `:321-330`) and `listMeasurements` (`:425-455`).
- `src/api/schemas.ts`: `MeasurementInfoSchema` (`:37`).
- `src/api/rew-client.test.ts`: the mocks.
- `src/tools/api-connect.ts`, `src/tools/api-list-measurements.ts`.

- [ ] Given the object REW 0.9.9 returns from `GET /measurements`, keyed by index (`{"1": {"title": …, "uuid": …, "date": …, "notes": …}}`), the list has one entry per measurement, with its `uuid`, its index from the key, and its `title` as the name.
- [ ] The array form older REW versions return is still accepted.
- [ ] A 200 response that is neither form is an error that says what was received. It is not an empty list.
- [ ] Connect reports the measurement count from either form.
- [ ] Connect takes REW's version from `GET /version` and no longer calls `GET /application`.
- [ ] `getMeasurement` uses `title` for the name when REW gives no `name`, so a fetched measurement is not called "Unknown".
- [ ] The mocks use the shapes REW 0.9.9 returns, with made-up titles and notes.
- [ ] The full suite and lint pass.

## Comments

- Checked on 2026-11-29 against REW 5.40 Beta 153 (API 0.9.9): `GET /measurements` returns the keyed object, `GET /application` returns 404, `GET /version` returns `{"message": "5.40 Beta 153 API 0.9.9"}`.
