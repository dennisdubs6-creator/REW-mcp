/**
 * Test helper: a connected REW client that implements only the given methods.
 */

import type { REWApiClient } from '../api/rew-client.js';

export function fakeClient<T extends { [K in keyof T]: K extends keyof REWApiClient ? unknown : never }>(
  methods: T
): T & REWApiClient {
  return { isConnected: () => true, ...methods } as unknown as T & REWApiClient;
}
