# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 1.x     | :white_check_mark: |
| < 1.0   | :x:                |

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
- The cap is in dBFS, a digital level. How loud that is in the room depends on your interface, amplifier and monitor gain; turn the monitor volume down before the first sweep. REW's own protection limits (`splLimitAbort`, `clippingAbort`, `dBSPLLimit`) are not set by the server.

## Security Best Practices

When using this MCP server:

- Run with least-privilege permissions
- Keep Node.js and dependencies updated
- Review REW API access in your environment
- Use official releases from npm

Thank you for helping keep this project secure.
