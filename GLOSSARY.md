# Glossary

Terms used in this codebase. Use them exactly in code, docs and reviews.

**Tool descriptor**: one MCP tool as data: its name, title, description, input schema and handler. Each file in `src/tools/` exports one, built with `defineTool` or `defineRewTool`.

**Tool runner**: the module that runs a tool descriptor (`src/tools/runner.ts`). It parses input, hands REW tools the active connection, and turns every failure into one error envelope. Tools are tested through it.

**Active connection**: the single REW client the server is currently connected through (`src/api/connection.ts`). Set by `rew_api_connect`; read by the tool runner and the TUI bridge.
