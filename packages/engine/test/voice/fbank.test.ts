import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fbank, fbankFrames } from "../../src/voice/fbank.ts";

/** The signal of fixtures/make-fbank-fixture.py: two sines and Park–Miller noise, 1 s at 16 kHz, as float32. */
function testSignal(): Float32Array {
  const rate = 16_000;
  const signal = new Float32Array(rate);
  let state = 7;
  for (let i = 0; i < rate; i++) {
    state = (state * 16807) % 2147483647;
    const t = i / rate;
    signal[i] = 0.3 * Math.sin(2 * Math.PI * 220 * t) + 0.2 * Math.sin(2 * Math.PI * 1375 * t) + 0.05 * (state / 2147483647 - 0.5);
  }
  return signal;
}

describe("fbank", () => {
  it("matches kaldi-native-fbank's 80 log mel bands (fixtures/make-fbank-fixture.py)", () => {
    const bytes = readFileSync(new URL("fixtures/fbank-kaldi.f32", import.meta.url));
    const kaldi = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
    const { frames, bins, features } = fbank(testSignal());
    expect(bins).toBe(80);
    expect(frames * bins).toBe(kaldi.length);
    let worst = 0;
    for (let i = 0; i < kaldi.length; i++) worst = Math.max(worst, Math.abs(features[i]! - kaldi[i]!));
    expect(worst).toBeLessThan(1e-3);
  });

  it("takes each band's mean over the frames off it when asked", () => {
    const { frames, bins, features } = fbank(testSignal(), { meanNormalize: true });
    for (let b = 0; b < bins; b++) {
      let sum = 0;
      for (let f = 0; f < frames; f++) sum += features[f * bins + b]!;
      expect(Math.abs(sum / frames)).toBeLessThan(1e-4);
    }
  });

  it("counts whole 25 ms frames every 10 ms, none for less than one", () => {
    expect(fbankFrames(399)).toBe(0);
    expect(fbankFrames(400)).toBe(1);
    expect(fbankFrames(16_000)).toBe(98);
    expect(fbank(new Float32Array(100)).frames).toBe(0);
  });

  it("floors silence rather than giving -Infinity", () => {
    const { features } = fbank(new Float32Array(800));
    expect(features.every((x) => Number.isFinite(x))).toBe(true);
  });
});
