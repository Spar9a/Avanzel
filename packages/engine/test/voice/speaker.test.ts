// The voice model end to end, with macOS `say`; opt-in because it needs the model (29.6 MB) and `say`:
//   AVANZEL_TEST_VOICES=1 npm test -w @avanzel/engine -- test/voice/speaker
// The model comes from the Hugging Face cache when it has it, else it is downloaded once into $TMPDIR/avanzel-test-models.
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AvanzelError } from "../../src/types.ts";
import { cosine, downloadModel, locateModel, readWav, SpeakerEmbedder, VOICE_MODEL, VOICE_MODEL_FILE } from "../../src/voice/index.ts";
import { VOICE_MATCH } from "../../src/core/voices.ts";
import { tempDir } from "./helpers.ts";

const MODELS_DIR = join(tmpdir(), "avanzel-test-models");
const FIRST = "The quarterly numbers came in higher than we expected, so we can move the launch to the first week of March.";
const SECOND = "I spoke with the design team this morning and they want two more days to finish the onboarding screens.";

function say(voice: string, text: string): Float32Array {
  const path = join(tempDir(), `${voice.replace(/\W+/g, "-")}-${text.length}.wav`);
  expect(spawnSync("say", ["-v", voice, "-o", path, "--data-format=LEI16@16000", text]).status).toBe(0);
  return readWav(path).samples;
}

describe("cosine", () => {
  it("is 1 for one direction, 0 across, and 0 for nothing to compare", () => {
    expect(cosine([1, 2], [2, 4])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 3])).toBe(0);
    expect(cosine([0, 0], [1, 1])).toBe(0);
    expect(cosine([1], [1, 2])).toBe(0);
  });
});

describe.skipIf(process.env.AVANZEL_TEST_VOICES !== "1")("CAM++ end to end (AVANZEL_TEST_VOICES=1)", () => {
  let embedder: SpeakerEmbedder;

  beforeAll(async () => {
    if (!locateModel(VOICE_MODEL, MODELS_DIR)) await downloadModel(VOICE_MODEL, MODELS_DIR);
    embedder = await SpeakerEmbedder.load(join(locateModel(VOICE_MODEL, MODELS_DIR)!, VOICE_MODEL_FILE));
  }, 300_000);
  afterAll(() => embedder?.release());

  it("finds one voice in two sentences and tells two voices apart", async () => {
    const daniel = [await embedder.embed(say("Daniel", FIRST)), await embedder.embed(say("Daniel", SECOND))];
    const samantha = await embedder.embed(say("Samantha", SECOND));
    expect(daniel[0]!.length).toBe(512);
    expect(Math.hypot(...daniel[0]!)).toBeCloseTo(1, 4);
    expect(cosine(daniel[0]!, daniel[1]!)).toBeGreaterThan(VOICE_MATCH);
    expect(cosine(daniel[1]!, samantha)).toBeLessThan(VOICE_MATCH);
  });

  it("refuses less than a second of sound, and anything once released", async () => {
    await expect(embedder.embed(new Float32Array(8000))).rejects.toThrow(AvanzelError);
    const other = await SpeakerEmbedder.load(join(locateModel(VOICE_MODEL, MODELS_DIR)!, VOICE_MODEL_FILE));
    await other.release();
    await other.release(); // twice is harmless
    await expect(other.embed(say("Daniel", FIRST))).rejects.toThrow(/released/);
  });
});
