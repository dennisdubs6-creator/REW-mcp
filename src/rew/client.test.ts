import { afterEach, describe, expect, it } from "vitest";
import { decodeFloats, encodeFloats, parseRewJson } from "./codec.js";
import { RewClient, RewApiError } from "./client.js";
import { awaitMeasurementsCreatedBy } from "./shared.js";
import { wireNumberSchema } from "./types.js";
import { installFetchStub } from "./fetch-stub.js";

describe("REW codec & wire client", () => {
  let restore: (() => void) | undefined;
  afterEach(() => {
    restore?.();
    restore = undefined;
  });

  it("round-trips big-endian float32 arrays and rejects truncated buffers", () => {
    const input = [0, -12.5, 78.25, 100.125];
    const encoded = encodeFloats(input);
    const decoded = decodeFloats(encoded);
    expect(Array.from(decoded)).toEqual(input);
    expect(() => decodeFloats(Buffer.from([1, 2, 3]).toString("base64"))).toThrow(
      /not a multiple of 4/,
    );
  });

  it("normalises bare NaN/Infinity to null while preserving string literals", () => {
    const raw = '{"spl": NaN, "peak": -Infinity, "max": Infinity, "label": "NaN and Infinity"}';
    expect(parseRewJson(raw)).toEqual({
      spl: null,
      peak: null,
      max: null,
      label: "NaN and Infinity",
    });
  });

  it("wireNumberSchema rejects null (normalised NaN) instead of coercing to 0", () => {
    expect(wireNumberSchema.parse("3.5")).toBe(3.5);
    expect(wireNumberSchema.parse(42)).toBe(42);
    expect(() => wireNumberSchema.parse(null)).toThrow();
    expect(() => wireNumberSchema.parse("NaN")).toThrow();
  });

  it("enables blocking mode once across multiple commands and treats 202 as success", async () => {
    const stub = installFetchStub({
      "POST /application/blocking": () => ({ status: 200, body: "ok" }),
      "POST /measure/command": () => ({ status: 202, body: { message: "Accepted" } }),
    });
    restore = stub.restore;

    const client = new RewClient({ baseUrl: "http://127.0.0.1:4735" });
    await client.command("/measure/command", { command: "SPL" });
    await client.command("/measure/command", { command: "SPL" });

    const blockingCalls = stub.calls.filter((c) => c.path === "/application/blocking");
    expect(blockingCalls).toHaveLength(1);
    expect(blockingCalls[0].body).toBe(true);
  });

  it("awaitMeasurementsCreatedBy polls until the async sweep measurement appears", async () => {
    let polls = 0;
    const stub = installFetchStub({
      "POST /application/blocking": () => "ok",
      "POST /measure/command": () => ({ status: 202, body: "Accepted" }),
      "GET /measurements": () => {
        polls++;
        if (polls < 3) {
          return { "1": { uuid: "old-1", title: "Old" } };
        }
        return {
          "1": { uuid: "old-1", title: "Old" },
          "2": { uuid: "new-2", title: "Fresh Sweep" },
        };
      },
    });
    restore = stub.restore;

    const client = new RewClient({
      baseUrl: "http://127.0.0.1:4735",
      measurementPollIntervalMs: 5,
      commandTimeoutMs: 2000,
    });
    const { created } = await awaitMeasurementsCreatedBy(
      client,
      () => client.command("/measure/command", { command: "SPL" }),
      "failed",
    );
    expect(created).toHaveLength(1);
    expect(created[0].uuid).toBe("new-2");
    expect(created[0].index).toBe(2);
  });

  it("throws RewApiError with status on HTTP failure", async () => {
    const stub = installFetchStub({
      "GET /measurements": () => ({ status: 500, rawText: "boom" }),
    });
    restore = stub.restore;

    const client = new RewClient();
    await expect(client.get("/measurements", wireNumberSchema)).rejects.toBeInstanceOf(RewApiError);
  });
});
