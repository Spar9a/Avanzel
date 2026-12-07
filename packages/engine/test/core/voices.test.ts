import { describe, expect, it } from "vitest";
import {
  callVoice,
  emptyVoices,
  forgetVoice,
  hearVoice,
  heardOnCall,
  keptVectors,
  MAX_VOICE_CALLS,
  MAX_VECTORS,
  namedLike,
  nameTaken,
  nameVoice,
  parseVoices,
  UNKNOWN_SPEAKER,
  UNNAMED_KEPT_MS,
  unnamedVoices,
  voiceExcerpt,
  voiceName,
  voicesAlike,
  voiceSpeech,
  type VoiceIndex,
} from "../../src/core/voices.ts";
import { cosine } from "../../src/voice/speaker.ts";

const NOW = new Date("2026-12-01T14:10:00Z");
const later = (days: number) => new Date(NOW.getTime() + days * 24 * 60 * 60 * 1000);
const CALL = { at: NOW.toISOString(), app: "Zoom", excerpt: "Shall we move the launch?" };

/** A unit vector at `degrees` in the first two of four dimensions: the angle between two is how unlike their voices are. */
function at(degrees: number): number[] {
  const r = (degrees * Math.PI) / 180;
  return [Math.cos(r), Math.sin(r), 0, 0];
}

/** at(0) leaning 0.75 into the other two dimensions, at `turn` degrees there: 0.8 from at(0), and five turns 72° apart differ enough to keep. */
function leaning(turn: number): number[] {
  const r = (turn * Math.PI) / 180;
  const v = [1, 0, 0.75 * Math.cos(r), 0.75 * Math.sin(r)];
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
}

function ids(): () => string {
  let n = 0;
  return () => `v${++n}`;
}

/** A voice named `name` heard once at `degrees`. */
function withNamed(index: VoiceIndex, name: string, degrees: number, newId: () => string): VoiceIndex {
  const heard = hearVoice(index, at(degrees), CALL, NOW, newId);
  return nameVoice(heard.index, heard.voice.id, name);
}

describe("hearVoice", () => {
  it("keeps a voice it has never heard as an unknown speaker, with the call for the question", () => {
    const { index, voice, label } = hearVoice(emptyVoices(), at(0), CALL, NOW, ids());
    expect(label).toBe(UNKNOWN_SPEAKER);
    expect(voice).toMatchObject({ id: "v1", name: null, heard: CALL, firstHeard: NOW.toISOString() });
    expect(index.voices).toEqual([voice]);
  });

  it("names the call by a named voice close enough, and keeps the new sound of it", () => {
    const newId = ids();
    const anna = withNamed(emptyVoices(), "Anna", 0, newId);
    const { index, label, voice } = hearVoice(anna, at(30), CALL, later(1), newId); // cos 30° ≈ 0.87: Anna on another microphone
    expect(label).toBe("Anna");
    expect(voice.vectors).toHaveLength(2);
    expect(voice.lastHeard).toBe(later(1).toISOString());
    expect(index.voices).toHaveLength(1);
  });

  it("keeps no second vector that sounds the same as one it has", () => {
    const newId = ids();
    const anna = withNamed(emptyVoices(), "Anna", 0, newId);
    expect(hearVoice(anna, at(5), CALL, NOW, newId).voice.vectors).toHaveLength(1);
  });

  it("keeps at most MAX_VECTORS of a voice, the one most like another going first", () => {
    const newId = ids();
    let index = withNamed(emptyVoices(), "Anna", 0, newId);
    for (let i = 1; i <= MAX_VECTORS + 2; i++) index = hearVoice(index, leaning(i * 72), CALL, NOW, newId).index; // the 6th and 7th repeat the 1st and 2nd
    const vectors = index.voices[0]!.vectors;
    expect(vectors).toHaveLength(MAX_VECTORS);
    expect(cosine(vectors[0]!, at(0))).toBeLessThan(0.999); // the first is gone
  });

  it("asks rather than guesses: a voice under VOICE_MATCH is a new unknown one that suggests the name it came close to", () => {
    const newId = ids();
    const anna = withNamed(emptyVoices(), "Anna", 0, newId);
    const { index, label, voice } = hearVoice(anna, at(60), CALL, NOW, newId); // cos 60° = 0.5: like Anna, not enough to say so
    expect(label).toBe(UNKNOWN_SPEAKER);
    expect(voice.heard?.maybe).toBe("Anna");
    expect(index.voices).toHaveLength(2);
    expect(hearVoice(anna, at(80), CALL, NOW, newId).voice.heard?.maybe).toBeUndefined(); // cos 80° ≈ 0.17: nothing like her
  });

  it("knows an unknown voice again on a later call, and asks about that call", () => {
    const newId = ids();
    const first = hearVoice(emptyVoices(), at(0), CALL, NOW, newId);
    const next = { at: later(2).toISOString(), app: "FaceTime", excerpt: "Hi again." };
    const { index, voice, label } = hearVoice(first.index, at(20), next, later(2), newId);
    expect(label).toBe(UNKNOWN_SPEAKER);
    expect(voice.id).toBe(first.voice.id);
    expect(voice.heard).toEqual(next);
    expect(index.voices).toHaveLength(1);
  });

  it("forgets unnamed voices not heard for a month, never named ones", () => {
    const newId = ids();
    const anna = withNamed(emptyVoices(), "Anna", 0, newId);
    const both = hearVoice(anna, at(90), CALL, NOW, newId).index;
    const { index } = hearVoice(both, at(180), CALL, new Date(NOW.getTime() + UNNAMED_KEPT_MS), newId);
    expect(index.voices.map((v) => v.name ?? v.id)).toEqual(["Anna", "v3"]);
  });
});

describe("nameVoice", () => {
  it("names an unknown voice and drops what the question needed", () => {
    const heard = hearVoice(emptyVoices(), at(0), CALL, NOW, ids());
    const [voice] = nameVoice(heard.index, heard.voice.id, "  Anna\nPetrova  ").voices;
    expect(voice).toMatchObject({ name: "Anna Petrova" });
    expect(voice).not.toHaveProperty("heard");
  });

  it("joins a voice to one already of that name, in any case, when the owner says they are one person: one person on two microphones", () => {
    const newId = ids();
    const anna = withNamed(emptyVoices(), "Anna", 0, newId);
    const other = hearVoice(anna, at(70), CALL, later(1), newId);
    const index = nameVoice(other.index, other.voice.id, "anna", { join: true });
    expect(index.voices).toHaveLength(1);
    expect(index.voices[0]).toMatchObject({ name: "anna", lastHeard: later(1).toISOString() });
    expect(index.voices[0]!.vectors).toHaveLength(2);
  });

  it("joins a voice to a named one of the same name only when they sound alike, or the owner says they are one person", () => {
    const newId = ids();
    const mark = withNamed(emptyVoices(), "mark", 0, newId);
    const far = hearVoice(mark, at(80), CALL, later(1), newId); // cos 80° ≈ 0.17: another Mark, or Mark in another language
    expect(nameVoice(far.index, far.voice.id, "Mark")).toBe(far.index);
    const joined = nameVoice(far.index, far.voice.id, "Mark", { join: true });
    expect(joined.voices).toHaveLength(1);
    expect(joined.voices[0]).toMatchObject({ id: "v1", name: "Mark", lastHeard: later(1).toISOString() }); // the spelling typed now
    expect(joined.voices[0]!.vectors).toHaveLength(2);
    const near = hearVoice(mark, at(55), CALL, later(1), newId); // cos 55° ≈ 0.57: alike, under VOICE_MATCH
    expect(nameVoice(near.index, near.voice.id, "MARK").voices).toEqual([expect.objectContaining({ name: "MARK" })]);
  });

  it("renames a named voice, keeping its id, and lets a case-only change through", () => {
    const newId = ids();
    const marc = withNamed(emptyVoices(), "Marc", 0, newId);
    expect(nameVoice(marc, "v1", "Mark").voices).toEqual([expect.objectContaining({ id: "v1", name: "Mark" })]);
    expect(nameVoice(marc, "v1", "marc").voices[0]!.name).toBe("marc");
  });

  it("changes nothing for an empty name or a voice that isn't there", () => {
    const { index, voice } = hearVoice(emptyVoices(), at(0), CALL, NOW, ids());
    expect(nameVoice(index, voice.id, " : ")).toBe(index);
    expect(nameVoice(index, "gone", "Anna")).toBe(index);
  });
});

describe("keptVectors", () => {
  it("drops the older of the two most alike samples, so a lone sample of another language stays", () => {
    const russian = at(90); // nothing like the English ones
    const english = [72, 144, 216, 288, 360].map(leaning); // 0.75 apart side by side, 0.35 across
    const kept = keptVectors([russian, ...english]);
    expect(kept).toHaveLength(MAX_VECTORS);
    expect(kept[0]).toEqual(russian);
    expect(keptVectors([russian, english[0]!])).toEqual([russian, english[0]]);
  });
});

describe("voicesAlike, namedLike and nameTaken", () => {
  it("compares two voices by their closest samples, and lists the named voices alike to one", () => {
    const newId = ids();
    let index = withNamed(emptyVoices(), "Anna", 0, newId);
    index = withNamed(index, "Boris", 170, newId);
    const heard = hearVoice(index, at(55), CALL, NOW, newId);
    const [anna, boris, them] = heard.index.voices;
    expect(voicesAlike(anna!, them!)).toBeCloseTo(Math.cos((55 * Math.PI) / 180));
    expect(namedLike(heard.index, them!.id)).toEqual(["Anna"]);
    expect(voicesAlike(boris!, them!)).toBeLessThan(0);
    expect(nameTaken(heard.index, them!.id, " anna ")).toBe(true);
    expect(nameTaken(heard.index, "v1", "Anna")).toBe(false); // its own name
    expect(nameTaken(heard.index, them!.id, "Vera")).toBe(false);
  });
});

describe("forgetVoice and unnamedVoices", () => {
  it("forgets one voice, and lists the unnamed ones most recent first", () => {
    const newId = ids();
    let index = withNamed(emptyVoices(), "Anna", 0, newId);
    index = hearVoice(index, at(90), CALL, NOW, newId).index;
    index = hearVoice(index, at(180), CALL, later(1), newId).index;
    expect(unnamedVoices(index).map((v) => v.id)).toEqual(["v3", "v2"]);
    expect(forgetVoice(index, "v2").voices.map((v) => v.id)).toEqual(["v1", "v3"]);
  });
});

describe("parseVoices", () => {
  it("reads back what it keeps", () => {
    const newId = ids();
    const index = hearVoice(withNamed(emptyVoices(), "Anna", 0, newId), at(90), CALL, NOW, newId).index;
    expect(parseVoices(JSON.parse(JSON.stringify(index)))).toEqual(index);
  });

  it("leaves out what isn't a voice, and reads nonsense as no voices", () => {
    const good = { id: "a", name: "Anna", vectors: [[1, 0]], firstHeard: NOW.toISOString(), lastHeard: NOW.toISOString() };
    const raw = {
      voices: [
        good,
        { ...good }, // the same id again
        { ...good, id: "b", vectors: [] },
        { ...good, id: "c", vectors: [[1, 0], [1, 0, 0]] },
        { ...good, id: "d", vectors: [["x"]] },
        { ...good, id: "e", firstHeard: "never" },
        "voice",
      ],
    };
    expect(parseVoices(raw).voices.map((v) => v.id)).toEqual(["a"]);
    expect(parseVoices(null)).toEqual(emptyVoices());
    expect(parseVoices({ voices: "all" })).toEqual(emptyVoices());
  });
});

describe("voiceName", () => {
  it("keeps one line with no colon, at most 60 characters", () => {
    expect(voiceName(" Dr. Anna:\tPetrova ")).toBe("Dr. Anna Petrova");
    expect(voiceName("x".repeat(80))).toHaveLength(60);
  });
});

describe("voiceSpeech", () => {
  const RATE = 16_000;
  const pcm = Int16Array.from({ length: 60 * RATE }, (_, i) => (i % 100) * 100);

  const seconds = (stretches: Float32Array[]) => stretches.map((s) => Math.round((s.length / RATE) * 100) / 100);

  it("takes the segments' sound of 1.5 s or more in order, a long one in 10 s pieces, up to 30 s", () => {
    const segments = [
      { start: 20, end: 40, text: "c" },
      { start: 0, end: 1, text: "a" },
      { start: 2, end: 6, text: "b" },
      { start: 45, end: 60, text: "d" },
    ];
    const stretches = voiceSpeech(segments, pcm, RATE);
    // Whole 30 ms frames are taken, so each length is within a frame or two of its seconds.
    const lengths = seconds(stretches);
    expect(lengths).toHaveLength(4);
    [4, 10, 10, 6].forEach((want, i) => expect(Math.abs(lengths[i]! - want)).toBeLessThan(0.05));
    expect(stretches[0]![0]).toBeCloseTo(pcm[Math.ceil((2 * RATE) / 480) * 480]! / 32768);
  });

  it("gives nothing for less than 3 s of speech, and stays inside the stream", () => {
    expect(voiceSpeech([{ start: 0, end: 2.5, text: "a" }], pcm, RATE)).toEqual([]);
    expect(voiceSpeech([{ start: 58, end: 70, text: "a" }], pcm, RATE)).toEqual([]);
  });

  /** `total` seconds of silence (or a hum at `floor`), with a loud sawtooth from `from` to `to` s. */
  function talkIn(total: number, from: number, to: number, floor = 0): Int16Array {
    return Int16Array.from({ length: total * RATE }, (_, i) =>
      i >= from * RATE && i < to * RATE ? (i % 100) * 100 - 5000 : Math.round(floor * 32767 * (i % 2 ? 1 : -1)),
    );
  }

  it("leaves out the silence in a segment: a short call's one segment runs over the whole stream, while the other side said 6 s", () => {
    const stretches = voiceSpeech([{ start: 0, end: 23, text: "all of it" }], talkIn(23, 12, 18), RATE);
    const total = stretches.reduce((sum, s) => sum + s.length, 0) / RATE;
    expect(total).toBeGreaterThan(5.9);
    expect(total).toBeLessThan(6.2); // the speech, and at most a few frames either side of it
    expect(stretches.every((s) => s.some((x) => x !== 0))).toBe(true);
  });

  it("leaves out a quiet hum far under the speech, and gives nothing when there is only that", () => {
    const stretches = voiceSpeech([{ start: 0, end: 20, text: "x" }], talkIn(20, 5, 10, 0.002), RATE);
    expect(stretches.reduce((sum, s) => sum + s.length, 0) / RATE).toBeLessThan(5.2);
    expect(voiceSpeech([{ start: 0, end: 20, text: "x" }], talkIn(20, 0, 0, 0.002), RATE)).toEqual([]);
  });
});

describe("callVoice", () => {
  it("is the voice of a call with one person on the other side", () => {
    const voice = callVoice([
      { vector: at(0), seconds: 10 },
      { vector: at(20), seconds: 10 },
      { vector: at(10), seconds: 5 },
    ]);
    expect(cosine(voice!, at(10))).toBeGreaterThan(0.99);
  });

  it("is that person's when someone else said a little", () => {
    const voice = callVoice([
      { vector: at(0), seconds: 10 },
      { vector: at(10), seconds: 10 },
      { vector: at(90), seconds: 3 },
    ]);
    expect(cosine(voice!, at(5))).toBeGreaterThan(0.99);
  });

  it("is no one's when several people spoke", () => {
    expect(
      callVoice([
        { vector: at(0), seconds: 10 },
        { vector: at(90), seconds: 10 },
        { vector: at(5), seconds: 10 },
      ]),
    ).toBeNull();
    expect(callVoice([])).toBeNull();
  });
});

describe("voiceExcerpt", () => {
  it("joins the first words and cuts at a word near 160 characters", () => {
    expect(voiceExcerpt(["Hi there.", "  Shall we start?  "])).toBe("Hi there. Shall we start?");
    const long = voiceExcerpt(Array.from({ length: 40 }, (_, i) => `word${i}`));
    expect(long.length).toBeLessThanOrEqual(160);
    expect(long.endsWith("…")).toBe(true);
    expect(long).toMatch(/word\d+…$/);
  });
});

describe("heardOnCall", () => {
  const LIB = "/Users/me/Avanzel";

  it("keeps each call an unnamed voice was the unknown speaker of, once, and naming the voice lets them go", () => {
    const { index, voice } = hearVoice(emptyVoices(), at(0), CALL, NOW, ids());
    let kept = heardOnCall(index, voice.id, { library: LIB, capture: "2026-12-01-142241-call" });
    kept = heardOnCall(kept, voice.id, { library: LIB, capture: "2026-12-01-142241-call" });
    kept = heardOnCall(kept, voice.id, { library: LIB, capture: "2026-12-02-090000-call" });
    expect(kept.voices[0]!.calls).toEqual([
      { library: LIB, capture: "2026-12-01-142241-call" },
      { library: LIB, capture: "2026-12-02-090000-call" },
    ]);
    expect(parseVoices(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
    expect(nameVoice(kept, voice.id, "Anna").voices[0]).not.toHaveProperty("calls");
  });

  it("keeps the newest MAX_VOICE_CALLS, and nothing for a named voice, a voice gone or a capture id with a path in it", () => {
    const newId = ids();
    const { index, voice } = hearVoice(emptyVoices(), at(0), CALL, NOW, newId);
    let kept = index;
    for (let i = 0; i < MAX_VOICE_CALLS + 3; i++) kept = heardOnCall(kept, voice.id, { library: LIB, capture: `call-${i}` });
    expect(kept.voices[0]!.calls).toHaveLength(MAX_VOICE_CALLS);
    expect(kept.voices[0]!.calls![0]!.capture).toBe("call-3");
    expect(heardOnCall(kept, "gone", { library: LIB, capture: "x" })).toBe(kept);
    expect(heardOnCall(kept, voice.id, { library: LIB, capture: "../x" })).toBe(kept);
    const named = withNamed(emptyVoices(), "Mark", 90, newId);
    expect(heardOnCall(named, named.voices[0]!.id, { library: LIB, capture: "x" })).toBe(named);
  });
});
