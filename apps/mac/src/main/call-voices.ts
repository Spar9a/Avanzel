// Voices on calls: after every call, a few seconds of the other side's speech become a voice (the engine's CAM++), compared with
// the voices kept in <userData>/voices.json. A known one names the call; any other is an "Unknown speaker" that Library asks about once.
// The voices never go into the library: they are biometric data, kept on this Mac only, readable by this user only, and Forget all
// voices (Settings → General) forgets them all.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  callVoice,
  emptyVoices,
  forgetVoice,
  hearVoice,
  heardOnCall,
  namedLike,
  nameVoice,
  parseVoices,
  unnamedVoices,
  voiceExcerpt,
  voiceName,
  voiceSpeech,
  withoutStaleVoices,
  type TimedText,
  type VoiceCall,
  type VoiceIndex,
} from "@avanzel/engine";
import type { VoiceAsk, VoicePerson } from "../shared/ipc.ts";

/** Library asks about this many unnamed voices at most, the most recently heard first. */
export const MAX_VOICE_ASKS = 3;

/** What tells a stretch of speech's voice: the engine's SpeakerEmbedder, or a stand-in in tests. */
export interface Embedder {
  embed(samples: Float32Array): Promise<Float32Array>;
  release(): Promise<void>;
}

export interface VoicesHost {
  /** The voice model, loaded (downloaded first if need be); null when it can't be had now. Released after each call. */
  embedder(): Promise<Embedder | null>;
  now(): Date;
  /** The voices changed: Library's questions and Settings follow. */
  changed(): void;
}

/** The other side of a finished call, as `CallSession.finish` gives it to be told. */
export interface HeardCall {
  /** The call app's stream, 16-bit samples at 16 kHz. */
  pcm: Int16Array;
  /** What it said, in seconds on its own stream. */
  segments: readonly TimedText[];
  app: string | null;
  startedAt: Date;
}

export class CallVoices {
  private index: VoiceIndex;

  constructor(
    private readonly file: string,
    private readonly host: VoicesHost,
  ) {
    this.index = CallVoices.load(file);
  }

  /** What `file` keeps, or no voices when it is missing or unreadable. */
  static load(file: string): VoiceIndex {
    try {
      return parseVoices(JSON.parse(readFileSync(file, "utf8")));
    } catch {
      return emptyVoices();
    }
  }

  /**
   * Whose voice the other side of `call` was (`label`): the name it is kept under, or "Unknown speaker" for one no one has named (kept,
   * for Library to ask about), with the voice's id, which `heardOn` keeps the call's capture with; or null when it isn't told: the other side said too little, several people spoke there, or the model
   * isn't here. Never throws: a call's notes never wait on its voice.
   */
  async tell(call: HeardCall): Promise<{ label: string; voiceId: string } | null> {
    const stretches = voiceSpeech(call.segments, call.pcm);
    if (stretches.length === 0) return null;
    let embedder: Embedder | null = null;
    try {
      embedder = await this.host.embedder();
      if (!embedder) return null;
      const voices: { vector: Float32Array; seconds: number }[] = [];
      for (const stretch of stretches) voices.push({ vector: await embedder.embed(stretch), seconds: stretch.length / 16_000 });
      const vector = callVoice(voices);
      if (!vector) return null; // several voices: no one name fits them
      const heard = { at: call.startedAt.toISOString(), app: call.app, excerpt: voiceExcerpt(call.segments.map((s) => s.text)) };
      const { index, label, voice } = hearVoice(this.index, vector, heard, this.host.now(), () => randomUUID());
      this.save(index);
      return { label, voiceId: voice.id };
    } catch (error) {
      console.warn("call voice", error);
      return null;
    } finally {
      await embedder?.release().catch(() => undefined);
    }
  }

  /** The unnamed voices Library asks about (MAX_VOICE_ASKS at most), the most recently heard first. */
  asks(): VoiceAsk[] {
    return unnamedVoices(withoutStaleVoices(this.index, this.host.now()))
      .slice(0, MAX_VOICE_ASKS)
      .map((v) => ({
        id: v.id,
        heardAt: v.heard?.at ?? v.lastHeard,
        app: v.heard?.app ?? null,
        excerpt: v.heard?.excerpt ?? "",
        ...(v.heard?.maybe ? { maybe: v.heard.maybe } : {}),
        alike: namedLike(this.index, v.id),
      }));
  }

  /** The people known by voice, by name (as they sort in the owner's language), for Settings to list and rename. */
  people(): VoicePerson[] {
    return this.index.voices
      .filter((v) => v.name !== null)
      .map((v) => ({ id: v.id, name: v.name!, lastHeard: v.lastHeard, alike: namedLike(this.index, v.id) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The names of the people known by voice. */
  names(): string[] {
    return this.people().map((person) => person.name);
  }

  /** How many people are kept by name, and how many voices wait for one; and the people. */
  counts(): { named: number; unnamed: number; people: VoicePerson[] } {
    const people = this.people();
    return { named: people.length, unnamed: this.index.voices.length - people.length, people };
  }

  /** The unnamed voice `voiceId` was the "Unknown speaker" of `call` (its library and capture id): naming the voice names that call too. */
  heardOn(voiceId: string, call: VoiceCall): void {
    const next = heardOnCall(this.index, voiceId, call);
    if (next !== this.index) this.save(next);
  }

  /**
   * The voice `id` is `name` from now on, and the calls whose transcripts called it "Unknown speaker" come back, for the caller to name them
   * (`nameCallSpeaker`). A name another voice has joins the two only when they sound alike or the owner said they are one person (`join`):
   * two people never share a name. Null for an empty name, a voice gone, or a name taken by someone else: the windows are told all the same,
   * so a question whose Save name waits on main's answer is usable again.
   */
  name(id: string, name: string, { join = false }: { join?: boolean } = {}): VoiceCall[] | null {
    const voice = this.index.voices.find((v) => v.id === id);
    const next = voice && voiceName(name) ? nameVoice(this.index, id, name, { join }) : this.index;
    if (next === this.index) {
      this.host.changed();
      return null;
    }
    this.save(next);
    return voice!.calls ?? [];
  }

  /**
   * The person known by the voice `id` is `name` from now on (`name`'s rules), and the name they had comes back, for the caller to rename
   * them in the library; null when nothing changed: a voice gone or unnamed, an empty name, the same name, or one taken by someone else.
   */
  rename(id: string, name: string, { join = false }: { join?: boolean } = {}): string | null {
    const old = this.index.voices.find((v) => v.id === id)?.name ?? null;
    if (old === null || voiceName(name) === old) {
      this.host.changed();
      return null;
    }
    return this.name(id, name, { join }) === null ? null : old;
  }

  /** The voice `id` is forgotten. */
  forget(id: string): void {
    if (this.index.voices.some((v) => v.id === id)) this.save(forgetVoice(this.index, id));
  }

  /** Every voice is forgotten, and the file goes. */
  forgetAll(): void {
    this.index = emptyVoices();
    rmSync(this.file, { force: true });
    this.host.changed();
  }

  /**
   * Keeps `index` in memory and in the file, whole or not at all (a `.tmp` renamed over it), readable by this user only from its first
   * byte. A file that can't be written leaves the voices in memory.
   */
  private save(index: VoiceIndex): void {
    this.index = index;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      const partial = `${this.file}.tmp`;
      rmSync(partial, { force: true }); // `mode` applies only to a file made afresh
      writeFileSync(partial, `${JSON.stringify(index)}\n`, { mode: 0o600 });
      renameSync(partial, this.file);
    } catch (error) {
      console.warn("voices", error);
    }
    this.host.changed();
  }
}
