// The orchestration layer: hand one capture at a time to the harness and enforce the filing contract.
//
// The agent does the thinking (which shelf, which pages, which links). Avanzel guarantees the
// bookkeeping no matter how the agent behaves: the owner's words are restored if touched, a run that
// filed nothing leaves the capture in the inbox, the log gets its line, the capture is archived under
// a name that never overwrites another, the library's rules, settings and shadow tasks are put back,
// and every filing is its own git commit, so it can be undone.

import { copyFileSync, existsSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { AvanzelError, type Transcriber } from "../types.ts";
import { Changes, diff, snapshot, visibleFiles, type Snapshot } from "./changes.ts";
import type { ToolStep } from "./claude-stream.ts";
import { loadSettings, MAX_HOUSE_STYLE, saveSettings, type Settings } from "./config.ts";
import { localDate } from "./dates.ts";
import type { HostedProvider } from "./hosted-model.ts";
import { flowItems, frontmatterFields, splitFrontmatter } from "./frontmatter.ts";
import * as gitops from "./git.ts";
import { protectedState, undoProtected } from "./guard.ts";
import {
  NoAgentError,
  agentName,
  classifyFailure,
  errorLine,
  runHeadless,
  selectHarness,
  type Harness,
  type RunFailure,
  type RunResult,
} from "./harness.ts";
import { createInside, lstatOrNull, realFoldersTo, removeInside, replaceInside, writeInside } from "./inside.ts";
import { parseDictionary } from "./dictionary.ts";
import { markdownFiles, pageMeta } from "./pages.ts";
import { CALL_SPEAKER_SOURCE } from "./call-speaker.ts";
import { checkPages, emptyChecks, MAX_PAGE_TAGS, withDates, withTags, type PageChecks } from "./page-checks.ts";
import { ProjectIndex, refreshProjectPages } from "./projects.ts";
import { reasonsLine, recordLinkAnswer, reviewAsks, withDecision, withRelatedLink, type ReviewAsks } from "./asks.ts";
import { decline, PROMOTE_AT, promote, readVocabulary, startingVocabulary, VOCABULARY_FILE, writeVocabulary, type Vocabulary } from "./vocabulary.ts";
import { PERSON_RENAMED_SOURCE, renameNames, renamePersonFiles, stemOf, topFolder, type PersonRenamedFiles } from "./rename-person.ts";
import { voiceName } from "./voices.ts";
import { findNotes, type FoundNote } from "./notes-find.ts";
import {
  addAvanzelPages,
  addLearnedNotes,
  captureKept,
  keptPaths,
  onFolders,
  ownersNotes,
  readAvanzelPages,
  restoreKept,
  type KeptNotes,
} from "./old-notes.ts";
import { askPrompt, filePrompt, reviewPrompt, type AskTurn, type ShelfNote } from "./prompts.ts";
import {
  BUILT_IN_DEFINITIONS,
  BUILT_IN_SHELVES,
  MAX_SHELF_NAME,
  SHELF_SECTION_START,
  agentMadeFolders,
  checkedSuggestion,
  cleanDefinition,
  folderKey,
  folderProblem,
  isEmptyShelfFolder,
  nameBreaksRules,
  newSubfolders,
  parseSuggestion,
  removeEmptySubfolders,
  sameShelf,
  shelfTextLength,
  withIndexHeading,
  withIndexHeadingRenamed,
  withIndexLineMoved,
  withoutEmptyIndexHeading,
  writeShelfSection,
  writeStyleSection,
  type OwnShelf,
  type PendingShelf,
  type ShelfSuggestion,
} from "./shelves.ts";
import { insideLibrary, stepPath, type FilingStep } from "./steps.ts";
import {
  MAX_MAP,
  buildProposal,
  combinePrompt,
  folderPrompt,
  parseCombineAnswer,
  parseFolderAnswer,
  planStudy,
  previewOf,
  studyInstructions,
  styleForPrompt,
  type FolderSummary,
  type StudyPlan,
  type StudyPreview,
  type StudyProposal,
  type StudyStep,
} from "./study.ts";
import { AUDIO_EXTS, IMAGE_EXTS, SPECIAL_DIRS, TEXT_EXTS, type Capture, type Vault } from "./vault.ts";
import { watchWrites } from "./watch.ts";

const SOURCES = ["inbox/", "raw/"];
/** How much of a capture's words, in characters, the notes of the learned shelves are searched by. */
const FOUND_QUERY_CHARS = 1000;
/** What `progress` hears when a run has to wait for the library lock. */
export const WAITING = "Waiting for another Avanzel run on this library…";
/**
 * What an ask's `progress` hears, after `WAITING`, once the lock is its own and the agent is about to look:
 * the words the Ask window shows for a question that never had to wait.
 */
const LOOKING = "Looking through your library…";

export interface FileOutcome {
  captureId: string;
  /** The agent that left the capture, as it named itself, when it is a note from one of the owner's other agents; else null. */
  agent: string | null;
  ok: boolean;
  /** What the run changed, as it is now: a page the checks renamed is under its new name. */
  changes: Changes;
  /** What the engine put right on the run's pages after it (`checkPages`): names, links, tags and dates. Empty when the run failed. */
  checks: PageChecks;
  /** The agent's reply. */
  message: string;
  archivedTo: string | null;
  error: string;
  /** The agent had changed the capture; the owner's words were put back. */
  restored: boolean;
  /**
   * The agent had changed the capture and its words could not be put back (inbox/ is a symlink):
   * where they are kept instead, library-relative (null when that was not needed, or not possible).
   */
  savedOriginal: string | null;
  /**
   * What the guard put back after the run (`undoProtected`): protected paths the agent changed (the library's
   * rules, settings and tasks) and links it left in Avanzel's own paths (inbox/, raw/, reviews/, log.md), with
   * any link that could not be checked or put back.
   */
  guarded: string[];
  /**
   * The writes Claude Code was refused during the run, as library paths (a path outside the library stays as the agent
   * gave it). Only Claude Code reports these; the run of any other agent gives [].
   */
  refused: string[];
  /**
   * The run's commit, for Undo: the filing, or what a failed, timed-out or cancelled run left
   * behind. Null without git, with auto_commit off, or when a failed run changed nothing.
   */
  commit: string | null;
  /**
   * Why an agent's run did not file the capture (a usage limit, a missing sign-in, a timeout, or another failure), read
   * from what the agent printed (`classifyFailure`). A run that exited 0 and still wasn't filed (the inbox is a symlink,
   * nothing was written, the archive is blocked) is `other`, in Avanzel's own words and never the agent's reply. Null
   * when the capture was filed, and when something else failed it (an unreadable capture, a recording that could not be
   * transcribed): then only `error` says why.
   */
  failure: RunFailure | null;
  /**
   * A shelf this filing suggests, for the owner to make or turn down: one the agent asked for in the last line of its reply, or a
   * folder it made on its own (`agentMade`). Null when the filing failed, the agent asked for none, or the suggestion broke a rule
   * (see `checkedSuggestion`): a dropped suggestion changes nothing about the filing.
   */
  suggestion: ShelfSuggestion | null;
  /**
   * The owner's notes from before the library was learned that the run rewrote or deleted, which were put back as they were
   * (`restoreKept`'s `old`), library-relative and sorted. These are not in `changes`.
   */
  keptOld: string[];
  /**
   * What the run created, changed or deleted in a folder the owner left out, which was put back as it was or, when the run made it, taken
   * away (`restoreKept`'s `out`), library-relative and sorted. These are not in `changes` either.
   */
  keptOut: string[];
  /** The folders this filing made inside one of the owner's shelves, below its top level (`newSubfolders`), library-relative and sorted. */
  newFolders: string[];
}

export interface AgentOutcome {
  result: RunResult;
  changes: Changes;
  report: string | null;
  guarded: string[];
  /**
   * The run's commit: a saved answer's or a review's, or the leftovers of a save or a review that didn't end well.
   * Null for a read-only ask, without git, with auto_commit off, or when the run changed nothing.
   */
  commit: string | null;
}

/** How far a study has got: `current` is the folder path being studied, or "" for a step that has none (loose notes, the final step). */
export interface StudyProgress {
  done: number;
  steps: number;
  current: string;
}

const STUDY_DIR = ".avanzel/study";

/**
 * What the owner chose of a study's proposal, and the house style. Each folder is filed into (`fileHere: true`), left out because the
 * owner switched it off (`false`: it is remembered as excluded), or left as it is (`"skip"`: a folder that wasn't studied and that the
 * owner didn't switch on, which a later study reaches again).
 */
export interface StudyApply {
  shelves: { folder: string; name: string; definition: string; map: string; fileHere: boolean | "skip" }[];
  style: string;
}

/**
 * Whether the house style is written into the `AGENTS.md` of the library at `root`: only when that file is missing or already holds
 * Avanzel's own marked sections. An `AGENTS.md` of the owner's own gets no style section; the style reaches the agent through the prompt.
 */
function styleGoesInAgents(root: string): boolean {
  const path = join(root, "AGENTS.md");
  return !lstatOrNull(path)?.isFile() || readFileSync(path, "utf8").includes(SHELF_SECTION_START);
}

const STUDY_STOPPED = "The study was stopped. What it learned so far is kept, and Learn this library goes on from there.";
/** How many of the files a study's step changed its stop names. */
const STUDY_CHANGED_SHOWN = 5;

/** Why a study stopped when its agent changed files and they could not all be put back (`rels`, library-relative). */
function studyChanged(rels: readonly string[]): string {
  const shown = [...rels].sort().slice(0, STUDY_CHANGED_SHOWN);
  const more = rels.length - shown.length;
  return (
    `The study stopped because the agent changed files it was only meant to read: ${shown.join(", ")}${more > 0 ? `, and ${more} more` : ""}. ` +
    "Nothing else changed; check those files, then Learn this library goes on from there."
  );
}
/** A step that took at least this long is followed by a pause, so that a filing waiting for the library's lock can take it. */
const STEP_PAUSE_AFTER_MS = 300;
const STEP_PAUSE_MS = 250; // longer than the lock's poll, which is 200

export interface EveningReviewResult {
  outcomes: FileOutcome[];
  /**
   * `reviews/YYYY-MM-DD-evening.md`, or null when the inbox was empty or the digest could not be
   * written safely (reviews/ is a symlink).
   */
  digestPath: string | null;
  /** Every commit the review made, oldest first (for Undo all). */
  commits: string[];
}

export interface ScreenCapture {
  /** A screenshot: already claimed in `raw/attachments/` (see `Vault.newAttachmentPath`), or copied in. */
  image: string;
  /** The owner's comment, typed or transcribed. */
  comment?: string | null;
  /** The recording of a spoken comment (claimed in `raw/audio/`, or copied in). */
  audio?: string | null;
  /** The speech-to-text engine that transcribed the comment. */
  transcriber?: string | null;
  /**
   * Where it was taken; `heard` is what the speech model recognised of the comment, when the dictionary corrected it; `continues`, the
   * library-relative page it was taken to add to.
   */
  context?: { app?: string; title?: string; url?: string; heard?: string; continues?: string };
}

export interface CallCapture {
  /** The call as it was said (see `callTranscript`). */
  transcript: string;
  /** The app the call was in ("Zoom"); left out for everything the Mac plays. */
  app?: string;
  title?: string;
  startedAt: Date;
  /** How long the call ran. */
  seconds: number;
  /** Who the other side was, by their voice ("Remember voices"): a name, or "Unknown speaker". Left out when it wasn't told. */
  speaker?: string;
}

/**
 * The reason to abort a review with when the owner stops it: what the run in flight left behind is taken back then, and a note it was
 * filing waits in the inbox as if it hadn't been tried. Aborted for any other reason (Avanzel quits), a run's leftovers stay as a commit
 * of their own, handed out for Undo.
 */
export class OwnerStop extends Error {
  constructor() {
    super("The owner stopped the review.");
    this.name = "OwnerStop";
  }
}

/** Whether `signal` was aborted by the owner's Stop. */
const ownerStopped = (signal: AbortSignal | undefined): boolean => signal?.aborted === true && signal.reason instanceof OwnerStop;

export interface FileOptions {
  progress?: (message: string) => void;
  /** The owner's standing instructions for this run (a shadow task's body). */
  instructions?: string | null;
  /** Stops the run: nothing more is filed after the capture in hand. Aborted with an `OwnerStop`, what that one left is taken back. */
  signal?: AbortSignal;
  /**
   * Captures to leave in the inbox, unreported (say, ones the owner is editing); asked as each next capture is picked. A `false` answer
   * is the pick: the capture is worked on from there, and `leave` is not asked of it again. So a caller hears one `false` for each
   * capture the run works on, before that capture's first `progress`. A recording is one pick, though its words are filed under a name
   * of their own, and a capture that can't be adopted is a pick that reports nothing.
   */
  leave?: (capturePath: string) => boolean;
  /**
   * Told each step the agent takes while it files a capture, as it takes it: what Claude Code reads, searches and writes
   * (from its own tool calls), and what any other agent writes (seen in the folder). Paths are library paths, and never
   * the capture, anything under inbox/ or raw/, or a dot path. Narration is best effort: it never fails a filing.
   */
  steps?: (step: FilingStep) => void;
  /** The shelves the librarian suggested that the owner has not answered yet: the prompt lists them, and a suggestion that is the same shelf joins one. */
  pendingShelves?: readonly PendingShelf[];
  /**
   * The agent to file with, by name ("claude"), whatever the library's `file_harness` says: the person asked for this one
   * (a card's "File it with … now"). Without it the library's choice files (`fileHarness`).
   */
  harness?: string | undefined;
}

export interface LibrarianOptions {
  harnessName?: string | null;
  /** Only `captureAudio` (and filing recordings dropped into the inbox) needs one. */
  transcriber?: Transcriber | null;
  clock?: () => Date;
  /** The app's own key for the library's private model, read when a run starts; null when it keeps none. */
  privateKey?: () => string | null;
  /** The hosted model's server, for a private model whose source is "hosted". */
  hosted?: HostedProvider | null;
  /** The server of Avanzel's own filing model, for the librarian (`file_harness = "librarian"`); without it, it can't file. */
  ownModel?: HostedProvider | null;
}

/** What one agent run is asked to do. */
interface RunSpec {
  write: boolean;
  /** The agent for this run, when it is not the library's main one (the one a filing files with). */
  harness?: Harness | undefined;
  images?: readonly string[];
  signal?: AbortSignal | undefined;
}

/** A run whose caller will diff the library against `before`, and may be told each step as it is taken. */
interface WithBefore {
  before: Snapshot;
  steps?: ((step: FilingStep) => void) | undefined;
}

/**
 * What a shelf operation did: its commit (null with no git or auto-commit off), the pages (library-relative, as they were) moved, and
 * those kept where they were, each with why (`ShelfPageKept`); and, for a remove or a decline, whether the folder was kept because
 * something other than pages was still in it.
 */
/** What Settings asks of the tag list: start one, accept a proposal, or drop it (`Librarian.changeVocabulary`). */
export type VocabularyOp = { op: "start" } | { op: "accept"; tag: string } | { op: "decline"; tag: string };

export interface ShelfResult {
  commit: string | null;
  moved: string[];
  notMoved: ShelfPageKept[];
  folderKept: boolean;
}

/** What `renamePerson` did: its commit (null with no git or auto-commit off), what changed in the library, and the note left for the agent. */
export interface PersonRenamed extends PersonRenamedFiles {
  commit: string | null;
  note: Capture;
}

/**
 * A page a shelf operation didn't move. `taken`: a page of its name, or something else, is in its way in the new folder. `missing`: it is
 * no longer where it was filed (gone, a link, or no page of a shelf).
 */
export interface ShelfPageKept {
  path: string;
  reason: "taken" | "missing";
}

/** What one agent run gives: its result, and what the guard put back after it. */
interface Ran {
  result: RunResult;
  guarded: string[];
}

function quiet(): void {}

export class Librarian {
  readonly vault: Vault;
  #settings: Settings;
  readonly harnessName: string | null;
  readonly clock: () => Date;
  readonly #transcriber: Transcriber | null;
  readonly #privateKey: () => string | null;
  readonly #hosted: HostedProvider | null;
  readonly #ownModel: HostedProvider | null;
  #harness: Harness | null = null;
  #fileHarness: Harness | null = null;

  constructor(
    vault: Vault,
    settings: Settings,
    { harnessName = null, transcriber = null, clock = () => new Date(), privateKey = () => null, hosted = null, ownModel = null }: LibrarianOptions = {},
  ) {
    this.#privateKey = privateKey;
    this.#hosted = hosted;
    this.#ownModel = ownModel;
    this.vault = vault;
    this.#settings = settings;
    this.harnessName = harnessName;
    this.clock = clock;
    this.#transcriber = transcriber;
  }

  /** The settings this librarian works with. The shelf operations refresh its shelves and declined shelves after they save. */
  get settings(): Settings {
    return this.#settings;
  }

  /** The agent CLI doing the work, picked on first use. */
  get harness(): Harness {
    this.#harness ??= selectHarness(this.settings, this.harnessName);
    return this.#harness;
  }

  /**
   * The agent that files captures: the library's `file_harness` when it names one, else the agent that does everything.
   * It files in the evening review too, whichever agent the review runs with. Only a filing that names its agent
   * (`FileOptions.harness`) files with another.
   */
  get fileHarness(): Harness {
    if (!this.settings.fileHarness) return this.harness;
    this.#fileHarness ??= selectHarness(this.settings, this.settings.fileHarness);
    return this.#fileHarness;
  }

  // --- capture ------------------------------------------------------------------------------

  captureText(text: string, source = "text"): Capture {
    return this.vault.newCapture(text, { source, now: this.clock() });
  }

  /**
   * Transcribe locally, keep the recording under raw/audio, and write the capture. Null when no
   * speech was recognised (the recording is still kept).
   */
  async captureAudio(audio: string, { source, keepOriginal = true }: { source: string; keepOriginal?: boolean }): Promise<Capture | null> {
    if (!this.#transcriber) throw new AvanzelError(`Cannot transcribe ${basename(audio)}: no speech-to-text engine is set up.`);
    const now = this.clock();
    const transcript = await this.#transcriber.transcribe(audio);
    const stored = this.#keepUnder("audio", audio, keepOriginal, (suffix) => this.vault.newAudioPath(now, suffix || ".wav"));
    if (!transcript.text.trim()) return null;
    const heard = transcript.heard?.trim(); // what was recognised, when the dictionary corrected it
    return this.vault.newCapture(transcript.text, { source, audio: stored, transcriber: transcript.engine, now, context: { heard } });
  }

  /** A screenshot with the owner's comment. It waits in the inbox for the evening review. */
  captureScreen({ image, comment = null, audio = null, transcriber = null, context = {} }: ScreenCapture): Capture {
    if (!isFile(image)) throw new AvanzelError(`No such screenshot: ${image}`);
    if (!IMAGE_EXTS.has(extname(image).toLowerCase())) throw new AvanzelError(`Not an image: ${image}`);
    const now = this.clock();
    const stored = this.#keepUnder("attachments", image, true, (suffix) => this.vault.newAttachmentPath(now, suffix));
    const recording = audio
      ? this.#keepUnder("audio", audio, true, (suffix) => this.vault.newAudioPath(now, suffix || ".wav"))
      : null;
    return this.vault.newCapture(comment ?? "", {
      source: "screen",
      context: { app: context.app, title: context.title, url: context.url, heard: context.heard },
      attachments: [stored],
      audio: recording,
      transcriber,
      now,
    });
  }

  /** A finished call, as its transcript. It waits in the inbox for the evening review. */
  captureCall({ transcript, app, title, startedAt, seconds, speaker }: CallCapture): Capture {
    return this.vault.newCapture(transcript, {
      source: "call",
      context: { app, title, seconds: Math.round(seconds), speaker },
      now: startedAt,
    });
  }

  // --- file ---------------------------------------------------------------------------------

  /**
   * File captures one per agent run, oldest first. Without `only`, the inbox is re-read after every
   * capture, so anything captured meanwhile is filed too. When the agent isn't there (a `NoAgentError`, from the first
   * capture or a later one), nothing more is tried and the promise rejects with it; the captures stay in the inbox.
   */
  async file(only?: readonly string[] | null, options: FileOptions = {}): Promise<FileOutcome[]> {
    return this.vault.withLock(() => this.#fileQueue(only ?? null, options), () => (options.progress ?? quiet)(WAITING));
  }

  /**
   * The evening review: file every capture in the inbox (one run each, with the owner's standing
   * instructions), then write `reviews/YYYY-MM-DD-evening.md` saying what went where.
   */
  async eveningReview(options: FileOptions = {}): Promise<EveningReviewResult> {
    return this.vault.withLock(async () => {
      const outcomes = await this.#fileQueue(null, options);
      if (!outcomes.length) return { outcomes, digestPath: null, commits: [] };
      const now = this.clock();
      await this.#commitOwnerChanges(`evening review ${localDate(now)}`);
      const commits = outcomes.flatMap((outcome) => (outcome.commit ? [outcome.commit] : []));
      const digestPath = this.#newReportPath(`${localDate(now)}-evening`);
      const asks = safeAsks(this.vault.root, localDate(now), this.settings.excludedFolders);
      if (!createInside(this.vault.root, this.vault.relativePath(digestPath), digest(outcomes, now, asks))) {
        return { outcomes, digestPath: null, commits }; // reviews/ is a symlink: no digest, rather than one written elsewhere
      }
      this.vault.appendLog("review", `[[${stem(digestPath)}]]`, now);
      const digestCommit = await this.#commit(`avanzel: evening review ${localDate(now)}`);
      return { outcomes, digestPath, commits: digestCommit ? [...commits, digestCommit] : commits };
    }, () => (options.progress ?? quiet)(WAITING));
  }

  /**
   * Undo these commits (a filing, or everything an evening review did), newest first; returns how
   * many were undone. The owner's words are never undone: a filed capture goes back to the inbox,
   * and captures or screenshots that were waiting stay where they are.
   */
  async undo(commits: readonly string[]): Promise<number> {
    return this.vault.withLock(() => this.#undo(commits));
  }

  /** Whether nothing is left in the library of a run the owner stopped: it changed nothing, or its commit is taken back here. */
  async #takeBackStopped({ commit, changes }: Pick<FileOutcome, "commit" | "changes">): Promise<boolean> {
    return commit === null ? changes.empty : (await this.#undo([commit])) === 1;
  }

  /** `undo`, for a caller that holds the library's lock. */
  async #undo(commits: readonly string[]): Promise<number> {
    const root = this.vault.root;
    let undone = 0;
    const shelves = this.settings.shelves;
    let files = snapshot(root);
    for (const sha of [...commits].reverse()) {
      const subject = (await gitops.subject(root, sha)) ?? sha;
      const message = `avanzel: undo ${subject.replace(/^avanzel: /, "")}`;
      if ((await gitops.revertKeeping(root, sha, message, (rel) => this.#keptOnUndo(rel))) === null) continue;
      undone += 1;
      // A subfolder a filing made in a shelf goes with its last page; git leaves one that holds Finder's files.
      const now = snapshot(root);
      removeEmptySubfolders(root, diff(files, now).deleted, shelves);
      files = now;
    }
    // An undone shelf operation changed the saved shelves; a config that can't be read is reported where settings are read.
    try {
      const saved = loadSettings(root);
      this.#settings = {
        ...this.#settings,
        shelves: saved.shelves,
        declinedShelves: saved.declinedShelves,
        houseStyle: saved.houseStyle,
        excludedFolders: saved.excludedFolders,
      };
    } catch {
      /* keep what this librarian had */
    }
    this.vault.ensureFolders();
    return undone;
  }

  // --- shelves ------------------------------------------------------------------------------

  /**
   * Make a shelf of the owner's own: its folder (one that is already there is adopted as it is), its entry in config.toml and
   * `AGENTS.md`, its heading in `index.md`, and `pages` moved into it (`ShelfResult.notMoved` names the ones that could not). A folder
   * the owner left out (`excludedFolders`) or turned down is neither from then on. All of it is one commit, which `undo` takes back.
   */
  async makeShelf(shelf: OwnShelf, pages: readonly string[] = []): Promise<ShelfResult> {
    const root = this.vault.root;
    return this.#shelfOperation(`make shelf ${shelf.folder}`, (current) => {
      const folder = shelf.folder;
      const name = checkedName(shelf.name);
      const definition = checkedDefinition(shelf.definition);
      const clash = current.shelves.find((other) => sameShelf(other.folder, folder) || sameShelf(other.name, name));
      if (clash) throw new AvanzelError(`A shelf called ${clash.name} already exists. Choose another name.`);
      refuseBuiltInName(name);
      const problem = folderProblem(folder, current.shelves.map((other) => other.folder));
      if (problem) throw new AvanzelError(problem);
      const there = lstatOrNull(join(root, folder));
      if (there && !there.isDirectory()) {
        throw new AvanzelError(`A file or link called ${folder} is already in the library, so no shelf was made. Choose another folder name.`);
      }
      // A shelf that is made is no longer one the owner turned down, nor a folder they left out.
      const declinedShelves = current.declinedShelves.filter((declined) => declined !== folder);
      const excludedFolders = current.excludedFolders.filter((excluded) => folderKey(excluded.replace(/\/+$/, "")) !== folderKey(folder));
      const next = { ...current, shelves: [...current.shelves, { folder, name, definition }], declinedShelves, excludedFolders };
      return {
        next,
        apply: () => {
          realFoldersTo(root, `${folder}/page`, true);
          this.#editIndex((index) => withIndexHeading(index, name));
          const { moved, notMoved } = this.#movePages(pages, folder, name);
          this.vault.appendLog("shelf", moved.length ? `${folder} → ${moved.map(wikilink).join(", ")}` : folder, this.clock());
          return { moved, notMoved, folderKept: false };
        },
      };
    });
  }

  /**
   * Apply what a study proposed, as one shelf operation (one commit, which `undo` takes back): each `fileHere` folder becomes a shelf
   * with its map and the day it was learned (one that already is a shelf gets its map, and that day when it had none), each folder the
   * owner switched off is left out (unless it is already one of the owner's shelves, which stays a shelf), a skipped one is left as it
   * is, and the house style is saved, and written into `AGENTS.md` only when that file is missing or already held Avanzel's own marked
   * sections. Every note on a learned shelf is from then on the owner's (`ownersNotes`), which a run may add to but not rewrite; the
   * ones there now are listed too. A built-in shelf or one of Avanzel's own folders is never left out. The study's own files are removed.
   */
  async applyStudy(apply: StudyApply): Promise<ShelfResult> {
    const root = this.vault.root;
    return this.#shelfOperation("learn this library", (current) => {
      const shelves = [...current.shelves];
      const made: OwnShelf[] = [];
      const learnedAt = localDate(this.clock());
      for (const item of apply.shelves) {
        if (item.fileHere !== false) continue;
        const key = folderKey(item.folder.replace(/\/+$/, ""));
        if ([...BUILT_IN_SHELVES, ...SPECIAL_DIRS].some((folder) => folderKey(folder) === key)) {
          throw new AvanzelError(`${item.folder} is one of Avanzel's own folders, so it can't be left out. Nothing was applied.`);
        }
      }
      for (const item of apply.shelves) {
        if (item.fileHere !== true) continue;
        const map = [...item.map].slice(0, MAX_MAP).join("").trim();
        const at = shelves.findIndex((other) => sameShelf(other.folder, item.folder));
        const existing = shelves[at];
        if (existing) {
          shelves[at] = { ...existing, ...(map ? { map } : {}), ...(existing.learnedAt ? {} : { learnedAt }) };
          continue;
        }
        const name = checkedName(item.name);
        const definition = checkedDefinition(item.definition);
        const problem = folderProblem(item.folder, shelves.map((other) => other.folder));
        if (problem) throw new AvanzelError(problem);
        const clash = shelves.find((other) => sameShelf(other.name, name));
        if (clash) throw new AvanzelError(`A shelf called ${clash.name} already exists. Choose another name.`);
        refuseBuiltInName(name);
        const there = lstatOrNull(join(root, item.folder));
        if (there && !there.isDirectory()) {
          throw new AvanzelError(`A file or link called ${item.folder} is already in the library, so no shelf was made. Choose another folder name.`);
        }
        const shelf: OwnShelf = { folder: item.folder, name, definition, ...(map ? { map } : {}), learnedAt };
        shelves.push(shelf);
        made.push(shelf);
      }
      const filedKeys = apply.shelves.filter((item) => item.fileHere === true).map((item) => folderKey(item.folder));
      const excluded = [...current.excludedFolders.filter((folder) => !filedKeys.includes(folderKey(folder.replace(/\/+$/, ""))))];
      for (const item of apply.shelves) {
        // Only a folder the owner switched off is left out; a skipped one is left as it is, for a later study.
        if (item.fileHere !== false || shelves.some((other) => sameShelf(other.folder, item.folder))) continue;
        if (!excluded.some((folder) => folderKey(folder) === folderKey(item.folder))) excluded.push(item.folder);
      }
      const madeKeys = made.map((shelf) => folderKey(shelf.folder));
      const declinedShelves = current.declinedShelves.filter((declined) => !madeKeys.includes(folderKey(declined)));
      const next = { ...current, shelves, declinedShelves, excludedFolders: excluded, houseStyle: apply.style };
      // Decided now, before the shelves section is written, which would give an AGENTS.md of the owner's own Avanzel's markers.
      const styleInAgents = styleGoesInAgents(root);
      return {
        next,
        apply: () => {
          if (styleInAgents) writeStyleSection(root, apply.style);
          for (const shelf of made) this.#editIndex((index) => withIndexHeading(index, shelf.name));
          const notes = visibleFiles(root).filter(
            (rel) => rel.endsWith(".md") && rel.includes("/") && madeKeys.includes(folderKey(rel.slice(0, rel.indexOf("/")))),
          );
          if (notes.length) addLearnedNotes(root, notes);
          // A library that learned its shelves gets its tag list too, from the tags its pages share, unless it has one already.
          if (readVocabulary(root) === null) writeVocabulary(root, startingVocabulary(root));
          removeInside(root, STUDY_DIR);
          this.vault.appendLog("learn", made.length ? made.map((shelf) => shelf.folder).join(", ") : "library", this.clock());
          return { moved: [], notMoved: [], folderKept: false };
        },
      };
    });
  }

  /** What the library asks the owner now (`reviewAsks`): the strongest unlinked pairs and the decisions still proposed. */
  asks(): ReviewAsks {
    return safeAsks(this.vault.root, localDate(this.clock()), this.settings.excludedFolders);
  }

  /**
   * Answer a suggested link, as one commit which `undo` takes back: `yes` writes `[[b]]` under `a`'s Related (the other way too, when
   * `both`), `no` is kept so the pair is never asked about again. A page that isn't there, or isn't a plain file, is refused.
   */
  async answerLink(a: string, b: string, answer: "yes" | "no"): Promise<{ commit: string | null }> {
    const root = this.vault.root;
    return this.vault.withLock(async () => {
      if (a === b) throw new AvanzelError("A page can't be linked to itself, so nothing changed.");
      for (const rel of [a, b]) {
        if (!plainPagePath(rel) || !lstatOrNull(join(root, rel))?.isFile() || !realFoldersTo(root, rel, false)) {
          throw new AvanzelError(`${rel} isn't a page of the library any more, so nothing changed.`);
        }
      }
      const what = answer === "yes" ? `link ${stem(a)} and ${stem(b)}` : `not ${stem(a)} and ${stem(b)}`;
      await this.#commitOwnerChanges(what);
      if (answer === "yes") {
        const today = localDate(this.clock());
        const text = readFileSync(join(root, a), "utf8");
        const title = pageMeta(text).title;
        const other = readFileSync(join(root, b), "utf8");
        const linked = withDates(withRelatedLink(text, stem(b), pageMeta(other).title), today);
        if (linked !== text) replaceInside(root, a, linked);
      }
      if (!recordLinkAnswer(root, a, b, answer)) throw new AvanzelError("The answer couldn't be kept in .avanzel/answers.json inside the library, so this pair may be asked about again.");
      const commit = await this.#commit(`avanzel: ${what}`);
      return { commit };
    });
  }

  /** Confirm or turn down a proposed decision, as one commit which `undo` takes back: its `status` and `decided` date are set. */
  async decide(rel: string, status: "decided" | "rejected"): Promise<{ commit: string | null }> {
    const root = this.vault.root;
    return this.vault.withLock(async () => {
      if (!plainPagePath(rel) || !lstatOrNull(join(root, rel))?.isFile() || !realFoldersTo(root, rel, false)) {
        throw new AvanzelError(`${rel} isn't a page of the library any more, so nothing changed.`);
      }
      const text = readFileSync(join(root, rel), "utf8");
      if (frontmatterFields(splitFrontmatter(text)[0]).get("kind")?.toLowerCase() !== "decision") {
        throw new AvanzelError(`${rel} isn't a decision (its kind isn't decision), so nothing changed.`);
      }
      const what = `${status === "decided" ? "confirm" : "turn down"} the decision ${stem(rel)}`;
      await this.#commitOwnerChanges(what);
      replaceInside(root, rel, withDecision(text, status, localDate(this.clock())));
      const commit = await this.#commit(`avanzel: ${what}`);
      return { commit };
    });
  }

  /**
   * Change the library's tag list (`tags.md`) as one commit, which `undo` takes back: `start` writes a first list from the tags the pages
   * share (refused when there is one); `accept` moves a proposal onto the list and puts the tag back on the pages that proposed it, where
   * they have room under the cap; `decline` drops the proposal and declines the tag from then on. The list as it is after is returned.
   */
  async changeVocabulary(op: VocabularyOp): Promise<{ commit: string | null; vocabulary: Vocabulary }> {
    const root = this.vault.root;
    return this.vault.withLock(async () => {
      const what = op.op === "start" ? "start the tag list" : `${op.op} the tag ${op.tag}`;
      const current = readVocabulary(root);
      if (op.op === "start") {
        if (current !== null) throw new AvanzelError("This library has a tag list already, in tags.md. Edit it there.");
      } else {
        if (current === null) throw new AvanzelError("This library has no tag list yet, so there is nothing to accept or drop. Start a list first.");
        if (!current.proposed.some((entry) => entry.tag === op.tag)) throw new AvanzelError(`The tag ${op.tag} isn't waiting to be accepted. Nothing changed.`);
      }
      await this.#commitOwnerChanges(what);
      let vocabulary: Vocabulary;
      if (op.op === "start") {
        vocabulary = startingVocabulary(root);
      } else {
        vocabulary = current!;
        if (op.op === "decline") decline(vocabulary, op.tag);
        else {
          const names = promote(vocabulary, op.tag);
          const today = localDate(this.clock());
          const pages = markdownFiles(root).filter((rel) => isShelfPage(rel) && names.some((name) => stemOf(rel).normalize("NFC").toLowerCase() === name.normalize("NFC").toLowerCase()));
          for (const page of pages) {
            if (!lstatOrNull(join(root, page))?.isFile() || !realFoldersTo(root, page, false)) continue;
            const text = readFileSync(join(root, page), "utf8");
            const tagged = withTags(text, (tags) => (tags.includes(op.tag) || tags.length >= MAX_PAGE_TAGS ? tags : [...tags, op.tag]));
            if (tagged.text !== text) replaceInside(root, page, withDates(tagged.text, today));
          }
        }
      }
      if (!writeVocabulary(root, vocabulary)) throw new AvanzelError(`${VOCABULARY_FILE} couldn't be written inside the library.`);
      const commit = await this.#commit(`avanzel: ${what}`);
      return { commit, vocabulary };
    });
  }

  /**
   * Set the library's house style, or remove it with "", as one shelf operation (one commit, which `undo` takes back): it is saved in
   * settings, and written into `AGENTS.md` as `applyStudy` writes it (only when that file is missing or holds Avanzel's own marked
   * sections). Nothing else changes: not the shelves, and not a study in progress. A style longer than AGENTS.md should carry is refused.
   */
  async setHouseStyle(text: string): Promise<ShelfResult> {
    const style = text.trim();
    const length = shelfTextLength(style);
    if (length > MAX_HOUSE_STYLE) {
      throw new AvanzelError(`The house style can be at most ${MAX_HOUSE_STYLE} characters, and this one has ${length}. Shorten it.`);
    }
    const root = this.vault.root;
    return this.#shelfOperation("set the house style", (current) => {
      const inAgents = styleGoesInAgents(root);
      return {
        next: { ...current, houseStyle: style },
        apply: () => {
          if (inAgents) writeStyleSection(root, style);
          return { moved: [], notMoved: [], folderKept: false };
        },
      };
    });
  }

  /** Change the name or the definition of one of the owner's shelves (its folder stays); the index heading follows a new name. */
  async editShelf(folder: string, change: { name?: string; definition?: string }): Promise<ShelfResult> {
    return this.#shelfOperation(`edit shelf ${folder}`, (current) => {
      const shelf = ownShelf(current, folder);
      const name = change.name === undefined ? shelf.name : checkedName(change.name);
      const definition = change.definition === undefined ? shelf.definition : checkedDefinition(change.definition);
      const clash = current.shelves.find((other) => other !== shelf && sameShelf(other.name, name));
      if (clash) throw new AvanzelError(`A shelf called ${clash.name} already exists. Choose another name.`);
      if (name !== shelf.name) refuseBuiltInName(name);
      const next = { ...current, shelves: current.shelves.map((other) => (other === shelf ? { ...other, name, definition } : other)) };
      return {
        next,
        apply: () => {
          if (name !== shelf.name) this.#editIndex((index) => withIndexHeadingRenamed(index, shelf.name, name));
          return { moved: [], notMoved: [], folderKept: false };
        },
      };
    });
  }

  /**
   * Remove one of the owner's shelves that holds no pages: its entry, its empty index heading and its row in `AGENTS.md`, and its
   * folder, unless something besides .DS_Store and .localized is in it (a draft, an iCloud placeholder): that stays, and so does the
   * folder, which `ShelfResult.folderKept` says.
   */
  async removeShelf(folder: string): Promise<ShelfResult> {
    const root = this.vault.root;
    return this.#shelfOperation(`remove shelf ${folder}`, (current) => {
      const shelf = ownShelf(current, folder);
      if ((this.vault.shelfCounts()[folder] ?? 0) > 0) {
        throw new AvanzelError(`The ${shelf.name} shelf still has pages, so it was kept. Move or remove its pages first.`);
      }
      const next = { ...current, shelves: current.shelves.filter((other) => other !== shelf) };
      return {
        next,
        apply: () => {
          const folderKept = !removeEmptyFolder(root, folder);
          this.#editIndex((index) => withoutEmptyIndexHeading(index, shelf.name));
          return { moved: [], notMoved: [], folderKept };
        },
      };
    });
  }

  /**
   * Turn down a shelf the librarian suggested: remember its folder so it is not suggested again, move the pages the agent made
   * there (`agentMadePages`) to `topics/`, and remove the folder once nothing besides .DS_Store and .localized is left in it.
   */
  async declineShelf(folder: string, agentMadePages: readonly string[] = []): Promise<ShelfResult> {
    const root = this.vault.root;
    return this.#shelfOperation(`decline shelf ${folder}`, (current) => {
      if (
        folder === "" ||
        folder === "." ||
        folder === ".." ||
        /[/\\]/.test(folder) ||
        folder.startsWith(".") ||
        BUILT_IN_SHELVES.includes(folder) ||
        SPECIAL_DIRS.includes(folder) ||
        current.shelves.some((shelf) => shelf.folder === folder)
      ) {
        throw new AvanzelError(`${folder} is not a suggested shelf, so nothing was turned down. Choose a suggestion.`);
      }
      const declinedShelves = current.declinedShelves.includes(folder) ? current.declinedShelves : [...current.declinedShelves, folder];
      return {
        next: { ...current, declinedShelves },
        apply: () => {
          const theirs = agentMadePages.filter((rel) => rel.startsWith(`${folder}/`));
          const { moved, notMoved } = this.#movePages(theirs, "topics", "Topics");
          for (const rel of new Set(agentMadePages)) if (!theirs.includes(rel)) notMoved.push({ path: rel, reason: "missing" });
          const folderKept = !removeEmptyFolder(root, folder);
          return { moved, notMoved, folderKept };
        },
      };
    });
  }

  /**
   * The person Avanzel knows as `from` is `to` from now on (the same person, a corrected or fuller name), as one library change, as a
   * shelf operation is: under the lock, after the owner's own changes are committed, and as one commit. Avanzel changes at once what
   * it can change exactly (`renamePersonFiles`: the call transcripts, the person's page, its file name and the links to it), logs it, and
   * then leaves a `person-renamed` capture, outside that commit, for the agent to write the new name where the pages' text still has the
   * old one. Refused for an empty name, or one that is the same as the old.
   */
  async renamePerson(from: string, to: string, now: Date = this.clock()): Promise<PersonRenamed> {
    const names = renameNames(from, to);
    if (!names || names.from === names.to) throw new AvanzelError("A person needs a new name. Type one.");
    return this.vault.withLock(async () => {
      await this.#commitOwnerChanges(`rename person ${names.from}`);
      const files = renamePersonFiles(this.vault.root, names.from, names.to, this.settings.excludedFolders, localDate(now));
      this.vault.appendLog("rename person", `${names.from} → ${names.to}`, now);
      const commit = await this.#commit(`avanzel: rename person ${names.from} → ${names.to}`);
      const note = this.vault.newCapture(`${names.from} is now called ${names.to}.`, {
        source: PERSON_RENAMED_SOURCE,
        context: { from: names.from, to: names.to, page: files.page ?? undefined, also: files.also ?? undefined },
        now,
      });
      return { ...files, commit, note };
    });
  }

  /**
   * One shelf operation, as the other runs that change the library are: under the lock, after the owner's own changes are
   * committed, and as one commit. `plan` reads the settings as they are on disk now, refuses what it must (before anything
   * changes), and says what the settings become and how to carry out the rest. The saved shelves are then also this librarian's.
   */
  async #shelfOperation(
    what: string,
    plan: (current: Settings) => { next: Settings; apply: () => Omit<ShelfResult, "commit"> },
  ): Promise<ShelfResult> {
    const root = this.vault.root;
    return this.vault.withLock(async () => {
      const current = loadSettings(root);
      const { next, apply } = plan(current);
      await this.#commitOwnerChanges(what);
      saveSettings(root, next);
      this.#settings = {
        ...this.#settings,
        shelves: next.shelves,
        declinedShelves: next.declinedShelves,
        houseStyle: next.houseStyle,
        excludedFolders: next.excludedFolders,
      };
      if (JSON.stringify(next.shelves) !== JSON.stringify(current.shelves)) writeShelfSection(root, next.shelves);
      const done = apply();
      const commit = await this.#commit(`avanzel: ${what}`);
      return { commit, ...done };
    });
  }

  /** Each of `pages` moved into `folder` (`#movePage`), once: those moved, and those kept where they were, with why. */
  #movePages(pages: readonly string[], folder: string, heading: string): Pick<ShelfResult, "moved" | "notMoved"> {
    const moved: string[] = [];
    const notMoved: ShelfPageKept[] = [];
    for (const rel of new Set(pages)) {
      const kept = this.#movePage(rel, folder, heading);
      if (kept === null) moved.push(rel);
      else notMoved.push({ path: rel, reason: kept });
    }
    return { moved, notMoved };
  }

  /**
   * Move the page `rel` (library-relative) into `folder`: set its `shelf:` to the folder and its `index.md` line under the heading
   * `heading`. A page in that folder already (one the agent made there) stays where it is and is given the rest. Null when it moved,
   * else why it is where it was: `missing` when it isn't a page of a shelf or is a link, `taken` when something is in its way.
   */
  #movePage(rel: string, folder: string, heading: string): ShelfPageKept["reason"] | null {
    const root = this.vault.root;
    const parts = rel.split("/");
    if (!isShelfPage(rel) || rel.includes("\\") || parts.some((part) => part === "" || part.startsWith("."))) return "missing";
    if (!lstatOrNull(join(root, rel))?.isFile() || !realFoldersTo(root, rel, false)) return "missing";
    const target = `${folder}/${basename(rel)}`;
    if (target !== rel) {
      if (lstatOrNull(join(root, target)) || !realFoldersTo(root, target, true)) return "taken";
      renameSync(join(root, rel), join(root, target));
    }
    replaceInside(root, target, withShelfField(readFileSync(join(root, target), "utf8"), folder));
    this.#editIndex((index) => withIndexLineMoved(index, stem(rel), heading));
    return null;
  }

  /** Rewrite `index.md` as `change` says (not at all when it changes nothing). */
  #editIndex(change: (index: string) => string): void {
    const path = this.vault.indexPath;
    const index = lstatOrNull(path)?.isFile() ? readFileSync(path, "utf8") : "";
    const edited = change(index);
    if (edited !== index) replaceInside(this.vault.root, "index.md", edited);
  }

  async #fileQueue(
    only: readonly string[] | null,
    { progress = quiet, instructions = null, signal, leave = () => false, steps, pendingShelves = [], harness }: FileOptions,
  ): Promise<FileOutcome[]> {
    const filer = harness ? selectHarness(this.settings, harness) : this.fileHarness;
    const outcomes: FileOutcome[] = [];
    // The suggestions this run makes are pending for the captures after them.
    const pending: PendingShelf[] = [...pendingShelves];
    const attempted = new Set<string>();
    while (!signal?.aborted) {
      const queue = only ?? this.vault.pending();
      let path = queue.find((candidate) => !attempted.has(candidate) && isFile(candidate) && !leave(candidate));
      if (path === undefined) break;
      attempted.add(path);
      // Whatever goes wrong with one capture (an AvanzelError, or say EACCES from git or the disk)
      // becomes its error outcome, so its message reaches the digest; the rest go on.
      if (AUDIO_EXTS.has(extname(path).toLowerCase())) {
        progress(`Transcribing ${basename(path)} locally…`);
        let capture: Capture | null;
        try {
          capture = await this.captureAudio(path, { source: "audio", keepOriginal: false });
        } catch (error) {
          outcomes.push(outcome(stem(path), { error: errorMessage(error) }));
          continue;
        }
        if (!capture) {
          outcomes.push(outcome(stem(path), { ok: true, message: "No speech recognized; the recording was kept in raw/audio." }));
          continue;
        }
        path = capture.path;
        attempted.add(path);
      }
      try {
        path = this.#adopt(path);
      } catch (error) {
        outcomes.push(outcome(stem(path), { error: `${basename(path)}: ${errorMessage(error)}` }));
        continue;
      }
      attempted.add(path);
      progress(`Filing ${basename(path)} with ${filer.name}…`);
      try {
        const filed = await this.#fileOne(path, filer, instructions, signal, steps, pending);
        // The owner's Stop cut this one short: with nothing of it left, it waits in the inbox as the ones after it do, and isn't reported.
        if (!filed.ok && ownerStopped(signal) && (await this.#takeBackStopped(filed))) break;
        const { suggestion } = filed;
        if (suggestion && !pending.some((other) => other.folder === suggestion.folder)) {
          pending.push({ folder: suggestion.folder, name: suggestion.name, definition: suggestion.definition });
        }
        outcomes.push(filed);
      } catch (error) {
        // The agent is gone, and so it is for every capture: say so, instead of failing each in turn.
        if (error instanceof NoAgentError) throw error;
        outcomes.push(outcome(stem(path), { error: errorMessage(error) })); // this capture fails alone; the rest go on
      }
    }
    return outcomes;
  }

  /**
   * Give a file dropped into the inbox by hand (Obsidian's "Untitled.md", a Shortcut's "note.txt")
   * a fresh capture id, so archiving it can never overwrite an earlier capture.
   */
  #adopt(path: string): string {
    const text = readFileSync(path, "utf8");
    const [frontmatter, body] = splitFrontmatter(text);
    if (`\n${frontmatter}\n`.includes("\ntype: capture\n") && !existsSync(this.vault.archivePath(path, this.clock()))) {
      return path;
    }
    const capture = this.vault.newCapture(frontmatter ? body : text, { source: "text", now: this.clock() });
    unlinkSync(path);
    return capture.path;
  }

  async #fileOne(
    path: string,
    filer: Harness,
    instructions: string | null,
    signal?: AbortSignal,
    steps?: (step: FilingStep) => void,
    pending: readonly PendingShelf[] = [],
  ): Promise<FileOutcome> {
    const root = this.vault.root;
    const now = this.clock();
    const captureId = stem(path);
    await this.#commitOwnerChanges(`file ${captureId}`);
    const captureRel = this.vault.relativePath(path);
    const original = readFileSync(path);
    const archiveRel = this.vault.relativePath(this.vault.archivePath(path, now));
    const archiveExisted = lstatOrNull(join(root, archiveRel)) !== null;
    const attachments = this.#attachments(original.toString("utf8"));
    const before = snapshot(root);
    const kept = this.#keptNotes(before);
    const foldersBefore = this.#topLevelFolders();
    const found = this.#foundNotes(original.toString("utf8"), now);
    const call = this.#isCall(original.toString("utf8"));
    const speaker = this.#speakerOf(original.toString("utf8"));
    const renamed = this.#renamedOf(original.toString("utf8"));
    const agent = this.#agentOf(original.toString("utf8"));
    // An agent's note speaks with the agent's voice only: what the owner's own captures can ask of a filing (a page to
    // continue, files they added) is not read from it.
    const continues = agent === null ? this.#continues(original.toString("utf8")) : null;
    const files = agent === null && original.toString("utf8").includes("raw/attachments/");
    const prompt = filePrompt(captureRel, captureId, now, {
      attachments,
      call,
      agent,
      speaker,
      renamed,
      continues,
      files,
      names: parseDictionary(this.settings.voice.dictionary).map((entry) => entry.term),
      instructions,
      shelves: this.#shelfNotes(pending, found),
      style: this.settings.houseStyle,
      found,
      excluded: this.settings.excludedFolders,
      vocabulary: readVocabulary(root)?.tags.map((entry) => entry.tag) ?? null,
      projects: new ProjectIndex(root, { excluded: this.settings.excludedFolders }).projects().map((page) => ({ stem: stem(page.path), title: page.title })),
    });
    const logBefore = this.vault.logSize();
    // Only a caller that asked for the steps is told them: Claude Code's come from its own events, and other agents'
    // from the folder. The changes below are read from `after`, the library as the run left it, whether or not they are.
    const { result, guarded, after } = await this.#runKeeping(prompt, { write: true, images: attachments, signal, before, steps, harness: filer }, before, kept);
    // `after` is from before the guard and the capture's restoral put anything back. What they touch is left out: the
    // capture is in inbox/ or raw/, and the guard lists what it put back; so is what `restoreKept` put back, first of all.
    const run = diff(before, after).without([...SOURCES, ...guarded]);
    const putBack = restoreKept(root, kept, run);
    const { old: keptOld, out: keptOut } = putBack;
    const restoral = restoreCapture(root, captureRel, original, archiveExisted ? null : archiveRel);
    const savedOriginal = restoral === "blocked" ? this.#keepOriginal(captureId, original) : null;
    const changes = run.without(keptPaths(putBack));
    const newFolders = newSubfolders(changes.created, before.keys(), this.settings.shelves);
    const refused = result.refused.map((refusedPath) => insideLibrary(root, refusedPath) ?? refusedPath);
    const restored = restoral === "restored";
    const ran = { agent, changes, message: result.output, restored, savedOriginal, guarded, refused, keptOld, keptOut, newFolders };
    const error = this.#notFiled(filer, result, restoral, changes, captureId, archiveRel, keptPaths(putBack), logBefore);
    if (error !== null) {
      // What the run left behind (it failed, timed out, was cancelled or filed nothing) is its own
      // commit, handed out with the outcome so Undo covers it; a run that changed nothing makes none.
      const commit = await this.#commit(`avanzel: leftovers of failed filing ${captureId}`);
      // A run that failed is read for why. One that exited 0 is not: its reply could say anything, and what stopped it
      // is Avanzel's own finding.
      const failure: RunFailure = result.ok ? { kind: "other", resetsAt: null, line: errorLine(error) } : classifyFailure(result);
      return outcome(captureId, { ...ran, error, commit, failure });
    }
    // The run's pages, put right where that is mechanical (names, links, tags, dates), before the filing is logged and committed.
    const checked = checkPages(root, { created: changes.created, modified: changes.modified, skip: kept.files.keys(), today: localDate(now), logBefore });
    const pages = new Changes(checked.created, checked.modified, changes.deleted);
    if (!this.vault.logMentions(captureId, logBefore)) {
      this.vault.appendLog("file", `[[${captureId}]] → ${pages.pages.map(wikilink).join(", ")}`, now);
    }
    this.#rememberAvanzelPages(pages.created);
    // The project pages' generated lists, from the library as the run left it: part of the filing's commit. A list that can't be written
    // never fails a filing.
    let projectPages: string[] = [];
    try {
      projectPages = refreshProjectPages(root, localDate(now), this.settings.excludedFolders);
    } catch {
      projectPages = [];
    }
    const all = new Changes(pages.created, [...new Set([...pages.modified, ...projectPages.filter((rel) => !pages.created.includes(rel))])].sort(), pages.deleted);
    const archivedTo = this.vault.archive(path, now);
    const commit = await this.#commit(`avanzel: file ${captureId}`);
    return outcome(captureId, {
      ...ran,
      changes: all,
      checks: checked.checks,
      ok: true,
      archivedTo,
      commit,
      suggestion: this.#suggestion(pages, result.output, pending, foldersBefore),
    });
  }

  /**
   * What a run must not be able to lose (`captureKept`): the owner's notes on the learned shelves (`ownersNotes`), and the folders they
   * left out. `before` is the library's snapshot from just before the run.
   */
  #keptNotes(before: Snapshot): KeptNotes {
    const owners = ownersNotes(this.vault.root, this.#learnedFolders(), before.keys());
    return captureKept(this.vault.root, owners, this.settings.excludedFolders, before.keys());
  }

  /** The folders of the shelves a study learned. */
  #learnedFolders(): string[] {
    return this.settings.shelves.filter((shelf) => shelf.learnedAt).map((shelf) => shelf.folder);
  }

  /** Remember the pages a run made on the learned shelves (of `created`) as Avanzel's own, which a later run may rewrite. */
  #rememberAvanzelPages(created: readonly string[]): void {
    const folders = this.#learnedFolders().map(folderKey);
    const pages = created.filter((rel) => onFolders(folders, rel));
    if (pages.length) addAvanzelPages(this.vault.root, pages);
  }

  /**
   * The notes on the learned shelves that the capture's words may be about (`findNotes`), dated for `now`: its body without front
   * matter, at most `FOUND_QUERY_CHARS` characters of it, is the query. Each says whether it is the owner's note (`FoundNote.owner`),
   * which may only be added to. None when no shelf was learned.
   */
  #foundNotes(captureText: string, now: Date): FoundNote[] {
    const folders = this.#learnedFolders();
    if (folders.length === 0) return [];
    const words = codePoints(splitFrontmatter(captureText)[1], FOUND_QUERY_CHARS);
    const avanzel = readAvanzelPages(this.vault.root);
    return findNotes(this.vault.root, words, { folders, now }).map((note) => ({ ...note, owner: !avanzel.has(note.path.normalize("NFC")) }));
  }

  /**
   * Every shelf as the filing prompt lists it: the built-in ones, the owner's own, the pending suggestions and the ones turned down. An
   * own shelf's map goes with it when the shelf was not learned (a hand-made shelf a later study gave a map: it is never searched), and a
   * learned shelf's when one of the `found` notes is on it or nothing was found at all.
   */
  #shelfNotes(pending: readonly PendingShelf[], found: readonly FoundNote[] = []): ShelfNote[] {
    const { shelves, declinedShelves } = this.settings;
    const foundOn = new Set(found.map((note) => folderKey(note.path.split("/")[0] ?? "")));
    const built = BUILT_IN_SHELVES.map((folder) => ({
      folder,
      name: capitalised(folder),
      definition: BUILT_IN_DEFINITIONS[folder] ?? "",
      kind: "built-in" as const,
    }));
    return [
      ...built,
      ...shelves.map(({ folder, name, definition, map, learnedAt }) => ({
        folder,
        name,
        definition,
        // A shelf that was not learned is never searched, so its map always goes. Of the learned shelves: with notes found, only the
        // maps of their shelves; with none, every one's, to choose a subfolder by.
        ...(map && (!learnedAt || !found.length || foundOn.has(folderKey(folder))) ? { map } : {}),
        ...(learnedAt ? { learned: true } : {}),
        kind: "own" as const,
      })),
      ...pending.map((shelf) => ({ ...shelf, kind: "pending" as const })),
      ...declinedShelves.map((folder) => ({ folder, name: folder, definition: "", kind: "declined" as const })),
    ];
  }

  /**
   * The shelf a successful filing suggests, or null. A top-level folder the run made on the agent's own (one that was not there
   * before it, `foldersBefore`) comes first, whatever its reply says; else the last well-formed `New shelf:` line of the reply,
   * when it passes `checkedSuggestion`. A made folder that is the same shelf as a built-in, own or turned-down one is left as a
   * hand-made folder is; one that is the same shelf as a pending suggestion joins it. The own and turned-down shelves are read from
   * disk as well (`#shelvesNow`): one made or turned down while this filing waited on the lock, by another librarian, counts.
   */
  #suggestion(changes: Changes, reply: string, pending: readonly PendingShelf[], foldersBefore: readonly string[]): ShelfSuggestion | null {
    const { shelves, declinedShelves } = this.#shelvesNow();
    const known = [...BUILT_IN_SHELVES, ...shelves.map((shelf) => shelf.folder), ...SPECIAL_DIRS, ...foldersBefore];
    const turnedDown = (folder: string) => declinedShelves.some((declined) => sameShelf(declined, folder));
    const keptShelf = (folder: string) =>
      BUILT_IN_SHELVES.some((built) => sameShelf(built, folder)) ||
      shelves.some((shelf) => sameShelf(shelf.folder, folder) || sameShelf(shelf.name, folder));
    for (const [folder, pages] of agentMadeFolders(changes.created, known)) {
      if (folderProblem(folder, []) !== null || turnedDown(folder) || keptShelf(folder)) continue;
      const joined = pending.find((other) => sameShelf(other.folder, folder) || sameShelf(other.name, folder));
      if (joined) return { ...joined, pages, agentMade: joined.definition === "" };
      return { folder, name: capitalised(folder), definition: "", pages, agentMade: true };
    }
    return checkedSuggestion(parseSuggestion(reply), {
      created: changes.created,
      own: shelves,
      declined: declinedShelves,
      pending,
      onDisk: this.#topLevelFolders(),
    });
  }

  /**
   * The own shelves and the turned-down ones as they are now: this librarian's, and those config.toml has on disk (read under the lock
   * the caller holds), both. A config that can't be read leaves this librarian's; it is reported where settings are read.
   */
  #shelvesNow(): Pick<Settings, "shelves" | "declinedShelves"> {
    const { shelves, declinedShelves } = this.settings;
    try {
      const saved = loadSettings(this.vault.root);
      return {
        shelves: [...saved.shelves, ...shelves.filter((shelf) => !saved.shelves.some((other) => other.folder === shelf.folder))],
        declinedShelves: [...new Set([...saved.declinedShelves, ...declinedShelves])],
      };
    } catch {
      return { shelves, declinedShelves };
    }
  }

  /** The folders at the top of the library now, hidden ones left out. */
  #topLevelFolders(): string[] {
    try {
      return readdirSync(this.vault.root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
        .map((entry) => entry.name);
    } catch {
      return [];
    }
  }

  /**
   * Why a filing run did not file its capture, or null when it did. Avanzel's own findings say why first, and name the agent as
   * a person knows it: a card keeps only about the first 100 characters of a line, and a capture's id is long, while the card
   * and the evening review's digest already say which note it is. Only a log line this run wrote counts (log.md past its first
   * `logBefore` bytes): an earlier run's line for the same capture, one that wasn't filed, never makes this one filed.
   */
  #notFiled(
    filer: Harness,
    result: RunResult,
    restoral: Restoral,
    changes: Changes,
    captureId: string,
    archiveRel: string,
    putBack: readonly string[],
    logBefore: number,
  ): string | null {
    if (!result.ok) return (result.stderr || result.output).trim().slice(-800);
    if (restoral === "blocked") return "A symlink in inbox/ kept Avanzel from putting back the words the agent changed.";
    if (putBack.length && !changes.pages.length) {
      // Its log line may name a page, but everything it wrote was put back (`restoreKept`): the thought is on no shelf.
      return (
        `${agentName(filer.name)} only changed notes it may not rewrite, so they were put back as they were. ` +
        "The thought stays in the inbox for the next filing."
      );
    }
    if (!changes.pages.length && !this.vault.logMentions(captureId, logBefore)) {
      // Exit 0 but nothing written: a denied tool, a refusal or a question back. Not filed.
      const reply = collapse(result.output) || "(no reply)";
      return `${agentName(filer.name)} finished without filing anything. Its reply: ${reply.slice(0, 500)}`;
    }
    if (!realFoldersTo(this.vault.root, archiveRel, true)) {
      return `A folder on the way to ${archiveRel} is a symlink, so the note could not be archived.`;
    }
    const taken = lstatOrNull(join(this.vault.root, archiveRel));
    if (taken && !taken.isFile()) return `The agent left a folder at ${archiveRel}, so the note could not be archived.`;
    return null;
  }

  /**
   * Keep the owner's words where Avanzel can write without following a link: `.avanzel/logs/`,
   * kept out of git and out of Undo's reach. Returns where they are, or null. Words kept by an
   * earlier try stay as they were: by now the inbox may hold the agent's version.
   */
  #keepOriginal(captureId: string, original: Buffer): string | null {
    const rel = `${this.vault.relativePath(this.vault.logsDir)}/${captureId}.original.md`;
    if (createInside(this.vault.root, rel, original)) return rel;
    return isRegularFile(join(this.vault.root, rel)) ? rel : null;
  }

  #isCall(captureText: string): boolean {
    const [frontmatter] = splitFrontmatter(captureText);
    return frontmatterFields(frontmatter).get("source") === "call";
  }

  /**
   * The call a `call-speaker` capture names the other person on (`nameCallSpeaker`): the call's capture as filed, library-relative, and
   * the name. Null for any other capture, or one whose `call` isn't a capture id, so that a field never points the agent elsewhere.
   */
  #speakerOf(captureText: string): { call: string; name: string } | null {
    const [frontmatter] = splitFrontmatter(captureText);
    const fields = frontmatterFields(frontmatter);
    const id = fields.get("call") ?? "";
    const name = voiceName(fields.get("speaker") ?? "");
    if (fields.get("source") !== CALL_SPEAKER_SOURCE || !/^[\w.-]+$/.test(id) || !name) return null;
    return { call: this.vault.relativePath(this.vault.archivePath(join(this.vault.inbox, `${id}.md`))), name };
  }

  /**
   * The rename a `person-renamed` capture tells of (`renamePerson`): the names, and the pages it names, each only when it is a Markdown
   * page inside the library (no `..`, no hidden folder), so that a field never points the agent elsewhere. Null for any other capture.
   */
  #renamedOf(captureText: string): { from: string; to: string; page: string | null; also: string | null } | null {
    const [frontmatter] = splitFrontmatter(captureText);
    const fields = frontmatterFields(frontmatter);
    if (fields.get("source") !== PERSON_RENAMED_SOURCE) return null;
    const names = renameNames(fields.get("from") ?? "", fields.get("to") ?? "");
    if (!names) return null;
    const page = (field: string): string | null => {
      const rel = fields.get(field) ?? "";
      const safe = rel.toLowerCase().endsWith(".md") && !rel.startsWith("/") && rel.split("/").every((part) => part !== "" && !part.startsWith("."));
      return safe ? rel : null;
    };
    return { ...names, page: page("page"), also: page("also") };
  }

  /** Which of the owner's agents left the capture (its `agent:` field), or null when its `source` is not `agent`. */
  #agentOf(captureText: string): string | null {
    const [frontmatter] = splitFrontmatter(captureText);
    const fields = frontmatterFields(frontmatter);
    return fields.get("source") === "agent" ? fields.get("agent")?.trim() || "an agent" : null;
  }

  /**
   * The page the capture continues (its `continues:` field, set when the owner recorded it from that page): library-relative, a
   * Markdown page on a shelf that is there now. Null for anything else, so a field can never point the agent outside the library,
   * and null for a note from another agent (`source: agent`): only the owner's own captures continue a page.
   */
  #continues(captureText: string): string | null {
    const [frontmatter] = splitFrontmatter(captureText);
    const fields = frontmatterFields(frontmatter);
    if (fields.get("source") === "agent") return null;
    const rel = fields.get("continues")?.replace(/^["']|["']$/g, "").trim();
    if (!rel || isAbsolute(rel) || !rel.endsWith(".md") || rel.split(/[\\/]/).some((part) => part === ".." || part === "")) return null;
    if (SOURCES.some((source) => rel.startsWith(source))) return null; // a page, never a capture or a recording
    return isRegularFile(join(this.vault.root, rel)) ? rel : null;
  }

  /** The capture's screenshots that really are images inside the library, vault-relative. */
  #attachments(captureText: string): string[] {
    const [frontmatter] = splitFrontmatter(captureText);
    return flowItems(frontmatterFields(frontmatter).get("attachments") ?? "").flatMap((listed) => {
      const inside = this.#within(resolve(this.vault.root, listed), this.vault.root);
      return inside && IMAGE_EXTS.has(extname(inside).toLowerCase()) && isFile(inside) ? [this.vault.relativePath(inside)] : [];
    });
  }

  // --- ask & review -------------------------------------------------------------------------

  /**
   * Answer from the library. It runs under the library lock even when read-only: the guard of an ask
   * that ran alongside a filing could put back a change the filing's guard had just undone. When it
   * has to wait for the lock, `progress` hears `WAITING` once, then `LOOKING` once the lock is held,
   * before the agent starts; when the library is free, it hears nothing. A save given `answer`, the one
   * the owner was shown, keeps its words as the page; `history`, the chat a follow-up comes in, goes with the question. A save is `saved` only by a page on the shelves: the thoughts caught while
   * it runs (a capture takes no lock) land in inbox/, and its own folders hold no answer (`isShelfPage`), so a run that wrote no
   * page commits as leftovers and logs no Ask line, however much else it finds changed.
   */
  async ask(
    question: string,
    {
      save = false,
      answer,
      history,
      signal,
      progress = quiet,
    }: { save?: boolean; answer?: string; history?: readonly AskTurn[]; signal?: AbortSignal; progress?: (message: string) => void } = {},
  ): Promise<AgentOutcome> {
    if (!question.trim()) throw new AvanzelError('Ask a question, e.g. "what are my goals this year?"');
    const now = this.clock();
    let waited = false;
    const run = async (): Promise<AgentOutcome> => {
      if (waited) progress(LOOKING);
      if (save) await this.#commitOwnerChanges("saving an answer");
      const before = snapshot(this.vault.root);
      const prompt = askPrompt(question, { save, now, answer, history, shelves: this.settings.shelves });
      const kept = save ? this.#keptNotes(before) : null; // a read-only run has no write tools
      const { result, guarded } = kept
        ? await this.#runKeeping(prompt, { write: save, signal }, before, kept)
        : await this.#run(prompt, { write: save, signal });
      const ran = diff(before, snapshot(this.vault.root)).without(guarded);
      const changes = kept ? ran.without(keptPaths(restoreKept(this.vault.root, kept, ran))) : ran;
      let commit: string | null = null;
      const saved = changes.pages.filter(isShelfPage);
      if (save && result.ok && saved.length) {
        if (!changes.modified.includes("log.md")) {
          const pages = saved.map(wikilink).join(", ");
          this.vault.appendLog("ask", `${codePoints(collapse(question), 80)} → ${pages}`, now);
        }
        this.#rememberAvanzelPages(changes.created);
        commit = await this.#commit(`avanzel: save answer to “${codePoints(collapse(question), 60)}”`);
      } else if (save) {
        commit = await this.#commit("avanzel: leftovers of an answer that was not saved"); // not the owner's
      }
      return { result, changes, report: null, guarded, commit };
    };
    return this.vault.withLock(run, () => {
      waited = true;
      progress(WAITING);
    });
  }

  async review({ signal }: { signal?: AbortSignal } = {}): Promise<AgentOutcome> {
    const now = this.clock();
    return this.vault.withLock(async () => {
      const root = this.vault.root;
      const report = this.#newReportPath(localDate(now));
      const reportRel = this.vault.relativePath(report);
      realFoldersTo(root, reportRel, true); // reviews/, for the agent to write into
      await this.#commitOwnerChanges(`review ${stem(report)}`);
      const before = snapshot(root);
      const kept = this.#keptNotes(before);
      const { result, guarded } = await this.#runKeeping(reviewPrompt(reportRel, now, this.settings.shelves), { write: true, signal }, before, kept);
      if (result.ok && result.output) {
        // Only when the agent wrote no report; never through a link it may have put there.
        createInside(root, reportRel, `# Review ${localDate(now)}\n\n${result.output}\n`);
      }
      const ran = diff(before, snapshot(root)).without(guarded);
      const changes = ran.without(keptPaths(restoreKept(root, kept, ran)));
      let commit: string | null;
      if (result.ok) {
        if (!this.vault.logMentions(stem(report))) this.vault.appendLog("review", `[[${stem(report)}]]`, now);
        this.#rememberAvanzelPages(changes.created);
        commit = await this.#commit(`avanzel: review ${stem(report)}`);
      } else {
        commit = await this.#commit(`avanzel: leftovers of failed review ${stem(report)}`); // not the owner's
        if (ownerStopped(signal) && (await this.#takeBackStopped({ commit, changes }))) {
          return { result, changes: new Changes([], [], []), report: null, guarded, commit: null };
        }
      }
      return { result, changes, report: isRegularFile(report) ? report : null, guarded, commit };
    });
  }

  // --- learn this library -------------------------------------------------------------------

  /** What a study would do, in numbers: planned afresh, nothing written. */
  async previewStudy(): Promise<StudyPreview> {
    return previewOf(planStudy(this.vault.root, this.settings, this.clock()));
  }

  /**
   * The proposal of a study that finished and was neither applied nor discarded. Whether its style would go into `AGENTS.md`
   * (`styleInAgents`) is said as that file is now.
   */
  studyProposal(): StudyProposal | null {
    const data = this.#readStudy("proposal.json");
    if (!isRecord(data) || !Array.isArray(data.shelves) || typeof data.style !== "string") return null;
    return { ...(data as unknown as StudyProposal), styleInAgents: styleGoesInAgents(this.vault.root) };
  }

  /** A study was started and has not finished: `study()` goes on from where it stopped. */
  studyResumable(): boolean {
    return this.#studyPlan() !== null && this.studyProposal() === null;
  }

  /** Forget a study: its plan, what it learned and its proposal. Under the lock, as every write to `.avanzel/study/` is (`#saveStudy`). */
  async discardStudy(): Promise<void> {
    await this.vault.withLock(() => removeInside(this.vault.root, STUDY_DIR));
  }

  /**
   * Go through the library one folder at a time with the filing agent, reading only, and propose a shelf for each folder and a house
   * style. Every step's answer is saved under `.avanzel/study/` as it comes, so a stopped study goes on from the next step. The lock is
   * taken for one step at a time, so a filing can take it between steps. `fresh` throws away what an earlier study saved and begins again;
   * without it, a finished study's proposal is returned as it is. Nothing is written outside `.avanzel/study/`, and only the owner's own
   * changes are committed (before each step, with git and auto-commit): each step's run is checked for writes (`#studyRun`).
   * Stopping through `signal` rejects with an `AvanzelError`, once the step in flight has ended.
   */
  async study({
    signal,
    progress,
    fresh = false,
  }: { signal?: AbortSignal; progress?: (progress: StudyProgress) => void; fresh?: boolean } = {}): Promise<StudyProposal> {
    const root = this.vault.root;
    let plan = fresh ? null : this.#studyPlan();
    if (plan) {
      const saved = this.studyProposal();
      if (saved) return saved;
    } else {
      plan = planStudy(root, this.settings, this.clock());
      await this.#saveStudy("plan.json", plan, true);
    }
    const steps = plan.steps;
    const stopped = () => new AvanzelError(STUDY_STOPPED);

    const learned = new Map<string, FolderSummary | null>(); // by step id
    for (const [index, step] of steps.entries()) {
      if (step.kind === "combine") continue;
      const saved = this.#savedStudyStep(index, step.id);
      if (saved !== undefined) {
        learned.set(step.id, saved);
        continue;
      }
      progress?.({ done: index, steps: steps.length, current: step.path });
      if (signal?.aborted) throw stopped();
      const began = Date.now();
      const summary = await this.#studyStep(plan, step, learned, signal);
      await this.#saveStudy(`steps/${index}.json`, { id: step.id, summary });
      learned.set(step.id, summary);
      if (Date.now() - began >= STEP_PAUSE_AFTER_MS) await pause(STEP_PAUSE_MS);
    }

    progress?.({ done: Math.max(steps.length - 1, 0), steps: steps.length, current: "" });
    if (signal?.aborted) throw stopped();
    const summaries: Record<string, FolderSummary | null> = Object.create(null);
    for (const step of steps) {
      if (step.kind === "top") summaries[""] = learned.get(step.id) ?? null;
      else if ((step.kind === "folder" || step.kind === "join") && step.path === step.folder) summaries[step.folder] = learned.get(step.id) ?? null;
    }
    const prompt = combinePrompt(summaries, plan, {
      currentStyle: styleForPrompt(this.settings.houseStyle),
      instructions: studyInstructions(root),
    });
    const combined = await this.#askStudy(prompt, (reply) => parseCombineAnswer(reply, plan), signal);
    const proposal = buildProposal(plan, summaries, combined, {
      shelves: this.settings.shelves,
      style: this.settings.houseStyle,
      styleInAgents: styleGoesInAgents(root),
    });
    await this.#saveStudy("proposal.json", proposal);
    return proposal;
  }

  /** What the agent learns from one step; null when the folder is gone, nothing of it could be read, or the answer was twice unreadable. */
  async #studyStep(
    plan: StudyPlan,
    step: StudyStep,
    learned: ReadonlyMap<string, FolderSummary | null>,
    signal: AbortSignal | undefined,
  ): Promise<FolderSummary | null> {
    const root = this.vault.root;
    if (step.path !== "" && !existsSync(join(root, step.path))) return null; // deleted since the plan was made
    let parts: FolderSummary[] = [];
    if (step.kind === "join") {
      parts = step.parts.flatMap((id) => learned.get(id) ?? []);
      if (parts.length === 0) return null; // nothing to join
    }
    const prompt = folderPrompt(root, step, plan, parts);
    return this.#askStudy(prompt, (reply) => parseFolderAnswer(reply, step.path), signal);
  }

  /**
   * One question to the agent, read-only, under the lock for its own run only. A reply `parse` can't read is asked once more; a second
   * miss is null. A stop rejects. So does a run that failed (no reply at all: a usage limit, a missing sign-in, a timeout, a lost
   * connection, a crash): at once for a limit or a sign-in, which would fail every step, else once the retry has failed too. The step is
   * then not saved, so the study goes on from it, and a failed run is never taken for a folder with nothing to learn.
   */
  async #askStudy<T>(prompt: string, parse: (reply: string) => T | null, signal: AbortSignal | undefined): Promise<T | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const { result } = await this.vault.withLock(() => this.#studyRun(prompt, signal));
      if (signal?.aborted && !result.ok) throw new AvanzelError(STUDY_STOPPED);
      if (!result.ok) {
        const { kind } = classifyFailure(result);
        if (kind === "limit" || kind === "signin" || attempt === 1) throw new AvanzelError(studyPaused(kind));
        continue;
      }
      const parsed = parse(result.output);
      if (parsed !== null) return parsed;
      if (signal?.aborted) throw new AvanzelError(STUDY_STOPPED);
    }
    return null;
  }

  /**
   * One read-only run of a study, under the lock the caller holds, and checked: not every agent can be held to reading (OpenCode
   * without its plan agent, a harness of the owner's own), so whatever the run changed in the library is found from snapshots taken
   * before and after it. The owner's notes waiting in the inbox (a capture takes no lock) and what the guard put back are left out.
   * With git and auto-commit, the owner's own changes are committed first, so that each file the run changed, made or deleted is put
   * back as HEAD has it (what the run left in a changed or made file is kept under `.avanzel/logs/study/` first, in case it was the
   * owner's own typing); then the study goes on. Without them, or when anything can't be put back, the study stops with an
   * `AvanzelError` that names the files, before the step is saved.
   */
  async #studyRun(prompt: string, signal: AbortSignal | undefined): Promise<Ran> {
    const root = this.vault.root;
    let fromHead = false;
    if (this.settings.autoCommit && gitops.isRepo(root) && gitops.available()) {
      await this.#commitOwnerChanges("learn this library");
      fromHead = await gitops.isClean(root);
    }
    const before = snapshot(root);
    const ran = await this.#run(prompt, { write: false, signal, before });
    const changed = diff(before, ran.after).without([...SOURCES, ...ran.guarded]);
    if (changed.empty) return ran;
    const all = [...changed.created, ...changed.modified, ...changed.deleted];
    if (!fromHead) throw new AvanzelError(studyChanged(all));
    const aside = `${this.vault.relativePath(this.vault.logsDir)}/study/${localDate(this.clock())}-${Date.now()}`;
    for (const rel of [...changed.created, ...changed.modified]) {
      if (lstatOrNull(join(root, rel))?.isFile()) writeInside(root, `${aside}/${rel}`, readFileSync(join(root, rel)));
    }
    const back = new Set(await gitops.restoreFromHead(root, [...changed.modified, ...changed.deleted, ...changed.created]));
    for (const rel of changed.created) if (!back.has(rel)) removeInside(root, rel);
    const left = all.filter((rel) => (changed.created.includes(rel) ? lstatOrNull(join(root, rel)) !== null : !back.has(rel)));
    if (left.length) throw new AvanzelError(studyChanged(left));
    return ran;
  }

  #readStudy(rel: string): unknown {
    const path = join(this.vault.root, STUDY_DIR, rel);
    if (!lstatOrNull(path)?.isFile()) return undefined;
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch {
      return undefined;
    }
  }

  #studyPlan(): StudyPlan | null {
    const data = this.#readStudy("plan.json");
    return isRecord(data) && data.version === 1 && Array.isArray(data.steps) && Array.isArray(data.folders) ? (data as unknown as StudyPlan) : null;
  }

  /** What a finished step learned: a summary, or null when it learned nothing; undefined when the step has no saved answer. */
  #savedStudyStep(index: number, id: string): FolderSummary | null | undefined {
    const data = this.#readStudy(`steps/${index}.json`);
    if (!isRecord(data) || data.id !== id) return undefined;
    if (data.summary === null) return null;
    return isRecord(data.summary) && typeof data.summary.path === "string" ? (data.summary as unknown as FolderSummary) : undefined;
  }

  /**
   * Save a study's file (after removing what an earlier study saved, given `fresh`). A `.gitignore` inside keeps the folder out of git, so
   * that no commit carries it. Under the lock: `.avanzel/study/` is guarded, so a write made while another run holds the library would be
   * taken back by that run's guard.
   */
  async #saveStudy(rel: string, data: unknown, fresh = false): Promise<void> {
    const root = this.vault.root;
    await this.vault.withLock(() => {
      if (fresh) removeInside(root, STUDY_DIR);
      createInside(root, `${STUDY_DIR}/.gitignore`, "*\n");
      writeInside(root, `${STUDY_DIR}/${rel}`, `${JSON.stringify(data, null, 2)}\n`);
    });
  }

  // --- plumbing -----------------------------------------------------------------------------

  /**
   * One agent run; returns its result and what the guard put back after it: changes to the protected paths and
   * links the agent left in Avanzel's own paths (see `FileOutcome.guarded`). Given `before` (the library as it was when
   * the run began), it also returns `after`, the library as the run left it, for the caller to diff against `before`.
   * `after` is taken once, right after the run and before the guard puts anything back. Given `steps` too, the run tells
   * each step the agent takes as it takes it, and the watch of the folder (for an agent that doesn't tell its own)
   * reports what is left from that same `after`.
   */
  #run(prompt: string, options: RunSpec & WithBefore): Promise<Ran & { after: Snapshot }>;
  #run(prompt: string, options: RunSpec): Promise<Ran>;
  async #run(
    prompt: string,
    { write, images = [], signal, before, steps, harness: chosen }: RunSpec & Partial<WithBefore>,
  ): Promise<Ran & { after?: Snapshot }> {
    const root = this.vault.root;
    const protectedBefore = protectedState(root);
    let result: RunResult;
    let guarded: string[];
    let after: Snapshot | undefined;
    try {
      const harness = chosen ?? this.harness;
      const model = Object.hasOwn(this.settings.models, harness.name) ? (this.settings.models[harness.name] ?? null) : null;
      const narration = before && steps ? narrate(root, harness, before, steps) : null;
      try {
        result = await runHeadless(harness, prompt, root, {
          write,
          model,
          timeoutSeconds: this.settings.timeoutSeconds,
          images,
          signal,
          onStep: narration?.onStep,
          private: this.settings.private,
          privateKey: this.#privateKey(),
          hosted: this.#hosted,
          ownModel: this.#ownModel,
        });
      } finally {
        // Right after the run, before the guard: what the guard puts back is its own doing, not a step of the agent's.
        // The watch stops whatever becomes of the snapshot.
        try {
          after = before ? snapshot(root) : undefined;
        } finally {
          narration?.stop(after);
        }
      }
    } finally {
      guarded = undoProtected(root, protectedBefore);
    }
    return { result, guarded, after };
  }

  /**
   * `#run`, for a run that may write: when it throws (the agent could not be started, the stop came in a bad moment, the disk failed)
   * after the agent may have written, what it did to `kept` (`captureKept`'s owner's notes and left-out folders) is put back before the
   * error goes on. `before` is the library as it was when the run began; given in `options` too, the run returns `after` as `#run`
   * does. When it returns, the caller puts back what it must (`restoreKept`).
   */
  #runKeeping(prompt: string, options: RunSpec & WithBefore, before: Snapshot, kept: KeptNotes): Promise<Ran & { after: Snapshot }>;
  #runKeeping(prompt: string, options: RunSpec, before: Snapshot, kept: KeptNotes): Promise<Ran>;
  async #runKeeping(
    prompt: string,
    options: RunSpec & Partial<WithBefore>,
    before: Snapshot,
    kept: KeptNotes,
  ): Promise<Ran & { after?: Snapshot }> {
    try {
      // `#run`'s own overloads: given `before` in `options`, it returns `after` too.
      return (await this.#run(prompt, options as RunSpec)) as Ran & { after?: Snapshot };
    } catch (error) {
      if (kept.files.size > 0 || kept.folders.length > 0) restoreKept(this.vault.root, kept, diff(before, snapshot(this.vault.root)));
      throw error;
    }
  }

  async #commit(message: string): Promise<string | null> {
    return this.settings.autoCommit ? gitops.commitAll(this.vault.root, message) : null;
  }

  /**
   * Commit whatever is pending — the owner's own edits, captures and settings since the last
   * commit — on its own, right before an agent run or the evening review's digest. The run's commit
   * then holds only what the run changed (plus the archive and log), so undoing it never takes the
   * owner's work along. This commit is never handed out for undo. What the owner changes while an
   * agent is running still lands in that run's commit: an accepted gap, short of locking them out.
   */
  async #commitOwnerChanges(before: string): Promise<void> {
    await this.#commit(`avanzel: owner's changes before ${before}`);
  }

  /** reviews/<name>.md, or <name>-2.md, <name>-3.md, … when taken. */
  #newReportPath(name: string): string {
    const folder = join(this.vault.root, "reviews");
    for (let counter = 1; ; counter++) {
      const candidate = join(folder, counter === 1 ? `${name}.md` : `${name}-${counter}.md`);
      if (!lstatOrNull(candidate)) return candidate; // a dangling link counts as taken
    }
  }

  /** `file` itself when it lies under raw/<folder>/ already; otherwise a copy (or the moved file) at a fresh path there. */
  #keepUnder(folder: string, file: string, keepOriginal: boolean, claim: (suffix: string) => string): string {
    const inside = this.#within(file, join(this.vault.raw, folder));
    if (inside) return inside;
    const target = claim(extname(file).toLowerCase());
    if (keepOriginal) copyFileSync(file, target);
    else moveFile(file, target);
    return target;
  }

  /** `file` re-based onto `folder` when it really (symlinks resolved) lies inside it, else null. */
  #within(file: string, folder: string): string | null {
    let rel: string;
    try {
      rel = relative(realpathSync(folder), realpathSync(file));
    } catch {
      return null;
    }
    if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
    return join(folder, rel);
  }

  /** Where a source file a revert would delete goes instead (null: let it go). */
  #keptOnUndo(rel: string): string | null {
    if (!SOURCES.some((prefix) => rel.startsWith(prefix))) return null;
    const archived = /^raw\/\d{4}\/\d{2}\/([^/]+)$/.exec(rel);
    if (archived?.[1] && TEXT_EXTS.has(extname(rel).toLowerCase())) {
      const back = `inbox/${archived[1]}`;
      return existsSync(join(this.vault.root, back)) ? null : back; // the revert may have put it back already
    }
    return rel;
  }
}

function outcome(captureId: string, fields: Partial<Omit<FileOutcome, "captureId">>): FileOutcome {
  return {
    captureId,
    agent: null,
    ok: false,
    changes: new Changes([], [], []),
    checks: emptyChecks(),
    message: "",
    archivedTo: null,
    error: "",
    restored: false,
    savedOriginal: null,
    guarded: [],
    refused: [],
    commit: null,
    failure: null,
    suggestion: null,
    keptOld: [],
    keptOut: [],
    newFolders: [],
    ...fields,
  };
}

/**
 * How a run's steps reach `steps`. Claude Code tells its own tool calls (`onStep`, handed to the run). Any other agent
 * has its writes seen in the folder (`watchWrites`) from now until `stop(after)`, which the caller calls when the run is
 * over, with the library as the run left it if it has taken that already.
 */
function narrate(
  root: string,
  harness: Harness,
  before: Snapshot,
  steps: (step: FilingStep) => void,
): { onStep: ((step: ToolStep) => void) | undefined; stop: (after?: Snapshot) => void } {
  if (!harness.streams) return { onStep: undefined, stop: watchWrites(root, before, steps) };
  return {
    onStep: (step) => {
      const told = filingStep(root, before, step);
      if (told) steps(told);
    },
    stop: quiet,
  };
}

/** A tool call of Claude Code as a step in the library, or null when a step may not name its path. */
function filingStep(root: string, before: Snapshot, step: ToolStep): FilingStep | null {
  if (step.kind === "search") return step;
  const rel = stepPath(root, step.path);
  if (rel === null) return null;
  return step.kind === "read" ? { kind: "read", path: rel } : { kind: "wrote", path: rel, created: !before.has(rel) };
}

/** A small count in words, as the review says it ("four tags"); larger ones as digits. */
function inWords(count: number): string {
  return ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"][count] ?? String(count);
}

/** The asks for the review; none when they can't be read (a check must never fail a review). */
function safeAsks(root: string, today: string, excluded: readonly string[]): ReviewAsks {
  try {
    return reviewAsks(root, today, excluded);
  } catch {
    return { links: [], decisions: [] };
  }
}

/** A library-relative page path as the panel may send one: a shelf page, with no empty, dot or parent part and no backslash. */
function plainPagePath(rel: string): boolean {
  const parts = rel.split("/");
  return isShelfPage(rel) && !rel.includes("\\") && parts.every((part) => part !== "" && !part.startsWith("."));
}

function digest(outcomes: readonly FileOutcome[], now: Date, asks: ReviewAsks = { links: [], decisions: [] }): string {
  const filed = outcomes.filter((outcome) => outcome.ok);
  const failed = outcomes.filter((outcome) => !outcome.ok);
  const total = outcomes.length;
  const lines = [`# Evening review ${localDate(now)}`, "", `Filed ${filed.length} of ${total} capture${total === 1 ? "" : "s"}.`];
  const agents = new Map<string, number>();
  for (const { agent } of filed) if (agent) agents.set(agent, (agents.get(agent) ?? 0) + 1);
  if (agents.size) {
    const counts = [...agents].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0));
    const total = counts.reduce((sum, [, count]) => sum + count, 0);
    lines.push("", `From your other agents: ${total} (${counts.map(([agent, count]) => `${agent} ${count}`).join(", ")}).`);
  }
  if (filed.length) {
    lines.push("", "## What went where", "");
    for (const { captureId, message, changes, restored, guarded, checks } of filed) {
      // What changed, from the files: the agent's own closing words are kept only when it changed no page.
      const created = changes.created.filter(isPage).map(wikilink);
      const updated = changes.modified.filter(isPage).map(wikilink);
      const parts = [created.length ? `new ${created.join(", ")}` : "", updated.length ? `updated ${updated.join(", ")}` : ""].filter(Boolean);
      if (parts.length) lines.push(`- [[${captureId}]]: ${parts.join("; ")}.`);
      else lines.push(`- [[${captureId}]]: no page changed. The agent said: ${ellipsize(collapse(message), 300) || "(no reply)"}`);
      for (const { from, to, why } of checks.renamed) {
        const reason = why === "capture-id" ? "pages are named after their title" : `another shelf has a page called ${stem(from)}`;
        lines.push(`  - Renamed \`${stem(from)}\` to ${wikilink(to)} on ${topFolder(to)}: ${reason}.`);
      }
      for (const page of checks.unnamed) lines.push(`  - ${wikilink(page)} keeps its name: it has no title to be named after.`);
      for (const { page, count } of checks.linksFixed) lines.push(`  - Fixed ${count} link${count === 1 ? "" : "s"} on ${wikilink(page)}.`);
      for (const { page, tags } of checks.tagsDropped) lines.push(`  - ${wikilink(page)} keeps ${inWords(MAX_PAGE_TAGS)} tags; dropped: ${tags.join(", ")}.`);
      for (const { page, tags } of checks.tagsHeld) {
        lines.push(`  - ${wikilink(page)}: ${tags.length === 1 ? "a tag" : "tags"} not on the list, held for you in tags.md: ${tags.join(", ")}.`);
      }
      for (const { tag } of checks.tagsPromoted) lines.push(`  - The tag ${tag} joined the list: ${inWords(PROMOTE_AT)} pages carry it.`);
      if (restored) lines.push("  - The agent edited your capture; your original words were restored.");
      if (guarded.length) {
        const offLimits = "library rules, settings and tasks are off-limits to it, and so are links in Avanzel's own folders";
        lines.push(`  - Undid the agent's changes to ${guarded.join(", ")} (${offLimits}).`);
      }
    }
  }
  const unresolved = filed.flatMap(({ checks }) => checks.unresolved);
  if (failed.length || unresolved.length) {
    lines.push("", "## Needs attention", "");
    for (const { captureId, error, savedOriginal } of failed) {
      const where = savedOriginal ? `your words are kept in ${savedOriginal}` : "still in the inbox";
      lines.push(`- [[${captureId}]]: ${errorLine(error) || "the agent failed"} (${where})`);
    }
    for (const { page, targets } of unresolved) {
      // In code, so the review itself doesn't add a link to nothing.
      lines.push(`- ${wikilink(page)}: links to nothing: ${targets.map((target) => `\`[[${target}]]\``).join(", ")}`);
    }
  }
  if (asks.links.length || asks.decisions.length) {
    lines.push("", "## For you", "", "Answer these in Avanzel's Library.", "");
    for (const { a, b, reasons } of asks.links) lines.push(`- Link ${wikilink(a.path)} and ${wikilink(b.path)}? ${capitalised(reasonsLine(reasons))}.`);
    for (const { path, since } of asks.decisions) lines.push(`- Confirm the decision ${wikilink(path)}? Proposed${since ? ` since ${since}` : ""}.`);
  }
  return `${lines.join("\n")}\n`;
}

/** How the capture came out of a run: as the owner left it, put back, or not put back (a symlink in the way). */
type Restoral = "same" | "restored" | "blocked";

/**
 * Put the capture (`rel`) back exactly as the owner said it. `archiveRel` is where the agent may have
 * archived it itself (null if that file predates the run). Nothing is written, moved or deleted
 * through a symlink below the library root.
 */
function restoreCapture(root: string, rel: string, original: Buffer, archiveRel: string | null): Restoral {
  const path = join(root, rel);
  if (isRegularFile(path) && readFileSync(path).equals(original)) return "same";
  if (archiveRel && !lstatOrNull(path) && realFoldersTo(root, archiveRel, false) && realFoldersTo(root, rel, true)) {
    const archived = join(root, archiveRel);
    if (isRegularFile(archived) && readFileSync(archived).equals(original)) {
      renameSync(archived, path); // the agent archived it itself; that is fine
      return "same";
    }
  }
  if (!realFoldersTo(root, rel, true)) return "blocked";
  writeInside(root, rel, original);
  if (archiveRel) removeInside(root, archiveRel);
  return "restored";
}

function moveFile(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    copyFileSync(from, to);
    unlinkSync(from);
  }
}

function ownShelf(settings: Settings, folder: string): OwnShelf {
  const shelf = settings.shelves.find((other) => other.folder === folder);
  if (!shelf) throw new AvanzelError(`${folder} is not one of your shelves, so nothing was changed.`);
  return shelf;
}

/** A built-in shelf's index heading is its folder name with a capital: an own shelf can't take it, or removing that shelf would take the heading. */
function refuseBuiltInName(name: string): void {
  const builtIn = BUILT_IN_SHELVES.find((folder) => sameShelf(folder, name));
  if (builtIn) {
    throw new AvanzelError(`A shelf called ${builtIn.charAt(0).toUpperCase()}${builtIn.slice(1)} already exists. Choose another name.`);
  }
}

function checkedName(name: string): string {
  const trimmed = name.trim();
  const length = shelfTextLength(trimmed);
  if (length < 1) throw new AvanzelError("Give the shelf a name, then save it.");
  if (length > MAX_SHELF_NAME) {
    throw new AvanzelError(`A shelf name can be at most ${MAX_SHELF_NAME} characters, and this one has ${length}. Choose a shorter name.`);
  }
  if (nameBreaksRules(trimmed)) throw new AvanzelError("A shelf name can't hold | or a line break. Remove them, then save it.");
  return trimmed;
}

function checkedDefinition(text: string): string {
  const definition = cleanDefinition(text);
  if (definition === "") throw new AvanzelError("Say what belongs on the shelf, then save it.");
  return definition;
}

/**
 * Remove the library's folder `folder` when it holds nothing besides what Finder leaves (`isEmptyShelfFolder`); whether it is gone now
 * (true for one that was never there). A folder with anything else in it, a draft or an iCloud placeholder (`.name.md.icloud`), stays.
 */
function removeEmptyFolder(root: string, folder: string): boolean {
  const at = lstatOrNull(join(root, folder));
  if (!at) return true;
  if (!at.isDirectory() || !isEmptyShelfFolder(join(root, folder))) return false;
  removeInside(root, folder);
  return true;
}

/**
 * `text` (a page) with `shelf: <folder>` in its front matter: replaced if there, added if not, a block made if there is none. The page's
 * own line ending (LF or CRLF) and byte order mark are kept, and every other byte with them. A block that opens and never closes is left
 * as it is: it never gets a second block before it.
 */
function withShelfField(text: string, folder: string): string {
  const line = `shelf: ${folder}`;
  const opener = /^(﻿?)---(\r?\n)/.exec(text);
  if (!opener) {
    const bom = text.startsWith("﻿") ? "﻿" : "";
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    return `${bom}---${eol}${line}${eol}---${eol}${text.slice(bom.length)}`;
  }
  const eol = opener[2] ?? "\n";
  const blockStart = opener[0].length;
  const breakAt = blockStart - eol.length; // the opener's own line break, which an empty block's closer starts with
  const closer = /\r?\n---(?:\r?\n|$)/.exec(text.slice(breakAt));
  if (!closer) return text;
  const blockEnd = breakAt + closer.index;
  if (blockEnd <= blockStart) return `${text.slice(0, blockStart)}${line}${text.slice(blockEnd)}`;
  // The block's lines are at the even places, each line break as the file has it at the odd ones.
  const parts = text.slice(blockStart, blockEnd).split(/(\r?\n)/);
  const at = parts.findIndex((part, index) => index % 2 === 0 && /^shelf:/.test(part));
  if (at === -1) parts.push(eol, line);
  else parts[at] = line;
  return `${text.slice(0, blockStart)}${parts.join("")}${text.slice(blockEnd)}`;
}

function stem(path: string): string {
  return basename(path, extname(path));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function wikilink(page: string): string {
  return `[[${stem(page)}]]`;
}

function isPage(path: string): boolean {
  return path.endsWith(".md") && path.includes("/");
}

/** A page of a shelf: a page in none of the folders that hold no shelf pages (inbox/, raw/, reviews/ and tasks/: `SPECIAL_DIRS`). */
function isShelfPage(path: string): boolean {
  return isPage(path) && !SPECIAL_DIRS.includes(path.split("/")[0] ?? "");
}

function capitalised(folder: string): string {
  return folder.charAt(0).toUpperCase() + folder.slice(1);
}

function collapse(text: string): string {
  return text.trim().split(/\s+/).filter(Boolean).join(" ");
}

/** Why a study paused because the agent's run failed: what happened, that what it learned is kept, and that it goes on from there. */
function studyPaused(kind: RunFailure["kind"]): string {
  const what =
    kind === "limit"
      ? "the agent has reached its usage limit"
      : kind === "signin"
        ? "the agent is not signed in"
        : kind === "timeout"
          ? "the agent took longer than the time allowed"
          : "the agent stopped before it answered";
  return `The study paused because ${what}. What it learned so far is kept, and Learn this library goes on from there.`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function codePoints(text: string, count: number): string {
  return Array.from(text).slice(0, count).join("");
}

function ellipsize(text: string, max: number): string {
  return Array.from(text).length > max ? `${codePoints(text, max - 1)}…` : text;
}

function isRegularFile(path: string): boolean {
  return lstatOrNull(path)?.isFile() ?? false;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
