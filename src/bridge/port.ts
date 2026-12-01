/** Where the TUI bridge listens and the TUI looks for it. */

const DEFAULT_BRIDGE_PORT = 52380;

/** `REW_TUI_PORT`, or the default port when it is unset or not a port. */
export function bridgePortFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const value = env.REW_TUI_PORT?.trim();
  if (!value) return DEFAULT_BRIDGE_PORT;
  const port = Number(value);
  if (Number.isInteger(port) && port >= 1 && port <= 65535) return port;
  console.error(`[TUI Bridge] REW_TUI_PORT must be a port from 1 to 65535, not "${value}"; using ${DEFAULT_BRIDGE_PORT}`);
  return DEFAULT_BRIDGE_PORT;
}
