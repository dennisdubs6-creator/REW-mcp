# Spec: the web app

Status: done
Source: "i want to create a frontend for this app" (2026-12-01).

## Problem

- What the server knows reaches the user as text in a chat, or as the TUI's one-line summaries. The response itself is seen only when a tool is asked for a chart.
- The room is typed into a chat, as numbers, with nothing to look at.
- Without an MCP client nothing can be used at all.

## What was considered

| Way | Verdict |
|---|---|
| A page the server serves itself, written in TypeScript and compiled by `tsc` to browser modules | Built. No dependency, no bundler, one more `tsc` run |
| React with a bundler | Not built: a second toolchain and a dependency tree for five panels. React is here only for the TUI |
| A desktop app | Not built: an installer and a runtime to ship, for what a browser tab does |
| More in the TUI | A terminal cannot draw a response or a room |

## Decisions

- **Two ways in, one server.** `rew-mcp web` runs it alone, with its own measurements. `REW_WEB_PORT` in the MCP server's environment runs it in that process, on the assistant's measurements. Beside the MCP server it is off unless asked for, like the notebook.
- **No analysis in the page.** A tool called from the page goes through `callTool`, the function the MCP handler uses. A test checks that a checkup through the page equals the one through MCP.
- **The server's own words.** Findings, causes, grades, verdicts, refusals and limitations are shown as the tool wrote them. `human_judgment_required` and `confidence_limitations` are on the page with every result, and the demo room is called a demo wherever it is used.
- **Seven tools, none of which plays sound, changes REW or writes to disk**: demo room, ingest, REW connect, list and get, checkup, and of optimize only `validate_adjustment`. Everything else stays with the assistant, whose client asks before a sweep.
- **No guided capture.** `rew_api_capture` exists because an assistant cannot see REW. A person can: the page lists what REW holds and the user says which speaker each is. A speaker is pre-selected only when the title names exactly one.
- **Only this computer's own page may ask.** 127.0.0.1 only; `Host` must name the server (DNS rebinding); every API request carries a token new at each start, in a header a cross-site request cannot set, and no foreign `Origin` or `Sec-Fetch-Site`; tool calls are JSON only; a Content-Security-Policy without `unsafe-inline`. Not protected: another program or user on the same computer.
- **The typed room stays in the browser** (local storage), so it is given once and the server still writes nothing. A layout saved in the notebook is used by name, with the server's own refusal after a logged change.
- **Smoothing is for looking only.** The curve endpoint smooths and thins a copy; every finding comes from the stored measurement.
- **The page asks every 3 seconds** what the server holds, instead of the server pushing: the store sends no event for most changes, and the answer is small.

## Evidence (2026-12-01)

In a Chromium browser on macOS, against the built server:

| Tried | Result |
|---|---|
| Demo room, checkup, a finding picked on the chart and in the list | Works; 8 of 46 findings listed, marked by rank |
| Demo room treated, "Check a change" on the 33 Hz peak | "Improved", with the tool's explanation and limits; the two responses drawn alone |
| Three text files chosen, and one dropped on the panel: named for a speaker, not named, not an export | Pre-selected only when named; no import until a speaker is chosen; the parser's own error and advice |
| Room typed with a comma decimal, points placed and dragged | The plan follows; the numbers are kept after a reload; an implausible height is refused in the server's words |
| The demo room left selected with measurements that are not the demo | Refused by the page before any call |
| REW 5.40 Beta 153 (API 0.9.9), holding no measurement | Connects; says REW holds none |
| A stand-in for REW's API with four measurements | Lists, loads with the speaker chosen, marks what is loaded; the stand-in saw only GETs |
| A layout saved in the notebook (two angled panels), with a change logged after it | Drawn with its standing surfaces; not used until "nothing moved" is ticked, then the checkup names it |
| Beside the real MCP server (`REW_WEB_PORT`) | A measurement loaded through MCP appears without a reload; one loaded on the page is checked through MCP |
| The server restarted under an open page | The page says so and offers to reload |
| Light and dark; a 390 px wide window | Readable; one column when narrow |

Not tried: Safari and Firefox; loading a real measurement from the real REW (it held none); Windows and Linux.

## Out of scope

- Anything that plays sound, starts a sweep, changes REW or writes to disk.
- Decay, waterfall and impulse charts; target curves; averaging; GLM; experiments; treatment validation; the session workflow.
- Saving a layout or logging to the notebook from the page; removing a measurement.
- Drawing or editing scanned surfaces in three dimensions; a typed room that is not a box.
- Reaching the page from another device.
- The desktop bundle does not offer `REW_WEB_PORT` in its settings.
