/** Where the TUI bridge listens and the TUI looks for it. */

const DEFAULT_BRIDGE_PORT = 52380;

/** `REW_TUI_PORT`, or the default port. */
export function bridgePortFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  return parseInt(env.REW_TUI_PORT ?? String(DEFAULT_BRIDGE_PORT), 10);
}
