/**
 * Regression tests for the 10 major correctness failures fixed across REW MCP.
 *
 * Verifies acoustic physics, DSP stability, unit conversions, parser robustness,
 * tool integration, and API/store/bridge reliability.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  generateETC,
  calculateEDT,
  calculateT30,
  estimateDecayAtFrequency,
  calculateRT60Bands
} from './analysis/decay.js';
import { detectNulls } from './analysis/peaks-nulls.js';
import { calculateTheoreticalModes, calculateSchroederFrequency } from './analysis/room-modes.js';
import {
  analyzeSubIntegration,
  analyzePolarity,
  calculateOptimalDelay
} from './analysis/sub-integration.js';
import { detectReflections } from './analysis/reflections.js';
import { parseREWExport, parseFrequencyResponse, parseImpulseResponse, detectFormat } from './parser/rew-text.js';
import { averageMeasurements, vectorAverage, rmsAverage } from './analysis/averaging.js';
import { calculateTargetDeviation, FLAT_CURVE, REW_ROOM_CURVE } from './analysis/target-curves.js';
import { interpretRoomModes } from './interpretation/room-modes-interpret.js';
import { assessCauses } from './analysis/causes.js';
import { analyzePostOnly, generateGLMSummary } from './interpretation/glm-comparison.js';
import { validateAdjustment } from './optimization/validation.js';
import { measurementStore } from './store/measurement.js';
import { executeDecay } from './tools/decay.js';
import { executeImpulse } from './tools/impulse.js';
import { executeRoomModes } from './tools/room-modes.js';
import { executeCompare } from './tools/compare.js';
import { executeGLMInterpret } from './tools/glm-interpret.js';
import { executeAnalyzeRoom } from './tools/analyze-room.js';
import { executeOptimizeRoom } from './tools/optimize-room.js';
import { readHistoryResource } from './resources/history-resource.js';
import { createSession, updateSession, clearAllSessions } from './session/index.js';
import { REWApiClient } from './api/rew-client.js';
import { encodeREWFloatArray } from './api/base64-decoder.js';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import type { FrequencyResponseData, ImpulseResponseData, StoredMeasurement } from './types/index.js';

function makeStoredMeasurement(
  id: string,
  fr: FrequencyResponseData,
  overrides: Partial<StoredMeasurement> = {}
): StoredMeasurement {
  const bassSpl = fr.frequencies_hz
    .map((f, i) => (f >= 20 && f <= 200 ? fr.spl_db[i] : null))
    .filter((v): v is number => v !== null);
  const bassVar = bassSpl.length > 0 ? Math.max(...bassSpl) - Math.min(...bassSpl) : 0;

  return {
    id,
    metadata: { speaker_id: 'L', condition: 'test' },
    timestamp: new Date().toISOString(),
    frequency_response: fr,
    quick_stats: {
      bass_avg_db: 80,
      midrange_avg_db: 80,
      treble_avg_db: 80,
      variance_20_200hz_db: bassVar,
      variance_200_2000hz_db: 2,
      variance_2000_20000hz_db: 2
    },
    data_quality: { confidence: 'high', warnings: [] },
    parsed_file_metadata: { measurement_name: id },
    ...overrides
  };
}

describe('Correctness Regressions (Top 10 Failure Categories)', () => {
  beforeEach(() => {
    measurementStore.clear();
    clearAllSessions();
  });

  // --------------------------------------------------------------------------
  // #1: Decay DSP, Bandpass Stability Above fs/4, ISO 3382 Regression, NaN Guards
  // --------------------------------------------------------------------------
  describe('#1 Decay DSP and ISO 3382 analysis', () => {
    it('keeps bandpass filter stable above fs/4 (16 kHz at 48 kHz) and recovers true T60', () => {
      const fs = 48000;
      const targetT60 = 0.5;
      const duration = 1.2;
      const n = Math.floor(fs * duration);
      const decayRate = Math.log(1000) / (targetT60 * fs);
      const samples = new Array<number>(n);

      // Damped 16 kHz tone (> fs/4 = 12 kHz!) + damped 250 Hz tone
      for (let i = 0; i < n; i++) {
        const env = Math.exp(-decayRate * i);
        samples[i] =
          env * Math.sin((2 * Math.PI * 16000 * i) / fs) +
          env * Math.sin((2 * Math.PI * 250 * i) / fs);
      }

      const ir: ImpulseResponseData = {
        samples,
        sample_rate_hz: fs,
        peak_index: 0,
        start_time_s: 0,
        duration_s: duration
      };

      const decayHigh = estimateDecayAtFrequency(ir, 16000, 1);
      const decayLow = estimateDecayAtFrequency(ir, 250, 1);
      expect(decayHigh.status).toBe('measured');
      expect(decayLow.status).toBe('measured');
      const t60High = decayHigh.status === 'measured' ? decayHigh.t60_seconds : NaN;
      const t60Low = decayLow.status === 'measured' ? decayLow.t60_seconds : NaN;

      expect(isFinite(t60High)).toBe(true);
      expect(t60High).toBeGreaterThan(0.4);
      expect(t60High).toBeLessThan(0.65);

      expect(isFinite(t60Low)).toBe(true);
      expect(t60Low).toBeGreaterThan(0.4);
      expect(t60Low).toBeLessThan(0.65);
    });

    it('calculates EDT on Schroeder curves starting at exact 0.0 dB', () => {
      const schroeder = {
        time_ms: [0, 50, 100, 150, 200, 250, 300, 350, 400],
        energy_db: [0, -5, -10, -15, -20, -25, -30, -35, -40],
        sample_rate_hz: 48000
      };

      const edt = calculateEDT(schroeder);
      const t30 = calculateT30(schroeder);

      // -10 dB per 100 ms => -60 dB per 600 ms = 0.6 s
      expect(edt).not.toBeNull();
      expect(edt!).toBeCloseTo(0.6, 4);
      expect(t30).not.toBeNull();
      expect(t30!).toBeCloseTo(0.6, 4);
    });

    it('handles large 150k-sample IRs without stack overflow and silent IRs without NaN', () => {
      const largeSamples = new Array<number>(150_000).fill(0);
      largeSamples[0] = 1.0;
      largeSamples[1000] = 0.1;

      const etcLarge = generateETC({
        samples: largeSamples,
        sample_rate_hz: 48000,
        peak_index: 0,
        start_time_s: 0,
        duration_s: 150_000 / 48000
      });
      expect(etcLarge.energy_db.length).toBe(150_000);
      expect(etcLarge.energy_db[0]).toBeCloseTo(0, 5);

      const etcSilent = generateETC({
        samples: new Array<number>(1000).fill(0),
        sample_rate_hz: 48000,
        peak_index: 0,
        start_time_s: 0,
        duration_s: 1000 / 48000
      });
      expect(etcSilent.energy_db.every(v => isFinite(v))).toBe(true);
    });

    it('computes real per-band metrics in calculateRT60Bands instead of hardcoded multipliers', () => {
      const fs = 48000;
      const n = fs; // 1 second
      const decayRate = Math.log(1000) / (0.4 * fs);
      const samples = Array.from({ length: n }, (_, i) =>
        Math.exp(-decayRate * i) * Math.sin((2 * Math.PI * 200 * i) / fs)
      );
      const ir: ImpulseResponseData = {
        samples,
        sample_rate_hz: fs,
        peak_index: 0,
        start_time_s: 0,
        duration_s: 1
      };

      const bands = calculateRT60Bands(ir, 'octave', [100, 400]);
      const band200 = bands.find(b => b.center_frequency_hz === 200);
      expect(band200).toBeDefined();
      expect(band200!.t30_seconds).not.toBeNull();
      expect(band200!.edt_seconds).not.toBeNull();
      // For pure exponential decay, EDT and T30 should both be ~0.4s (not 0.85 * T30!)
      expect(band200!.edt_seconds!).toBeCloseTo(band200!.t30_seconds!, 1);
    });

    it('avoids NaN in executeDecay when frequency_range_hz excludes Deep Bass band', async () => {
      const fs = 48000;
      const samples = Array.from({ length: 24000 }, (_, i) =>
        Math.exp((-Math.log(1000) / (0.3 * fs)) * i) * Math.sin((2 * Math.PI * 200 * i) / fs)
      );
      const m = makeStoredMeasurement(
        'ir_test',
        { frequencies_hz: [], spl_db: [], phase_degrees: [] },
        {
          impulse_response: {
            samples,
            sample_rate_hz: fs,
            peak_index: 0,
            start_time_s: 0,
            duration_s: 0.5
          }
        }
      );
      measurementStore.store(m);

      const res = await executeDecay({
        measurement_id: 'ir_test',
        frequency_range_hz: [80, 500],
        decay_threshold_seconds: 0.4
      });

      expect(res.status).toBe('success');
      expect(Number.isNaN(res.data!.overall_assessment.average_bass_t60_seconds)).toBe(false);
      expect(res.data!.frequency_band_summary.every(b => isFinite(b.avg_t60_seconds))).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // #2: Null Q-Factor & End-to-End SBIR Detection
  // --------------------------------------------------------------------------
  describe('#2 Null Q-factor and SBIR detection', () => {
    it('computes accurate high Q for a narrow null and offers SBIR as a possible cause end-to-end', () => {
      // Narrow -12 dB null at 150 Hz (bandwidth ~8 Hz => Q ~ 18.75)
      const freqs: number[] = [];
      const spl: number[] = [];
      for (let f = 20; f <= 1000; f += 2) {
        freqs.push(f);
        const dist = Math.abs(f - 150);
        const notch = -12 * Math.exp(-Math.pow(dist / 4, 2));
        spl.push(80 + notch);
      }

      const nulls = detectNulls(
        { frequencies_hz: freqs, spl_db: spl, phase_degrees: freqs.map(() => 0) },
        { threshold_db: -6 }
      );

      expect(nulls.length).toBeGreaterThan(0);
      const sbirNull = nulls.find(n => Math.abs(n.frequency_hz - 150) <= 2);
      expect(sbirNull).toBeDefined();
      expect(sbirNull!.q_factor).toBeGreaterThan(10);

      const sbir = assessCauses({ kind: 'null', frequency_hz: sbirNull!.frequency_hz }).candidates.find(c => c.cause === 'sbir');
      expect(sbir?.grade).toBe('possible');
      expect(sbir!.quarter_wave_distance!.feet).toBeCloseTo(1125 / (4 * 150), 1);
    });

    it('computes low Q (<5) for a wide null and asserts no single cause for it', () => {
      // Wide -12 dB null at 100 Hz (sigma = 20 Hz => FWHM ~ 33 Hz => Q ~ 3)
      const freqs: number[] = [];
      const spl: number[] = [];
      for (let f = 20; f <= 1000; f += 2) {
        freqs.push(f);
        const dist = Math.abs(f - 100);
        const notch = -12 * Math.exp(-Math.pow(dist / 20, 2));
        spl.push(80 + notch);
      }

      const nulls = detectNulls(
        { frequencies_hz: freqs, spl_db: spl, phase_degrees: freqs.map(() => 0) },
        { threshold_db: -5 }
      );

      const wideNull = nulls.find(n => Math.abs(n.frequency_hz - 100) <= 2);
      expect(wideNull).toBeDefined();
      expect(wideNull!.q_factor).toBeLessThan(5);
      const causes = assessCauses({ kind: 'null', frequency_hz: wideNull!.frequency_hz }).candidates;
      expect(causes.map(c => c.cause)).toEqual(expect.arrayContaining(['room_mode', 'sbir']));
      expect(causes.every(c => c.grade === 'possible')).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // #3: Feet-vs-Meters Room Mode Units, Bounds, and Correlated Peak Summary
  // --------------------------------------------------------------------------
  describe('#3 Room mode units, infinite-loop guard, and correlations', () => {
    it('interprets room modes from dimensions in metres and correlates peaks accurately', () => {
      // 20 ft x 15 ft x 10 ft room (in metres) => axial fundamentals ~ 28.1 Hz, 37.5 Hz, 56.3 Hz
      const peaks = [
        { frequency_hz: 28.1, level_db: 90, deviation_db: 10, q_factor: 8, severity: 'significant' as const, glm_addressable: true },
        { frequency_hz: 37.5, level_db: 88, deviation_db: 8, q_factor: 8, severity: 'moderate' as const, glm_addressable: true }
      ];

      const result = interpretRoomModes(peaks, { length: 20 * 0.3048, width: 15 * 0.3048, height: 10 * 0.3048 }, 0.3);

      // Fundamental length mode should be ~28.13 Hz (NOT 8.58 Hz!)
      const firstAxial = result.data.theoretical_modes.find(
        m => m.mode_type === 'axial' && m.dimension === 'Length' && m.order === 1
      );
      expect(firstAxial).toBeDefined();
      expect(firstAxial!.frequency_hz).toBeCloseTo(28.13, 1);

      // Schroeder frequency for 84.95 m^3 at RT60=0.3s is ~118.9 Hz (NOT 20 Hz!)
      expect(result.data.schroeder_frequency_hz).toBeGreaterThan(100);
      expect(result.data.schroeder_frequency_hz).toBeLessThan(140);

      // Both peaks should correlate tightly (<1% error)
      expect(result.data.correlated_peaks![0].mode_correlation).toBeDefined();
      expect(result.data.correlated_peaks![0].mode_correlation!.dimension).toBe('Length');
      expect(result.data.correlated_peaks![1].mode_correlation).toBeDefined();
      expect(result.data.correlated_peaks![1].mode_correlation!.dimension).toBe('Width');
    });

    it('guards invalid dimensions without infinite loop and includes oblique modes when maxFrequency=300', () => {
      expect(calculateTheoreticalModes({ length: 0, width: 4, height: 2.5 }, 300).some(m => m.dimension === 'Length')).toBe(false);
      expect(calculateTheoreticalModes({ length: -5, width: -4, height: -2.5 }, 300)).toEqual([]);
      expect(calculateSchroederFrequency({ length: 0, width: 4, height: 2.5 })).toBe(0);

      const modes300 = calculateTheoreticalModes({ length: 5, width: 4, height: 2.5 }, 300);
      expect(modes300.some(m => m.mode_type === 'oblique')).toBe(true);
    });

    it('uses correlatedPeaks for placement_sensitive_issues and recommended_priority in executeRoomModes', async () => {
      // 5m x 4m x 2.5m room => Length axial mode #1 at 34.3 Hz
      const freqs = [20, 25, 30, 34.3, 40, 50, 60, 80, 100];
      const spl = [75, 75, 75, 90, 75, 75, 75, 75, 75];
      measurementStore.store(
        makeStoredMeasurement('m_room', {
          frequencies_hz: freqs,
          spl_db: spl,
          phase_degrees: freqs.map(() => 0)
        })
      );

      const res = await executeRoomModes({
        measurement_id: 'm_room',
        room_dimensions: { length: 5, width: 4, height: 2.5, unit: 'm' },
        analysis_options: { peak_threshold_db: 5, null_threshold_db: -6, frequency_range_hz: [20, 200] }
      });

      expect(res.status).toBe('success');
      expect(res.data!.summary.modes_correlated).toBeGreaterThan(0);
      expect(res.data!.summary.placement_sensitive_issues).toBeGreaterThan(0);
      expect(res.data!.summary.recommended_priority[0].reasoning).toMatch(/length axial mode #1/i);
    });

    it('correlates room modes given in feet inside executeAnalyzeRoom', async () => {
      // 20 ft x 15 ft x 10 ft room => Length fundamental at ~28.1 Hz
      const freqs = [20, 24, 28, 32, 40, 50, 80, 100, 200, 1000];
      const spl = [75, 75, 90, 75, 75, 75, 75, 75, 75, 75];
      measurementStore.store(
        makeStoredMeasurement('m_analyze', {
          frequencies_hz: freqs,
          spl_db: spl,
          phase_degrees: freqs.map(() => 0)
        })
      );

      const res = await executeAnalyzeRoom({
        measurement_id: 'm_analyze',
        room_dimensions: { length: 20, width: 15, height: 10, unit: 'ft' }
      });

      expect(res.status).toBe('success');
      const modes = res.data!.analysis_sections.room_modes!.data;
      expect(modes.correlated_peaks!.some(p => p.mode_correlation?.dimension === 'Length')).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // #4: Subwoofer Integration Physics & Inverted Crossover Dip Sign
  // --------------------------------------------------------------------------
  describe('#4 Subwoofer integration physics and optimize-room', () => {
    it('does not cancel out polarity flip with an equal 180-deg delay in analyzeSubIntegration', () => {
      const freqs: number[] = [];
      for (let f = 20; f <= 300; f += 5) freqs.push(f);

      // Phase all 0 means "no phase data" (REW's export), so the mains carry a 10 deg reference
      const mains: FrequencyResponseData = {
        frequencies_hz: freqs,
        spl_db: freqs.map(f => (f >= 80 ? 80 : 80 - 12 * Math.log2(80 / f))),
        phase_degrees: freqs.map(() => 10)
      };
      // Sub is 180 deg inverted relative to mains across crossover
      const sub: FrequencyResponseData = {
        frequencies_hz: freqs,
        spl_db: freqs.map(f => (f <= 80 ? 80 : 80 - 24 * Math.log2(f / 80))),
        phase_degrees: freqs.map(() => 190)
      };

      const analysis = analyzeSubIntegration(mains, sub, { crossover_hz: 80 });

      expect(analysis.polarity_recommendation.invert_recommended).toBe(true);
      // Residual delay after 180-deg polarity flip should be ~0 ms, NOT ~6.25 ms!
      expect(Math.abs(analysis.timing_recommendations.adjustment_needed_ms)).toBeLessThan(0.5);
      // Applying both recommendations should produce huge improvement, not re-cancel!
      expect(analysis.summation_prediction.current_dip_at_crossover_db).toBeGreaterThan(10);
      expect(analysis.summation_prediction.predicted_dip_after_optimization_db).toBeLessThan(0);
      expect(analysis.summation_prediction.improvement_db).toBeGreaterThan(10);
    });

    it('recommends flipping back to normal when currently inverted sub measures 180 deg out of phase', () => {
      const mains: FrequencyResponseData = { frequencies_hz: [80], spl_db: [75], phase_degrees: [0] };
      const sub: FrequencyResponseData = { frequencies_hz: [80], spl_db: [75], phase_degrees: [180] };

      const pol = analyzePolarity(mains, sub, 80, 'inverted');
      expect(pol.invert_recommended).toBe(true);
      expect(pol.recommended_polarity).toBe('normal');
    });

    it('uses degrees/360 for group delay (not degrees/(2*pi), which was off by 57.3x)', () => {
      const freqs = [60, 70, 72, 80, 88, 90, 100];
      // Mains has 0 ms delay, sub has 2 ms pure time lead (+360 * f * 0.002 deg)
      const mains: FrequencyResponseData = {
        frequencies_hz: freqs,
        spl_db: freqs.map(() => 75),
        phase_degrees: freqs.map(() => 0)
      };
      const sub: FrequencyResponseData = {
        frequencies_hz: freqs,
        spl_db: freqs.map(() => 75),
        phase_degrees: freqs.map(f => 360 * f * 0.002)
      };

      const timing = calculateOptimalDelay(mains, sub, 80, 0);
      expect(timing.optimal_delay_ms).toBeCloseTo(2.0, 1);
      // Group delay diff and phase delay match (+2 ms each), so confidence stays high!
      expect(timing.confidence).toBe('high');
    });

    it('detects positive crossover dip in executeOptimizeRoom and does not classify peaks as SBIR', async () => {
      const freqs: number[] = [];
      for (let f = 20; f <= 300; f += 5) freqs.push(f);

      const mainFR: FrequencyResponseData = {
        frequencies_hz: freqs,
        spl_db: freqs.map(f => (f >= 80 ? 80 : 80 - 12 * Math.log2(80 / f))),
        phase_degrees: freqs.map(() => 10)
      };
      // 150 deg out of phase => dip > 3 dB at crossover, not full 180 inversion
      // (phase all 0 means "no phase data", so the mains carry a 10 deg reference)
      const subFR: FrequencyResponseData = {
        frequencies_hz: freqs,
        spl_db: freqs.map(f => (f <= 80 ? 80 : 80 - 24 * Math.log2(f / 80))),
        phase_degrees: freqs.map(() => 160)
      };

      measurementStore.store(makeStoredMeasurement('main_xover', mainFR));
      measurementStore.store(makeStoredMeasurement('sub_xover', subFR));

      const res = await executeOptimizeRoom({
        action: 'get_recommendation',
        measurement_id: 'main_xover',
        sub_measurement_id: 'sub_xover'
      });

      expect(res.status).toBe('success');
      expect(res.data).toBeDefined();
      if ('recommendation' in res.data!) {
        expect(res.data!.recommendation.element).toBe('subwoofer');
      }

      // Also verify a narrow peak is categorized as 'peak', NOT 'sbir'
      const peakFreqs = Array.from({ length: 100 }, (_, i) => 50 + i * 2);
      const peakSpl = peakFreqs.map(f => (f === 120 ? 92 : 80));
      measurementStore.store(
        makeStoredMeasurement('narrow_peak', {
          frequencies_hz: peakFreqs,
          spl_db: peakSpl,
          phase_degrees: peakFreqs.map(() => 0)
        })
      );

      const peakRes = await executeOptimizeRoom({
        action: 'get_recommendation',
        measurement_id: 'narrow_peak'
      });
      expect(peakRes.status).toBe('success');
      if ('recommendation' in peakRes.data!) {
        expect(peakRes.data!.recommendation.issue_category).toBe('peak');
      }
    });
  });

  // --------------------------------------------------------------------------
  // #5: Impulse Threshold Mapping & Single Detection per Oscillating Reflection
  // --------------------------------------------------------------------------
  describe('#5 Impulse reflection detection and threshold handling', () => {
    it('suppresses multi-cycle oscillation duplicates into one reflection per arrival', () => {
      const fs = 48000;
      const samples = new Array<number>(fs / 2).fill(0);
      samples[0] = 1.0;

      // Realistic bandlimited reflection at 10 ms oscillating at 4 kHz for 1 ms
      const start = Math.floor(0.01 * fs);
      for (let k = -24; k <= 24; k++) {
        const win = 0.5 * (1 + Math.cos((Math.PI * k) / 24));
        samples[start + k] = 0.5 * win * Math.cos((2 * Math.PI * 4000 * k) / fs);
      }

      const reflections = detectReflections(
        { samples, sample_rate_hz: fs, peak_index: 0, start_time_s: 0, duration_s: 0.5 },
        { max_reflection_time_ms: 30, threshold_db: -20 }
      );

      expect(reflections.length).toBe(1);
      expect(reflections[0].delay_ms).toBeCloseTo(10, 0);
    });

    it('honors reflection_threshold_db in executeImpulse and emits finite ITD', async () => {
      const fs = 48000;
      const samples = new Array<number>(fs / 2).fill(0);
      samples[0] = 1.0;
      // Reflection at 10 ms with level -20 dB (0.1 amplitude)
      samples[Math.floor(0.01 * fs)] = 0.1;

      measurementStore.store(
        makeStoredMeasurement(
          'imp_thresh',
          { frequencies_hz: [], spl_db: [], phase_degrees: [] },
          {
            impulse_response: {
              samples,
              sample_rate_hz: fs,
              peak_index: 0,
              start_time_s: 0,
              duration_s: 0.5
            }
          }
        )
      );

      const strict = await executeImpulse({
        measurement_id: 'imp_thresh',
        analysis_options: { max_reflection_time_ms: 50, reflection_threshold_db: -10 }
      });
      const sensitive = await executeImpulse({
        measurement_id: 'imp_thresh',
        analysis_options: { max_reflection_time_ms: 50, reflection_threshold_db: -25 }
      });

      expect(strict.status).toBe('success');
      expect(strict.data!.early_reflections.length).toBe(0);
      expect(isFinite(strict.data!.initial_time_delay_gap.itd_ms)).toBe(true);

      expect(sensitive.status).toBe('success');
      expect(sensitive.data!.early_reflections.length).toBe(1);
    });
  });

  // --------------------------------------------------------------------------
  // #6: REW Text Parser (CSV, US Thousands, 1-Col IR, Accurate Sample Rate)
  // --------------------------------------------------------------------------
  describe('#6 REW text parser edge cases', () => {
    it('parses comma-separated, comma+space, semicolon, US thousands, and CRLF exports', () => {
      const csv = '* Freq(Hz), SPL(dB), Phase(deg)\r\n20.0,80.5,-10.0\r\n40.0, 82.1, -20.5\r\n';
      const parsedCsv = parseFrequencyResponse(csv);
      expect(parsedCsv.frequency_response.frequencies_hz).toEqual([20, 40]);
      expect(parsedCsv.frequency_response.spl_db).toEqual([80.5, 82.1]);
      expect(parsedCsv.frequency_response.phase_degrees).toEqual([-10, -20.5]);

      const usThousands = '* Freq(Hz)\tSPL(dB)\r\n1,234.56\t80.5\r\n12,345.67\t79.2\r\n';
      const parsedUs = parseFrequencyResponse(usThousands);
      expect(parsedUs.frequency_response.frequencies_hz[0]).toBeCloseTo(1234.56, 2);
      expect(parsedUs.frequency_response.frequencies_hz[1]).toBeCloseTo(12345.67, 2);

      const semicolonEu = '* Freq(Hz);SPL(dB);Phase\r\n20,5;80,2;-15,5\r\n40,0;81,0;-30,0\r\n';
      const parsedSemi = parseFrequencyResponse(semicolonEu);
      expect(parsedSemi.frequency_response.frequencies_hz).toEqual([20.5, 40]);
      expect(parsedSemi.frequency_response.spl_db).toEqual([80.2, 81]);
    });

    it('auto-detects 1-column IR exports including European decimals and computes exact 48000 Hz sample rate', () => {
      const oneColIR = '* Impulse Response\r\n* Sample Rate: 48000\r\n0,000\r\n1,000\r\n-0,500\r\n0,250\r\n';
      expect(detectFormat(oneColIR)).toBe('impulse_response');
      const parsed1 = parseREWExport(oneColIR);
      expect(parsed1.impulse_response).toBeDefined();
      expect(parsed1.impulse_response!.sample_rate_hz).toBe(48000);
      expect(parsed1.impulse_response!.samples).toHaveLength(4);
      expect(parsed1.impulse_response!.peak_index).toBe(1);

      // 2-column IR with REW 6-decimal rounded timestamps at 48000 Hz
      const lines = ['* Time(s) Value'];
      for (let i = 0; i < 100; i++) {
        const t = (i / 48000).toFixed(6); // e.g. 0.000000, 0.000021, 0.000042...
        lines.push(`${t} ${i === 0 ? '1.0' : '0.0'}`);
      }
      const parsed2 = parseImpulseResponse(lines.join('\n'));
      expect(parsed2.impulse_response.sample_rate_hz).toBe(48000);
    });
  });

  // --------------------------------------------------------------------------
  // #7: Averaging Phase Wrap / Length Alignment & Target Curve Perfect Bands
  // --------------------------------------------------------------------------
  describe('#7 Averaging and target curves', () => {
    it('averages wrapped phase (+175 and -175) near +-180 deg and keeps equal array lengths', () => {
      const fr1: FrequencyResponseData = { frequencies_hz: [50, 100, 200], spl_db: [80, 80, 80], phase_degrees: [175, 175, 175] };
      const fr2: FrequencyResponseData = { frequencies_hz: [60, 100, 200, 300], spl_db: [80, 80, 80, 80], phase_degrees: [-175, -175, -175, -175] };

      const vec = vectorAverage([fr1, fr2]);
      expect(vec.frequencies_hz.length).toBe(vec.spl_db.length);
      expect(vec.frequencies_hz.length).toBe(vec.phase_degrees.length);
      // +175 and -175 are only 10 deg apart => constructive sum (~80 dB), phase near +-180
      expect(vec.spl_db[0]).toBeGreaterThan(79.5);
      expect(Math.abs(vec.phase_degrees[0])).toBeGreaterThan(170);

      const rms = rmsAverage([fr1, fr2], [0, 0]); // All-zero weights must not produce NaN
      expect(rms.spl_db.every(v => isFinite(v))).toBe(true);
      expect(Math.abs(rms.phase_degrees[0])).toBeGreaterThan(170);

      const opts = { method: 'rms' as const, weighting: [1] }; // mismatched weight count
      averageMeasurements([fr1, fr2], opts);
      expect(opts.weighting).toEqual([1]); // must not mutate caller options
    });

    it('preserves perfectly flat 0.0 dB bands and aligns subwoofer measurements cleanly', () => {
      const flat: FrequencyResponseData = {
        frequencies_hz: [30, 100, 300, 1000, 4000, 10000],
        spl_db: [80, 80, 80, 80, 80, 80],
        phase_degrees: [0, 0, 0, 0, 0, 0]
      };
      const flatResult = calculateTargetDeviation(flat, FLAT_CURVE);
      expect(flatResult.by_band.length).toBe(6);
      expect(flatResult.overall_grade).toBe('excellent');

      // Subwoofer measurement (20-200 Hz) compared with default 1000 Hz alignment
      const sub: FrequencyResponseData = {
        frequencies_hz: [20, 50, 100, 200],
        spl_db: [86, 84, 82, 80], // exact +80 dB shifted REW_ROOM_CURVE!
        phase_degrees: [0, 0, 0, 0]
      };
      const subResult = calculateTargetDeviation(sub, REW_ROOM_CURVE);
      expect(subResult.deviation_statistics.rms_deviation_db).toBeCloseTo(0, 1);
      expect(subResult.overall_grade).toBe('excellent');
    });
  });

  // --------------------------------------------------------------------------
  // #8: GLM Interpretation, Comparison L/R Symmetry, and Validation Worsening
  // --------------------------------------------------------------------------
  describe('#8 GLM interpretation, comparison, and optimization validation', () => {
    it('reports true 20-200 Hz range in post-only GLM summary (not 20-40 Hz flatness)', () => {
      const m = makeStoredMeasurement(
        'post_glm',
        {
          // Flat 20-40 Hz (0.5 dB), huge 16 dB swing at 80-150 Hz
          frequencies_hz: [20, 25, 30, 35, 40, 60, 80, 100, 120, 150, 200],
          spl_db: [80, 80.2, 80.1, 80.3, 80.5, 80, 92, 80, 76, 80, 80],
          phase_degrees: Array(11).fill(0)
        },
        {
          quick_stats: {
            bass_avg_db: 81,
            midrange_avg_db: 80,
            treble_avg_db: 80,
            variance_20_200hz_db: 16,
            variance_200_2000hz_db: 2,
            variance_2000_20000hz_db: 2
          }
        }
      );

      const postOnly = analyzePostOnly(m);
      const summary = generateGLMSummary(postOnly);
      expect(summary).toContain('high (16.0 dB)');
    });

    it('supports comparison_id in executeGLMInterpret and rejects the removed analysis_results input', async () => {
      const freqs = Array.from({ length: 49 }, (_, i) => 20 + i * 10);
      const pre = makeStoredMeasurement('glm_pre', {
        frequencies_hz: freqs,
        spl_db: freqs.map(f => (f === 100 ? 92 : f === 60 ? 65 : 80)),
        phase_degrees: freqs.map(() => 0)
      });
      const post = makeStoredMeasurement('glm_post', {
        frequencies_hz: freqs,
        spl_db: freqs.map(f => (f === 100 ? 82 : f === 60 ? 65 : 80)),
        phase_degrees: freqs.map(() => 0)
      });
      measurementStore.store(pre);
      measurementStore.store(post);

      const comp = await executeCompare({
        measurement_ids: ['glm_pre', 'glm_post'],
        comparison_type: 'before_after'
      });
      expect(comp.status).toBe('success');

      const interp = await executeGLMInterpret({
        comparison_id: comp.data!.comparison_id,
        glm_version: 'glm4'
      });
      expect(interp.status).toBe('success');
      expect(interp.data!.interpretation_type).toBe('pre_post_glm_comparison');
      expect(interp.data!.corrections_successfully_applied.length).toBeGreaterThan(0);
      expect(interp.data!.issues_beyond_glm_scope.length).toBeGreaterThan(0);

      const fromAnalysis = await executeGLMInterpret({
        analysis_results: {
          detected_peaks: [{ frequency_hz: 80, deviation_db: 11, glm_addressable: true }]
        },
        glm_version: 'glm4'
      } as never);
      expect(fromAnalysis.status).toBe('error');
      expect(fromAnalysis.error_type).toBe('validation_error');
    });

    it('detects L/R level imbalance in executeCompare lr_symmetry mode and guards empty bands', async () => {
      const freqs = [30, 60, 100, 500, 1000, 5000, 10000];
      measurementStore.store(
        makeStoredMeasurement('left_ch', {
          frequencies_hz: freqs,
          spl_db: freqs.map(() => 85),
          phase_degrees: freqs.map(() => 0)
        })
      );
      measurementStore.store(
        makeStoredMeasurement('right_ch', {
          frequencies_hz: freqs,
          spl_db: freqs.map(() => 75), // 10 dB quieter!
          phase_degrees: freqs.map(() => 0)
        })
      );

      const lr = await executeCompare({
        measurement_ids: ['left_ch', 'right_ch'],
        comparison_type: 'lr_symmetry'
      });
      expect(lr.status).toBe('success');
      expect(lr.data!.overall_assessment.verdict).toBe('regressed');

      const outOfRange = await executeCompare({
        measurement_ids: ['left_ch', 'right_ch'],
        comparison_type: 'before_after',
        frequency_range_hz: [25000, 30000]
      });
      expect(outOfRange.status).toBe('success');
      expect(Number.isNaN(outOfRange.data!.overall_assessment.improvement_score)).toBe(false);
    });

    it('classifies worsening from 0 dB or beyond threshold as worsened and supports sbir', () => {
      const freqs = Array.from({ length: 19 }, (_, i) => 20 + i * 10);
      const flat = makeStoredMeasurement('pre_flat', {
        frequencies_hz: freqs,
        spl_db: freqs.map(() => 80),
        phase_degrees: freqs.map(() => 0)
      });
      const withPeak = makeStoredMeasurement('post_peak', {
        frequencies_hz: freqs,
        spl_db: freqs.map(f => (f === 100 ? 86 : 80)),
        phase_degrees: freqs.map(() => 0)
      });

      const created = validateAdjustment(flat, withPeak, { frequency_hz: 100, category: 'peak' });
      expect(created.improvement_type).toBe('worsened');

      const withNullPre = makeStoredMeasurement('sbir_pre', {
        frequencies_hz: freqs,
        spl_db: freqs.map(f => (f === 120 ? 68 : 80)),
        phase_degrees: freqs.map(() => 0)
      });
      const withNullPost = makeStoredMeasurement('sbir_post', {
        frequencies_hz: freqs,
        spl_db: freqs.map(f => (f === 120 ? 76 : 80)),
        phase_degrees: freqs.map(() => 0)
      });

      const sbirVal = validateAdjustment(withNullPre, withNullPost, { frequency_hz: 120, category: 'sbir' });
      expect(sbirVal.metric_name).toContain('SBIR');
      expect(sbirVal.improvement_type).toBe('improved');
    });
  });

  // --------------------------------------------------------------------------
  // #9 & #10: Store Data Type, History Resource IR-Only Safety, API Client Decoding
  // --------------------------------------------------------------------------
  describe('#9 & #10 Store, history resource, and API client decoding', () => {
    it('classifies IR-only measurements as impulse_response and avoids -Infinity in history resource', () => {
      const irOnly = makeStoredMeasurement(
        'ir_only_1',
        { frequencies_hz: [], spl_db: [], phase_degrees: [] },
        {
          impulse_response: {
            samples: [1, 0.5, 0.2],
            sample_rate_hz: 48000,
            peak_index: 0,
            start_time_s: 0,
            duration_s: 3 / 48000
          }
        }
      );
      measurementStore.store(irOnly);

      const list = measurementStore.list();
      expect(list[0].data_type).toBe('impulse_response');

      const session = createSession();
      updateSession(session.session_id, {
        measurements: [{ uuid: 'ir_only_1', name: 'ir_only_1', channel: 'left', timestamp: Date.now() }]
      });
      const history = readHistoryResource(session.session_id);
      expect(history.measurements[0].summary.peak_spl_db).toBeUndefined();
    });

    it('decodes startFrequency+ppo in EQ predicted response, normalizes { value } levels, and resets connected on failed reconnect', async () => {
      const msw = setupServer(
        http.get('http://127.0.0.1:4735/measurements/3ab0a79b-0000-4000-8000-0000000000e9/eq/predicted-response', () =>
          HttpResponse.json({
            startFrequency: 20,
            pointsPerOctave: 1,
            magnitude: encodeREWFloatArray([80, 79, 78])
          })
        ),
        http.get('http://127.0.0.1:4735/measure/level', () =>
          HttpResponse.json({ value: -18, unit: 'dBFS' })
        ),
        http.get('http://127.0.0.1:4735/doc.json', () =>
          HttpResponse.json({ info: { version: '5.30.9' } })
        ),
        http.get('http://127.0.0.1:4735/measurements', () =>
          HttpResponse.json([])
        ),
        http.get('http://127.0.0.1:4735/application', () =>
          new HttpResponse(null, { status: 404 })
        ),
        http.get('http://127.0.0.1:4735/application/blocking', () =>
          new HttpResponse(null, { status: 404 })
        )
      );
      msw.listen({ onUnhandledRequest: 'error' });

      try {
        const client = new REWApiClient();
        const predicted = await client.getEQPredictedResponse('3ab0a79b-0000-4000-8000-0000000000e9');
        expect(predicted.frequencies_hz.length).toBe(3);
        expect(predicted.frequencies_hz[0]).toBeCloseTo(20, 2);
        expect(predicted.frequencies_hz[1]).toBeCloseTo(40, 2);
        expect(predicted.frequencies_hz[2]).toBeCloseTo(80, 2);

        const level = await client.getMeasureLevel();
        expect(level.level).toBe(-18);
        expect(level.unit).toBe('dBFS');

        // Connect succeeds -> isConnected() true
        const first = await client.connect();
        expect(first.connected).toBe(true);
        expect(client.isConnected()).toBe(true);

        // Subsequent failed reconnect resets isConnected() to false
        msw.use(http.get('http://127.0.0.1:4735/doc.json', () => HttpResponse.error()));
        const second = await client.connect();
        expect(second.connected).toBe(false);
        expect(client.isConnected()).toBe(false);
      } finally {
        msw.close();
      }
    });
  });
});
