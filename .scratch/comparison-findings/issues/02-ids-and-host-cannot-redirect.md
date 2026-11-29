# 02: Ids and host cannot redirect a request

**What to build:** No tool input can make the server send a request to another endpoint or another machine.

See `.scratch/comparison-findings/spec.md`: "Request safety (ticket 02)".

**Blocked by:** 01

**Status:** done

**Where:**
- `src/api/rew-client.ts`: every path built from an id. Only eight `GET`s are encoded today; `:626`, `:673`, `:1373-1414`, `:1538-1587`, `:1637`, `:1645` and `:2117-2163` are not.
- `src/tools/api-groups.ts` (`:164`), `src/tools/api-measurement-commands.ts`, `src/tools/api-measurement-eq.ts`: the input schemas.
- `src/tools/api-connect.ts` (`:19`): `host`.
- `src/bridge/ws-bridge.ts` (`:106-116`).

- [x] An id that is not a REW UUID or a positive integer index is rejected with a validation error, and no request is sent. `group_id: "../measurements"` is the test case: today it becomes `DELETE /measurements`.
- [x] Every id that reaches a URL path is passed through `encodeURIComponent`.
- [x] `rew_api_connect` accepts `127.0.0.1`, `localhost` and `::1` as `host`. Any other value is rejected with a message naming `REW_ALLOW_REMOTE_HOST=1`, and is accepted when that variable is set.
- [x] The WebSocket bridge closes a connection that carries a browser `Origin` header. The TUI client still connects.
- [x] The full suite and lint pass. (Lint: 0 errors, 35 warnings. Suite: 1311 pass; the 5 failures are `calculateRT60Bands` in `src/analysis/decay.test.ts` and `src/correctness-regressions.test.ts`, from ticket 09's uncommitted work on `src/analysis/decay.ts`. All of this ticket's tests pass.)

## Comments

- The `../` case was read in the code and its URL normalisation checked; it was not sent to REW. Do not test it against a real REW: `DELETE /measurements` deletes every measurement without asking.
- 2026-11-29, orchestrator: with this ticket committed, the committed tree at `fdd483e` passes the full suite (1325 tests), lint (0 errors, 35 warnings), the build and `npx tsc -p src/test-support`, checked in a separate checkout without other tickets' unfinished work. Last box ticked on that basis.
