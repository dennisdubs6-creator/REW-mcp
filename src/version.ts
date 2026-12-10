/**
 * Server version, reported in the MCP handshake and by `status`. Kept equal to
 * package.json and plugin/.claude-plugin/plugin.json by a contract test.
 * 1.1.0: measurement_data became read-only (the plugin's reviewer allowlist relies on it).
 */
export const SERVER_VERSION = "1.1.0";
/** Oldest server the plugin's read-only reviewer allowlist is safe with. */
export const MIN_SERVER_VERSION_FOR_PLUGIN = "1.1.0";
