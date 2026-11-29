# 18: Structured tool results and honest capabilities

**What to build:** Analysis tools return their result as structured content with a declared schema, errors use the right channel, and the server declares only what it implements.

See `.scratch/comparison-findings/spec.md`: "Project and protocol (tickets 14–20)".

**Blocked by:** none

**Status:** done

**Where:**
- `package.json`: `@modelcontextprotocol/sdk` (`^1.25.2` today).
- `src/index.ts`: the declared capabilities (`:30-41`).
- `src/tools/index.ts`: registration, the result wrapper (`:340`) and the unknown-tool path (`:333`).
- The analysis tools: `analyze-room.ts`, `room-modes.ts`, `decay.ts`, `impulse.ts`, `compare.ts`, `target-compare.ts`, `optimize-room.ts`, `glm-interpret.ts`, `averaging.ts`.
- `src/test-support/mcp-harness.ts`.
- Docs: `docs/architecture.md`, `docs/prompts.md`.

- [x] The SDK is on the current 1.x release. Check the release notes for the version in use before relying on a feature.
- [x] Each analysis tool above declares an `outputSchema` and returns `structuredContent` that validates against it. A test validates one real result per tool.
- [x] The same result is still returned as JSON text, so clients that read only text keep working.
- [x] A call to a tool that does not exist is a protocol error, not an `internal_error` result.
- [x] A failed connect and a failed sweep return `isError: true`.
- [x] The server no longer declares `listChanged`, `resources.subscribe` or `logging` unless it implements them.
- [x] Tool descriptions list every action their schema accepts. Today `rew_api_measure`, `rew_api_audio`, `rew_api_spl_meter` and `rew_api_measure_workflow` omit some.
- [x] The docs cite the MCP revision the server was checked against.
- [x] The full suite and lint pass.

## Comments

- The live-path tools keep text results in this ticket; ticket 03 is changing their shapes.
- Left for later: shorter text output, resource links in place of bare measurement ids, a decimated `measurement://` resource, progress and cancellation for sweeps, and any transport other than stdio.
- The capability, error-path and description findings were read in the code during the comparison, not exercised.
- Done (implementation agent): SDK 1.25.3 -> 1.32.2 (MCP 2025-11-25). Output schemas are generated from the result types by `src/test-support/output-schema-generator.ts` into `src/tools/output-schemas.generated.ts` (`npm run schemas`; `src/tools/output-schemas.test.ts` fails when stale). `rew_ingest_measurement` also returns structured content. The harness lists tools first, so the SDK client validates every structured result in the suite. A live tool's `success: false` and a failed connect are now `isError: true` with `{status, error_type, message, suggestion?, details?}`; `src/server.ts` holds the one server definition and its capabilities.
