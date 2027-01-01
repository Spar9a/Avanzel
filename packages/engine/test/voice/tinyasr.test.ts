// TinyASR's process, with a stand-in for avanzel-tinyasr that speaks its protocol. The last tests run the real one, where it is built and
// its models are on this Mac (TINYASR_DIR names their folder).
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AvanzelError, type VoiceOptions } from "../../src/types.ts";
import { makeTranscriber, MissingModelError, speechModels, voiceForCalls, withItsVad } from "../../src/voice/index.ts";
import { modelFiles, TINYASR_FILES, TINYASR_MODEL } from "../../src/voice/models.ts";
import { TinyAsrTranscriber } from "../../src/voice/tinyasr.ts";
import { pinnedSizeFiles, tempDir, useHfCache } from "./helpers.ts";

/** A folder with small files where the models are, and a stand-in that `frame(kind, id, body, say)` answers for. */
function standIn(frame: string): { binary: string; dir: string; log: string } {
  const dir = tempDir();
  for (const name of TINYASR_FILES) writeFileSync(join(dir, name), gzipSync(`the model ${name}`));
  const log = join(dir, "log");
  const binary = join(dir, "stand-in.mjs");
  writeFileSync(
    binary,
    `#!${process.execPath}
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
const log = ${JSON.stringify(log)}, once = ${JSON.stringify(join(dir, "once"))};
const say = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
appendFileSync(log, "start ");
let all = Buffer.alloc(0);
process.stdin.on("end", () => appendFileSync(log, "end "));
process.stdin.on("data", (chunk) => {
  all = Buffer.concat([all, chunk]);
  while (all.length >= 9 && all.length >= 9 + all.readUInt32LE(5)) {
    const kind = String.fromCharCode(all[0]), id = all.readUInt32LE(1), body = all.subarray(9, 9 + all.readUInt32LE(5));
    all = all.subarray(9 + body.length);
    const samples = body.length / 4;
    ${frame}
    if (kind === "M") say({ event: "ready" });
  }
});
`,
  );
  chmodSync(binary, 0o755);
  return { binary, dir, log };
}

const load = async (frame: string) => {
  const made = standIn(frame);
  const tiny = await TinyAsrTranscriber.load(made.binary, made.dir);
  onTestFinished(() => tiny.release());
  return { tiny, ...made };
};

/** The stand-in is a Node process of its own, which a busy Mac can take seconds to start. */
const until = (check: () => void) => vi.waitFor(check, { timeout: 20_000 });
const second = (n = 1) => new Float32Array(16000 * n);
const voice = (overrides: Partial<VoiceOptions> = {}): VoiceOptions => ({ backend: "onnx-asr", model: TINYASR_MODEL, quantization: "int8", command: [], ...overrides });

describe("TinyAsrTranscriber", { timeout: 30_000 }, () => {
  it("joins the pieces it is given, and times them for a call", async () => {
    const pieces = [{ text: "Hello there.", start: 0.1, end: 0.9 }, { text: "And again.", start: 1.2, end: 2 }];
    const { tiny } = await load(`if (kind === "T") say({ id, lang: "en", pieces: ${JSON.stringify(pieces)} });`);
    expect(await tiny.transcribe(second(2))).toEqual({ text: "Hello there. And again.", engine: TINYASR_MODEL, seconds: 2 });
    expect(await tiny.transcribeSegments(second(2))).toEqual(pieces);
  });

  it("hands over the models unpacked, and every sample", async () => {
    const { tiny, log } = await load(`if (kind === "M") appendFileSync(log, body.toString("latin1").replace(/[^ -~]/g, "") + " ");
    if (kind === "T") say({ id, lang: "en", pieces: [{ text: String(samples), start: 0, end: 1 }] });`);
    expect((await tiny.transcribe(second(3))).text).toBe("48000");
    for (const name of TINYASR_FILES) expect(readFileSync(log, "utf8")).toContain(`the model ${name}`);
  });

  it("asks nothing for a sound too short to hold a word", async () => {
    const { tiny } = await load(`if (kind === "T") process.exit(1);`);
    expect((await tiny.transcribe(new Float32Array(1000))).text).toBe("");
  });

  it("starts the process again and asks once more when it dies over a recording", async () => {
    const { tiny, log } = await load(`if (kind === "T") { if (!existsSync(once)) { writeFileSync(once, ""); process.exit(134); } say({ id, lang: "en", pieces: [{ text: "Kept.", start: 0, end: 1 }] }); }`);
    const both = await Promise.all([tiny.transcribe(second()), tiny.transcribe(second())]);
    expect(both.map(({ text }) => text)).toEqual(["Kept.", "Kept."]);
    expect(readFileSync(log, "utf8").match(/start/g)).toHaveLength(2); // one process for both, not one each
  });

  it("says so when it dies over the same recording twice", async () => {
    const { tiny } = await load(`if (kind === "T") process.exit(134);`);
    await expect(tiny.transcribe(second())).rejects.toThrow(new AvanzelError("TinyASR stopped before it gave the words."));
  });

  it("says why when the models don't load, or there is no process to start", async () => {
    const { binary, dir } = standIn(`if (kind === "M") { say({ event: "failed", message: "tzf: bad magic" }); continue; }`);
    await expect(TinyAsrTranscriber.load(binary, dir)).rejects.toThrow("Could not load speech model tinyasr-en-ru-uk: tzf: bad magic");
    await expect(TinyAsrTranscriber.load(join(dir, "nothing"), dir)).rejects.toThrow(/TinyASR couldn't start/);
  });

  it("shows words as they are said until it is stopped", async () => {
    const { tiny } = await load(`if (kind === "A") say({ live: id, words: "heard " + samples });
    if (kind === "T") say({ id, lang: "en", pieces: [] });`);
    const shown: string[] = [];
    const live = tiny.live((words) => shown.push(words));
    live.add(second());
    await until(() => expect(shown).toEqual(["heard 16000"]));
    live.add(second());
    live.stop();
    live.add(second());
    await tiny.transcribe(second()); // answered after everything before it
    expect(shown).toEqual(["heard 16000"]);
  });

  it("clears the words when the process dies as they are said, and the recording's own words still come", async () => {
    const { tiny } = await load(`if (kind === "A") process.exit(134);
    if (kind === "T") say({ id, lang: "en", pieces: [{ text: "All of it.", start: 0, end: 1 }] });`);
    const shown: string[] = [];
    const live = tiny.live((words) => shown.push(words));
    live.add(second());
    await until(() => expect(shown).toEqual([""]));
    live.stop();
    expect((await tiny.transcribe(second())).text).toBe("All of it.");
  });

  it("ends the process when it is released", async () => {
    const { tiny, log } = await load("");
    await tiny.release();
    expect(readFileSync(log, "utf8")).toBe("start end ");
  });
});

describe("TinyASR as the library's speech model", { timeout: 30_000 }, () => {
  beforeEach(() => {
    useHfCache();
  });

  it("needs its own files and no Silero", () => {
    expect(speechModels(voice())).toEqual([TINYASR_MODEL]);
    expect(withItsVad("nemo-parakeet-tdt-0.6b-v3")).toEqual(["nemo-parakeet-tdt-0.6b-v3", "silero-vad"]);
  });

  it("can't be used by an app without the process, and asks for its download otherwise", async () => {
    await expect(makeTranscriber(voice(), tempDir())).rejects.toThrow("This copy of Avanzel can't run TinyASR. Choose another speech model in Settings → Voice.");
    const transcriber = await makeTranscriber(voice(), tempDir(), { tinyasr: "/nothing" });
    await expect(transcriber.transcribe(second())).rejects.toThrow(MissingModelError);
  });

  it("corrects the words with the dictionary as they are said, and keeps what was added while it loaded", async () => {
    const { binary, dir } = standIn(`if (kind === "A") say({ live: id, words: "ask alema" });`);
    const transcriber = await makeTranscriber(voice({ dictionary: ["Ollama = alema"] }), modelsWith(dir), { tinyasr: binary });
    onTestFinished(() => transcriber.release!());
    const shown: string[] = [];
    const live = transcriber.live!((words) => shown.push(words));
    live.add(second());
    await until(() => expect(shown).toEqual(["ask Ollama"]));
    live.stop();
  });

  it("only TinyASR offers words as they are said", async () => {
    expect((await makeTranscriber(voice({ model: "nemo-parakeet-tdt-0.6b-v3" }), tempDir())).live).toBeUndefined();
  });

  it("has calls heard by the best Parakeet on this Mac, and by TinyASR only when there is none", () => {
    const models = tempDir();
    expect(voiceForCalls(voice(), models).model).toBe(TINYASR_MODEL);
    const add = (id: string) => pinnedSizeFiles(join(models, id), id, modelFiles(id));
    add("nemo-parakeet-tdt-0.6b-v3");
    expect(voiceForCalls(voice(), models).model).toBe(TINYASR_MODEL); // no Silero VAD yet, which Parakeet needs
    add("silero-vad");
    expect(voiceForCalls(voice(), models).model).toBe("nemo-parakeet-tdt-0.6b-v3");
    add("moondream-parakeet-ultra-0.6b");
    expect(voiceForCalls(voice(), models).model).toBe("moondream-parakeet-ultra-0.6b");
    const chosen = voice({ model: "nemo-parakeet-tdt-0.6b-v2" });
    expect(voiceForCalls(chosen, models)).toBe(chosen);
  });
});

/** A models folder whose TinyASR is the small files in `dir`: linked from the Hugging Face cache, where only their names are checked. */
function modelsWith(dir: string): string {
  const snapshot = join(useHfCache(), "models--TelegramMessenger--TinyASR", "snapshots", "one", "models");
  mkdirSync(snapshot, { recursive: true });
  for (const name of TINYASR_FILES) writeFileSync(join(snapshot, name), readFileSync(join(dir, name)));
  return tempDir();
}

const REAL = fileURLToPath(new URL("../../../../apps/mac/native/tinyasr/build/avanzel-tinyasr", import.meta.url));
const REAL_MODELS = process.env.TINYASR_DIR ?? "";
describe.skipIf(!existsSync(REAL) || !existsSync(join(REAL_MODELS, TINYASR_FILES[0])))("the real avanzel-tinyasr", () => {
  it("hears nothing in silence, and ends when it is released", async () => {
    const tiny = await TinyAsrTranscriber.load(REAL, REAL_MODELS);
    expect((await tiny.transcribe(second(2))).text).toBe("");
    await tiny.release();
  });
});
