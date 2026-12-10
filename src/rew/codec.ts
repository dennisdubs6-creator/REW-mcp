/**
 * Pure REW wire-format codec: base64 big-endian float32 <-> Float64Array,
 * plus tolerant JSON parsing for REW's bare Java NaN / Infinity literals.
 */

export function decodeFloats(base64: string): Float64Array {
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length % 4 !== 0) {
    throw new Error(
      `REW float array: decoded byte length ${bytes.length} is not a multiple of 4`,
    );
  }
  const out = new Float64Array(bytes.length / 4);
  for (let i = 0; i < out.length; i++) {
    out[i] = bytes.readFloatBE(i * 4);
  }
  return out;
}

export function encodeFloats(values: ArrayLike<number>): string {
  const bytes = Buffer.alloc(values.length * 4);
  for (let i = 0; i < values.length; i++) {
    bytes.writeFloatBE(values[i], i * 4);
  }
  return bytes.toString("base64");
}

/**
 * Parse a REW JSON payload. REW emits bare Java `NaN`, `Infinity`, and `-Infinity`
 * tokens (e.g. a running SPL meter with no signal returns `"spl": NaN`).
 * String literals are skipped untouched; bare non-finite tokens become `null`.
 */
export function parseRewJson(text: string): unknown {
  return JSON.parse(
    text.replace(/"(?:[^"\\]|\\.)*"|(-?Infinity|NaN)/g, (match, bare) =>
      bare ? "null" : match,
    ),
  );
}
