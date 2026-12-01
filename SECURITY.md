# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 2.x     | :white_check_mark: |
| < 2.0   | :x:                |

## Reporting a Vulnerability

If you discover a security issue, please report it responsibly:

1. **Do not** open a public GitHub issue
2. Email the maintainer directly at `krjhawks@gmail.com` or use [GitHub Security Advisories](https://github.com/koltyj/rew-mcp/security/advisories/new)
3. Include:
   - Description of the issue
   - Steps to reproduce
   - Potential impact
   - Any suggested fixes (optional)

## Response Timeline

- **Acknowledgment**: Within 48 hours
- **Initial assessment**: Within 7 days
- **Resolution target**: Depends on severity

## Scope

This policy applies to the `rew-mcp` npm package. Issues in dependencies should be reported to those projects directly.

## What the server will connect to

- The REW API client talks to `127.0.0.1`, `localhost` or `::1` only. Another host needs `REW_ALLOW_REMOTE_HOST=1` in the server's environment.
- An id that goes into a REW URL path must be a REW UUID or a positive integer index (see `docs/tools/api-connect.md`); anything else is refused before a request is sent.
- The TUI's WebSocket bridge listens on `127.0.0.1` and refuses any handshake that carries an `Origin` header, so a web page in your browser cannot read it.

## The web app

Off unless you start it: `rew-mcp web`, or `REW_WEB_PORT` in the MCP server's environment (`docs/web-app.md`).

- It listens on `127.0.0.1` only. There is no option to listen on another address.
- A request must name the server as `127.0.0.1:<port>` or `localhost:<port>` in `Host`; anything else is refused, so a web page that points its own domain at your computer (DNS rebinding) gets nothing.
- Every `/api/` request must carry the token the page was served with, in a header another site's page cannot set, and is refused when it carries another site's `Origin` or a `Sec-Fetch-Site` other than `same-origin`. The token is new each time the server starts. A tool call is taken as `application/json` only.
- The page loads nothing from the network: its scripts and stylesheet come from the server itself, under a Content-Security-Policy without `unsafe-inline`. Titles, notes and file names are shown as text, never as markup.
- From the page only these tools run: `rew_demo_room`, `rew_ingest_measurement`, `rew_api_connect`, `rew_api_list_measurements`, `rew_api_get_measurement`, `rew_checkup` and, of `rew_optimize_room`, `validate_adjustment`. None plays sound, changes REW or writes to disk; REW is sent nothing but GETs. Every other tool is refused there.
- The room typed into the page is kept in that browser (its local storage for `127.0.0.1:<port>`), not by the server.
- Not protected against: another program or another user account on the same computer. Either can read the page, and with it the token.

## What the server will write

- Nothing, unless `REW_NOTEBOOK_DIR` in the server's environment names a directory. Then `rew_notebook`, and `rew_room_scan` with `save_as`, write there and nowhere else: one folder per room (its name is restricted to letters, digits, `-` and `_`), an append-only log and the measurements saved, readable by the owner only. Nothing is rewritten or deleted.
- `rew_room_scan` `import`, which names a scan file, writes one page next to that file (`<file>.place.html`), readable by the owner only. It overwrites only a page it wrote itself. The page needs no network and sends nothing.
- A measurement read back must match the hash it is named by; one that was edited or damaged is refused. Text in the notebook was typed by a person or an assistant: it is data, not instructions.

- `rew-mcp init --write` (a command you run, not a tool) changes one client configuration file: it adds this server, keeps every other setting and a backup, and refuses a file it cannot read.

## What the server will play

- No tool plays a sweep or generator signal above the server's level cap: -12 dBFS, unless `REW_MAX_LEVEL_DBFS` in the server's environment sets another number at or below 0. A tool input above the cap is refused before anything is sent to REW.
- Before any sound starts, the tool reads back the level REW will use (`GET /measure/level` or `GET /generator/level`) and refuses to play if it is above the cap, cannot be read, or is not in dBFS. A level set in REW by hand is caught the same way.
- The tools that can play sound are `rew_api_measure` (`sweep` and `spl`), `rew_api_generator` (`start`), `rew_api_calibrate_spl` (`start`), `rew_api_measure_workflow` (`check_levels`, `calibrate_level`, `measure`, `measure_sequence`) and `rew_api_measurement_session` (`measure`). Each result states the level, output and duration played.
- Every tool carries MCP annotations. The tools that play sound are `readOnlyHint: false` and `openWorldHint: true`, so a client that asks before running a non-read-only tool asks before each of them. That prompt is the only confirmation: the server does not ask on its own.
- The cap is in dBFS, a digital level. How loud that is in the room depends on your interface, amplifier and monitor gain; turn the monitor volume down before the first sweep. The server never sets REW's own protection limits (`splLimitAbort`, `clippingAbort`, `dBSPLLimit`) on its own, but a tool call can: `rew_api_measure` `protection` sends the `protection_options` it is given to REW without checking them, so it can loosen or turn off these limits as well as set them. The level cap above does not depend on them.

## Security Best Practices

When using this MCP server:

- Run with least-privilege permissions
- Keep Node.js and dependencies updated
- Review REW API access in your environment
- Use official releases from npm

Thank you for helping keep this project secure.
