/**
 * Active connection
 *
 * The one REW client the server is currently connected through.
 * Set by rew_api_connect; read by the tool runner and the TUI bridge.
 */

import type { REWApiClient } from './rew-client.js';

let activeConnection: REWApiClient | null = null;

export function getActiveConnection(): REWApiClient | null {
  return activeConnection;
}

export function setActiveConnection(client: REWApiClient | null): void {
  activeConnection = client;
}
