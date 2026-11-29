/**
 * Minimal radix-2 FFT and the helpers built on it (power spectrum, analytic
 * envelope). Sized for impulse-response analysis: inputs are zero-padded to a
 * power of two.
 */

/** Smallest power of two that is >= n. */
export function nextPowerOfTwo(n: number): number {
  let size = 1;
  while (size < n) size *= 2;
  return size;
}

/**
 * In-place iterative radix-2 FFT. `re` and `im` must have the same power-of-two
 * length. The inverse transform is scaled by 1/N.
 */
export function fft(re: Float64Array, im: Float64Array, inverse: boolean = false): void {
  const n = re.length;
  if (n !== im.length || (n & (n - 1)) !== 0) {
    throw new Error(`FFT length must be a power of two, got ${n}`);
  }
  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  const sign = inverse ? 1 : -1;
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2;
    const angle = (sign * 2 * Math.PI) / size;
    const stepRe = Math.cos(angle);
    const stepIm = Math.sin(angle);
    for (let start = 0; start < n; start += size) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < half; k++) {
        const a = start + k;
        const b = a + half;
        const tRe = re[b] * wRe - im[b] * wIm;
        const tIm = re[b] * wIm + im[b] * wRe;
        re[b] = re[a] - tRe;
        im[b] = im[a] - tIm;
        re[a] += tRe;
        im[a] += tIm;
        const nextRe = wRe * stepRe - wIm * stepIm;
        wIm = wRe * stepIm + wIm * stepRe;
        wRe = nextRe;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

/**
 * Power spectrum |X(k)|² of a real signal, zero-padded to `size` (a power of
 * two), for bins 0..size/2. Bin k is at k·sampleRate/size Hz.
 */
export function powerSpectrum(signal: ArrayLike<number>, size: number): Float64Array {
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let i = 0; i < Math.min(signal.length, size); i++) re[i] = signal[i];
  fft(re, im);
  const power = new Float64Array(size / 2 + 1);
  for (let k = 0; k <= size / 2; k++) power[k] = re[k] * re[k] + im[k] * im[k];
  return power;
}

/**
 * Magnitude of the analytic signal (Hilbert envelope) of a real signal. The
 * signal is zero-padded to twice its length so the circular transform does not
 * wrap its end onto its start.
 */
export function analyticEnvelope(signal: ArrayLike<number>): Float64Array {
  const size = nextPowerOfTwo(2 * signal.length);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let i = 0; i < signal.length; i++) re[i] = signal[i];
  fft(re, im);
  // Keep DC and Nyquist, double positive frequencies, zero negative ones
  for (let k = 1; k < size / 2; k++) {
    re[k] *= 2;
    im[k] *= 2;
  }
  for (let k = size / 2 + 1; k < size; k++) {
    re[k] = 0;
    im[k] = 0;
  }
  fft(re, im, true);
  const envelope = new Float64Array(signal.length);
  for (let i = 0; i < signal.length; i++) envelope[i] = Math.hypot(re[i], im[i]);
  return envelope;
}
