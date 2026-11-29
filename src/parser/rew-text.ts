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
  ConfidenceLevel
} from '../types/index.js';

export interface ParseResult {
  frequency_response: FrequencyResponseData;
  impulse_response?: ImpulseResponseData;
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

/**
 * Detect the format of a REW export file
 */
export function detectFormat(content: string): 'frequency_response' | 'impulse_response' | 'unknown' {
  const allLines = content.split(/\r?\n/);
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

/**
 * Parse metadata from comment lines
 */
function parseMetadata(content: string): ParsedFileMetadata {
  const metadata: ParsedFileMetadata = {};
  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith('*')) continue;

    const cleanLine = line.replace(/^\*\s*/, '').trim();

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
  
  // Validate data quality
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
  
  return {
    frequency_response: {
      frequencies_hz: frequencies,
      spl_db: spl,
      phase_degrees: phase
    },
    parsed_metadata: parseMetadata(content),
    data_quality: {
      confidence,
      warnings
    }
  };
}

/**
 * Parse impulse response text export
 * 
 * Supports both formats:
 * - 2-column format: Time (seconds), Amplitude (common REW export)
 * - 1-column format: Header with sample rate, followed by amplitude values only
 */
export function parseImpulseResponse(content: string): {
  impulse_response: ImpulseResponseData;
  parsed_metadata: ParsedFileMetadata;
  data_quality: DataQuality;
} {
  const warnings: DataQualityWarning[] = [];
  const times: number[] = [];
  const samples: number[] = [];
  
  const lines = content.split(/\r?\n/);

  // Detect format by checking first few data lines
  let is1ColumnFormat = false;
  let headerSampleRate: number | null = null;

  // Look for sample rate in header comments
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith('*')) continue;
    const lower = line.toLowerCase();
    // Look for sample rate in header (e.g., "* Sample Rate: 48000" or "* 48000 // sample rate")
    const sampleRateMatch =
      lower.match(/sample\s*rate[:\s=]+(\d+)/i) ||
      lower.match(/(\d{4,6})\s*(?:hz\b|\/\/\s*sample\s*rate)/i);
    if (sampleRateMatch) {
      const parsedRate = parseInt(sampleRateMatch[1], 10);
      if (parsedRate >= 8000 && parsedRate <= 768000) {
        headerSampleRate = parsedRate;
      }
    }
  }

  // Check first data line to determine format (preserving European single-column decimals)
  const dataLines = lines
    .map(l => l.trim())
    .filter(l => l.length > 0 && !l.startsWith('*'));
  if (dataLines.length > 0) {
    const firstLineParts = splitDataLine(dataLines[0], false);
    if (firstLineParts.length === 1 && !isNaN(parseNumber(firstLineParts[0]))) {
      is1ColumnFormat = true;
    }
  }

  // Parse data lines based on detected format
  for (const trimmed of dataLines) {
    const parts = splitDataLine(trimmed, !is1ColumnFormat);

    if (is1ColumnFormat && parts.length >= 1) {
      // 1-column format: amplitude only, generate time from index
      const value = parseNumber(parts[0]);
      if (isNaN(value)) continue;
      samples.push(value);
    } else if (parts.length >= 2) {
      // 2-column format: time, amplitude
      const time = parseNumber(parts[0]);
      const value = parseNumber(parts[1]);

      if (isNaN(time) || isNaN(value)) continue;

      times.push(time);
      samples.push(value);
    }
  }

  // For 1-column format, generate times from sample rate
  if (is1ColumnFormat && samples.length > 0) {
    const sampleRate = headerSampleRate || 48000; // Default to 48kHz
    for (let i = 0; i < samples.length; i++) {
      times.push(i / sampleRate);
    }
    if (!headerSampleRate) {
      warnings.push({
        type: 'assumed_sample_rate',
        message: 'No sample rate found in header, assuming 48000 Hz',
        severity: 'warning'
      });
    }
  }

  // Calculate sample rate accurately using headerSampleRate or average sample interval
  // (avoids timestamp rounding errors like 1 / 0.000021 = 47619 Hz instead of 48000 Hz)
  const STANDARD_SAMPLE_RATES = [
    8000, 11025, 16000, 22050, 32000, 44100, 48000,
    88200, 96000, 176400, 192000, 352800, 384000
  ];
  let sample_rate_hz = headerSampleRate || 48000;
  if (!is1ColumnFormat && times.length >= 2) {
    const totalSpan = times[times.length - 1] - times[0];
    if (totalSpan > 0) {
      const avgDt = totalSpan / (times.length - 1);
      const rawRate = 1 / avgDt;
      const estimatedRate = Math.round(rawRate);
      if (headerSampleRate && Math.abs(rawRate - headerSampleRate) / headerSampleRate <= 0.02) {
        sample_rate_hz = headerSampleRate;
      } else {
        // Snap to standard audio sample rate if within 0.2% (compensates for 6-decimal timestamp rounding)
        const snapped = STANDARD_SAMPLE_RATES.find(
          sr => Math.abs(rawRate - sr) / sr <= 0.002
        );
        sample_rate_hz = snapped ?? estimatedRate;
      }
    }
  }
  
  // Find peak
  let peak_index = 0;
  let maxAbs = 0;
  for (let i = 0; i < samples.length; i++) {
    const abs = Math.abs(samples[i]);
    if (abs > maxAbs) {
      maxAbs = abs;
      peak_index = i;
    }
  }
  
  // Normalize samples
  const normalizedSamples = maxAbs > 0 
    ? samples.map(s => s / maxAbs)
    : samples;
  
  let confidence: ConfidenceLevel = 'high';
  
  if (samples.length < 1000) {
    warnings.push({
      type: 'short_ir',
      message: `Impulse response is short (${samples.length} samples)`,
      severity: 'warning'
    });
    confidence = 'medium';
  }
  
  return {
    impulse_response: {
      samples: normalizedSamples,
      sample_rate_hz,
      peak_index,
      start_time_s: times[0] || 0,
      duration_s: times.length > 0 ? times[times.length - 1] - times[0] : 0
    },
    parsed_metadata: parseMetadata(content),
    data_quality: {
      confidence,
      warnings
    }
  };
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
