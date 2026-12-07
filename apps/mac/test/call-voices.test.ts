import { mkdtempSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { UNKNOWN_SPEAKER } from "@avanzel/engine";
import { CallVoices, MAX_VOICE_ASKS, type Embedder, type HeardCall, type VoicesHost } from "../src/main/call-voices.ts";

const RATE = 16_000;
const NOW = new Date("2026-12-01T14:10:00Z");

/**
 * A stand-in for the voice model: each stretch's voice is read off its first sample's level (0.2 + 0.1 × a "person" number), as a unit vector at
 * person × 90° in two dimensions, so people 0 and 1 are wholly unlike and one person is always alike.
 */
function fakeEmbedder(log: string[]): Embedder {
  return {
    async embed(samples) {
      const person = Math.round((Math.abs(samples[0]!) - 0.2) * 10);
      const r = (person * Math.PI) / 2;
      return Float32Array.of(Math.cos(r), Math.sin(r), 0);
    },
    async release() {
      log.push("released");
    },
  };
}

/** A call whose other side is `people` speaking in turn, 5 s each, each stretch's samples saying who (`fakeEmbedder`). */
function call(people: number[], app: string | null = "Zoom"): HeardCall {
  const pcm = new Int16Array(people.length * 5 * RATE);
  // Each person's 5 s is a loud tone flipping every sample, at a level that says who: sound, as the call's speech is, not silence.
  people.forEach((person, i) => {
    const level = Math.round((0.2 + person / 10) * 32767);
    for (let at = i * 5 * RATE; at < (i + 1) * 5 * RATE; at++) pcm[at] = at % 2 ? -level : level;
  });
  const segments = people.map((_, i) => ({ start: i * 5, end: i * 5 + 5, text: `Part ${i + 1}.` }));
  return { pcm, segments, app, startedAt: NOW };
}

function setup(opts: { embedder?: Embedder | null | "throws" } = {}) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "avz-voices-")), "voices.json");
  const log: string[] = [];
  const state = { changes: 0 };
  const host: VoicesHost = {
    embedder: async () => {
      if (opts.embedder === "throws") throw new Error("model gone");
      return opts.embedder === undefined ? fakeEmbedder(log) : opts.embedder;
    },
    now: () => NOW,
    changed: () => state.changes++,
  };
  return { file, log, state, voices: new CallVoices(file, host), host };
}

describe("CallVoices", () => {
  it("keeps a new voice as an unknown speaker, asks about it, and knows it once named", async () => {
    const { voices, file, log, state } = setup();
    expect((await voices.tell(call([0, 0])))?.label).toBe(UNKNOWN_SPEAKER);
    expect(log).toEqual(["released"]); // the model goes once the call is told
    const [ask] = voices.asks();
    expect(ask).toMatchObject({ app: "Zoom", heardAt: NOW.toISOString(), excerpt: "Part 1. Part 2." });
    expect(state.changes).toBe(1);

    expect(voices.name(ask!.id, "Mark")).toEqual([]); // no call was kept with it here
    expect(voices.asks()).toEqual([]);
    expect(voices.counts()).toMatchObject({ named: 1, unnamed: 0 });
    expect((await voices.tell(call([0])))?.label).toBe("Mark");
    expect(new CallVoices(file, setup().host).counts()).toMatchObject({ named: 1, unnamed: 0 }); // it was kept on disk
  });

  it("keeps the file readable by this user only, and never in a library", async () => {
    const { voices, file } = setup();
    await voices.tell(call([0]));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, "utf8")).voices).toHaveLength(1);
  });

  it("tells nothing when the other side said too little, when several people spoke, or when the model can't be had", async () => {
    const short = call([0]);
    expect(await setup().voices.tell({ ...short, segments: [{ start: 0, end: 2, text: "Yes." }] })).toBeNull();
    const group = setup();
    expect(await group.voices.tell(call([0, 1, 0, 1]))).toBeNull();
    expect(group.log).toEqual(["released"]);
    expect(group.voices.counts()).toMatchObject({ named: 0, unnamed: 0 });
    expect(await setup({ embedder: null }).voices.tell(call([0]))).toBeNull();
    expect(await setup({ embedder: "throws" }).voices.tell(call([0]))).toBeNull();
  });

  it("asks about the most recent voices only, MAX_VOICE_ASKS at most, and forgets one on request", async () => {
    const { voices } = setup();
    for (let person = 0; person < MAX_VOICE_ASKS + 1; person++) {
      // people 0..3 at 90° apart in two dimensions: 0 and 2 (and 1 and 3) are opposite, never alike
      expect((await voices.tell(call([person])))?.label).toBe(UNKNOWN_SPEAKER);
    }
    const asks = voices.asks();
    expect(asks).toHaveLength(MAX_VOICE_ASKS);
    voices.forget(asks[0]!.id);
    expect(voices.counts().unnamed).toBe(MAX_VOICE_ASKS);
  });

  it("forgets every voice, file and all", async () => {
    const { voices, file } = setup();
    await voices.tell(call([0]));
    voices.forgetAll();
    expect(existsSync(file)).toBe(false);
    expect(voices.counts()).toEqual({ named: 0, unnamed: 0, people: [] });
  });

  it("refuses an empty name or a voice that isn't there", async () => {
    const { voices, state } = setup();
    await voices.tell(call([0]));
    const [ask] = voices.asks();
    const before = state.changes;
    expect(voices.name(ask!.id, "  ")).toBeNull();
    expect(voices.name("gone", "Mark")).toBeNull();
    expect(state.changes).toBe(before + 2); // the windows hear of it, so a waiting Save name is usable again
    expect(voices.asks()).toHaveLength(1);
  });

  it("keeps the calls an unknown voice was heard on, and gives them back as it is named, every one of them, once", async () => {
    const { voices } = setup();
    const first = await voices.tell(call([0]));
    voices.heardOn(first!.voiceId, { library: "/lib", capture: "2026-12-01-100000-a" });
    const again = await voices.tell(call([0])); // the same voice on a later call: still unknown
    expect(again?.voiceId).toBe(first!.voiceId);
    voices.heardOn(again!.voiceId, { library: "/lib", capture: "2026-12-02-100000-b" });
    expect(voices.name(first!.voiceId, "Mark")).toEqual([
      { library: "/lib", capture: "2026-12-01-100000-a" },
      { library: "/lib", capture: "2026-12-02-100000-b" },
    ]);
    // Named, it keeps no calls to name: a later call has the name already.
    const known = await voices.tell(call([0]));
    voices.heardOn(known!.voiceId, { library: "/lib", capture: "2026-12-03-100000-c" });
    expect(voices.counts()).toMatchObject({ named: 1, unnamed: 0 });
  });

  it("never lets two people share a name: a name another voice has, far from this one, joins them only when the owner says so", async () => {
    const { voices, state } = setup();
    await voices.tell(call([0]));
    voices.name(voices.asks()[0]!.id, "Mark");
    await voices.tell(call([1])); // wholly unlike Mark's
    const [ask] = voices.asks();
    expect(ask!.alike).toEqual([]);
    expect(voices.names()).toEqual(["Mark"]);
    const before = state.changes;
    expect(voices.name(ask!.id, "mark")).toBeNull(); // someone else, or Mark in another language: the owner is asked first
    expect(state.changes).toBe(before + 1);
    expect(voices.counts()).toMatchObject({ named: 1, unnamed: 1 });
    expect(voices.name(ask!.id, "mark", { join: true })).toEqual([]);
    expect(voices.people()).toEqual([{ id: expect.any(String), name: "mark", lastHeard: NOW.toISOString(), alike: [] }]);
    expect(voices.counts()).toMatchObject({ named: 1, unnamed: 0 });
  });

  it("renames a person, giving back the name they had, and nothing for the same name, an unnamed voice or a name taken", async () => {
    const { voices } = setup();
    await voices.tell(call([0]));
    const marc = voices.asks()[0]!.id;
    voices.name(marc, "Marc");
    await voices.tell(call([1]));
    const anna = voices.asks()[0]!.id;
    expect(voices.rename(anna, "Anna")).toBeNull(); // unnamed: named in Library, not renamed
    voices.name(anna, "Anna");
    expect(voices.rename(marc, " Marc ")).toBeNull();
    expect(voices.rename(marc, "Anna")).toBeNull();
    expect(voices.rename(marc, "Mark Johnson")).toBe("Marc");
    expect(voices.people().map((person) => person.name)).toEqual(["Anna", "Mark Johnson"]);
    expect(voices.rename(marc, "anna", { join: true })).toBe("Mark Johnson");
    expect(voices.names()).toEqual(["anna"]);
  });

  it("reads a broken file as no voices", () => {
    const { file, host } = setup();
    writeFileSync(file, "{not json");
    expect(new CallVoices(file, host).counts()).toEqual({ named: 0, unnamed: 0, people: [] });
  });
});
