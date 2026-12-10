/**
 * Test helper: a fake REW HTTP API that answers every GET with plausible,
 * REW-shaped data and records every request. Used to prove read-only tools
 * only ever GET, and to harvest the output fields tools really return.
 */

import { encodeFloats } from "../rew/codec.js";
import { installFetchStub, type RecordedCall } from "../rew/fetch-stub.js";

export const FAKE_UUID_A = "11111111-1111-4111-8111-111111111111";
export const FAKE_UUID_B = "22222222-2222-4222-8222-222222222222";

const SAMPLE_RATE = 48_000;

function summary(uuid: string, title: string) {
  return {
    uuid,
    title,
    notes: "fake",
    date: "2026-Dec-10 12:00:00",
    startFreq: 15,
    endFreq: 20_000,
    sampleRate: SAMPLE_RATE,
    timingReference: "None",
    delay: 0,
    signalToNoisedB: 55,
    groupName: "fake group",
    groupUuid: "group-1",
  };
}

/**
 * 96 PPO curve from 15 Hz with a modal peak at 53 Hz and an SBIR-like null at 180 Hz
 * (clear of the 4.2 × 3.4 × 2.5 m test room's axial modes).
 * Measurement B has the peak cut to 2 dB, like a post-GLM measurement, so
 * interpret_glm reports a tamed peak.
 */
function spectrum(offsetDb = 0, peakDb = 9) {
  const ppo = 96;
  const n = Math.floor(Math.log2(20_000 / 15) * ppo) + 1;
  const mag: number[] = [];
  for (let i = 0; i < n; i++) {
    const f = 15 * Math.pow(2, i / ppo);
    const peak = peakDb / (1 + Math.pow((f / 53 - 53 / f) * 8, 2));
    const dip = -12 / (1 + Math.pow((f / 180 - 180 / f) * 10, 2));
    mag.push(75 + offsetDb + peak + dip);
  }
  return { unit: "SPL", smoothing: "1/12", startFreq: 15, ppo, magnitude: encodeFloats(mag) };
}

/** Deterministic exponentially decaying noise IR (RT60 ≈ 0.3 s) with one early reflection. */
function impulse() {
  const n = SAMPLE_RATE / 2;
  const samples = new Array<number>(n).fill(0);
  let seed = 12345;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648 - 0.5;
  };
  const start = 240;
  samples[start] = 1;
  samples[start + Math.round(0.004 * SAMPLE_RATE)] = 0.4;
  for (let i = start + 1; i < n; i++) {
    const t = (i - start) / SAMPLE_RATE;
    samples[i] += rand() * 0.2 * Math.pow(10, (-60 * t) / 0.3 / 20) + rand() * 1e-5;
  }
  return {
    startTime: -start / SAMPLE_RATE,
    sampleInterval: 1 / SAMPLE_RATE,
    sampleRate: SAMPLE_RATE,
    timingReference: "None",
    data: encodeFloats(samples),
  };
}

function answerGet(path: string): unknown {
  if (path === "/measurements") {
    return { "1": summary(FAKE_UUID_A, "Fake L"), "2": summary(FAKE_UUID_B, "Fake R") };
  }
  const m = path.match(/^\/measurements\/([^/]+)(\/.*)?$/);
  if (m) {
    const id = decodeURIComponent(m[1]);
    const rest = m[2] ?? "";
    if (rest === "") return summary(id, "Fake");
    if (rest === "/frequency-response") return id === FAKE_UUID_B ? spectrum(1, 2) : spectrum();
    if (rest === "/eq/frequency-response" || rest === "/target-response" || rest === "/group-delay") {
      return spectrum();
    }
    if (rest === "/impulse-response" || rest === "/filters-impulse-response") return impulse();
    if (rest === "/distortion") {
      return { type: "Harmonic distortion", columnHeaders: ["Freq (Hz)", "THD (%)"], data: [[100, 0.5]] };
    }
    if (rest === "/filters") {
      return [{ index: 1, type: "PK", enabled: true, frequency: 53, gaindB: -6, q: 4 }];
    }
    if (rest === "/ir-windows") return { leftWindowType: "Tukey 0.25", rightWindowWidthms: 500 };
    if (rest === "/target-level") return 75;
    if (rest === "/equaliser") return { manufacturer: "Generic", model: "Generic" };
    if (rest === "/target-settings") return { shape: "Full range" };
    return {};
  }
  if (/\/(errors|warnings)$/.test(path)) {
    return [{ time: "2026-Dec-10 12:00:00", title: "Fake warning", message: "fake" }];
  }
  if (path === "/audio/driver") return { driver: "Java" };
  if (path === "/audio/java/num-input-channels") return 2;
  if (path === "/eq/equalisers") return [{ manufacturer: "Generic", model: "Generic" }];
  if (path === "/eq/house-curve") return '""'; // REW sends a JSON string; a raw string is sent as-is
  if (path === "/eq/house-curve-log-interpolation") return true;
  return {};
}

export function installFakeRew(): { calls: RecordedCall[]; restore: () => void } {
  return installFetchStub({
    "*": (call) => (call.method === "GET" ? answerGet(call.path) : { status: 200, body: {} }),
  });
}

/** A REW .txt frequency-response export with a modal peak, for offline ingestion. */
export function fakeFrExport(offsetDb = 0): string {
  const rows = ["* Freq(Hz) SPL(dB) Phase(degrees)"];
  for (let i = 0; i <= 240; i++) {
    const f = 20 * Math.pow(2, i / 24);
    const peak = 9 / (1 + Math.pow((f / 53.3 - 53.3 / f) * 8, 2));
    rows.push(`${f.toFixed(2)}\t${(75 + offsetDb + peak).toFixed(2)}\t0`);
  }
  return rows.join("\n");
}
