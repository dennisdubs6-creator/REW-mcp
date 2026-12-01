/**
 * REW Text Export Parser
 * 
 * Parses Room EQ Wizard frequency response and impulse response text exports.
 * Based on the specification in docs/file-formats.md
 */

import type {
  FrequencyResponseData,
  ImpulseResponseData,
  ParsedFileMetadata,
  DataQuality,
  DataQualityWarning,
  ConfidenceLevel,
  SampleRateSource
} from '../types/index.js';

/** An impulse response as the text parser returns it: always says where its sample rate came from. */
export type ParsedImpulseResponse = ImpulseResponseData & { sample_rate_source: SampleRateSource };

export interface ParseResult {
  frequency_response: FrequencyResponseData;
  impulse_response?: ParsedImpulseResponse;
  parsed_metadata: ParsedFileMetadata;
  data_quality: DataQuality;
}

/**
 * Split a REW data line into columns while preserving European decimal commas.
 */
function splitDataLine(trimmed: string, expectMultiColumn: boolean): string[] {
  if (trimmed.includes('\t')) {
    return trimmed.split(/\t+/).map(p => p.trim()).filter(Boolean);
  }
  if (trimmed.includes(';')) {
    return trimmed.split(/\s*;\s*/).filter(Boolean);
  }
  if (/,\s+/.test(trimmed)) {
    return trimmed.split(/\s*,\s*/).filter(Boolean);
  }
  if (/\s+/.test(trimmed)) {
    return trimmed.split(/\s+/).filter(Boolean);
  }
  if (trimmed.includes(',')) {
    const commaCount = (trimmed.match(/,/g) || []).length;
    // If dots are present (e.g. "20.0,80.5,-45.2"), or 2+ commas, or caller requires >=2 cols,
    // treat commas as column delimiters rather than a single European decimal.
    if (trimmed.includes('.') || commaCount >= 2 || expectMultiColumn) {
      return trimmed.split(',').map(p => p.trim()).filter(Boolean);
    }
  }
  return [trimmed];
}

/** A frequency-response column header: `Freq(Hz) SPL(dB) …`, starred or not, in any delimiter. */
const FREQUENCY_COLUMNS = /^\*?\s*freq(?:uency)?\s*(?:[([]\s*hz\s*[)\]])?[\s,;]+(?:spl|mag|level|db)/i;

/** True when the lines above the first data line name frequency and level columns. */
function hasFrequencyColumns(lines: string[]): boolean {
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (FREQUENCY_COLUMNS.test(line)) return true;
    if (line && !line.startsWith('*') && !isNaN(parseNumber(splitDataLine(line, false)[0]))) return false;
  }
  return false;
}

/**
 * Detect the format of a REW export file. A `Freq … SPL` column header decides:
 * a comment may mention an impulse response in a frequency-response export.
 */
export function detectFormat(content: string): 'frequency_response' | 'impulse_response' | 'unknown' {
  const allLines = content.split(/\r?\n/);
  if (hasFrequencyColumns(allLines)) return 'frequency_response';

  const headerLines = allLines.slice(0, 30);

  let sawSampleRate = false;
  let sawFreqHeader = false;

  for (const line of headerLines) {
    const lower = line.trim().toLowerCase();
    if (lower.includes('freq') && (lower.includes('spl') || lower.includes('db') || lower.includes('mag'))) {
      sawFreqHeader = true;
    }
    if (
      (lower.includes('time') && (lower.includes('value') || lower.includes('amplitude'))) ||
      lower.includes('impulse response')
    ) {
      return 'impulse_response';
    }
    if (lower.startsWith('*') && /sample\s*rate/.test(lower)) {
      sawSampleRate = true;
    }
    // REW's standard IR export: un-starred `value // label` header fields
    if (/\/\/\s*(?:sample\s*interval|peak\s*index|response\s*length)/.test(lower)) {
      return 'impulse_response';
    }
  }

  if (sawFreqHeader) {
    return 'frequency_response';
  }
  if (sawSampleRate) {
    return 'impulse_response';
  }

  // Check data pattern
  const dataLines = allLines
    .map(l => l.trim())
    .filter(l => l.length > 0 && !l.startsWith('*'));

  if (dataLines.length >= 3) {
    const sampleRows = dataLines.slice(0, 3).map(l => splitDataLine(l, false));

    // 1-column numeric data -> 1-column impulse response
    if (sampleRows.every(r => r.length === 1 && !isNaN(parseNumber(r[0])))) {
      return 'impulse_response';
    }

    // Multi-column numeric data
    const multiRows = dataLines.slice(0, 3).map(l => splitDataLine(l, true));
    if (multiRows.every(r => r.length >= 2)) {
      const col0 = multiRows.map(r => parseNumber(r[0]));
      if (col0.every(v => !isNaN(v)) && col0[0] < col0[1] && col0[1] < col0[2]) {
        if (col0[0] >= 1) return 'frequency_response'; // Frequencies are typically >= 1 Hz
        if (col0[0] < 1) return 'impulse_response';    // Time values typically start near or below 0
      }
    }
  }

  return 'unknown';
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * Parse metadata from `*` comment lines plus any un-starred header text lines
 * (REW's standard impulse-response export writes its header without `*`).
 */
function parseMetadata(content: string, headerTextLines: string[] = []): ParsedFileMetadata {
  const metadata: ParsedFileMetadata = {};
  const commentLines = content
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l.startsWith('*'))
    .map(l => l.replace(/^\*\s*/, '').trim());

  for (const cleanLine of [...commentLines, ...headerTextLines]) {
    // REW's "Source:" line names the capture device and channel
    if (cleanLine.toLowerCase().startsWith('source:')) {
      metadata.source_description = cleanLine.split(':').slice(1).join(':').trim();
    }

    // REW's "Dated: 05-May-2014 14:12:40"
    const rewDate = cleanLine.match(/\b(\d{1,2})-([A-Za-z]{3})-(\d{4})\b/);
    if (rewDate && !metadata.export_date) {
      const month = MONTHS.indexOf(rewDate[2].toLowerCase());
      if (month >= 0) {
        metadata.export_date = `${rewDate[3]}-${String(month + 1).padStart(2, '0')}-${rewDate[1].padStart(2, '0')}`;
      }
    }

    // REW version (case insensitive for V/v)
    if (cleanLine.toLowerCase().includes('rew') && cleanLine.toLowerCase().includes('v')) {
      const match = cleanLine.match(/REW\s*[Vv]?([\d.]+)/i);
      if (match) metadata.rew_version = match[1];
    }

    // Measurement name
    if (cleanLine.toLowerCase().startsWith('measurement:') ||
        cleanLine.toLowerCase().startsWith('title:') ||
        cleanLine.toLowerCase().startsWith('name:')) {
      metadata.measurement_name = cleanLine.split(':').slice(1).join(':').trim();
    }

    // Date
    if (cleanLine.toLowerCase().includes('date:') || cleanLine.match(/\d{4}[-/]\d{2}[-/]\d{2}/)) {
      const dateMatch = cleanLine.match(/(\d{4}[-/]\d{2}[-/]\d{2})/);
      if (dateMatch) {
        metadata.export_date = dateMatch[1].replace(/\//g, '-');
      }
    }

    // Source description (typically the first comment line)
    if (!metadata.source_description && cleanLine.length > 5) {
      metadata.source_description = cleanLine;
    }
  }

  return metadata;
}

/**
 * Parse a number handling period/comma decimal separators and US/European thousands separators.
 */
function parseNumber(value: string): number {
  const cleaned = value.trim();
  if (!cleaned) return NaN;

  let normalized = cleaned;

  if (cleaned.includes('.') && cleaned.includes(',')) {
    // Disambiguate US thousands (1,234.56) vs European thousands (1.234,56)
    // by checking which separator appears last (the decimal separator)
    if (cleaned.lastIndexOf('.') > cleaned.lastIndexOf(',')) {
      normalized = cleaned.replace(/,/g, '');
    } else {
      normalized = cleaned.replace(/\./g, '').replace(',', '.');
    }
  } else if (cleaned.includes(',') && !cleaned.includes('.')) {
    // Single comma -> European decimal separator
    normalized = cleaned.replace(',', '.');
  }

  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(normalized)) {
    return NaN;
  }

  return parseFloat(normalized);
}

/**
 * Parse frequency response text export
 */
export function parseFrequencyResponse(content: string): ParseResult {
  const warnings: DataQualityWarning[] = [];
  const frequencies: number[] = [];
  const spl: number[] = [];
  const phase: number[] = [];

  const lines = content.split(/\r?\n/);
  let hasPhase = false;

  // Detect column structure from header
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith('*') && line.toLowerCase().includes('phase')) {
      hasPhase = true;
      break;
    }
  }

  // Parse data lines
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    // Skip comment lines and empty lines
    if (!trimmed || trimmed.startsWith('*')) continue;

    const parts = splitDataLine(trimmed, true);

    if (parts.length >= 2) {
      const freq = parseNumber(parts[0]);
      const splVal = parseNumber(parts[1]);
      const phaseVal = parts.length >= 3 ? parseNumber(parts[2]) : 0;

      // Validate values
      if (isNaN(freq) || isNaN(splVal)) continue;

      // Basic sanity checks
      if (freq < 0.1 || freq > 100000) continue;
      if (splVal < -100 || splVal > 200) continue;

      frequencies.push(freq);
      spl.push(splVal);
      phase.push(isNaN(phaseVal) ? 0 : phaseVal);
    }
  }
  
  const checked = frequencyResponseQuality(frequencies, phase, hasPhase);

  return {
    frequency_response: {
      frequencies_hz: frequencies,
      spl_db: spl,
      phase_degrees: phase
    },
    parsed_metadata: parseMetadata(content),
    data_quality: {
      confidence: checked.confidence,
      warnings: [...warnings, ...checked.warnings]
    }
  };
}

/**
 * The data-quality checks on a frequency response: point count, range,
 * monotonic frequencies and phase. Ingest runs them on a parsed export and
 * `rew_api_get_measurement` on a response fetched from REW.
 *
 * @param hasPhase - Whether the data carried a phase column.
 */
export function frequencyResponseQuality(frequencies: number[], phase: number[], hasPhase: boolean): DataQuality {
  const warnings: DataQualityWarning[] = [];
  let confidence: ConfidenceLevel = 'high';
  
  if (frequencies.length < 10) {
    warnings.push({
      type: 'insufficient_data',
      message: `Only ${frequencies.length} data points found`,
      severity: 'error'
    });
    confidence = 'low';
  } else if (frequencies.length < 100) {
    warnings.push({
      type: 'low_resolution',
      message: `Only ${frequencies.length} data points - consider higher resolution export`,
      severity: 'warning'
    });
    confidence = 'medium';
  }
  
  // Check frequency range
  if (frequencies.length > 0) {
    const minFreq = frequencies[0];
    const maxFreq = frequencies[frequencies.length - 1];
    
    if (minFreq > 50) {
      warnings.push({
        type: 'limited_bass_range',
        message: `Data starts at ${minFreq.toFixed(1)} Hz - bass analysis may be limited`,
        severity: 'warning'
      });
    }
    
    if (maxFreq < 10000) {
      warnings.push({
        type: 'limited_treble_range',
        message: `Data ends at ${maxFreq.toFixed(1)} Hz - treble analysis may be limited`,
        severity: 'info'
      });
    }
  }
  
  // Check for monotonic frequencies
  for (let i = 1; i < frequencies.length; i++) {
    if (frequencies[i] <= frequencies[i - 1]) {
      warnings.push({
        type: 'non_monotonic',
        message: 'Frequency values are not strictly increasing',
        severity: 'error'
      });
      confidence = 'low';
      break;
    }
  }
  
  // Check phase data quality
  if (hasPhase && phase.every(p => p === 0)) {
    warnings.push({
      type: 'missing_phase',
      message: 'Phase data appears to be missing or zero',
      severity: 'info'
    });
  }
  
  return { confidence, warnings };
}

/** Standard audio sample rates the parser snaps a derived rate to. */
const STANDARD_SAMPLE_RATES = [
  8000, 11025, 16000, 22050, 32000, 44100, 48000,
  88200, 96000, 176400, 192000, 352800, 384000
];

/** Sample rate used when neither the header nor timestamps give one. */
const ASSUMED_SAMPLE_RATE_HZ = 48000;

/** Fields an impulse-response header can carry (Format A `value // label` lines or `* Sample Rate:`). */
interface ImpulseResponseHeader {
  sampleRateHz?: number;
  peakIndex?: number;
  responseLength?: number;
  startTimeS?: number;
}

/**
 * Snap a derived sample rate to a standard rate within 0.2% (compensates for
 * rounded sample intervals and timestamps), else round to the nearest hertz.
 */
function snapSampleRate(rawRate: number): number {
  const snapped = STANDARD_SAMPLE_RATES.find(sr => Math.abs(rawRate - sr) / sr <= 0.002);
  return snapped ?? Math.round(rawRate);
}

/** True for a sample rate an audio measurement can have. */
export function isPlausibleSampleRate(rate: number): boolean {
  return rate >= 8000 && rate <= 768000;
}

/**
 * Read one header field. Format A writes `48000 // Peak index`; starred
 * headers may write `* Sample Rate: 48000` or `* 48000 // sample rate`.
 * Returns true when the line was a header field.
 */
function readHeaderField(text: string, header: ImpulseResponseHeader): boolean {
  const commentAt = text.indexOf('//');
  if (commentAt >= 0) {
    const value = parseNumber(text.slice(0, commentAt));
    const label = text.slice(commentAt + 2).trim().toLowerCase();
    if (isNaN(value)) return true;
    if (/sample\s*interval/.test(label)) {
      if (value > 0 && isPlausibleSampleRate(1 / value)) header.sampleRateHz = snapSampleRate(1 / value);
    } else if (/sample\s*rate/.test(label)) {
      if (isPlausibleSampleRate(value)) header.sampleRateHz = snapSampleRate(value);
    } else if (/peak\s*index/.test(label)) {
      header.peakIndex = value;
    } else if (/response\s*length/.test(label)) {
      header.responseLength = value;
    } else if (/start\s*time/.test(label)) {
      header.startTimeS = value;
    }
    return true;
  }
  const rateMatch = text.match(/sample\s*rate\s*[:=]?\s*(\d+(?:\.\d+)?)/i) ?? text.match(/^(\d{4,6})\s*hz\b/i);
  if (rateMatch) {
    const rate = parseFloat(rateMatch[1]);
    if (isPlausibleSampleRate(rate)) header.sampleRateHz = snapSampleRate(rate);
    return true;
  }
  return false;
}

/**
 * Parse impulse response text export.
 *
 * Supports both formats in docs/file-formats.md section 2:
 * - Format A (REW standard): un-starred text header, `value // label` header
 *   fields (peak index, response length, sample interval, start time), then
 *   one amplitude per line
 * - Format B: `*` comment header (optionally `* Sample Rate:`), then time and amplitude columns
 *
 * Sample rate, peak index and start time come from the header when present.
 * Without a header rate, Format B derives it from its timestamps and Format A
 * assumes 48 kHz, recording `sample_rate_source: 'assumed'` and a warning.
 *
 * Timestamps can imply a rate no audio measurement has (the first column is
 * not time in seconds). It is returned unrounded, as they give it; ingest
 * rejects it (`isPlausibleSampleRate`).
 */
export function parseImpulseResponse(content: string): {
  impulse_response: ParsedImpulseResponse;
  parsed_metadata: ParsedFileMetadata;
  data_quality: DataQuality;
} {
  const warnings: DataQualityWarning[] = [];
  const header: ImpulseResponseHeader = {};
  const headerText: string[] = [];
  const dataLines: string[] = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('*')) {
      readHeaderField(line.replace(/^\*\s*/, ''), header);
      continue;
    }
    if (line.includes('//')) {
      readHeaderField(line, header);
      continue;
    }
    if (isNaN(parseNumber(splitDataLine(line, false)[0]))) {
      headerText.push(line);
      continue;
    }
    dataLines.push(line);
  }

  // Format from the first data line: one value per line, or time and amplitude.
  const is1ColumnFormat = dataLines.length > 0 && splitDataLine(dataLines[0], false).length === 1;

  const times: number[] = [];
  const samples: number[] = [];
  for (const line of dataLines) {
    const parts = splitDataLine(line, !is1ColumnFormat);
    if (is1ColumnFormat) {
      const value = parseNumber(parts[0]);
      if (!isNaN(value)) samples.push(value);
    } else if (parts.length >= 2) {
      const time = parseNumber(parts[0]);
      const value = parseNumber(parts[1]);
      if (isNaN(time) || isNaN(value)) continue;
      times.push(time);
      samples.push(value);
    }
  }

  // Sample rate: header first; Format B may otherwise use its timestamps.
  let sample_rate_hz = header.sampleRateHz ?? ASSUMED_SAMPLE_RATE_HZ;
  let sample_rate_source: SampleRateSource = header.sampleRateHz ? 'header' : 'assumed';
  if (!is1ColumnFormat && times.length >= 2) {
    const totalSpan = times[times.length - 1] - times[0];
    if (totalSpan > 0) {
      const rawRate = (times.length - 1) / totalSpan;
      const headerAgrees = header.sampleRateHz !== undefined &&
        Math.abs(rawRate - header.sampleRateHz) / header.sampleRateHz <= 0.02;
      if (!headerAgrees) {
        sample_rate_hz = isPlausibleSampleRate(rawRate) ? snapSampleRate(rawRate) : rawRate;
        sample_rate_source = 'timestamps';
      }
    }
  }
  if (sample_rate_source === 'assumed' && samples.length > 0) {
    warnings.push({
      type: 'assumed_sample_rate',
      message: `No sample rate found in header, assuming ${ASSUMED_SAMPLE_RATE_HZ} Hz; ` +
        'times, decay and reflection delays are wrong if the measurement used another rate',
      severity: 'warning'
    });
  }

  if (header.responseLength !== undefined && header.responseLength !== samples.length && samples.length > 0) {
    warnings.push({
      type: 'response_length_mismatch',
      message: `Header gives a response length of ${header.responseLength} samples but ${samples.length} were read; the export may be truncated`,
      severity: 'warning'
    });
  }

  // Largest |sample|: the normalisation reference and the peak when the header gives none.
  let detectedPeakIndex = 0;
  let maxAbs = 0;
  for (let i = 0; i < samples.length; i++) {
    const abs = Math.abs(samples[i]);
    if (abs > maxAbs) {
      maxAbs = abs;
      detectedPeakIndex = i;
    }
  }

  let peak_index = detectedPeakIndex;
  if (header.peakIndex !== undefined && samples.length > 0) {
    if (Number.isInteger(header.peakIndex) && header.peakIndex >= 0 && header.peakIndex < samples.length) {
      peak_index = header.peakIndex;
    } else {
      warnings.push({
        type: 'invalid_peak_index',
        message: `Header peak index ${header.peakIndex} is outside the ${samples.length} samples read; using the largest sample (index ${detectedPeakIndex})`,
        severity: 'warning'
      });
    }
  }

  const start_time_s = header.startTimeS ?? (is1ColumnFormat ? 0 : (times[0] ?? 0));
  const duration_s = is1ColumnFormat
    ? Math.max(0, samples.length - 1) / sample_rate_hz
    : (times.length > 0 ? times[times.length - 1] - times[0] : 0);

  // Normalize samples
  const normalizedSamples = maxAbs > 0
    ? samples.map(s => s / maxAbs)
    : samples;

  const checked = impulseResponseQuality(samples.length);
  warnings.push(...checked.warnings);
  const confidence = checked.confidence;

  return {
    impulse_response: {
      samples: normalizedSamples,
      sample_rate_hz,
      sample_rate_source,
      peak_index,
      start_time_s,
      duration_s
    },
    parsed_metadata: parseMetadata(content, headerText),
    data_quality: {
      confidence,
      warnings
    }
  };
}

/**
 * The data-quality check on an impulse response's length. Ingest runs it on a
 * parsed export and `rew_api_get_measurement` on a response fetched from REW.
 */
export function impulseResponseQuality(sampleCount: number): DataQuality {
  if (sampleCount < 1000) {
    return {
      confidence: 'medium',
      warnings: [{ type: 'short_ir', message: `Impulse response is short (${sampleCount} samples)`, severity: 'warning' }]
    };
  }
  return { confidence: 'high', warnings: [] };
}

/** Several checks' results as one: every warning, and the lowest confidence. */
export function combineDataQuality(...qualities: DataQuality[]): DataQuality {
  const order: ConfidenceLevel[] = ['uncertain', 'low', 'medium', 'high'];
  const confidence = qualities
    .map(q => q.confidence)
    .reduce((lowest, c) => (order.indexOf(c) < order.indexOf(lowest) ? c : lowest), 'high' as ConfidenceLevel);
  return { confidence, warnings: qualities.flatMap(q => q.warnings) };
}

/**
 * Main parse function - auto-detects format
 */
export function parseREWExport(content: string): ParseResult {
  const format = detectFormat(content);
  
  if (format === 'frequency_response') {
    return parseFrequencyResponse(content);
  }
  
  if (format === 'impulse_response') {
    const irResult = parseImpulseResponse(content);
    
    // For IR-only exports, we don't have frequency response
    // Return empty FR with the IR data
    return {
      frequency_response: {
        frequencies_hz: [],
        spl_db: [],
        phase_degrees: []
      },
      impulse_response: irResult.impulse_response,
      parsed_metadata: irResult.parsed_metadata,
      data_quality: irResult.data_quality
    };
  }
  
  // Unknown format - try frequency response parsing as fallback
  const result = parseFrequencyResponse(content);
  result.data_quality.warnings.push({
    type: 'unknown_format',
    message: 'Could not detect file format - parsed as frequency response',
    severity: 'warning'
  });
  result.data_quality.confidence = 'low';
  
  return result;
}
