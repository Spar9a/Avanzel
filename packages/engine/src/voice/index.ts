// Local speech-to-text: Parakeet through onnxruntime-node, or any speech-to-text CLI.
import { join } from "node:path";
import { compileDictionary, parseDictionary } from "../core/dictionary.ts";
import { AvanzelError, type LiveHearing, type TimedText, type Transcriber, type Transcript, type VoiceOptions } from "../types.ts";
import { CommandTranscriber } from "./command.ts";
import { locateModel, MissingModelError, missingModels, MODELS, modelFiles, TINYASR_MODEL, VAD_MODEL, VOICE_MODEL } from "./models.ts";
import { ParakeetTranscriber } from "./parakeet.ts";
import { TinyAsrTranscriber } from "./tinyasr.ts";

export { CommandTranscriber } from "./command.ts";
export {
  DownloadError,
  type DownloadOptions,
  type DownloadProgress,
  downloadModel,
  downloadModelFiles,
  downloadModels,
  downloadModelsFiles,
  downloadSize,
  locateModel,
  MissingModelError,
  MODELS,
  type ModelSpec,
  missingModels,
  modelBytes,
  modelFiles,
  TINYASR_MODEL,
  VAD_MODEL,
  VOICE_MODEL,
  VOICE_MODEL_FILE,
} from "./models.ts";
export { type ParakeetOptions, ParakeetTranscriber } from "./parakeet.ts";
export { resampleTo16k } from "./resample.ts";
export { fbank, fbankFrames } from "./fbank.ts";
export { cosine, SpeakerEmbedder } from "./speaker.ts";
export { packSegments, segmentSpeech } from "./vad.ts";
export { readWav, type WavAudio, writeWav } from "./wav.ts";

/** Speech models the onnx-asr backend runs, the default first: every known model but Silero VAD and the voice model. */
export const SPEECH_MODELS: readonly string[] = Object.keys(MODELS).filter((id) => id !== VAD_MODEL && id !== VOICE_MODEL);

/**
 * Throws an `AvanzelError` unless `options` name a backend, model and quantization `makeTranscriber` can run. A
 * command has no model or quantization to check.
 */
function checkVoice({ backend, model, quantization }: VoiceOptions): void {
  if (backend === "command") return;
  if (backend !== "onnx-asr") throw new AvanzelError(`Unknown voice backend '${backend}'; use "onnx-asr" or "command".`);
  if (!SPEECH_MODELS.includes(model)) {
    const names = SPEECH_MODELS.map((id) => `"${id}"`);
    throw new AvanzelError(`Speech model '${model}' is not supported; use ${names.slice(0, -1).join(", ")} or ${names.at(-1)}.`);
  }
  modelFiles(model, quantization); // rejects an unknown quantization now rather than on first use
}

/** What speech model `model` needs on disk: itself, and Silero VAD for a Parakeet model (TinyASR's files hold their own). */
export const withItsVad = (model: string): string[] => (model === TINYASR_MODEL ? [model] : [model, VAD_MODEL]);

/** The models a call is heard with in place of TinyASR, the most accurate first; v2 hears English only, so it is the last. */
const CALL_MODELS = ["moondream-parakeet-ultra-0.6b", "nemo-parakeet-tdt-0.6b-v3", "nemo-parakeet-tdt-0.6b-v2"];

/**
 * `voice` as a call is heard. TinyASR is for one person dictating: with more voices and worse sound it errs far more than Parakeet, so
 * a library that uses it has its calls heard with a Parakeet model that is on this Mac, and with TinyASR only when none is.
 */
export function voiceForCalls<T extends VoiceOptions>(voice: T, modelsDir: string): T {
  if (voice.backend === "command" || voice.model !== TINYASR_MODEL) return voice;
  const model = CALL_MODELS.find((id) => missingModels(withItsVad(id), modelsDir, voice.quantization).length === 0);
  return model ? { ...voice, model } : voice;
}

/**
 * The speech models `options` need on disk, for `missingModels` and `downloadModels`: none for a command, else the
 * speech model with its VAD. Throws what `makeTranscriber` does for options it cannot run.
 */
export function speechModels(options: VoiceOptions): string[] {
  checkVoice(options);
  return options.backend === "command" ? [] : withItsVad(options.model);
}

/**
 * The transcriber `options` ask for. A speech model loads on first use; while `locateModel` finds no complete
 * copy of it or of its VAD, transcribing throws a `MissingModelError` naming what `downloadModels` should fetch.
 * `tinyasr` is where the app's avanzel-tinyasr is, which TinyASR needs; without it, asking for TinyASR throws.
 */
export async function makeTranscriber(options: VoiceOptions, modelsDir: string, { tinyasr }: { tinyasr?: string | null } = {}): Promise<Transcriber> {
  checkVoice(options);
  const { backend, model, quantization } = options;
  const dictionary = options.dictionary ?? [];
  const soundAlike = options.dictionarySoundAlike ?? true;
  if (backend === "command") return withDictionary(new CommandTranscriber(options.command), dictionary, { soundAlike });
  if (model === TINYASR_MODEL) {
    if (!tinyasr) throw new AvanzelError("This copy of Avanzel can't run TinyASR. Choose another speech model in Settings → Voice.");
    const load = async () => {
      const dir = locateModel(model, modelsDir, quantization);
      if (!dir) throw new MissingModelError([model]);
      return TinyAsrTranscriber.load(tinyasr, dir);
    };
    return withDictionary(lazily(model, load, { live: true }), dictionary, { soundAlike });
  }
  const transcriber = lazily(`onnx-asr:${model}`, async () => {
    const modelDir = locateModel(model, modelsDir, quantization);
    const vadDir = locateModel(VAD_MODEL, modelsDir);
    if (!modelDir || !vadDir) throw new MissingModelError([...(modelDir ? [] : [model]), ...(vadDir ? [] : [VAD_MODEL])]);
    return ParakeetTranscriber.load(modelDir, { model, quantization, vadPath: join(vadDir, modelFiles(VAD_MODEL)[0]!) });
  });
  return withDictionary(transcriber, dictionary, { soundAlike });
}

/**
 * `inner` with the owner's personal dictionary applied to every text it gives: `transcribe`, and each stretch from
 * `transcribeSegments`. Nothing else changes (the engine, the seconds, the timings), and `heard` holds what the speech
 * model recognised only when the dictionary changed the text. A dictionary with no entry in it gives `inner` itself.
 */
export function withDictionary(
  inner: Transcriber,
  dictionary: readonly string[],
  { soundAlike = true }: { soundAlike?: boolean } = {},
): Transcriber {
  const entries = parseDictionary(dictionary);
  if (entries.length === 0) return inner;
  const correct = compileDictionary(entries, { soundAlike }); // made ready once, for every transcript and segment
  const wrapped: Transcriber = {
    engine: inner.engine,
    async transcribe(audio, sampleRate) {
      const transcript = await inner.transcribe(audio, sampleRate);
      const { text, changed } = correct(transcript.text);
      return changed ? { ...transcript, text, heard: transcript.text } : transcript;
    },
  };
  const { transcribeSegments, live, release } = inner;
  if (transcribeSegments) {
    wrapped.transcribeSegments = async (samples, sampleRate) =>
      (await transcribeSegments.call(inner, samples, sampleRate)).map((part) => ({ ...part, text: correct(part.text).text }));
  }
  if (live) wrapped.live = (show) => live.call(inner, (words) => show(correct(words).text));
  if (release) wrapped.release = () => release.call(inner);
  return wrapped;
}

/**
 * Loads on first use, and tries again after a failed load (say, once the models are downloaded). `release()` lets the
 * transcriptions in progress (`transcribe` and `transcribeSegments` alike) finish, then frees what was loaded; the next
 * `transcribe` or `transcribeSegments` loads again, once that is done, so there is never more than one copy of the model.
 * `live`: the model hears as it goes, and what it is given while it loads waits for it; a release waits for it to stop.
 * Exported for tests; apps get theirs from `makeTranscriber`.
 */
export function lazily(engine: string, load: () => Promise<Transcriber>, { live = false }: { live?: boolean } = {}): Required<Omit<Transcriber, "live">> & Pick<Transcriber, "live"> {
  let loading: Promise<Transcriber> | null = null;
  /** Every transcription from the moment `transcribe` is called, even while it waits for the model to load. */
  const running = new Set<Promise<unknown>>();
  let releasing: Promise<void> | null = null;

  async function loadAndUse<T>(use: (model: Transcriber) => Promise<T>): Promise<T> {
    if (releasing) await releasing.catch(() => {}); // a failed release is for its caller to hear about, not this transcription
    loading ??= load().catch((error: unknown) => {
      loading = null;
      throw error;
    });
    return use(await loading);
  }

  async function track<T>(use: (model: Transcriber) => Promise<T>): Promise<T> {
    const run = loadAndUse(use);
    running.add(run);
    try {
      return await run;
    } finally {
      running.delete(run);
    }
  }

  async function freeModel(): Promise<void> {
    await Promise.allSettled(running); // those started so far; later ones wait for the release in `loadAndUse`
    const model = loading;
    loading = null;
    await (await model)?.release?.();
  }

  function hearLive(show: (words: string) => void): LiveHearing {
    const waiting: Float32Array[] = [];
    let hearing: LiveHearing | null = null;
    let stopped = false;
    let end = () => {};
    const ended = new Promise<void>((resolve) => (end = resolve));
    track(async (model) => {
      if (stopped || !model.live) return;
      hearing = model.live(show);
      for (const samples of waiting.splice(0)) hearing.add(samples);
      await ended;
    }).catch((error: unknown) => console.error("live words", error)); // a preview only: the recording's own words report what is wrong
    return {
      add(samples) {
        if (stopped) return;
        if (hearing) hearing.add(samples);
        else waiting.push(samples);
      },
      stop() {
        stopped = true;
        waiting.length = 0;
        hearing?.stop();
        end();
      },
    };
  }

  return {
    engine,
    ...(live ? { live: hearLive } : {}),
    transcribe: (audio, sampleRate) => track((model) => model.transcribe(audio, sampleRate)),
    transcribeSegments: (samples, sampleRate): Promise<TimedText[]> =>
      track((model) => {
        if (!model.transcribeSegments) throw new AvanzelError(`${engine} cannot tell where in the audio each part was said.`);
        return model.transcribeSegments(samples, sampleRate);
      }),
    release() {
      releasing ??= freeModel().finally(() => {
        releasing = null;
      });
      return releasing;
    },
  };
}
