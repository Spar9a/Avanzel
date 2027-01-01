// TinyASR, heard by avanzel-tinyasr (apps/mac/native/tinyasr): a process of its own, so that a crash in it costs at most the words it was
// making. main.rs there says what goes over its stdin and stdout.
import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { AvanzelError, type LiveHearing, type TimedText, type Transcriber, type Transcript } from "../types.ts";
import { TINYASR_FILES, TINYASR_MODEL } from "./models.ts";
import { resampleTo16k } from "./resample.ts";
import { loadAudio } from "./wav.ts";

const RATE = 16000;
/** Shorter than this has no word in it. */
const MIN_SAMPLES = RATE / 10;
const KILL_AFTER_MS = 3_000;

const unzip = promisify(gunzip);

type Kind = "M" | "T" | "S" | "A" | "E";

function header(kind: Kind, id: number, size: number): Buffer {
  const head = Buffer.alloc(9);
  head.write(kind, 0, "latin1");
  head.writeUInt32LE(id, 1);
  head.writeUInt32LE(size, 5);
  return head;
}

const bytesOf = (samples: Float32Array): Buffer => Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);

/** One run of avanzel-tinyasr, from its start to its end, with its models in it. */
class Run {
  /** Resolves once the models are loaded; rejects when they can't be, or it ends before. */
  readonly ready: Promise<void>;
  readonly closed: Promise<void>;
  ended = false;
  readonly #child: ChildProcess;
  readonly #waiting = new Map<number, { resolve: (pieces: TimedText[]) => void; reject: (error: Error) => void }>();
  readonly #live = new Map<number, (words: string) => void>();
  #id = 0;

  constructor(binary: string, models: readonly Buffer[]) {
    this.#child = spawn(binary, [], { stdio: ["pipe", "pipe", "ignore"], env: {}, cwd: "/" });
    let loaded = () => {};
    let failed: (error: Error) => void = () => {};
    this.ready = new Promise((resolve, reject) => {
      loaded = resolve;
      failed = reject;
    });
    this.ready.catch(() => {}); // whoever transcribes hears of it
    this.closed = new Promise((resolve) => {
      const end = (why: string) => {
        if (this.ended) return;
        this.ended = true;
        const error = new AvanzelError(why);
        failed(error);
        for (const { reject } of this.#waiting.values()) reject(error);
        this.#waiting.clear();
        this.#live.clear();
        resolve();
      };
      this.#child.on("error", (error) => end(`TinyASR couldn't start: ${error.message}`));
      this.#child.on("close", () => end("TinyASR stopped before it gave the words."));
    });
    this.#child.stdin!.on("error", () => {}); // it has ended, which `close` tells
    createInterface({ input: this.#child.stdout! }).on("line", (line) => {
      const said = JSON.parse(line) as { event?: string; message?: string; id?: number; error?: string; pieces?: TimedText[]; live?: number; words?: string };
      if (said.event === "ready") loaded();
      else if (said.event === "failed") failed(new AvanzelError(`Could not load speech model ${TINYASR_MODEL}: ${said.message}`));
      else if (said.live !== undefined) this.#live.get(said.live)?.(said.words ?? "");
      else if (said.id !== undefined) {
        const asked = this.#waiting.get(said.id);
        this.#waiting.delete(said.id);
        if (said.error !== undefined) asked?.reject(new AvanzelError(`TinyASR couldn't hear it: ${said.error}`));
        else asked?.resolve(said.pieces ?? []);
      }
    });
    this.#send("M", 0, models.flatMap((model) => [header("M", 0, model.length).subarray(5), model]));
  }

  #send(kind: Kind, id: number, parts: readonly Buffer[]): void {
    if (this.ended) return;
    const { stdin } = this.#child;
    stdin!.write(header(kind, id, parts.reduce((sum, part) => sum + part.length, 0)));
    for (const part of parts) stdin!.write(part);
  }

  hear(samples: Float32Array): Promise<TimedText[]> {
    return new Promise((resolve, reject) => {
      if (this.ended) return reject(new AvanzelError("TinyASR stopped before it gave the words."));
      const id = ++this.#id;
      this.#waiting.set(id, { resolve, reject });
      this.#send("T", id, [bytesOf(samples)]);
    });
  }

  live(show: (words: string) => void): LiveHearing {
    const id = ++this.#id;
    this.#live.set(id, show);
    this.#send("S", id, []);
    return {
      add: (samples) => {
        if (this.#live.has(id)) this.#send("A", id, [bytesOf(samples)]);
      },
      stop: () => {
        if (this.#live.delete(id)) this.#send("E", id, []);
      },
    };
  }

  /** Ends it, by force if it hasn't ended a while later. */
  async end(): Promise<void> {
    this.#child.stdin!.end();
    const timer = setTimeout(() => this.#child.kill("SIGKILL"), KILL_AFTER_MS);
    await this.closed;
    clearTimeout(timer);
  }
}

export class TinyAsrTranscriber implements Transcriber {
  readonly engine = TINYASR_MODEL;
  readonly #binary: string;
  readonly #dir: string;
  #starting: Promise<Run> | null = null;
  #run: Run | null = null;

  private constructor(binary: string, dir: string) {
    this.#binary = binary;
    this.#dir = dir;
  }

  /** `binary`: avanzel-tinyasr; `dir`: the folder with TINYASR_FILES. Resolves once its models are loaded. */
  static async load(binary: string, dir: string): Promise<TinyAsrTranscriber> {
    const transcriber = new TinyAsrTranscriber(binary, dir);
    await transcriber.#running();
    return transcriber;
  }

  /** The process, started again when the last one has ended. */
  #running(): Promise<Run> {
    if (this.#run && !this.#run.ended) return Promise.resolve(this.#run);
    this.#starting ??= this.#start().finally(() => {
      this.#starting = null;
    });
    return this.#starting;
  }

  async #start(): Promise<Run> {
    const models = await Promise.all(TINYASR_FILES.map((name) => unzip(readFileSync(join(this.#dir, name)))));
    const run = new Run(this.#binary, models);
    try {
      await run.ready;
    } catch (error) {
      void run.end();
      throw error;
    }
    this.#run = run;
    return run;
  }

  /** What was said in `samples`. A process that dies over it is started once more: a recording is worth a second try. */
  async #pieces(samples: Float32Array): Promise<TimedText[]> {
    if (samples.length < MIN_SAMPLES) return [];
    const run = await this.#running();
    try {
      return await run.hear(samples);
    } catch (error) {
      if (!run.ended) throw error;
      return (await this.#running()).hear(samples);
    }
  }

  async transcribe(audio: string | Float32Array, sampleRate = RATE): Promise<Transcript> {
    const { samples, seconds } =
      typeof audio === "string" ? await loadAudio(audio) : { samples: await resampleTo16k(audio, sampleRate), seconds: audio.length / sampleRate };
    const pieces = await this.#pieces(samples);
    return { text: pieces.map((piece) => piece.text).join(" "), engine: this.engine, seconds };
  }

  async transcribeSegments(samples: Float32Array, sampleRate = RATE): Promise<TimedText[]> {
    return this.#pieces(await resampleTo16k(samples, sampleRate));
  }

  /** The words as they are said, by the process as it is now. One that has died shows none, and is started again for what comes next. */
  live(show: (words: string) => void): LiveHearing {
    const run = this.#run;
    if (!run || run.ended) {
      this.#running().catch((error: unknown) => console.error("speech model", error));
      return { add() {}, stop() {} };
    }
    let stopped = false;
    const hearing = run.live(show);
    void run.closed.then(() => {
      if (!stopped) show(""); // no words stay up, stuck
    });
    return {
      add: hearing.add,
      stop() {
        stopped = true;
        hearing.stop();
      },
    };
  }

  async release(): Promise<void> {
    await this.#starting?.catch(() => {});
    await this.#run?.end();
  }
}
