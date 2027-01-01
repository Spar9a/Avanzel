// Notes on a call: the call app's sound through avanzel-calltap and the person's through the capsule's microphone, each to its own file
// in <userData>/calls/<id>/ (`CallSession`), until Stop, the helper's own end or four hours; then the two become one transcript, one
// capture in the inbox, filed as a thought is. The controller is the host: it owns the capsule, the dialogs and the library, and this
// owns the call. A call is not a recording (`Controller.recording`): while one runs no thought starts (`refuse`).
import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { idStamp, UNKNOWN_SPEAKER, type CallCapture, type TimedText, type Transcriber } from "@avanzel/engine";
import type { CardAction } from "../shared/ipc.ts";
import type { Problem } from "../shared/problems.ts";
import { CallSession, NoSpeechError, type CallMeta } from "./call-session.ts";
import type { TapEvent } from "./calltap.ts";

/** A call ends by itself after this long, as Stop ends it. A thought's `voice.maxRecordSeconds` does not apply. */
export const MAX_CALL_MS = 4 * 60 * 60 * 1000;

/**
 * The consent question's version: it goes up whenever what the question promises changes, and a yes to an older one is asked again
 * (`consentIsCurrent`). 2: the other person's voice is remembered on this Mac (voices became always on after 0.12.0). 3: Settings no
 * longer forgets the voices, which 2 promised.
 */
export const CALL_CONSENT_VERSION = 3;

/** Whether the person said yes to the consent question as it is now, not only to an older one. */
export function consentIsCurrent(settings: { callConsent: boolean; callConsentVersion: number }): boolean {
  return settings.callConsent && settings.callConsentVersion >= CALL_CONSENT_VERSION;
}

/** The native question asked before the first call (`CallHost.askConsent`): Take notes, or Not now, the default and the cancel. */
export const CALL_CONSENT_DIALOG = {
  type: "question" as const,
  title: "Take notes on a call?",
  message: "Take notes on a call?",
  detail: [
    "In many places everyone on a call must agree to it being recorded, and some workplaces forbid recording tools. Tell the people on the call.",
    "Avanzel hears both sides on this Mac and turns them into text here. It never joins the call.",
    "It also remembers the other person's voice on this Mac, never in your library, to name them on later calls.",
    "When the notes are filed, the text, including other people's words, goes to your agent's provider, such as Anthropic for Claude Code or OpenAI for Codex.",
  ].join("\n\n"),
  buttons: ["Take notes", "Not now"],
  defaultId: 1,
  cancelId: 1,
};

/** The capture's first line when the call app's side was silent (`CallSession.finish`'s `themHeard`). */
export const THEM_NOT_HEARD =
  "The other side of this call wasn't heard. System Audio Recording may be off for Avanzel: check System Settings, Privacy & Security, Screen & System Audio Recording.";

/**
 * The short notice when a call's microphone stopped and none came back within 3 s (the capsule's recorder, `Controller.callMicLost`).
 * The call goes on with the other side and what was recorded is kept, so the person only needs to know their own side is missing.
 */
export const MIC_LOST_LINE = "Your microphone stopped. The call so far is safe, and the notes go on with the other side until it's back.";

/** What a call's card says in place of "Nothing was recorded." when the call ended early but its folder kept what was heard (`cancel`). */
export const CALL_KEPT_LINE = "The call's notes weren't made. What was heard is safe on this Mac.";

const CANT_TAP: Problem = { title: "Avanzel can't hear calls on this Mac.", body: "Notes on a call need macOS 14.2 or later. Nothing was recorded." };
const TAP_LOST: Problem = { title: "The other side of the call stopped being heard.", body: "What was heard so far is safe on this Mac." };
/** The helper failed before it started, so the other side was never heard (most often System Audio Recording is off). */
const TAP_REFUSED: Problem = {
  title: "The other side of the call couldn't be heard.",
  body: "System Audio Recording may be off for Avanzel: check System Settings, Privacy & Security, Screen & System Audio Recording.",
};
const DISK_FULL: Problem = { title: "There's no room left on this Mac to keep the call.", body: "What was heard so far is safe." };
const NOT_MADE: Problem = {
  title: "The call's notes couldn't be made.",
  body: "The recording is safe on this Mac and nothing was changed in your library.",
};
const NO_SPEECH: Problem = { title: "No speech was heard on this call.", body: "The recording is safe on this Mac." };

/** A call cut short that no one finished, with no file of it changed for this long, is removed at the next launch (`recover`). */
const CUT_SHORT_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

/** The empty file in a call's folder that says its finish found no speech in it (`isNoSpeechFolder`). */
const NO_SPEECH_MARKER = "no-speech";

/** Whether the call in `dir` was finished and no speech was found in it: its folder stays, marked, for the person to try again. */
export function isNoSpeechFolder(dir: string): boolean {
  return existsSync(path.join(dir, NO_SPEECH_MARKER));
}

/** A no-speech folder this old is removed at the next launch rather than offered again (`CallNotes.recover`). */
const NO_SPEECH_KEPT_MS = 24 * 60 * 60 * 1000;

/** A call left in calls/ by a quit or a crash (`CallNotes.recover`): its folder's name, the folder, its app and when it began. */
export interface CutShortCall {
  id: string;
  dir: string;
  /** The call app's name, or null: everything the Mac played, or a folder whose call.json is gone. */
  app: string | null;
  startedAt: Date;
}

/** What call.json in `dir` says; without one, no app, the folder's own time as the start, and no offset. */
function callMeta(dir: string): CallMeta {
  return CallSession.read(dir) ?? { app: null, startedAt: statSync(dir).mtime, themOffsetSeconds: 0 };
}

/** When anything in `dir` (or `dir` itself) last changed. */
function newestChange(dir: string): number {
  let newest = statSync(dir).mtimeMs;
  for (const name of readdirSync(dir)) newest = Math.max(newest, statSync(path.join(dir, name)).mtimeMs);
  return newest;
}

/** What offers a call cut short to the person (a notification), kept until the call is finished or its folder is gone. */
export interface CutShortNotice {
  /** Takes the offer back: the call was finished another way. */
  close(): void;
}

/** Whether `file` is there and holds anything. */
const holdsSound = (file: string): boolean => {
  try {
    return statSync(file).size > 0;
  } catch {
    return false;
  }
};

/** What CallNotes needs of avanzel-calltap (`CallTap`); tests stand one in. */
export interface Tap {
  start(): void;
  stop(): Promise<void>;
}

export interface CallHost {
  /** <userData>/calls: each call's folder is made in it. */
  readonly callsDir: string;
  /** How long Stop waits for the capsule's last block of the microphone before it finishes without it. */
  readonly audioTimeoutMs: number;
  /** How long a call may run (MAX_CALL_MS). */
  readonly maxCallMs: number;
  /** The Mac's sound can be tapped (`CallTap.available`). */
  tapAvailable(): boolean;
  /** The person has said yes to the consent question as it is now (`consentIsCurrent`). */
  consented(): boolean;
  /** Asks the consent question (CALL_CONSENT_DIALOG); true on Take notes, which the host remembers. */
  askConsent(): Promise<boolean>;
  /** Library, speech model and microphone are ready, as for a thought; it says what is missing otherwise. */
  readyToListen(): Promise<boolean>;
  /** A thought (a recording) is being recorded: a call can't take the microphone then. */
  recording(): boolean;
  /** Avanzel's own processes, left out of the call's tap so its sounds and spoken replies never get into the notes. */
  ownPids(): number[];
  /** Makes the tap of everything the Mac plays except the processes in `exclude`. */
  newTap(opts: { exclude: number[]; outFile: string; onEvent(e: TapEvent): void; onLevel?(level: number): void }): Tap;
  /** How loud the call app's sound is now (0 to 1, every 50 ms) on the call `call` (its id): the capsule draws it as a second line. */
  themLevel?(call: number, level: number): void;
  transcriber(): Promise<Transcriber>;
  /** Writes the call's capture in the inbox (`Librarian.captureCall`) and gives its path. */
  captureCall(call: CallCapture): Promise<string>;
  /**
   * Whose voice the other side of a call was ("Remember voices", `CallVoices.tell`): a name, "Unknown speaker", or null when it isn't
   * told. Optional: a host without it leaves every call's other side "Them".
   */
  tellVoice?(call: { pcm: Int16Array; segments: TimedText[]; app: string | null; startedAt: Date }): Promise<{ label: string; voiceId: string } | null>;
  /** The call's capture is written at `capturePath`, and its other side was the unnamed voice `voiceId`: naming it later names this call. */
  voiceOnCapture?(voiceId: string, capturePath: string): void;
  /** The capsule's listening card for the call, which began at `startedAt` (Date.now()). */
  listening(startedAt: number): void;
  /**
   * Starts or stops the capsule page's microphone for the call `call` (its id); once stopped, the page sends its last block (`audio`).
   * The page sends each block with that id, so that a late one from an ended call never lands in a newer one.
   */
  microphone(on: boolean, call: number): void;
  /** A thought, a screen comment or a question was asked for while the call runs: the capsule's notice says so (CALL_RUNNING_LINE). */
  refused(): void;
  /** The call's words are being made: the capsule's transcribing card. */
  finishing(): void;
  /** The capture is in the inbox: on as a thought's goes (`afterCapture`). `transcribedIn`: seconds its words took. */
  filed(capturePath: string, text: string, transcribedIn: number): void;
  /** The capsule's problem card, with its one fix. */
  failed(problem: Problem, action?: CardAction, actionLabel?: string): void;
  /** A call started, ended, or began or ended being finished: the menu and the tray follow. */
  changed(): void;
  /**
   * Offers to finish `call`, cut short at an earlier launch (a notification); `finish` makes its notes when the person chooses it. What
   * it gives back is held until the call is finished or its folder is gone, so that the offer and what clicking it does stay alive.
   */
  offerCutShort(call: CutShortCall, finish: () => Promise<void>): CutShortNotice | void;
}

interface ActiveCall {
  /** Tags the microphone's blocks of this call (`audio`). */
  id: number;
  dir: string;
  session: CallSession;
  tap: Tap;
  maxTimer: NodeJS.Timeout;
  /** The end under way (`end`), once one is. */
  ending: Promise<void> | null;
  /** Resolves the wait for the microphone's last block. */
  lastBlock: (() => void) | null;
  /** The helper said it started: an error after this loses the other side, one before it means the app had no sound yet. */
  tapStartedAt: number | null;
  /** When the microphone's first sample was taken (its first block's arrival, less the block's length). */
  micStartedAt: number | null;
}

export class CallNotes {
  /** The call that runs: from its start until Stop, the helper's end, its four hours, or a quit. */
  private active: ActiveCall | null = null;
  /** The call whose microphone blocks are still taken: the active one, and an ending one until its last block. */
  private mic: ActiveCall | null = null;
  /** A start waits on the consent question or the microphone prompt: a second start meanwhile is refused. */
  private starting = false;
  /** The folder of a call whose notes weren't made, which Try again (or Finish the notes) finishes (`finishKept`). */
  private kept: string | null = null;
  /** The folder being finished: a new call waits until it is, so that its cards don't replace the new call's. */
  private finishingDir: string | null = null;
  /** Ends under way (`end`), from Stop until the call is finished, kept or left. */
  private ending = 0;
  private lastId = 0;
  private work: Promise<void> = Promise.resolve();
  /**
   * The folders of calls cut short that wait to be finished (a quit or a crash found at launch, a microphone or helper that failed,
   * a full disk), each with its offer if one was made: the menu offers the oldest (`finishOldestCutShort`).
   */
  private readonly cutShort = new Map<string, CutShortNotice | null>();

  constructor(private readonly host: CallHost) {}

  /** A call runs (Stop has not been asked), or its microphone's last block is on its way. */
  get running(): boolean {
    return this.active !== null || this.mic !== null;
  }

  /**
   * What the menu offers: "running" while Stop can be asked, "busy" while a call starts (its questions are up), ends or is being
   * finished, and "idle" otherwise, when a call can start.
   */
  get phase(): "idle" | "running" | "busy" {
    if (this.active) return "running";
    return this.starting || this.mic !== null || this.ending > 0 || this.finishingDir !== null ? "busy" : "idle";
  }

  /**
   * Starts notes on a call. The tap hears everything the Mac plays except Avanzel's own processes, whatever app the call is in; `app`
   * is only the name people know it by ("Zoom"), kept in the session and the capture unchanged, or null when it isn't known. Refused
   * (false) while a call runs, starts, or is still being finished, when the Mac can't tap a call, on Not now, when the microphone or the speech model isn't ready, and when
   * a thought began recording while the questions were asked.
   */
  async start(app: string | null = null): Promise<boolean> {
    if (this.running || this.starting || this.ending > 0 || this.finishingDir !== null) return false;
    this.starting = true;
    this.host.changed();
    try {
      const { host } = this;
      if (!host.tapAvailable()) {
        host.failed(CANT_TAP);
        return false;
      }
      if (!host.consented() && !(await host.askConsent())) return false;
      if (!(await host.readyToListen())) return false;
      if (host.recording()) return false; // a thought took the microphone while the questions were up
      const startedAt = new Date();
      const session = CallSession.create({ callsDir: host.callsDir, id: idStamp(startedAt), app, startedAt });
      const call: ActiveCall = {
        id: ++this.lastId,
        dir: session.dir,
        session,
        tap: { start: () => undefined, stop: async () => undefined },
        maxTimer: setTimeout(() => void this.end(call, "finish"), host.maxCallMs),
        ending: null,
        lastBlock: null,
        tapStartedAt: null,
        micStartedAt: null,
      };
      call.maxTimer.unref?.();
      call.tap = host.newTap({
        exclude: host.ownPids(),
        outFile: session.themFile,
        onEvent: (e) => this.tapSaid(call, e),
        // Only while the call runs: the last bytes after Stop would draw a line on a capsule that has moved on.
        onLevel: (level) => {
          if (this.active === call) host.themLevel?.(call.id, level);
        },
      });
      this.active = call;
      this.mic = call;
      host.listening(startedAt.getTime());
      host.microphone(true, call.id);
      call.tap.start();
      return true;
    } finally {
      this.starting = false;
      this.host.changed();
    }
  }

  /** Stop: both sides end, and the call becomes its capture (`finishCallFolder`). Nothing while no call runs. */
  async stop(): Promise<void> {
    if (this.active) await this.end(this.active, "finish");
  }

  /** Avanzel quits: both sides end and the folder stays, for the next start to finish. */
  async leave(): Promise<void> {
    if (this.active) await this.end(this.active, "leave");
  }

  /**
   * The call's microphone couldn't start: the call ends and the problem `problem(kept)` gives says so. Its folder stays (`kept`), to be
   * finished from the menu or at the next launch, unless it holds no sound at all.
   */
  async cancel(problem: (kept: boolean) => Problem, action?: CardAction, actionLabel?: string): Promise<void> {
    const call = this.active;
    if (!call) return;
    await this.end(call, "leave");
    const kept = this.keepIfHeard(call);
    this.host.changed(); // the end's last change came before the folder was kept: the menu now offers to finish it
    this.host.failed(problem(kept), action, actionLabel);
  }

  /** A block of the microphone of the call `id` from the capsule page; `last` once its microphone has stopped. */
  audio(id: number, samples: Float32Array, last: boolean): void {
    const call = this.mic;
    if (call?.id !== id) return; // a late block of a call that ended without it
    if (samples.length > 0) {
      if (call.micStartedAt === null && !last) {
        // The first block holds what the microphone heard since it opened. A last block alone says nothing of when that was.
        call.micStartedAt = Date.now() - (samples.length / 16_000) * 1000;
        this.alignStreams(call);
      }
      try {
        call.session.appendYou(samples);
      } catch (error) {
        console.error("call microphone", error); // the disk is full, most likely: the call ends with what it has
        if (this.active === call) void this.end(call, "lost", DISK_FULL);
      }
    }
    if (last) {
      this.mic = null;
      call.lastBlock?.();
    }
  }

  /**
   * How many calls cut short wait to be finished: the menu offers "Finish notes for a call that was cut short" while there is one. The
   * folders gone meanwhile are forgotten, and so is their offer.
   */
  get cutShortCalls(): number {
    for (const dir of [...this.cutShort.keys()]) if (!existsSync(dir)) this.forgetCutShort(dir);
    return [...this.cutShort.keys()].filter((dir) => dir !== this.finishingDir && dir !== this.active?.dir && dir !== this.mic?.dir).length;
  }

  /** The menu's "Finish notes for a call that was cut short": the oldest such call is finished as clicking its offer would. */
  async finishOldestCutShort(): Promise<void> {
    const [oldest] = [...this.cutShort.keys()].filter((dir) => existsSync(dir)).sort();
    if (oldest) await this.finishCutShort(oldest);
  }

  /** The offers held for calls cut short (`CallHost.offerCutShort`): for the tests. */
  cutShortNotices(): CutShortNotice[] {
    return [...this.cutShort.values()].filter((notice): notice is CutShortNotice => notice !== null);
  }

  /**
   * The guard of a thought's start: true while a call runs (and the notice says so), or starts (quietly: none runs yet, and the person
   * may answer Not now), so that the thought doesn't start.
   */
  refuse(): boolean {
    if (this.starting && !this.running) return true;
    if (!this.running) return false;
    this.host.refused();
    return true;
  }

  /** Try again (or Finish the notes) on the card of a call whose notes weren't made: its kept folder is finished again. */
  async finishKept(): Promise<void> {
    if (this.kept && this.finishingDir === null) await this.finishCallFolder(this.kept);
  }

  /** The end under way, if any: for the tests, and for whoever must wait for it. */
  settled(): Promise<void> {
    return this.work;
  }

  /**
   * The call in `dir` as its capture: both files transcribed and merged (`CallSession.finish`), the capture written, the folder removed,
   * and the capture on as a thought's goes (`filed`). When the other side was silent the capture says so first (THEM_NOT_HEARD). When
   * it fails the folder stays, and the card's Try again finishes it again (`finishKept`); a call with no speech in it stays too, marked
   * (`isNoSpeechFolder`). Stop, Finish the notes and Try again use it, and so can the finish of a call left over from a quit. True
   * once the capture is written.
   */
  async finishCallFolder(dir: string): Promise<boolean> {
    const { host } = this;
    this.finishingDir = dir;
    host.changed();
    host.finishing();
    rmSync(path.join(dir, NO_SPEECH_MARKER), { force: true }); // a try that fails otherwise isn't one with no speech
    try {
      const meta = callMeta(dir);
      const started = performance.now();
      const session = new CallSession({ dir, ...meta });
      const tellVoice = host.tellVoice?.bind(host);
      let told: { label: string; voiceId: string } | null = null;
      const tellThem = async (pcm: Int16Array, segments: TimedText[]) => {
        told = await tellVoice!({ pcm, segments, app: meta.app, startedAt: meta.startedAt });
        return told?.label ?? null;
      };
      const { transcript, seconds, themHeard, speaker } = await session.finish(await host.transcriber(), new Date(), {
        ...(tellVoice ? { tellThem } : {}),
      });
      const text = themHeard ? transcript : `${THEM_NOT_HEARD}\n\n${transcript}`;
      const capturePath = await host.captureCall({
        transcript: text,
        ...(meta.app ? { app: meta.app } : {}),
        startedAt: meta.startedAt,
        seconds,
        ...(speaker ? { speaker } : {}),
      });
      // An unknown speaker's call is kept with their voice, so that naming them names it too. Never in the way of the notes.
      const heard = told as { label: string; voiceId: string } | null;
      if (heard && speaker === UNKNOWN_SPEAKER) {
        try {
          host.voiceOnCapture?.(heard.voiceId, capturePath);
        } catch (error) {
          console.warn("call voice", error);
        }
      }
      rmSync(dir, { recursive: true, force: true });
      if (this.kept === dir) this.kept = null;
      this.forgetCutShort(dir);
      host.filed(capturePath, text, (performance.now() - started) / 1000);
      return true;
    } catch (error) {
      this.kept = dir;
      if (error instanceof NoSpeechError) {
        writeFileSync(path.join(dir, NO_SPEECH_MARKER), "");
        host.failed(NO_SPEECH, "finish-call", "Try again");
        return false;
      }
      console.error("call notes", error);
      host.failed(NOT_MADE, "finish-call", "Try again");
      return false;
    } finally {
      this.finishingDir = null;
      host.changed();
    }
  }

  /**
   * At launch: the calls a quit or a crash left in calls/. A folder with no sound in it, one whose finish found no speech a day ago
   * or more, and one no one finished whose files are a week old, are removed quietly; each other one is offered (`offerCutShort`), and
   * choosing it finishes it (`finishCallFolder`). The folder of the call that runs, or of one being finished, is never offered. Gives
   * the calls offered.
   */
  recover(now = Date.now()): CutShortCall[] {
    let names: string[];
    try {
      names = readdirSync(this.host.callsDir);
    } catch {
      return []; // no call was ever taken here
    }
    const offered: CutShortCall[] = [];
    for (const id of names.sort()) {
      const dir = path.join(this.host.callsDir, id);
      try {
        if (!statSync(dir).isDirectory() || dir === this.active?.dir || dir === this.mic?.dir || dir === this.finishingDir) continue;
        const noSpeechSince = isNoSpeechFolder(dir) ? statSync(path.join(dir, NO_SPEECH_MARKER)).mtimeMs : null;
        const sound = holdsSound(path.join(dir, "you.pcm")) || holdsSound(path.join(dir, "them.pcm"));
        const expired = noSpeechSince !== null ? now - noSpeechSince >= NO_SPEECH_KEPT_MS : now - newestChange(dir) >= CUT_SHORT_KEPT_MS;
        if (!sound || expired) {
          rmSync(dir, { recursive: true, force: true });
          continue;
        }
        const { app, startedAt } = callMeta(dir);
        const call: CutShortCall = { id, dir, app, startedAt };
        offered.push(call);
        this.forgetCutShort(dir); // a launch offers each once
        this.cutShort.set(dir, this.host.offerCutShort(call, () => this.finishCutShort(dir)) ?? null);
      } catch (error) {
        console.error("call left over", dir, error); // one folder that can't be read doesn't keep the others from being offered
      }
    }
    if (offered.length > 0) this.host.changed(); // the menu offers to finish them
    return offered;
  }

  /**
   * The person chose a call that was cut short: it is finished, unless a call or a thought runs, starts or is being finished now, whose
   * cards its own would replace; it then waits in its folder for the next launch. Nothing once the folder is gone.
   */
  private async finishCutShort(dir: string): Promise<void> {
    if (!existsSync(dir)) return this.forgetCutShort(dir);
    if (this.phase !== "idle" || this.host.recording()) return;
    await this.finishCallFolder(dir);
  }

  /** `dir` no longer waits to be finished: its offer, if one is still up, is taken back. */
  private forgetCutShort(dir: string): void {
    const notice = this.cutShort.get(dir);
    this.cutShort.delete(dir);
    try {
      notice?.close();
    } catch {
      // an offer already gone is fine
    }
  }

  /** After a call ended early: its folder stays to be finished from the menu while it holds sound, and goes otherwise. Says which. */
  private keepIfHeard(call: ActiveCall): boolean {
    if (!holdsSound(call.session.youFile) && !holdsSound(call.session.themFile)) {
      rmSync(call.dir, { recursive: true, force: true });
      return false;
    }
    if (!this.cutShort.has(call.dir)) this.cutShort.set(call.dir, null);
    return true;
  }

  /**
   * Once both the microphone's first sample and the helper's start are known, call.json keeps how far apart the two streams' clocks are
   * (`CallSession.setThemOffset`), so that a finish, now or after a launch, lines them up.
   */
  private alignStreams(call: ActiveCall): void {
    if (call.micStartedAt === null || call.tapStartedAt === null) return;
    try {
      call.session.setThemOffset((call.tapStartedAt - call.micStartedAt) / 1000);
    } catch (error) {
      console.error("call offset", error); // the streams are merged as they are
    }
  }

  private tapSaid(call: ActiveCall, e: TapEvent): void {
    if (this.active !== call) return; // a stop asked for, or a call that ended
    if (e.event === "started") {
      call.tapStartedAt = Date.now();
      this.alignStreams(call);
    } else if (e.event === "stopped") {
      // Nobody asked: the tap hears everything the Mac plays, so it never stops for a call app that quit, and this stop lost the other side.
      void this.end(call, "lost", TAP_LOST);
    } else if (e.event === "error") {
      console.error("calltap", e.message);
      void this.end(call, call.tapStartedAt === null ? "unheard" : "lost", TAP_LOST);
    }
  }

  /**
   * Ends `call` once, however many ask: the microphone stops and its last block is waited for (audioTimeoutMs at most), the helper
   * stops, and then the call is finished (`finish`), kept for Finish the notes with `problem` on its card (`lost`: the helper failed
   * or stopped when nobody asked, or the disk is full), ended with the tap-refused notice (`unheard`: the helper failed before it
   * started), or left for later (`leave`).
   */
  private end(call: ActiveCall, how: "finish" | "lost" | "unheard" | "leave", problem: Problem = TAP_LOST): Promise<void> {
    if (call.ending) return call.ending;
    const { host } = this;
    clearTimeout(call.maxTimer);
    if (this.active === call) this.active = null;
    this.ending++;
    call.ending = (async () => {
      const lastBlock = new Promise<void>((resolve) => {
        call.lastBlock = resolve;
        setTimeout(resolve, host.audioTimeoutMs).unref?.();
      });
      host.microphone(false, call.id);
      await Promise.all([lastBlock, call.tap.stop()]);
      if (this.mic === call) this.mic = null; // its last block never came
      host.changed();
      if (how === "leave") return;
      if (how === "lost") {
        this.kept = call.dir;
        if (!this.cutShort.has(call.dir)) this.cutShort.set(call.dir, null);
        return host.failed(problem, "finish-call", "Finish the notes");
      }
      if (how === "unheard") {
        this.keepIfHeard(call);
        return host.failed(TAP_REFUSED);
      }
      await this.finishCallFolder(call.dir);
    })().finally(() => {
      // Only now is the end settled: the menu built before this (the changes the finish made) still saw it under way.
      this.ending--;
      host.changed();
    });
    this.work = call.ending;
    return call.ending;
  }
}
