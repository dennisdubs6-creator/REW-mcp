/**
 * Tracks running tool calls and active REW audio output so server shutdown
 * can immediately silence playback and cleanly drain in-flight calls.
 */

const calls = new Set<Promise<unknown>>();
const activeStops = new Map<string, () => Promise<unknown>>();

export function trackCall<T>(call: Promise<T>): Promise<T> {
  const settled = call.then(
    () => undefined,
    () => undefined,
  );
  calls.add(settled);
  void settled.then(() => calls.delete(settled));
  return call;
}

export async function callsSettled(timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (calls.size > 0 && Date.now() < deadline) {
    await Promise.race([
      Promise.all(calls),
      new Promise((resolve) => setTimeout(resolve, Math.max(10, deadline - Date.now()))),
    ]);
  }
}

export function registerSoundStop(key: string, stop: () => Promise<unknown>): void {
  activeStops.set(key, stop);
}

export function unregisterSoundStop(key: string): void {
  activeStops.delete(key);
}

export async function whilePlaying<T>(
  key: string,
  stop: () => Promise<unknown>,
  play: () => Promise<T>,
): Promise<T> {
  registerSoundStop(key, stop);
  try {
    return await play();
  } finally {
    unregisterSoundStop(key);
  }
}

export async function stopAllSound(): Promise<void> {
  const stops = [...activeStops.values()];
  activeStops.clear();
  await Promise.allSettled(stops.map((stop) => stop()));
}
