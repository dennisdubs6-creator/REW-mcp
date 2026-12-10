import { describe, expect, it } from "vitest";
import { RewClient } from "./client.js";
import { unknownSchema } from "./types.js";
import { listMeasurements } from "./shared.js";

const BASE_URL = process.env.REW_API_URL ?? "http://127.0.0.1:4735";

async function isRewReachable(): Promise<boolean> {
  try {
    const res = await fetch(`${BASE_URL}/application/commands`, {
      signal: AbortSignal.timeout(1000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

const live = await isRewReachable();

describe.skipIf(!live)("Live REW API integration (read-only)", () => {
  const client = new RewClient({ baseUrl: BASE_URL });

  it("connects to running REW and lists measurements and commands", async () => {
    const commands = await client.get("/application/commands", unknownSchema);
    expect(Array.isArray(commands)).toBe(true);
    const measurements = await listMeasurements(client);
    expect(Array.isArray(measurements)).toBe(true);
  });
});
