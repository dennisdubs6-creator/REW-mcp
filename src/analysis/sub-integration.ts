/**
 * Subwoofer Integration Analysis
 *
 * Analyzes phase alignment and timing between subwoofer and main speakers
 * at the crossover region.
 */

import type { FrequencyResponseData, ImpulseResponseData, ConfidenceLevel } from '../types/index.js';
import type { CannotAssess } from '../types/availability.js';

export interface CrossoverAnalysis {
  detected_crossover_hz: number;
  mains_rolloff_hz: number;
  sub_rolloff_hz: number;
  overlap_range_hz: [number, number];
  /** Phase values are null, and the quality 'cannot_assess', when either measurement has no phase data. */
  phase_at_crossover_mains_deg: number | null;
  phase_at_crossover_sub_deg: number | null;
  phase_difference_deg: number | null;
  phase_alignment_quality: 'excellent' | 'good' | 'fair' | 'poor' | 'cannot_assess';
  /** Why phase could not be assessed, when it could not. */
  phase_unavailable_reason?: string;
}

export interface TimingRecommendation {
  status: 'assessed';
  current_delay_ms: number;
  optimal_delay_ms: number;
  adjustment_needed_ms: number;
  alignment_method_used: 'ir_peak' | 'group_delay' | 'phase_match';
  confidence: ConfidenceLevel;
}

export interface PolarityRecommendation {
  status: 'assessed';
  current_polarity: 'normal' | 'inverted';
  recommended_polarity: 'normal' | 'inverted';
  invert_recommended: boolean;
  expected_improvement_db: number;
  confidence: ConfidenceLevel;
}

export interface SummationPrediction {
  status: 'assessed';
  current_dip_at_crossover_db: number;
  predicted_dip_after_optimization_db: number;
  improvement_db: number;
}

/**
 * Sub integration. Timing, polarity and summation are phase statements: each
 * is 'cannot_assess', with the reason, when either measurement lacks phase data.
 */
export interface SubIntegrationAnalysis {
  crossover_analysis: CrossoverAnalysis;
  timing_recommendations: TimingRecommendation | CannotAssess;
  polarity_recommendation: PolarityRecommendation | CannotAssess;
  summation_prediction: SummationPrediction | CannotAssess;
  confidence: ConfidenceLevel;
  warnings: string[];
}

/**
 * Convert dB to linear magnitude
 */
function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

/**
 * Convert linear magnitude to dB
 */
function linearToDb(linear: number): number {
  return 20 * Math.log10(Math.max(linear, 1e-10));
}

/**
 * Find the -3dB or -6dB rolloff point with linear interpolation at crossing
 */
function findRolloffFrequency(
  fr: FrequencyResponseData,
  targetLevel: number,
  searchDirection: 'ascending' | 'descending'
): number {
  const { frequencies_hz, spl_db } = fr;

  if (frequencies_hz.length === 0 || spl_db.length === 0) return 0;

  // Find max level without spread stack overflow
  let maxLevel = -Infinity;
  let maxIdx = 0;
  for (let i = 0; i < spl_db.length; i++) {
    if (spl_db[i] > maxLevel) {
      maxLevel = spl_db[i];
      maxIdx = i;
    }
  }
  const rolloffTarget = maxLevel + targetLevel; // targetLevel is negative (e.g., -3 or -6)

  if (searchDirection === 'ascending') {
    // For sub high rolloff: scan upward from max level to find where level drops below target
    for (let i = maxIdx; i < frequencies_hz.length; i++) {
      if (spl_db[i] <= rolloffTarget) {
        if (i > 0 && spl_db[i - 1] > rolloffTarget) {
          const denom = spl_db[i - 1] - spl_db[i];
          if (Math.abs(denom) > 1e-12) {
            const ratio = (spl_db[i - 1] - rolloffTarget) / denom;
            return frequencies_hz[i - 1] + ratio * (frequencies_hz[i] - frequencies_hz[i - 1]);
          }
          return frequencies_hz[i - 1];
        }
        return frequencies_hz[i];
      }
    }
    return frequencies_hz[frequencies_hz.length - 1];
  } else {
    // For mains low rolloff: scan downward from max level to find where level drops below target
    for (let i = maxIdx; i >= 0; i--) {
      if (spl_db[i] <= rolloffTarget) {
        if (i < frequencies_hz.length - 1 && spl_db[i + 1] > rolloffTarget) {
          const denom = spl_db[i + 1] - spl_db[i];
          if (Math.abs(denom) > 1e-12) {
            const ratio = (spl_db[i + 1] - rolloffTarget) / denom;
            return frequencies_hz[i + 1] - ratio * (frequencies_hz[i + 1] - frequencies_hz[i]);
          }
          return frequencies_hz[i + 1];
        }
        return frequencies_hz[i];
      }
    }
    return frequencies_hz[0];
  }
}

/**
 * Interpolate phase at a specific frequency, unwrapping across +-180 degree boundaries
 */
function interpolatePhase(
  fr: FrequencyResponseData,
  targetFreq: number
): number {
  const { frequencies_hz, phase_degrees } = fr;

  if (frequencies_hz.length === 0) return 0;

  let lowIdx = -1;
  let highIdx = -1;

  for (let i = 0; i < frequencies_hz.length - 1; i++) {
    if (frequencies_hz[i] <= targetFreq && frequencies_hz[i + 1] >= targetFreq) {
      lowIdx = i;
      highIdx = i + 1;
      break;
    }
  }

  if (lowIdx < 0 || highIdx < 0) {
    let closestIdx = 0;
    let minDiff = Math.abs(frequencies_hz[0] - targetFreq);
    for (let i = 1; i < frequencies_hz.length; i++) {
      const diff = Math.abs(frequencies_hz[i] - targetFreq);
      if (diff < minDiff) {
        minDiff = diff;
        closestIdx = i;
      }
    }
    return phase_degrees[closestIdx] || 0;
  }

  const freqSpan = frequencies_hz[highIdx] - frequencies_hz[lowIdx];
  if (Math.abs(freqSpan) < 1e-12) {
    return phase_degrees[lowIdx] || 0;
  }

  const ratio = (targetFreq - frequencies_hz[lowIdx]) / freqSpan;
  const phaseLow = phase_degrees[lowIdx] || 0;
  const phaseHigh = phase_degrees[highIdx] || 0;
  // Unwrap shortest angular path across +-180 wrap boundary
  const delta = normalizePhase(phaseHigh - phaseLow);
  return normalizePhase(phaseLow + ratio * delta);
}

/**
 * Interpolate SPL at a specific frequency
 */
function interpolateSPL(
  fr: FrequencyResponseData,
  targetFreq: number
): number {
  const { frequencies_hz, spl_db } = fr;

  if (frequencies_hz.length === 0) return 0;

  let lowIdx = -1;
  let highIdx = -1;

  for (let i = 0; i < frequencies_hz.length - 1; i++) {
    if (frequencies_hz[i] <= targetFreq && frequencies_hz[i + 1] >= targetFreq) {
      lowIdx = i;
      highIdx = i + 1;
      break;
    }
  }

  if (lowIdx < 0 || highIdx < 0) {
    let closestIdx = 0;
    let minDiff = Math.abs(frequencies_hz[0] - targetFreq);
    for (let i = 1; i < frequencies_hz.length; i++) {
      const diff = Math.abs(frequencies_hz[i] - targetFreq);
      if (diff < minDiff) {
        minDiff = diff;
        closestIdx = i;
      }
    }
    return spl_db[closestIdx];
  }

  const fLow = frequencies_hz[lowIdx];
  const fHigh = frequencies_hz[highIdx];
  if (Math.abs(fHigh - fLow) < 1e-12) {
    return spl_db[lowIdx];
  }

  // Logarithmic interpolation for positive frequencies
  let ratio: number;
  if (fLow > 0 && fHigh > 0 && targetFreq > 0) {
    const logLow = Math.log10(fLow);
    const logHigh = Math.log10(fHigh);
    ratio = (Math.log10(targetFreq) - logLow) / (logHigh - logLow);
  } else {
    ratio = (targetFreq - fLow) / (fHigh - fLow);
  }

  return spl_db[lowIdx] + ratio * (spl_db[highIdx] - spl_db[lowIdx]);
}

/**
 * Normalize phase to -180 to 180 range
 */
function normalizePhase(phase: number): number {
  while (phase > 180) phase -= 360;
  while (phase < -180) phase += 360;
  return phase;
}

/**
 * Calculate phase difference accounting for wrapping
 */
function calculatePhaseDifference(phase1: number, phase2: number): number {
  const diff = normalizePhase(phase1 - phase2);
  return diff;
}

/**
 * True when a measurement carries phase data. REW writes 0.0 for every point
 * when it has none.
 */
export function hasPhaseData(fr: FrequencyResponseData): boolean {
  // Guard: measurements built outside the parser may omit the array entirely
  return Array.isArray(fr.phase_degrees) && fr.phase_degrees.some(p => p !== 0);
}

/**
 * Why phase, polarity and delay cannot be assessed for this mains/sub pair, or
 * null when both measurements carry phase data.
 */
export function missingPhaseReason(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData
): string | null {
  const missing = [
    ...(hasPhaseData(mains) ? [] : ['mains']),
    ...(hasPhaseData(sub) ? [] : ['sub'])
  ];
  if (missing.length === 0) return null;
  return `No phase data in the ${missing.join(' and ')} measurement${missing.length > 1 ? 's' : ''} ` +
    '(every phase value is 0). Phase alignment, polarity, delay and summation need phase for both mains and sub; ' +
    're-export the measurements from REW with phase included.';
}

/**
 * Estimate crossover frequency from mains and sub measurements
 */
export function estimateCrossoverFrequency(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData
): number {
  // Find where sub rolls off (high end)
  const subHighRolloff = findRolloffFrequency(sub, -6, 'ascending');
  
  // Find where mains rolls off (low end)
  const mainsLowRolloff = findRolloffFrequency(mains, -6, 'descending');
  
  // Crossover is typically in the overlap region
  // Use geometric mean of the rolloff points
  if (subHighRolloff > 0 && mainsLowRolloff > 0) {
    return Math.sqrt(subHighRolloff * mainsLowRolloff);
  }
  
  // Fallback to typical crossover
  return 80;
}

/**
 * Analyze crossover region
 */
export function analyzeCrossover(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData,
  crossoverHz?: number
): CrossoverAnalysis {
  const detectedCrossover = crossoverHz || estimateCrossoverFrequency(mains, sub);
  
  // Find rolloff points
  const subHighRolloff = findRolloffFrequency(sub, -3, 'ascending');
  const mainsLowRolloff = findRolloffFrequency(mains, -3, 'descending');

  // Determine overlap range
  const overlapLow = Math.min(subHighRolloff, mainsLowRolloff) * 0.5;
  const overlapHigh = Math.max(subHighRolloff, mainsLowRolloff) * 1.5;

  const noPhase = missingPhaseReason(mains, sub);
  if (noPhase !== null) {
    return {
      detected_crossover_hz: detectedCrossover,
      mains_rolloff_hz: mainsLowRolloff,
      sub_rolloff_hz: subHighRolloff,
      overlap_range_hz: [overlapLow, overlapHigh],
      phase_at_crossover_mains_deg: null,
      phase_at_crossover_sub_deg: null,
      phase_difference_deg: null,
      phase_alignment_quality: 'cannot_assess',
      phase_unavailable_reason: noPhase
    };
  }
  
  // Get phase at crossover
  const phaseMainsAtCrossover = interpolatePhase(mains, detectedCrossover);
  const phaseSubAtCrossover = interpolatePhase(sub, detectedCrossover);
  const phaseDifference = calculatePhaseDifference(phaseSubAtCrossover, phaseMainsAtCrossover);
  
  // Assess phase alignment quality
  let phaseQuality: 'excellent' | 'good' | 'fair' | 'poor';
  const absPhaseDiff = Math.abs(phaseDifference);
  
  if (absPhaseDiff <= 30) {
    phaseQuality = 'excellent';
  } else if (absPhaseDiff <= 60) {
    phaseQuality = 'good';
  } else if (absPhaseDiff <= 90) {
    phaseQuality = 'fair';
  } else {
    phaseQuality = 'poor';
  }
  
  return {
    detected_crossover_hz: detectedCrossover,
    mains_rolloff_hz: mainsLowRolloff,
    sub_rolloff_hz: subHighRolloff,
    overlap_range_hz: [overlapLow, overlapHigh],
    phase_at_crossover_mains_deg: phaseMainsAtCrossover,
    phase_at_crossover_sub_deg: phaseSubAtCrossover,
    phase_difference_deg: phaseDifference,
    phase_alignment_quality: phaseQuality
  };
}

/**
 * Calculate optimal delay for sub/mains alignment
 *
 * Uses phase matching at crossover frequency with group delay cross-check.
 * When invertPolarity is true, accounts for a 180-degree polarity flip first
 * so delay and polarity adjustments reinforce rather than cancel each other.
 */
export function calculateOptimalDelay(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData,
  crossoverHz: number,
  currentDelayMs: number = 0,
  invertPolarity: boolean = false
): TimingRecommendation {
  let confidence: ConfidenceLevel = 'high';

  // Get phase at and around crossover
  const phaseMainsAtCrossover = interpolatePhase(mains, crossoverHz);
  const rawPhaseSubAtCrossover = interpolatePhase(sub, crossoverHz);
  const phaseSubAtCrossover = invertPolarity
    ? normalizePhase(rawPhaseSubAtCrossover + 180)
    : rawPhaseSubAtCrossover;

  // Also check phase at frequencies around crossover for group delay estimation
  const freqOffset = Math.max(1, crossoverHz * 0.1); // 10% offset
  const phaseMainsLow = interpolatePhase(mains, crossoverHz - freqOffset);
  const phaseMainsHigh = interpolatePhase(mains, crossoverHz + freqOffset);
  const phaseSubLow = interpolatePhase(sub, crossoverHz - freqOffset);
  const phaseSubHigh = interpolatePhase(sub, crossoverHz + freqOffset);

  // Estimate group delay (derivative of phase in degrees with respect to frequency):
  // tau_g = -d(phi_rad)/(2*pi*df) = -d(phi_deg)/(360*df) seconds
  const df = 2 * freqOffset;
  const mainsGroupDelay = -normalizePhase(phaseMainsHigh - phaseMainsLow) / (360 * df);
  const subGroupDelay = -normalizePhase(phaseSubHigh - phaseSubLow) / (360 * df);

  // Group delay difference in seconds (how much sub lags mains; negative means sub arrives early)
  const groupDelayDiffS = mainsGroupDelay - subGroupDelay;

  // Calculate delay needed for phase alignment at crossover:
  // Positive delay adds phase shift -360 * f * delay_s, so delay_s = (phi_sub - phi_mains) / (360 * f)
  const phaseDiff = calculatePhaseDifference(phaseSubAtCrossover, phaseMainsAtCrossover);
  const phaseDelayMs = crossoverHz > 0 ? (phaseDiff / (360 * crossoverHz)) * 1000 : 0;

  let optimalDelayMs = currentDelayMs + phaseDelayMs;

  // Clamp to reasonable range
  if (optimalDelayMs < -20) {
    optimalDelayMs = -20;
    confidence = 'medium';
  } else if (optimalDelayMs > 20) {
    optimalDelayMs = 20;
    confidence = 'medium';
  }

  // If group delay suggests a very different value, reduce confidence
  const groupDelayMs = groupDelayDiffS * 1000;
  if (Math.abs(groupDelayMs - phaseDelayMs) > 5) {
    confidence = 'medium';
  }

  return {
    status: 'assessed',
    current_delay_ms: currentDelayMs,
    optimal_delay_ms: Math.round(optimalDelayMs * 10) / 10,
    adjustment_needed_ms: Math.round((optimalDelayMs - currentDelayMs) * 10) / 10,
    alignment_method_used: 'phase_match',
    confidence
  };
}

/**
 * Analyze polarity recommendation
 *
 * Determines if flipping sub polarity from its current measured state
 * would improve summation at crossover.
 * Note: The measured `sub` phase already reflects `currentPolarity`.
 */
export function analyzePolarity(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData,
  crossoverHz: number,
  currentPolarity: 'normal' | 'inverted' = 'normal'
): PolarityRecommendation {
  // Get magnitude and phase at crossover (as currently measured)
  const mainsMag = dbToLinear(interpolateSPL(mains, crossoverHz));
  const subMag = dbToLinear(interpolateSPL(sub, crossoverHz));
  const mainsPhase = interpolatePhase(mains, crossoverHz) * Math.PI / 180;
  const subPhase = interpolatePhase(sub, crossoverHz) * Math.PI / 180;

  // Combined magnitude with current measured polarity
  const currentReal = mainsMag * Math.cos(mainsPhase) + subMag * Math.cos(subPhase);
  const currentImag = mainsMag * Math.sin(mainsPhase) + subMag * Math.sin(subPhase);
  const currentMag = Math.sqrt(currentReal * currentReal + currentImag * currentImag);

  // Combined magnitude if we flip polarity by 180 degrees from current state
  const invertedReal = mainsMag * Math.cos(mainsPhase) + subMag * Math.cos(subPhase + Math.PI);
  const invertedImag = mainsMag * Math.sin(mainsPhase) + subMag * Math.sin(subPhase + Math.PI);
  const invertedMag = Math.sqrt(invertedReal * invertedReal + invertedImag * invertedImag);

  const currentDb = linearToDb(currentMag);
  const invertedDb = linearToDb(invertedMag);
  const improvement = invertedDb - currentDb;

  const shouldInvert = improvement > 1; // Only recommend if improvement > 1 dB

  return {
    status: 'assessed',
    current_polarity: currentPolarity,
    recommended_polarity: shouldInvert
      ? (currentPolarity === 'normal' ? 'inverted' : 'normal')
      : currentPolarity,
    invert_recommended: shouldInvert,
    expected_improvement_db: Math.round(Math.max(0, improvement) * 10) / 10,
    confidence: Math.abs(improvement) > 3 ? 'high' : 'medium'
  };
}

/**
 * Predict combined response with given delay and polarity
 */
export function predictCombinedResponse(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData,
  delayMs: number = 0,
  invertPolarity: boolean = false
): FrequencyResponseData {
  const frequencies_hz: number[] = [];
  const spl_db: number[] = [];
  const phase_degrees: number[] = [];
  
  // Use mains frequencies as reference, but limit to bass/crossover region
  const relevantFreqs = mains.frequencies_hz.filter(f => f >= 20 && f <= 500);
  
  for (const freq of relevantFreqs) {
    const mainsMag = dbToLinear(interpolateSPL(mains, freq));
    const subMag = dbToLinear(interpolateSPL(sub, freq));
    const mainsPhase = interpolatePhase(mains, freq) * Math.PI / 180;
    let subPhase = interpolatePhase(sub, freq) * Math.PI / 180;
    
    // Apply delay as phase shift: positive delay = phase lag = negative phase shift
    // phase_shift = -2 * PI * freq * delay
    const delayPhaseShift = -2 * Math.PI * freq * (delayMs / 1000);
    subPhase += delayPhaseShift;
    
    // Apply polarity inversion if requested
    if (invertPolarity) {
      subPhase += Math.PI;
    }
    
    // Sum in complex domain
    const realPart = mainsMag * Math.cos(mainsPhase) + subMag * Math.cos(subPhase);
    const imagPart = mainsMag * Math.sin(mainsPhase) + subMag * Math.sin(subPhase);
    const combinedMag = Math.sqrt(realPart * realPart + imagPart * imagPart);
    const combinedPhase = Math.atan2(imagPart, realPart) * 180 / Math.PI;
    
    frequencies_hz.push(freq);
    spl_db.push(linearToDb(combinedMag));
    phase_degrees.push(combinedPhase);
  }
  
  return { frequencies_hz, spl_db, phase_degrees };
}

/**
 * Calculate dip at crossover from combined response
 */
function calculateDipAtCrossover(
  combined: FrequencyResponseData,
  crossoverHz: number
): number {
  const splAtCrossover = interpolateSPL(combined, crossoverHz);
  
  // Find average level around crossover (but not at crossover)
  let sum = 0;
  let count = 0;
  const lowRange = crossoverHz * 0.5;
  const highRange = crossoverHz * 2;
  
  for (let i = 0; i < combined.frequencies_hz.length; i++) {
    const freq = combined.frequencies_hz[i];
    // Exclude the crossover region itself
    if ((freq >= lowRange && freq <= crossoverHz * 0.8) ||
        (freq >= crossoverHz * 1.2 && freq <= highRange)) {
      sum += combined.spl_db[i];
      count++;
    }
  }
  
  const avgLevel = count > 0 ? sum / count : splAtCrossover;
  
  // Dip is how much lower the crossover is than surrounding levels
  return avgLevel - splAtCrossover;
}

/**
 * Main function: Analyze subwoofer integration
 */
export function analyzeSubIntegration(
  mains: FrequencyResponseData,
  sub: FrequencyResponseData,
  options: {
    crossover_hz?: number;
    current_sub_delay_ms?: number;
    current_sub_polarity?: 'normal' | 'inverted';
  } = {}
): SubIntegrationAnalysis {
  const warnings: string[] = [];
  let overallConfidence: ConfidenceLevel = 'high';
  
  // Validate inputs
  if (mains.frequencies_hz.length === 0) {
    warnings.push('No frequency data in mains measurement');
    overallConfidence = 'low';
  }
  if (sub.frequencies_hz.length === 0) {
    warnings.push('No frequency data in sub measurement');
    overallConfidence = 'low';
  }
  
  const currentDelayMs = options.current_sub_delay_ms || 0;
  const currentPolarity = options.current_sub_polarity || 'normal';
  
  // Analyze crossover
  const crossoverAnalysis = analyzeCrossover(mains, sub, options.crossover_hz);

  // Phase, polarity, delay and summation all need phase data on both sides
  const noPhase = missingPhaseReason(mains, sub);
  if (noPhase !== null) {
    const cannotAssess: CannotAssess = { status: 'cannot_assess', reason: noPhase };
    warnings.push(noPhase);
    return {
      crossover_analysis: crossoverAnalysis,
      timing_recommendations: cannotAssess,
      polarity_recommendation: cannotAssess,
      summation_prediction: cannotAssess,
      confidence: 'low',
      warnings
    };
  }

  // Get polarity recommendation first so timing accounts for any recommended 180-deg flip
  const polarityRecommendation = analyzePolarity(
    mains,
    sub,
    crossoverAnalysis.detected_crossover_hz,
    currentPolarity
  );

  // Get residual timing recommendation after applying recommended polarity flip
  const timingRecommendation = calculateOptimalDelay(
    mains,
    sub,
    crossoverAnalysis.detected_crossover_hz,
    currentDelayMs,
    polarityRecommendation.invert_recommended
  );

  // Calculate current and predicted summation using deltas relative to measured sub
  const currentCombined = predictCombinedResponse(
    mains,
    sub,
    0,
    false
  );

  const optimizedCombined = predictCombinedResponse(
    mains,
    sub,
    timingRecommendation.adjustment_needed_ms,
    polarityRecommendation.invert_recommended
  );
  
  const currentDip = calculateDipAtCrossover(currentCombined, crossoverAnalysis.detected_crossover_hz);
  const optimizedDip = calculateDipAtCrossover(optimizedCombined, crossoverAnalysis.detected_crossover_hz);
  
  const summationPrediction: SummationPrediction = {
    status: 'assessed',
    current_dip_at_crossover_db: Math.round(currentDip * 10) / 10,
    predicted_dip_after_optimization_db: Math.round(optimizedDip * 10) / 10,
    improvement_db: Math.round((currentDip - optimizedDip) * 10) / 10
  };
  
  // Add warnings based on analysis
  if (crossoverAnalysis.phase_alignment_quality === 'poor') {
    warnings.push('Phase alignment at crossover is poor - consider adjusting sub position');
  }
  
  if (Math.abs(timingRecommendation.adjustment_needed_ms) > 10) {
    warnings.push(`Large delay adjustment needed (${timingRecommendation.adjustment_needed_ms} ms) - verify measurements`);
  }
  
  if (currentDip > 6) {
    warnings.push(`Significant dip at crossover (${currentDip.toFixed(1)} dB) - integration needs attention`);
  }
  
  // Combine confidence from sub-analyses
  if (timingRecommendation.confidence === 'low' || polarityRecommendation.confidence === 'low') {
    overallConfidence = 'low';
  } else if (timingRecommendation.confidence === 'medium' || polarityRecommendation.confidence === 'medium') {
    if (overallConfidence === 'high') {
      overallConfidence = 'medium';
    }
  }
  
  return {
    crossover_analysis: crossoverAnalysis,
    timing_recommendations: timingRecommendation,
    polarity_recommendation: polarityRecommendation,
    summation_prediction: summationPrediction,
    confidence: overallConfidence,
    warnings
  };
}

/**
 * Estimate optimal delay from impulse response peaks
 */
export function estimateDelayFromIR(
  mainsIR: ImpulseResponseData,
  subIR: ImpulseResponseData
): { delay_ms: number; confidence: ConfidenceLevel } {
  // Find peak indices
  const mainsPeakIndex = mainsIR.peak_index;
  const subPeakIndex = subIR.peak_index;
  
  // Calculate time difference
  const mainsPeakTimeMs = (mainsPeakIndex / mainsIR.sample_rate_hz) * 1000;
  const subPeakTimeMs = (subPeakIndex / subIR.sample_rate_hz) * 1000;
  
  const delayMs = subPeakTimeMs - mainsPeakTimeMs;
  
  // Confidence based on how clear the peaks are
  const confidence: ConfidenceLevel = 'medium'; // IR peak method is less precise than phase
  
  return { delay_ms: Math.round(delayMs * 10) / 10, confidence };
}
