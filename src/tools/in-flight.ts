/**
 * Tool calls that are running and sound they have started, so a shutdown can
 * wait for the one and stop the other (src/index.ts).
 */

const calls = new Set<Promise<unknown>>();
const stops = new Set<() => Promise<unknown>>();

/** Count `call` as running until it settles. */
export function trackCall<T>(call: Promise<T>): Promise<T> {
  const settled = call.then(() => undefined, () => undefined);
  calls.add(settled);
  void settled.then(() => calls.delete(settled));
  return call;
}

/** Resolves when no tool call is running. */
export async function callsSettled(): Promise<void> {
  while (calls.size > 0) await Promise.all(calls);
}

/**
 * Run `play`, which starts sound; until it settles, a shutdown runs `stop`.
 * What `play` does about its own sound when it ends stays its business.
 */
export async function whilePlaying<T>(stop: () => Promise<unknown>, play: () => Promise<T>): Promise<T> {
  stops.add(stop);
  try {
    return await play();
  } finally {
    stops.delete(stop);
  }
}

/** Stop the sound of every running call. Never rejects. */
export async function stopSound(): Promise<void> {
  await Promise.allSettled([...stops].map(stop => stop()));
}
