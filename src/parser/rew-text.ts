/**
 * Hardened REW Text Export Parser.
 * Handles tab, space, semicolon, and comma delimiters (preserving European
 * decimal commas) and distinguishes FR exports whose header comments happen
 * to mention "impulse response".
 */

import type { FrequencyResponseData, ImpulseResponseData } from "../analysis/types.js";

export interface ParsedRewExport {
  format: "frequency_response" | "impulse_response";
  frequency_response?: FrequencyResponseData;
  impulse_response?: ImpulseResponseData;
  metadata: {
    source_software?: string;
    date?: string;
    smoothing?: string;
    sample_rate_hz?: number;
    sample_rate_source?: "header" | "time_column" | "default_48000";
    has_phase: boolean;
  };
  warnings: string[];
}

function parseNum(token: string): number {
  const cleaned = token.trim().replace(",", ".");
  return Number(cleaned);
}

function splitDataLine(trimmed: string, expectMultiColumn: boolean): string[] {
  if (trimmed.includes("\t")) {
    return trimmed
      .split(/\t+/)
      .map((p) => p.trim())
      .filter(Boolean);
  }
  if (trimmed.includes(";")) {
    return trimmed
      .split(/\s*;\s*/)
      .filter(Boolean);
  }
  if (/,\s+/.test(trimmed)) {
    return trimmed
      .split(/\s*,\s*/)
      .filter(Boolean);
  }
  if (/\s+/.test(trimmed)) {
    return trimmed.split(/\s+/).filter(Boolean);
  }
  if (trimmed.includes(",")) {
    const commaCount = (trimmed.match(/,/g) ?? []).length;
    if (trimmed.includes(".") || commaCount >= 2 || expectMultiColumn) {
      return trimmed
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
    }
  }
  return [trimmed];
}

const FREQUENCY_COLUMNS =
  /^\*?\s*freq(?:uency)?\s*(?:[([]\s*hz\s*[)\]])?[\s,;]+(?:spl|mag|level|db)/i;

function hasFrequencyColumns(lines: string[]): boolean {
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (FREQUENCY_COLUMNS.test(line)) return true;
    if (line && !line.startsWith("*") && !line.startsWith("#")) {
      const parts = splitDataLine(line, false);
      if (parts.length > 0 && Number.isFinite(parseNum(parts[0]))) return false;
    }
  }
  return false;
}

export function detectFormat(
  content: string,
): "frequency_response" | "impulse_response" | "unknown" {
  const allLines = content.split(/\r?\n/);
  if (hasFrequencyColumns(allLines)) return "frequency_response";

  const headerLines = allLines.slice(0, 40);
  let sawSampleRate = false;
  let sawFreqHeader = false;

  for (const raw of headerLines) {
    const lower = raw.trim().toLowerCase();
    if (
      lower.includes("freq") &&
      (lower.includes("spl") || lower.includes("db") || lower.includes("mag"))
    ) {
      sawFreqHeader = true;
    }
    if (
      (lower.includes("time") && (lower.includes("value") || lower.includes("amplitude"))) ||
      lower.includes("impulse response")
    ) {
      return "impulse_response";
    }
    if (lower.includes("sample rate") || lower.includes("sample interval")) {
      sawSampleRate = true;
    }
  }
  if (sawFreqHeader) return "frequency_response";
  if (sawSampleRate) return "impulse_response";

  // Inspect first few numeric lines
  let numericLines = 0;
  let multiCol = 0;
  let firstVal: number | null = null;
  let lastVal: number | null = null;
  for (const raw of allLines) {
    const line = raw.trim();
    if (!line || line.startsWith("*") || line.startsWith("#")) continue;
    const parts = splitDataLine(line, true);
    const v0 = parseNum(parts[0]);
    if (!Number.isFinite(v0)) continue;
    numericLines++;
    if (parts.length >= 2 && Number.isFinite(parseNum(parts[1]))) multiCol++;
    if (firstVal === null) firstVal = v0;
    lastVal = v0;
    if (numericLines >= 20) break;
  }

  if (numericLines === 0) return "unknown";
  if (multiCol >= numericLines * 0.8 && firstVal !== null && firstVal >= 1 && (lastVal ?? 0) > firstVal) {
    return "frequency_response";
  }
  return "impulse_response";
}

export function parseRewTextExport(content: string): ParsedRewExport {
  const format = detectFormat(content);
  if (format === "unknown") {
    throw new Error(
      "Could not detect REW export format: expected frequency response (Freq SPL [Phase]) or impulse response text data",
    );
  }

  const lines = content.split(/\r?\n/);
  const warnings: string[] = [];
  let sourceSoftware: string | undefined;
  let date: string | undefined;
  let smoothing: string | undefined;
  let headerSampleRate: number | undefined;

  for (const raw of lines.slice(0, 40)) {
    const line = raw.trim();
    if (!line.startsWith("*") && !line.startsWith("#")) continue;
    if (/rew|room eq wizard/i.test(line) && !sourceSoftware) {
      sourceSoftware = line.replace(/^[*#\s]+/, "");
    }
    const dated = line.match(/dated?\s*[:=]?\s*(.+)$/i);
    if (dated && !date) date = dated[1].trim();
    const sm = line.match(/smoothing\s*[:=]?\s*([0-9/]+|var|psy|erb|none)/i);
    if (sm && !smoothing) smoothing = sm[1];
    const sr = line.match(/sample\s*rate\s*[:=]?\s*(\d+(?:\.\d+)?)/i);
    if (sr && !headerSampleRate) headerSampleRate = Number(sr[1]);
    const si = line.match(/sample\s*interval\s*[:=]?\s*([0-9.eE+-]+)/i);
    if (si && !headerSampleRate) {
      const interval = Number(si[1]);
      if (interval > 0) headerSampleRate = Math.round(1 / interval);
    }
  }

  if (format === "frequency_response") {
    const frequencies: number[] = [];
    const spl: number[] = [];
    const phase: number[] = [];
    let hasPhase = false;

    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith("*") || line.startsWith("#")) continue;
      if (FREQUENCY_COLUMNS.test(line)) continue;
      const parts = splitDataLine(line, true);
      if (parts.length < 2) continue;
      const f = parseNum(parts[0]);
      const db = parseNum(parts[1]);
      if (!Number.isFinite(f) || !Number.isFinite(db) || f <= 0) continue;
      frequencies.push(f);
      spl.push(db);
      if (parts.length >= 3) {
        const ph = parseNum(parts[2]);
        if (Number.isFinite(ph)) {
          phase.push(ph);
          hasPhase = true;
        } else {
          phase.push(0);
        }
      } else {
        phase.push(0);
      }
    }

    if (frequencies.length === 0) {
      throw new Error("No valid frequency-response data rows found in REW export");
    }

    return {
      format: "frequency_response",
      frequency_response: {
        frequencies_hz: frequencies,
        spl_db: spl,
        phase_degrees: phase,
        smoothing,
      },
      metadata: {
        source_software: sourceSoftware,
        date,
        smoothing,
        has_phase: hasPhase,
      },
      warnings,
    };
  }

  // Impulse response export
  const samples: number[] = [];
  const times: number[] = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("*") || line.startsWith("#")) continue;
    if (/^time\b/i.test(line)) continue;
    const parts = splitDataLine(line, false);
    if (parts.length >= 2) {
      const t = parseNum(parts[0]);
      const v = parseNum(parts[1]);
      if (Number.isFinite(t) && Number.isFinite(v)) {
        times.push(t);
        samples.push(v);
      }
    } else if (parts.length === 1) {
      const v = parseNum(parts[0]);
      if (Number.isFinite(v)) samples.push(v);
    }
  }

  if (samples.length === 0) {
    throw new Error("No valid impulse-response samples found in REW export");
  }

  let sampleRateHz = headerSampleRate;
  let sampleRateSource: "header" | "time_column" | "default_48000" = "header";
  if (!sampleRateHz && times.length >= 2) {
    const dt = times[1] - times[0];
    if (dt > 0) {
      sampleRateHz = Math.round(1 / dt);
      sampleRateSource = "time_column";
    }
  }
  if (!sampleRateHz) {
    sampleRateHz = 48000;
    sampleRateSource = "default_48000";
    warnings.push("Sample rate not found in IR export header; assumed 48000 Hz");
  }

  let peakIndex = 0;
  let maxAbs = -1;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > maxAbs) {
      maxAbs = a;
      peakIndex = i;
    }
  }

  return {
    format: "impulse_response",
    impulse_response: {
      samples,
      sample_rate_hz: sampleRateHz,
      peak_index: peakIndex,
      start_time_s: times[0] ?? 0,
      duration_s: samples.length / sampleRateHz,
    },
    metadata: {
      source_software: sourceSoftware,
      date,
      sample_rate_hz: sampleRateHz,
      sample_rate_source: sampleRateSource,
      has_phase: false,
    },
    warnings,
  };
}
