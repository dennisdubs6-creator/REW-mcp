# Architecture

## Overview

`rew-mcp` is a stdio-based Model Context Protocol server for Room EQ Wizard workflows. The server exposes REW measurement and analysis capabilities as MCP tools, prompts, and resources so an MCP client can guide a user through calibration, measurement, interpretation, and optimization.

## Runtime Flow

1. `src/index.ts` connects the server `src/server.ts` creates (tools, prompts and resources registered) to stdio.
2. `src/api/rew-client.ts` talks to the local REW HTTP API on `localhost:4735`.
3. Tool handlers in `src/tools/` validate input, call REW or internal analysis modules, and return structured results.
4. Domain logic in `src/analysis/`, `src/interpretation/`, and `src/optimization/` converts raw measurements into findings and recommendations.
5. Session and measurement state is tracked in `src/session/`, `src/store/`, and `src/resources/` so MCP clients can continue multi-step workflows.
6. With `REW_WEB_PORT` set, `src/web/server.ts` serves the web app from the same process, on the same store.

## Protocol

Checked against MCP 2025-11-25, the revision `@modelcontextprotocol/sdk` 1.32.2 implements (`LATEST_PROTOCOL_VERSION`).

- **Capabilities.** The server declares `tools`, `prompts` and `resources`, each with no options (`src/server.ts`). It sends no `list_changed` notification, has no `resources/subscribe` handler and sends no log messages, so it declares none of `listChanged`, `subscribe` or `logging`. Chart resources (`chart://`) appear in `resources/list` as tools make them; a client sees them by listing again.
- **Results.** A successful call returns its result object as JSON text. The analysis tools (`rew_ingest_measurement`, `rew_compare_measurements`, `rew_analyze_room_modes`, `rew_analyze_decay`, `rew_analyze_impulse`, `rew_interpret_with_glm_context`, `rew_average_measurements`, `rew_analyze_room`, `rew_compare_to_target`, `rew_checkup`, `rew_optimize_room`) also declare an `outputSchema` in `tools/list` and return the same object as `structuredContent`; the text is that object serialised. The live REW tools (`rew_api_*`) return text only. A chart asked for with `chart: true` adds a `resource_link` block after the text.
- **Output schemas.** Each `outputSchema` is generated from the TypeScript type that owns the result (listed in `src/tools/output-schemas.generated.ts`) by `src/test-support/output-schema-generator.ts`. `output-schemas.generated.ts` gathers one generated file per tool from `src/tools/output-schemas/`; definitions several tools use are written once, in `shared/`, by the file that declares the type. Each tool still sends a self-contained schema. A test fails when the committed files differ from what the types generate, or when a file there is left over; `npm run schemas` rewrites them. Objects allow properties the schema does not name, so adding a field does not break a client. The test harness lists the tools before calling them, so the SDK client validates every structured result in the test suite against its schema.
- **Errors.** A call to a tool that does not exist is a JSON-RPC error (`-32602`, "Unknown tool: …"). Any other failure is a tool result with `isError: true` and one text block, `{ "status": "error", "error_type", "message", "suggestion"?, "details"? }`, with no `structuredContent`. That covers invalid input, a measurement that is not stored, a failed connect (`connection_error`, with the diagnostics in `details`) and a REW action that did not succeed (`action_failed`, or `license_error` when REW asks for a Pro licence, with the tool's own report in `details`).

## Module Layout

### `src/api/`

HTTP client, schemas, and REW-specific request and response validation.

### `src/tools/`

MCP tool registrations and handlers for measurement control, data ingestion, acoustic analysis, and optimization workflows. `index.ts` holds the tool list, the call handler and the result wrapper; `output-schemas.generated.ts` gathers the analysis tools' output schemas from `output-schemas/`.

### `src/analysis/`

Signal-processing and acoustics algorithms for averaging, decay, peaks and nulls, room modes, reflections, sub integration, and target comparisons.

### `src/interpretation/`

Plain-language interpretation and prioritization layers that convert raw metrics into user-facing guidance. `guardrails.ts` builds the `human_judgment_required` and `confidence_limitations` fields every advice-producing tool output carries (docs/guardrails.md).

### `src/optimization/`

Recommendation generation, validation logic, and success criteria for iterative room and speaker-placement changes.

### `src/prompts/`

Reusable MCP prompts for common workflows such as gain staging, measurement sessions, and optimization loops.

### `src/resources/`

MCP resources that expose session state, measurement payloads, recommendation state, and history over URI-based access.

### `src/cli/`

`rew-mcp doctor` (checks; reads only), `rew-mcp init` (how to add the server to a client; `--write` adds it to Claude Desktop) and `rew-mcp web` (the web app on its own). Without a command, `src/index.ts` starts the server. `scripts/build-bundle.mjs` (`npm run bundle`) packs the server as a Claude Desktop bundle with a manifest made from `package.json` and the built tool list.

### `src/demo/`

The computed demo room (image sources, a small loudspeaker's roll-off, a noise floor). Its measurements carry `synthetic: true`, which every advice output reports as `synthetic_demo`.

### `src/notebook/`

The opt-in room notebook on disk (`REW_NOTEBOOK_DIR`): an append-only log per room and the measurements saved in it, named by their content. Everything else the server holds is in memory.

### `src/room-scan/`

A phone scan of the room: `mesh-file.ts` reads PLY, OBJ and GLB, `surfaces.ts` finds flat surfaces (seeded RANSAC, so a file always gives the same result), `scan-room.ts` puts them and the clicked points in the room's frame, and `place-page.ts` writes the page to click on.

### `src/web/`

The web app (docs/web-app.md): an HTTP server on 127.0.0.1 with one page and a small JSON API, started by `rew-mcp web` or, beside the MCP server, by `REW_WEB_PORT`. `server.ts` holds the request checks (Host, page token, Origin) and the routes; `api.ts` what the page can ask, including the short list of tools it may call through `callTool` (`src/tools/index.ts`), the function the MCP handler uses; `display-curve.ts` the curve to draw. `client/` is the page: TypeScript with its own `tsconfig.json` (DOM, no Node), compiled to browser modules in `dist/web/client/` without a bundler. `client/wire.ts` holds the types both sides compile, and `api.ts` fails to compile when a tool result loses a field the page reads.

### `src/session/` and `src/store/`

Session orchestration and in-memory data storage used by multi-step calibration and measurement flows.

## External Dependencies

- Node.js 20+
- Room EQ Wizard with the REW API enabled
- `@modelcontextprotocol/sdk` 1.32.2 (1.x) for MCP transport and server APIs
- `zod` for runtime validation

## Release Model

- Source is authored in TypeScript under `src/`
- `npm run build` compiles output to `dist/`: the server, then the web app's page (`tsc -p src/web/client`)
- `npm publish` ships the compiled server plus project documentation and governance files
