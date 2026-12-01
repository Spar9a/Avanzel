// Kaldi's log mel filterbank ("fbank"), the features speaker-embedding models such as CAM++ were trained on: 25 ms frames every
// 10 ms, no dither, the DC offset removed, pre-emphasis 0.97, Povey's window, a 512-point power spectrum and 80 triangular mel
// bands from 20 Hz to the Nyquist frequency, as kaldi-native-fbank and torchaudio.compliance.kaldi.fbank compute them by default.
import { fft } from "../core/fft.ts";

export interface FbankOptions {
  /** Samples per second. Default 16 000. */
  sampleRate?: number;
  /** Mel bands. Default 80. */
  bins?: number;
}

const FRAME_SECONDS = 0.025;
const SHIFT_SECONDS = 0.01;
const PREEMPHASIS = 0.97;
const LOW_HZ = 20;
/** Kaldi floors each band's energy at float32's epsilon before its log. */
const FLOOR = 1.1920928955078125e-7;

const melOf = (hz: number): number => 1127 * Math.log(1 + hz / 700);

/** Povey's window over `n` samples: a Hann window raised to 0.85. */
function poveyWindow(n: number): Float64Array {
  const window = new Float64Array(n);
  for (let i = 0; i < n; i++) window[i] = (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1))) ** 0.85;
  return window;
}

/** For each mel band, its first power-spectrum bin and the weights from there on: the triangles are narrow, so most weights are 0. */
function melBanks(bins: number, fftSize: number, sampleRate: number): { first: number; weights: Float64Array }[] {
  const binHz = sampleRate / fftSize;
  const low = melOf(LOW_HZ);
  const high = melOf(sampleRate / 2);
  const delta = (high - low) / (bins + 1);
  const banks: { first: number; weights: Float64Array }[] = [];
  for (let b = 0; b < bins; b++) {
    const left = low + b * delta;
    const centre = left + delta;
    const right = centre + delta;
    const weights: number[] = [];
    let first = -1;
    for (let i = 0; i < fftSize / 2; i++) {
      const mel = melOf(binHz * i);
      if (mel <= left || mel >= right) continue;
      if (first < 0) first = i;
      weights[i - first] = mel <= centre ? (mel - left) / (centre - left) : (right - mel) / (right - centre);
    }
    banks.push({ first: Math.max(first, 0), weights: Float64Array.from(weights, (w) => w ?? 0) });
  }
  return banks;
}

/** How many whole frames `samples` long holds (Kaldi's `snip_edges`: no frame runs past either end). */
export function fbankFrames(samples: number, sampleRate = 16_000): number {
  const length = Math.round(FRAME_SECONDS * sampleRate);
  const shift = Math.round(SHIFT_SECONDS * sampleRate);
  return samples < length ? 0 : 1 + Math.floor((samples - length) / shift);
}

/**
 * The log mel energies of `samples` (floats in [-1, 1]), frame after frame: `frames` × `bins` values in one array, row by row. With
 * `meanNormalize` each band's mean over the frames is taken off it, as CAM++ expects ("global-mean"). Fewer samples than a frame
 * give no frames.
 */
export function fbank(samples: Float32Array, { sampleRate = 16_000, bins = 80, meanNormalize = false }: FbankOptions & { meanNormalize?: boolean } = {}): {
  frames: number;
  bins: number;
  features: Float32Array;
} {
  const length = Math.round(FRAME_SECONDS * sampleRate);
  const shift = Math.round(SHIFT_SECONDS * sampleRate);
  let fftSize = 1;
  while (fftSize < length) fftSize <<= 1;
  const frames = fbankFrames(samples.length, sampleRate);
  const features = new Float32Array(frames * bins);
  const window = poveyWindow(length);
  const banks = melBanks(bins, fftSize, sampleRate);
  const frame = new Float64Array(length);
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const power = new Float64Array(fftSize / 2 + 1);
  for (let f = 0; f < frames; f++) {
    const start = f * shift;
    let mean = 0;
    for (let i = 0; i < length; i++) mean += frame[i] = samples[start + i]!;
    mean /= length;
    for (let i = 0; i < length; i++) frame[i]! -= mean;
    for (let i = length - 1; i > 0; i--) frame[i]! -= PREEMPHASIS * frame[i - 1]!;
    frame[0]! -= PREEMPHASIS * frame[0]!;
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < length; i++) re[i] = frame[i]! * window[i]!;
    fft(re, im);
    for (let k = 0; k < power.length; k++) power[k] = re[k]! ** 2 + im[k]! ** 2;
    for (let b = 0; b < bins; b++) {
      const { first, weights } = banks[b]!;
      let energy = 0;
      for (let i = 0; i < weights.length; i++) energy += weights[i]! * power[first + i]!;
      features[f * bins + b] = Math.log(Math.max(energy, FLOOR));
    }
  }
  if (meanNormalize && frames > 0) {
    for (let b = 0; b < bins; b++) {
      let sum = 0;
      for (let f = 0; f < frames; f++) sum += features[f * bins + b]!;
      const mean = sum / frames;
      for (let f = 0; f < frames; f++) features[f * bins + b]! -= mean;
    }
  }
  return { frames, bins, features };
}
