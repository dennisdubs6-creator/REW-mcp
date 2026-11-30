# 16: Package and registry identity

**What to build:** The package, plugin and contact details name this fork, not the original.

See `.scratch/comparison-findings/spec.md`: "Problem Statement" group 4.

**Blocked by:** none

**Status:** wontfix

Questions for the user:

1. Will this fork be published (npm, the MCP registry, Smithery), or only installed from git?
2. If published, under what package name? `rew-mcp` on npm belongs to the original.
3. What `mcpName`? Today it is `io.github.koltyj/rew-mcp`.
4. Should the MCP server keep the name `rew-mcp`? The plugin hook matcher `mcp__rew-mcp__rew_…` depends on it (`src/index.ts:26`, `plugin/hooks/hooks.json:6`), so the two change together.
5. Which address should receive security and conduct reports?

**Where:**
- `package.json`: `:2` name, `:6` `mcpName`, `:61` author, `:65` repository, `:68` bugs, `:70` homepage.
- `smithery.yaml:7`: `npx -y rew-mcp`.
- `plugin/.claude-plugin/plugin.json:6-9`: author and repository.
- `SECURITY.md:15`, `CODE_OF_CONDUCT.md:40`: the original maintainer's address.
- `CHANGELOG.md:63`: the release link.
- `README.md:273, 279`: copyright line and issue links.

- [ ] Every place above names this fork, per the answers.
- [ ] `LICENSE` keeps the original copyright line, as MIT requires, and adds this fork's.
- [ ] If the server name changes, the plugin hook matcher changes with it and the plugin's commands still resolve.
- [ ] No link in the repo points a user at the original for installing, reporting bugs or reporting security issues.
- [ ] The full suite and lint pass.

## Comments

- The original's npm 1.0.0 is the only published version. It has dot-named tools, which Claude Code rejects.
- Publishing as an MCP bundle to the official registry is how `daredoole/audio-calibration-mcp` is listed; no other REW server is.
- Closed on 2026-11-30: the user will not publish this fork; it is for their own use for now. The questions above come back if that changes.
