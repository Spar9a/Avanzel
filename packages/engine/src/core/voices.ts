// "Remember voices": the voices heard on the other side of calls, each a few vectors (`SpeakerEmbedder`) and, once the owner has said
// who it is, a name. A new call's voice is compared with them by cosine; a close enough one puts its name on the call, and any other is
// kept as an "Unknown speaker" that waits for the owner to name it once. Voiceprints are biometric data: this index lives on this Mac,
// beside the app's settings, and never in the library, whose pages may sync or be shared.
import { cosine } from "../voice/speaker.ts";
import type { TimedText } from "../types.ts";

/** A call's voice this close to one already kept is that voice. Strict on purpose: a wrong name is worse than a question. */
export const VOICE_MATCH = 0.6;
/** Below VOICE_MATCH but this close to a named voice, the question suggests that name. */
export const VOICE_MAYBE = 0.45;
/** Two stretches of one call this close are one speaker, when the call's speech is checked for several voices (`callVoice`). */
export const SAME_SPEAKER = 0.4;
/** The share of a call's checked speech the main voice must hold for the call to count as one other person. */
const ONE_VOICE_SHARE = 0.8;
/** Vectors kept per voice: a headset, a phone and a laptop's microphone sound different, so a voice keeps a few. */
export const MAX_VECTORS = 5;
/** A vector this close to one the voice keeps already adds nothing new, and isn't kept. */
const SAME_SOUND = 0.9;
/** A voice no one named is forgotten after this long without being heard again. */
export const UNNAMED_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/** The longest name kept, in characters. */
const MAX_NAME = 60;
/** What the transcript calls a voice no one has named. */
export const UNKNOWN_SPEAKER = "Unknown speaker";

/** Speech taken from the other side to tell whose voice it is (`voiceSpeech`). */
export const VOICE_SPEECH_SECONDS = 30;
/** Less speech than this from the other side, and the call's voice isn't told. */
export const MIN_VOICE_SPEECH_SECONDS = 3;
/** A stretch shorter than this is passed over: a "yes" or a laugh says little of a voice. */
const MIN_STRETCH_SECONDS = 1.5;
/** A stretch longer than this is cut here, so that several stretches are compared (`callVoice`). */
const MAX_STRETCH_SECONDS = 10;
/** The longest excerpt of what the voice said kept for the question. */
const MAX_EXCERPT = 160;

/** The call an unnamed voice was last heard on: what the question about it says. */
export interface VoiceHeard {
  /** When the call began (ISO). */
  at: string;
  /** The call app's name, or null. */
  app: string | null;
  /** The first words the voice said on it. */
  excerpt: string;
  /** A named voice it sounded a little like (VOICE_MAYBE), for the question to suggest. */
  maybe?: string;
}

/** A call whose transcript called a voice "Unknown speaker": its library (the folder) and its capture's id, to name it once it is named. */
export interface VoiceCall {
  library: string;
  capture: string;
}

/** The calls kept per unnamed voice, the newest: naming it brings these up to date (`nameCallSpeaker`). */
export const MAX_VOICE_CALLS = 20;

export interface Voice {
  id: string;
  /** Who it is, once the owner said; null for an "Unknown speaker". */
  name: string | null;
  /** Unit vectors of this voice, the oldest first, MAX_VECTORS at most. */
  vectors: number[][];
  firstHeard: string;
  lastHeard: string;
  /** For an unnamed voice: the call it was last heard on. */
  heard?: VoiceHeard;
  /** For an unnamed voice: the calls whose transcripts call it "Unknown speaker", oldest first (`heardOnCall`). */
  calls?: VoiceCall[];
}

export interface VoiceIndex {
  version: 1;
  voices: Voice[];
}

export const emptyVoices = (): VoiceIndex => ({ version: 1, voices: [] });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isDate = (value: unknown): value is string => typeof value === "string" && !Number.isNaN(Date.parse(value));

/** A name as the index keeps it: one line, no colon (it heads transcript lines), trimmed, MAX_NAME characters at most; "" for none. */
export function voiceName(raw: string): string {
  return raw
    .replace(/[\r\n\t:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME)
    .trim();
}

function parseHeard(raw: unknown): VoiceHeard | undefined {
  if (!isRecord(raw) || !isDate(raw.at) || typeof raw.excerpt !== "string") return undefined;
  const app = typeof raw.app === "string" ? raw.app : null;
  const maybe = typeof raw.maybe === "string" && voiceName(raw.maybe) ? voiceName(raw.maybe) : undefined;
  return { at: raw.at, app, excerpt: raw.excerpt.slice(0, MAX_EXCERPT), ...(maybe ? { maybe } : {}) };
}

/** The index as far as `raw` (what voices.json held) is one: voices of the wrong shape, or with no vectors of one length, are left out. */
export function parseVoices(raw: unknown): VoiceIndex {
  if (!isRecord(raw) || !Array.isArray(raw.voices)) return emptyVoices();
  const voices: Voice[] = [];
  const ids = new Set<string>();
  for (const v of raw.voices) {
    if (!isRecord(v) || typeof v.id !== "string" || !v.id || ids.has(v.id) || !Array.isArray(v.vectors)) continue;
    if (!isDate(v.firstHeard) || !isDate(v.lastHeard)) continue;
    const vectors = v.vectors.filter(
      (x): x is number[] => Array.isArray(x) && x.length > 0 && x.every((n) => typeof n === "number" && Number.isFinite(n)),
    );
    const length = vectors[0]?.length;
    if (!length || vectors.some((x) => x.length !== length)) continue;
    const name = typeof v.name === "string" && voiceName(v.name) ? voiceName(v.name) : null;
    const heard = name === null ? parseHeard(v.heard) : undefined;
    const calls = name === null && Array.isArray(v.calls) ? v.calls.filter(isVoiceCall).slice(-MAX_VOICE_CALLS) : [];
    ids.add(v.id);
    voices.push({
      id: v.id,
      name,
      vectors: vectors.slice(-MAX_VECTORS),
      firstHeard: v.firstHeard,
      lastHeard: v.lastHeard,
      ...(heard ? { heard } : {}),
      ...(calls.length ? { calls } : {}),
    });
  }
  return { version: 1, voices };
}

const isVoiceCall = (raw: unknown): raw is VoiceCall =>
  isRecord(raw) && typeof raw.library === "string" && raw.library !== "" && typeof raw.capture === "string" && /^[\w.-]+$/.test(raw.capture);

/**
 * The unnamed voice `id` was the "Unknown speaker" of `call`: it is kept with the voice (each once, MAX_VOICE_CALLS at most, the oldest
 * going first), so that naming the voice names that call too. Unchanged for a named voice, or one that isn't there.
 */
export function heardOnCall(index: VoiceIndex, id: string, call: VoiceCall): VoiceIndex {
  const voice = index.voices.find((v) => v.id === id);
  if (!voice || voice.name !== null || !isVoiceCall(call)) return index;
  const others = (voice.calls ?? []).filter((c) => c.library !== call.library || c.capture !== call.capture);
  const calls = [...others, { library: call.library, capture: call.capture }].slice(-MAX_VOICE_CALLS);
  return { ...index, voices: index.voices.map((v) => (v.id === id ? { ...v, calls } : v)) };
}

/** How close `vector` is to `voice`: its closest kept vector's cosine. */
const closeness = (voice: Voice, vector: ArrayLike<number>): number => Math.max(...voice.vectors.map((v) => cosine(v, vector)));

/** The kept voice closest to `vector`, with how close (`cosine`), among `voices` (all, unless narrowed); null when there are none. */
export function closestVoice(index: VoiceIndex, vector: ArrayLike<number>, voices = index.voices): { voice: Voice; score: number } | null {
  let best: { voice: Voice; score: number } | null = null;
  for (const voice of voices) {
    const score = closeness(voice, vector);
    if (!best || score > best.score) best = { voice, score };
  }
  return best;
}

/**
 * `vectors` (oldest first) cut to MAX_VECTORS: while there are more, the older of the two most alike goes. A voice is matched by its
 * closest sample, so the samples that differ most are the ones worth keeping: one person in another language, on another microphone or
 * in another room. The oldest going first would let five English calls push out the only Russian one.
 */
export function keptVectors(vectors: readonly number[][]): number[][] {
  const kept = [...vectors];
  while (kept.length > MAX_VECTORS) {
    let drop = 0;
    let best = -Infinity;
    for (let i = 0; i < kept.length; i++) {
      for (let j = i + 1; j < kept.length; j++) {
        const score = cosine(kept[i]!, kept[j]!);
        if (score > best) [best, drop] = [score, i];
      }
    }
    kept.splice(drop, 1);
  }
  return kept;
}

/** `voice` with `vector` kept too, unless one it keeps sounds the same already; past MAX_VECTORS, as `keptVectors` says. */
function withVector(voice: Voice, vector: readonly number[]): Voice {
  if (voice.vectors.some((v) => cosine(v, vector) >= SAME_SOUND)) return voice;
  return { ...voice, vectors: keptVectors([...voice.vectors, [...vector]]) };
}

/** How alike two voices sound: their closest pair of samples' cosine. */
export function voicesAlike(a: Voice, b: Voice): number {
  return Math.max(...a.vectors.map((v) => closeness(b, v)));
}

/** A name as names are compared: one Unicode form, one case. */
const nameKey = (name: string): string => voiceName(name).normalize("NFC").toLowerCase();

/** The voice other than `id` that is called `name` already (in any case), or undefined. */
function namedAlready(index: VoiceIndex, id: string, name: string): Voice | undefined {
  const key = nameKey(name);
  return key ? index.voices.find((v) => v.id !== id && v.name !== null && nameKey(v.name) === key) : undefined;
}

/** Whether a voice other than `id` is called `name` already: two people Avanzel knows by voice never share a name. */
export function nameTaken(index: VoiceIndex, id: string, name: string): boolean {
  return namedAlready(index, id, name) !== undefined;
}

/** The names of the other named voices that sound alike to the voice `id` (VOICE_MAYBE or closer): a name of theirs joins it unasked. */
export function namedLike(index: VoiceIndex, id: string): string[] {
  const voice = index.voices.find((v) => v.id === id);
  if (!voice) return [];
  return index.voices.filter((v) => v.id !== id && v.name !== null && voicesAlike(voice, v) >= VOICE_MAYBE).map((v) => v.name!);
}

/** The unnamed voices not heard for UNNAMED_KEPT_MS gone. */
export function withoutStaleVoices(index: VoiceIndex, now: Date): VoiceIndex {
  const voices = index.voices.filter((v) => v.name !== null || now.getTime() - Date.parse(v.lastHeard) < UNNAMED_KEPT_MS);
  return voices.length === index.voices.length ? index : { ...index, voices };
}

export interface HeardVoice {
  index: VoiceIndex;
  /** The voice the call's is now kept as. */
  voice: Voice;
  /** What the transcript calls the other side: the voice's name, or UNKNOWN_SPEAKER. */
  label: string;
}

/**
 * A call's voice (`vector`, a unit vector) heard: the kept voice it is (VOICE_MATCH or closer) keeps it too, and names the call when it
 * is named; any other is kept as a new unnamed voice, with the call it was heard on (`heard`) for the question, and the named voice it
 * came closest to when that was VOICE_MAYBE or closer. Unnamed voices long unheard are forgotten first (`withoutStaleVoices`).
 */
export function hearVoice(
  index: VoiceIndex,
  vector: ArrayLike<number>,
  heard: Omit<VoiceHeard, "maybe">,
  now: Date,
  newId: () => string,
): HeardVoice {
  const kept = withoutStaleVoices(index, now);
  const plain = Array.from(vector);
  const at = now.toISOString();
  const best = closestVoice(kept, plain);
  if (best && best.score >= VOICE_MATCH) {
    const voice: Voice = { ...withVector(best.voice, plain), lastHeard: at, ...(best.voice.name === null ? { heard: { ...heard, ...maybeOf(best.voice.heard) } } : {}) };
    return {
      index: { ...kept, voices: kept.voices.map((v) => (v.id === voice.id ? voice : v)) },
      voice,
      label: voice.name ?? UNKNOWN_SPEAKER,
    };
  }
  const named = closestVoice(kept, plain, kept.voices.filter((v) => v.name !== null));
  const maybe = named && named.score >= VOICE_MAYBE ? named.voice.name! : undefined;
  const voice: Voice = { id: newId(), name: null, vectors: [plain], firstHeard: at, lastHeard: at, heard: { ...heard, ...(maybe ? { maybe } : {}) } };
  return { index: { ...kept, voices: [...kept.voices, voice] }, voice, label: UNKNOWN_SPEAKER };
}

const maybeOf = (heard: VoiceHeard | undefined): { maybe?: string } => (heard?.maybe ? { maybe: heard.maybe } : {});

/**
 * The voice `id` named `name` (`voiceName`), or renamed, if it has a name already. When another voice has that name (in any case), they
 * join only if they are one person: their voices sound alike (VOICE_MAYBE or closer), or the owner said so (`join`), as one person may
 * sound unlike themselves in another language. The joined voice keeps the other's id, the name as typed now, and the samples of both
 * that differ most (`keptVectors`). Two people never share a name: without either, nothing changes. Unchanged too for an empty name or
 * an unknown id.
 */
export function nameVoice(index: VoiceIndex, id: string, name: string, { join = false }: { join?: boolean } = {}): VoiceIndex {
  const clean = voiceName(name);
  const voice = index.voices.find((v) => v.id === id);
  if (!clean || !voice) return index;
  const same = namedAlready(index, id, clean);
  if (same) {
    if (!join && voicesAlike(voice, same) < VOICE_MAYBE) return index;
    const vectors = keptVectors([...same.vectors, ...voice.vectors.filter((v) => !same.vectors.some((w) => cosine(v, w) >= SAME_SOUND))]);
    const lastHeard = Date.parse(voice.lastHeard) > Date.parse(same.lastHeard) ? voice.lastHeard : same.lastHeard;
    const joined: Voice = { ...same, name: clean, vectors, lastHeard };
    return { ...index, voices: index.voices.filter((v) => v.id !== id).map((v) => (v.id === same.id ? joined : v)) };
  }
  const { heard: _heard, calls: _calls, ...rest } = voice;
  return { ...index, voices: index.voices.map((v) => (v.id === id ? { ...rest, name: clean } : v)) };
}

/** The index without the voice `id`. */
export function forgetVoice(index: VoiceIndex, id: string): VoiceIndex {
  return { ...index, voices: index.voices.filter((v) => v.id !== id) };
}

/** The unnamed voices, the most recently heard first: what the owner is asked to name. */
export function unnamedVoices(index: VoiceIndex): Voice[] {
  return index.voices.filter((v) => v.name === null).sort((a, b) => Date.parse(b.lastHeard) - Date.parse(a.lastHeard));
}

/** The sound is judged loud or quiet in frames this long (`soundFrames`). */
const GATE_FRAME_SECONDS = 0.03;
/** A frame quieter than this (RMS, of full scale; about -50 dBFS) is silence, however quiet the rest of the stream is. */
const GATE_FLOOR = 0.003;
/** A frame this far under the stream's loud frames (its 95th percentile RMS; -20 dB) is a pause, a hum or a breath, not speech. */
const GATE_SHARE = 0.1;
/** Frames kept either side of a loud one, so that the soft start and end of a word stay. */
const GATE_HANGOVER = 2;

/**
 * Which GATE_FRAME_SECONDS frames of `pcm` carry sound: as loud as GATE_FLOOR, and within GATE_SHARE of the stream's loud frames, with
 * GATE_HANGOVER frames kept either side. Silence ruins a voice: the model's features are each band's level less its mean over the frames,
 * so seconds of nothing pull every voice the same way (8 s of silence before 2 s of speech took a voice from 0.93 to 0.70 alike).
 */
function soundFrames(pcm: Int16Array, frame: number): boolean[] {
  const count = Math.floor(pcm.length / frame);
  const rms = new Float64Array(count);
  for (let f = 0; f < count; f++) {
    let sum = 0;
    for (let i = f * frame; i < (f + 1) * frame; i++) sum += (pcm[i]! / 32768) ** 2;
    rms[f] = Math.sqrt(sum / frame);
  }
  const sorted = Float64Array.from(rms).sort();
  const loud = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]! : 0;
  const gate = Math.max(GATE_FLOOR, loud * GATE_SHARE);
  const keep = new Array<boolean>(count).fill(false);
  for (let f = 0; f < count; f++) {
    if (rms[f]! < gate) continue;
    for (let k = Math.max(0, f - GATE_HANGOVER); k <= Math.min(count - 1, f + GATE_HANGOVER); k++) keep[k] = true;
  }
  return keep;
}

/**
 * The stretches of the other side's speech to tell its voice by. Within each of its segments (seconds on its own stream), in order, only
 * the frames that carry sound (`soundFrames`) are taken: a segment is where the speech model heard words, and a short call's one segment
 * runs over the whole stream, silences and all. Each segment's sound is cut in pieces of 10 s at most, and a piece under 1.5 s is passed
 * over, until VOICE_SPEECH_SECONDS; none when that adds up to less than MIN_VOICE_SPEECH_SECONDS. Each is floats in [-1, 1] from `pcm`
 * (16-bit samples at `sampleRate`).
 */
export function voiceSpeech(segments: readonly TimedText[], pcm: Int16Array, sampleRate = 16_000): Float32Array[] {
  const frame = Math.round(GATE_FRAME_SECONDS * sampleRate);
  const keep = soundFrames(pcm, frame);
  const limit = VOICE_SPEECH_SECONDS * sampleRate;
  const stretches: Float32Array[] = [];
  let total = 0;
  for (const segment of [...segments].sort((a, b) => a.start - b.start)) {
    if (total >= limit) break;
    const first = Math.max(0, Math.ceil((segment.start * sampleRate) / frame));
    const last = Math.min(keep.length, Math.floor((segment.end * sampleRate) / frame));
    const sound: number[] = [];
    for (let f = first; f < last; f++) if (keep[f]) for (let i = f * frame; i < (f + 1) * frame; i++) sound.push(pcm[i]! / 32768);
    for (let at = 0; at < sound.length && total < limit; at += MAX_STRETCH_SECONDS * sampleRate) {
      const length = Math.min(sound.length - at, MAX_STRETCH_SECONDS * sampleRate, limit - total);
      if (length < MIN_STRETCH_SECONDS * sampleRate) continue;
      stretches.push(Float32Array.from(sound.slice(at, at + length)));
      total += length;
    }
  }
  return total >= MIN_VOICE_SPEECH_SECONDS * sampleRate ? stretches : [];
}

/** The unit vector along the sum of `vectors`. */
function centroid(vectors: readonly ArrayLike<number>[]): number[] {
  const sum = new Array<number>(vectors[0]!.length).fill(0);
  for (const v of vectors) for (let i = 0; i < sum.length; i++) sum[i]! += v[i]!;
  const norm = Math.hypot(...sum);
  return norm > 0 ? sum.map((x) => x / norm) : sum;
}

/**
 * The call's other side as one voice: the stretches' vectors (`voices`, each with its `seconds` of speech) grouped greedily by voice
 * (SAME_SPEAKER), and the largest group's centroid when it holds ONE_VOICE_SHARE of the speech or more. Null when it doesn't: several
 * people spoke on the other side (a group call, a room), and no one name fits them all.
 */
export function callVoice(voices: readonly { vector: ArrayLike<number>; seconds: number }[]): number[] | null {
  if (voices.length === 0) return null;
  const groups: { members: ArrayLike<number>[]; seconds: number; centre: number[] }[] = [];
  for (const { vector, seconds } of voices) {
    let best: (typeof groups)[number] | null = null;
    let bestScore = -1;
    for (const group of groups) {
      const score = cosine(group.centre, vector);
      if (score > bestScore) [best, bestScore] = [group, score];
    }
    if (best && bestScore >= SAME_SPEAKER) {
      best.members.push(vector);
      best.seconds += seconds;
      best.centre = centroid(best.members);
    } else {
      groups.push({ members: [vector], seconds, centre: centroid([vector]) });
    }
  }
  const total = groups.reduce((sum, g) => sum + g.seconds, 0);
  const main = groups.reduce((a, b) => (b.seconds > a.seconds ? b : a));
  return main.seconds >= ONE_VOICE_SHARE * total ? main.centre : null;
}

/** The first words of `lines`, joined, cut at a word near MAX_EXCERPT characters with "…": what the question quotes. */
export function voiceExcerpt(lines: readonly string[]): string {
  const text = lines.map((l) => l.trim()).filter(Boolean).join(" ").replace(/\s+/g, " ");
  if (text.length <= MAX_EXCERPT) return text;
  const cut = text.slice(0, MAX_EXCERPT - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > MAX_EXCERPT / 2 ? cut.slice(0, space) : cut).replace(/[\s,;.]+$/, "")}…`;
}
