/**
 * Real-time 512-point overlap-add STFT Wiener suppressor + speech-band soft gate.
 * Buffers are pre-allocated so the AudioWorklet thread does zero heap allocations per quantum.
 */

const HUDDLE_NOISE_FFT_SIZE = 512;
const HUDDLE_NOISE_HOP_SIZE = 128;
const HALF_BINS = HUDDLE_NOISE_FFT_SIZE / 2 + 1;

/** Hann window at 75% overlap (hop = N/4) sums to exactly 2.0 everywhere (COLA). */
const OVERLAP_ADD_SCALE = 0.5;

/** Spectral suppression floor (-22 dB): avoids hollow "underwater" artifacts while crushing hum/hiss. */
const SPECTRAL_MIN_GAIN = 0.08;
/** Soft voice gate attenuation floor (-34 dB) when only ambient noise is present. */
const GATE_MIN_GAIN = 0.02;
/** Decision-directed a priori SNR smoothing (Ephraim-Malah alpha). */
const DD_ALPHA = 0.92;
/** Over-subtraction factor for stronger stationary noise suppression (fans, AC, room hiss). */
const OVER_SUBTRACT = 1.45;

export interface HuddleNoiseReducerOptions {
  readonly sampleRate: number;
}

/** In-place radix-2 Cooley-Tukey FFT on caller-owned buffers for zero AudioWorklet allocations. */
function fftInPlace(
  real: Float64Array,
  imag: Float64Array,
  cosTable: Float64Array,
  sinTable: Float64Array,
  bitReverse: Uint16Array,
  inverse: boolean,
): void {
  const n = real.length;
  for (let i = 0; i < n; i += 1) {
    const j = bitReverse[i]!;
    if (j > i) {
      const tr = real[i]!;
      real[i] = real[j]!;
      real[j] = tr;
      const ti = imag[i]!;
      imag[i] = imag[j]!;
      imag[j] = ti;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k += 1) {
        const tableIndex = k * step;
        const wr = cosTable[tableIndex]!;
        const wi = sign * sinTable[tableIndex]!;
        const even = start + k;
        const odd = even + half;
        const or = real[odd]!;
        const oi = imag[odd]!;
        const tr = wr * or - wi * oi;
        const ti = wr * oi + wi * or;
        real[odd] = real[even]! - tr;
        imag[odd] = imag[even]! - ti;
        real[even] = real[even]! + tr;
        imag[even] = imag[even]! + ti;
      }
    }
  }
  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i += 1) {
      real[i] = real[i]! * invN;
      imag[i] = imag[i]! * invN;
    }
  }
}

function buildBitReverse(n: number): Uint16Array {
  const bits = Math.round(Math.log2(n));
  const table = new Uint16Array(n);
  for (let i = 0; i < n; i += 1) {
    let reversed = 0;
    let value = i;
    for (let b = 0; b < bits; b += 1) {
      reversed = (reversed << 1) | (value & 1);
      value >>= 1;
    }
    table[i] = reversed;
  }
  return table;
}

export class HuddleNoiseReducer {
  private readonly sampleRate: number;
  private readonly window = new Float64Array(HUDDLE_NOISE_FFT_SIZE);
  private readonly cosTable = new Float64Array(HUDDLE_NOISE_FFT_SIZE / 2);
  private readonly sinTable = new Float64Array(HUDDLE_NOISE_FFT_SIZE / 2);
  private readonly bitReverse = buildBitReverse(HUDDLE_NOISE_FFT_SIZE);

  private readonly inputRing = new Float32Array(HUDDLE_NOISE_FFT_SIZE);
  private readonly outputOverlap = new Float32Array(HUDDLE_NOISE_FFT_SIZE);
  private readonly fftReal = new Float64Array(HUDDLE_NOISE_FFT_SIZE);
  private readonly fftImag = new Float64Array(HUDDLE_NOISE_FFT_SIZE);

  private readonly noisePower = new Float64Array(HALF_BINS);
  private readonly smoothedMagSq = new Float64Array(HALF_BINS);
  private readonly prevGain = new Float64Array(HALF_BINS);
  private readonly prevMagSq = new Float64Array(HALF_BINS);
  private readonly rawGain = new Float64Array(HALF_BINS);
  private readonly smoothGain = new Float64Array(HALF_BINS);

  private readonly speechBinLow: number;
  private readonly speechBinHigh: number;
  private readonly holdFrames: number;
  private readonly attackCoeff: number;
  private readonly releaseCoeff: number;

  private framesSeen = 0;
  private holdRemaining = 0;
  private gateGain = GATE_MIN_GAIN;
  private speechNoiseEnergy = 0;

  constructor(options: HuddleNoiseReducerOptions) {
    this.sampleRate = Math.max(8_000, options.sampleRate || 48_000);
    const n = HUDDLE_NOISE_FFT_SIZE;
    for (let i = 0; i < n; i += 1) {
      this.window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / n));
    }
    for (let i = 0; i < n / 2; i += 1) {
      const angle = (2 * Math.PI * i) / n;
      this.cosTable[i] = Math.cos(angle);
      this.sinTable[i] = Math.sin(angle);
    }
    this.prevGain.fill(1);
    const binHz = this.sampleRate / n;
    // Fundamental + formant speech band (220 Hz - 3800 Hz) avoids triggering the gate on desk thumps or high hiss.
    this.speechBinLow = Math.max(1, Math.floor(220 / binHz));
    this.speechBinHigh = Math.min(HALF_BINS - 1, Math.ceil(3_800 / binHz));

    const frameSeconds = HUDDLE_NOISE_HOP_SIZE / this.sampleRate;
    // 260 ms hold keeps pauses between syllables and words completely natural.
    this.holdFrames = Math.max(1, Math.round(0.26 / frameSeconds));
    // Fast 5 ms attack preserves crisp consonant onsets; smooth 160 ms release avoids pumping.
    this.attackCoeff = 1 - Math.exp(-frameSeconds / 0.005);
    this.releaseCoeff = 1 - Math.exp(-frameSeconds / 0.16);
  }

  /**
   * Processes one 128-sample hop (or arbitrary-length block in chunks of 128) into `output`.
   * Both buffers may be the same length; extra trailing samples <128 are copied cleanly if ever passed.
   */
  processBlock(input: Float32Array, output: Float32Array): void {
    const length = Math.min(input.length, output.length);
    let offset = 0;
    while (offset + HUDDLE_NOISE_HOP_SIZE <= length) {
      this.processHop(input, output, offset);
      offset += HUDDLE_NOISE_HOP_SIZE;
    }
    for (; offset < length; offset += 1) {
      output[offset] = input[offset]! * this.gateGain;
    }
  }

  private processHop(input: Float32Array, output: Float32Array, offset: number): void {
    const n = HUDDLE_NOISE_FFT_SIZE;
    const hop = HUDDLE_NOISE_HOP_SIZE;

    // Shift input ring left by `hop` and append new samples.
    this.inputRing.copyWithin(0, hop, n);
    for (let i = 0; i < hop; i += 1) {
      const sample = input[offset + i]!;
      this.inputRing[n - hop + i] = Number.isFinite(sample) ? sample : 0;
    }

    // Analysis window + forward FFT.
    for (let i = 0; i < n; i += 1) {
      this.fftReal[i] = this.inputRing[i]! * this.window[i]!;
      this.fftImag[i] = 0;
    }
    fftInPlace(this.fftReal, this.fftImag, this.cosTable, this.sinTable, this.bitReverse, false);

    this.framesSeen += 1;
    const warmup = this.framesSeen <= 12;

    let speechSignalEnergy = 0;
    let speechFloorEnergy = 0;

    for (let k = 0; k < HALF_BINS; k += 1) {
      const re = this.fftReal[k]!;
      const im = this.fftImag[k]!;
      const magSq = re * re + im * im;

      // Smoothed periodogram shrinks chi-squared(2) bin variance so stationary noise does not look like speech.
      const smoothMag =
        this.framesSeen === 1 ? magSq : 0.78 * this.smoothedMagSq[k]! + 0.22 * magSq;
      this.smoothedMagSq[k] = smoothMag;

      let noise = this.noisePower[k]!;
      if (this.framesSeen === 1) {
        noise = Math.max(smoothMag, 1e-10);
      } else if (warmup) {
        noise = 0.72 * noise + 0.28 * smoothMag;
      } else if (smoothMag < noise) {
        noise = 0.92 * noise + 0.08 * smoothMag;
      } else {
        const ratio = smoothMag / (noise + 1e-12);
        if (ratio < 1.9) {
          noise = 0.94 * noise + 0.06 * smoothMag;
        } else {
          noise = 0.9985 * noise + 0.0015 * Math.min(smoothMag, noise * 3);
        }
      }
      noise = Math.max(noise, 1e-12);
      this.noisePower[k] = noise;

      // Decision-directed a priori SNR + Wiener gain.
      const noiseEst = noise * OVER_SUBTRACT;
      const postSnr = magSq / noiseEst;
      const prevClean = this.prevGain[k]! * this.prevGain[k]! * this.prevMagSq[k]!;
      const xi = DD_ALPHA * (prevClean / noiseEst) + (1 - DD_ALPHA) * Math.max(postSnr - 1, 0);
      let gain = xi / (1 + xi);
      if (gain < SPECTRAL_MIN_GAIN) gain = SPECTRAL_MIN_GAIN;
      if (gain > 1) gain = 1;
      this.rawGain[k] = gain;

      if (k >= this.speechBinLow && k <= this.speechBinHigh) {
        speechSignalEnergy += smoothMag;
        speechFloorEnergy += noise;
      }
      this.prevMagSq[k] = magSq;
    }

    // Mild 3-bin frequency smoothing suppresses isolated musical-noise tones.
    for (let k = 0; k < HALF_BINS; k += 1) {
      const left = k > 0 ? this.rawGain[k - 1]! : this.rawGain[k]!;
      const center = this.rawGain[k]!;
      const right = k + 1 < HALF_BINS ? this.rawGain[k + 1]! : this.rawGain[k]!;
      const smoothed = 0.2 * left + 0.6 * center + 0.2 * right;
      this.smoothGain[k] = smoothed;
      this.prevGain[k] = smoothed;
    }

    // Adaptive speech-band voice activity gate.
    if (this.framesSeen === 1) {
      this.speechNoiseEnergy = speechFloorEnergy;
    } else {
      this.speechNoiseEnergy = 0.92 * this.speechNoiseEnergy + 0.08 * speechFloorEnergy;
    }
    const speechSnr = speechSignalEnergy / (this.speechNoiseEnergy + 1e-10);
    // Require both noticeable SNR above room floor and a minimum absolute speech energy so
    // digital silence / faint ADC noise does not open the gate.
    const speechDetected = speechSnr > 3.2 && speechSignalEnergy > 0.0025;
    if (speechDetected) {
      this.holdRemaining = this.holdFrames;
    } else if (this.holdRemaining > 0) {
      this.holdRemaining -= 1;
    }
    const targetGate = this.holdRemaining > 0 ? 1 : GATE_MIN_GAIN;
    const coeff = targetGate > this.gateGain ? this.attackCoeff : this.releaseCoeff;
    this.gateGain += coeff * (targetGate - this.gateGain);

    // Apply combined spectral + gate gain symmetrically across positive and negative frequencies.
    for (let k = 0; k < HALF_BINS; k += 1) {
      const g = this.smoothGain[k]! * this.gateGain;
      this.fftReal[k] = this.fftReal[k]! * g;
      this.fftImag[k] = this.fftImag[k]! * g;
      if (k > 0 && k < n / 2) {
        const mirror = n - k;
        this.fftReal[mirror] = this.fftReal[mirror]! * g;
        this.fftImag[mirror] = this.fftImag[mirror]! * g;
      }
    }

    // Inverse FFT and constant-overlap-add synthesis (window applied on analysis only -> Hann COLA = 2.0).
    fftInPlace(this.fftReal, this.fftImag, this.cosTable, this.sinTable, this.bitReverse, true);
    for (let i = 0; i < n; i += 1) {
      this.outputOverlap[i] = this.outputOverlap[i]! + this.fftReal[i]! * OVERLAP_ADD_SCALE;
    }

    // Emit the oldest `hop` samples with hard safety clamp to [-1, 1], then shift overlap buffer.
    for (let i = 0; i < hop; i += 1) {
      const sample = this.outputOverlap[i]!;
      output[offset + i] = sample > 1 ? 1 : sample < -1 ? -1 : Number.isFinite(sample) ? sample : 0;
    }
    this.outputOverlap.copyWithin(0, hop, n);
    this.outputOverlap.fill(0, n - hop, n);
  }
}
