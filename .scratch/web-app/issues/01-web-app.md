# 01: The page, the checkup and the check of a change

**What to build:** the user opens a page on their own computer, sees the measurements and their response, runs the checkup, and checks whether a change helped, with or without an assistant.

**Blocked by:** none

**Status:** done

- [x] `rew-mcp web` (`--port`, `--no-open`): the web app on its own, on 127.0.0.1.
- [x] `REW_WEB_PORT`: the web app beside the MCP server, on the same measurements; off without it.
- [x] Only the page itself may ask: `Host`, a token per start, `Origin` and `Sec-Fetch-Site`, JSON only, a strict Content-Security-Policy. Each check has a test that fails without it.
- [x] Seven tools from the page, through the function the MCP handler uses; every other tool refused.
- [x] Measurements from REW (read only), from text exports and from the demo room, each with the speaker the user chose.
- [x] The response chart: range, display smoothing, a readout under the pointer, findings marked by rank.
- [x] The room: typed and kept in the browser, the demo room, or a saved layout; a plan with draggable positions.
- [x] The checkup with its findings, what was not checked and what limits the result; the check of a change on a peak or null.
- [x] Tried in a browser: every row of the spec's evidence table.
