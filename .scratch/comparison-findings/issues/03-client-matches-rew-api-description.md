# 03: Every client call matches REW's API description

**What to build:** Each request the client sends uses a method and path that REW lists in `/doc.json`, with the body and response shape that document gives.

See `.scratch/comparison-findings/spec.md`: "REW API mismatches (ticket 03)".

**Blocked by:** 01, 02

**Status:** ready-for-agent

**Where:**
- `src/api/rew-client.ts`: the 19 call sites in the spec's table.
- `src/api/schemas.ts`.
- The tools that use them: `src/tools/api-audio.ts`, `api-generator.ts`, `api-measure.ts`, `api-measurement-commands.ts`, `api-measurement-eq.ts`, `api-eq.ts`, `api-import.ts`, `api-groups.ts`, `api-spl-meter.ts`, `api-measure-workflow.ts`, `api-measurement-session.ts`.
- Docs: `docs/tools/`, `plugin/`, the tool descriptions in `src/tools/index.ts`.

- [ ] The repo holds a list of the method and path pairs from REW API 0.9.9's `/doc.json`. A test fails when the client can send a pair that is not in it.
- [ ] Each of the 19 call sites is moved to the endpoint REW now offers, or removed together with the tool action that used it. The Comments section records which, per line.
- [ ] For the endpoints the measurement tools use (`/measure/*`, `/generator/*`, `/input-levels/*`, `/spl-meter/*`, `/audio/*`), request bodies and response parsing match the schemas in `/doc.json`. Each difference found is listed in Comments.
- [ ] A Pro-only command that REW refuses reports that a Pro licence is needed, whether REW answers 401 or 403.
- [ ] REW's error text for a 4xx answer reaches the tool's error message. Today the body is dropped (`src/api/rew-client.ts:201`).
- [ ] The test mocks of `/doc.json` match what REW returns: `swagger: '2.0'`, with the API version (`0.9.9`) in `info.version`. Today they return `openapi: '3.0.0'` and a REW version there (`src/api/rew-client.test.ts:29, 87, 980, 1240`).
- [ ] No tool description or doc page names an action that was removed.
- [ ] The full suite and lint pass.

## Comments

- Only methods and paths were compared on 2026-11-29. The body and response differences are for this ticket to find.
- `upstream/fix/rew-reliability` (the original's unmerged branch, `git fetch upstream`) and its PR #35 align the client with API 0.9.5. Read them for reference; the histories are unrelated, so port by hand. Their claims, such as generator signal names and `Start`/`Stop` casing for input levels, are the original author's and were not checked here.
- Other forks reach REW's alignment tool, room simulator and stepped measurement. Those endpoints exist in 0.9.9 (`/alignment-tool/*`, `/roomsim/*`, `/stepped-measurement/*`) and are not part of this ticket.
