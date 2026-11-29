/**
 * Signal-to-noise of a measurement, per octave band, read from its impulse
 * response's tail (src/analysis/signal-to-noise.ts, docs/analysis-rules.md
 * "Signal-to-noise").
 */

/** One octave band's signal-to-noise, or why it could not be measured. */
export type BandSignalToNoise =
  | {
      /** Nominal octave-band centre, Hz. */
      center_hz: number;
      status: 'measured';
      /**
       * The band's energy in the impulse response over the energy of the
       * stationary noise in its tail across the response's full length, dB:
       * how far the band's frequency response stands above the noise in it.
       */
      snr_db: number;
    }
  | {
      center_hz: number;
      status: 'not_measurable';
      reason: string;
    };

/**
 * Per-band signal-to-noise of one measurement. `not_measured` carries no
 * figure: a missing value is never a number, and never 0 dB.
 */
export type SignalToNoise =
  | {
      status: 'measured';
      /** What the figure is: the impulse response's tail per octave band. */
      method: string;
      bands: BandSignalToNoise[];
    }
  | {
      status: 'not_measured';
      reason: string;
    };
