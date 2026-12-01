// Someone's voice as numbers: CAM++ on onnxruntime-node turns a stretch of their speech (its mean-normalised fbank) into a vector,
// and two vectors of one person's voice point the same way (`cosine` near 1) where two people's don't. "Remember voices" keeps such
// vectors on this Mac to put a name on the other side of a call.
import { readFileSync } from "node:fs";
import { InferenceSession, Tensor } from "onnxruntime-node";
import { AvanzelError } from "../types.ts";
import { fbank } from "./fbank.ts";
import { SESSION_OPTIONS } from "./onnx.ts";
import { resampleTo16k } from "./resample.ts";

/** Speech shorter than this gives no voice: too little to tell one person from another. */
export const MIN_VOICE_SECONDS = 1;

/** How alike two voices are: the cosine of their vectors, from -1 to 1; 0 when either is all zeros or they differ in length. */
export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    aa += a[i]! * a[i]!;
    bb += b[i]! * b[i]!;
  }
  return aa === 0 || bb === 0 ? 0 : dot / Math.sqrt(aa * bb);
}

export class SpeakerEmbedder {
  #session: InferenceSession | null;
  readonly #input: string;
  readonly #output: string;
  /** The embeddings in progress, which `release()` lets finish before it frees the session. */
  readonly #running = new Set<Promise<unknown>>();

  private constructor(session: InferenceSession) {
    this.#session = session;
    this.#input = session.inputNames[0]!;
    this.#output = session.outputNames[0]!;
  }

  /** The model at `modelPath` (VOICE_MODEL_FILE), read as bytes so that it also loads from inside app.asar. */
  static async load(modelPath: string): Promise<SpeakerEmbedder> {
    return new SpeakerEmbedder(await InferenceSession.create(readFileSync(modelPath), SESSION_OPTIONS));
  }

  /**
   * The voice in `samples` (mono floats in [-1, 1] at `sampleRate`) as a vector of length 1. Throws an AvanzelError for less than
   * MIN_VOICE_SECONDS of sound, and once the model is released.
   */
  async embed(samples: Float32Array, sampleRate = 16_000): Promise<Float32Array> {
    const session = this.#session;
    if (!session) throw new AvanzelError("The voice model was released; load it again to tell voices apart.");
    const run = (async () => {
      const audio = await resampleTo16k(samples, sampleRate);
      if (audio.length < MIN_VOICE_SECONDS * 16_000) throw new AvanzelError("Too little speech to tell whose voice it is.");
      const { frames, bins, features } = fbank(audio, { meanNormalize: true });
      const out = await session.run({ [this.#input]: new Tensor("float32", features, [1, frames, bins]) });
      const vector = Float32Array.from(out[this.#output]!.data as Float32Array);
      let norm = 0;
      for (const x of vector) norm += x * x;
      norm = Math.sqrt(norm);
      if (norm > 0) for (let i = 0; i < vector.length; i++) vector[i]! /= norm;
      return vector;
    })();
    this.#running.add(run);
    try {
      return await run;
    } finally {
      this.#running.delete(run);
    }
  }

  /** Lets the embeddings in progress finish, then frees the model; `embed` is refused from then on. Calling it again is harmless. */
  async release(): Promise<void> {
    const session = this.#session;
    this.#session = null;
    await Promise.allSettled(this.#running);
    await session?.release();
  }
}
