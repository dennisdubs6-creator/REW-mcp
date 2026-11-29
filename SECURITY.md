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

## Security Best Practices

When using this MCP server:

- Run with least-privilege permissions
- Keep Node.js and dependencies updated
- Review REW API access in your environment
- Use official releases from npm

Thank you for helping keep this project secure.
