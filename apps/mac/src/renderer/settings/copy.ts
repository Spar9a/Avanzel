// Settings' words that panes share or make from values: the name of each pane on the toolbar, the library's line, a
// message ended as a sentence, the microphone's name, what the speech model row says, when Tonight files, and a
// scheduled review's schedule, last run and kind, with the checks its editor makes and what a failed save says, and what
// the window says of a change main refused, and what the Updates group says of Avanzel's own update.
import { SHELVES } from "@avanzel/ui";
import { harnessName } from "../../main/jobs.ts";
import { prettyAccelerator } from "../../main/shortcuts.ts";
import {
  DICTATION_PAGE,
  noSuchReview,
  OWN_LIBRARIAN,
  type DictationKey,
  type DictationPermissionState,
  type PickOption,
  type SettingsPane,
  type SettingsSnapshot,
  type SpeechModelInfo,
  type StudyPreview,
  type TaskInfo,
  type UpdateSnapshot,
  type UpdateStatus,
  type UpdateWait,
} from "../../shared/ipc.ts";
import { NO_GIT_LINE, ownLine } from "../../shared/problems.ts";
import type { VoiceRenamed } from "../../shared/ipc.ts";
import { CURSOR_KEYS, cursorKeyName } from "../../shared/transcribing.ts";

/**
 * What a shortcut row says when the keys pressed while it records have neither ⌃ nor ⌥ (`refusedShortcut`), so the
 * recorder, which keeps listening, is not taken for broken: why, and the same keys with ⌥ (`instead`) to try.
 */
export function shortcutRefusedLine(instead: string): string {
  return `A shortcut needs ⌃ or ⌥, as apps use ⌘ and ⇧ for their own. Try ${prettyAccelerator(instead)}.`;
}

/** Each pane's name on the toolbar, which is also the window's title. The scheduled reviews' pane keeps its id, "tasks", and dictation's its "dictations". */
export const PANE_LABELS: Readonly<Record<SettingsPane, string>> = {
  general: "General",
  voice: "Voice",
  shortcuts: "Shortcuts",
  dictations: "Dictation",
  agents: "Agents",
  tasks: "Reviews",
  privacy: "Privacy",
};

/**
 * The library row's description, from LibraryInfo.shelves (every shelf's pages count; each shelf beyond the six that holds a page,
 * meetings and the owner's own among them, makes the shelf count one more than six), isGit, autoCommit and gitUsable.
 * It says only what is true of the library. A folder with no .git has no history to speak of. One that has, on a Mac that can't
 * run git (Apple's stub), has its history, but nothing commits there and nothing can be undone, which is the Mac's doing, not the
 * library's: it says so in the words setup does (NO_GIT_LINE). Only a library with git, on a Mac that runs it, promises Undo,
 * and not when the library's own settings turn automatic commits off.
 */
export function libraryLine(shelves: Readonly<Record<string, number>>, isGit: boolean, autoCommit: boolean, gitUsable: boolean): string {
  const pages = Object.values(shelves).reduce((sum, count) => sum + count, 0);
  const others = Object.entries(shelves).filter(([folder, count]) => count > 0 && !(SHELVES as readonly string[]).includes(folder)).length;
  const on = others === 0 ? "six" : String(6 + others);
  const filled = pages === 0 ? "Your first thought will fill a shelf." : `${pages} ${pages === 1 ? "note" : "notes"} on ${on} shelves.`;
  if (!isGit) return `${filled} This folder has no git history, so changes can't be undone.`;
  if (!gitUsable) return `${filled} ${NO_GIT_LINE}`;
  const undo = autoCommit
    ? "Every change is a commit you can undo."
    : "Automatic commits are off in this library's settings, so changes can't be undone from Avanzel.";
  return `${filled} ${undo}`;
}

/** `text` ending as a sentence: a full stop added, unless it ends in ".", "?" or "…". */
export function asSentence(text: string): string {
  return /[.?…]$/.test(text) ? text : `${text}.`;
}

/** An audio input the page can list: what enumerateDevices gives for one, less the "default" entry. */
export interface InputDevice { deviceId: string; label: string }

/** The device's own name, or its place in the list when it has none. */
function deviceName(device: InputDevice, index: number): string {
  return device.label || `Microphone ${index + 1}`;
}

/**
 * The microphone in use, by name: "System default" for none chosen, the device's name (or "Microphone 2" by its place
 * in the list, when it has none), or "Microphone not connected" for a chosen one the list doesn't hold. `devices` is
 * null until the page has listed them, and a chosen microphone is then only "Microphone": it has no name to give yet,
 * and can't be called missing before anyone has looked.
 */
export function microphoneName(id: string | null, devices: readonly InputDevice[] | null): string {
  if (id === null) return "System default";
  if (devices === null) return "Microphone";
  const place = devices.findIndex((device) => device.deviceId === id);
  return place === -1 ? "Microphone not connected" : deviceName(devices[place]!, place);
}

/**
 * The microphone's pop-up menu: "System default" (value ""), then each device, named as microphoneName names it,
 * with the one in use checked. A chosen microphone that isn't connected leaves everything unchecked. Before the devices
 * are listed (`devices` null), the menu holds System default alone.
 */
export function microphoneOptions(id: string | null, devices: readonly InputDevice[] | null): PickOption[] {
  return [
    { label: "System default", value: "", checked: id === null },
    ...(devices ?? []).map((device, place) => ({ label: deviceName(device, place), value: device.deviceId, checked: device.deviceId === id })),
  ];
}

// The keys and their names are shared with the capsule, whose listening card names the key too.
export { cursorKeyName };

/** The dictation key menu's last choice: a shortcut of the person's own, which they then type. */
export const CUSTOM_SHORTCUT = "Custom shortcut…";

/** The dictation key's pop-up menu, with the key in use checked: the four keys, then a shortcut of the person's own. */
export function cursorKeyOptions(chosen: DictationKey): PickOption[] {
  return [
    ...CURSOR_KEYS.map(({ key, name }) => ({ label: name, value: key, checked: key === chosen })),
    { label: CUSTOM_SHORTCUT, value: "custom", checked: chosen === "custom" },
  ];
}

/** The dictation key's button: the key's name, or its menu's Custom shortcut… (the shortcut's keys are on the next row). */
export const dictationKeyName = (key: DictationKey): string => (key === "custom" ? CUSTOM_SHORTCUT : cursorKeyName(key));

/** The "Dictate into any app" switch's description: how it works, in one sentence. */
export const CURSOR_DICTATION_DESCRIPTION = "Tap the key to start and again to finish, or press Esc to cancel. The words go where the cursor is.";
/** The same, while a shortcut of the person's own starts and ends a dictation. */
export const CURSOR_SHORTCUT_DICTATION_DESCRIPTION = "Press the shortcut to start and again to finish, or press Esc to cancel. The words go where the cursor is.";

/** The switch's description for the key in use. */
export const cursorDictationDescription = (key: DictationKey): string =>
  key === "custom" ? CURSOR_SHORTCUT_DICTATION_DESCRIPTION : CURSOR_DICTATION_DESCRIPTION;

/** The row of a shortcut of the person's own: its label, and what it says. */
export const CURSOR_SHORTCUT_LABEL = "Shortcut";
export const CURSOR_SHORTCUT_DESCRIPTION = "Click it to change it.";
/** The shortcut field's keys before one is typed, which it shows only for the moment it starts recording. */
export const CURSOR_SHORTCUT_NONE = "None";

/**
 * The library log's switch: the person speaking ("I"), and where the words go. It says what the app does today: the agent can read
 * raw/ (the evening review's own reading of the day file is a later step, so it isn't promised). Forgetting and the git rule can't
 * reach what a sync tool has copied, which it says plainly once there is a day file for one to copy.
 */
export const DICTATION_LOG_LABEL = "Keep what I dictate in the library";
const DICTATION_LOG_DESCRIPTION = "Each dictation is also written to raw/dictations/ in the library, one file a day, kept out of git, where your agent can read it.";
const DICTATION_LOG_SYNC = "Copies made by sync tools such as Obsidian Sync or iCloud are outside this: a dictation you forget may stay in them.";

/** The library log's description: what it does, and with the log on, what forgetting can't reach. */
export function dictationLogLine(on: boolean): string {
  return on ? `${DICTATION_LOG_DESCRIPTION} ${DICTATION_LOG_SYNC}` : DICTATION_LOG_DESCRIPTION;
}

/** The Never kept group's note: a skipped app or site still gets the words but keeps none of them. */
export const SKIP_NOTE = "What you dictate there still goes in, but is never kept.";

/**
 * What a line of a skip list holds, under its field. A site can be told only where the browser says which page is open (front-app.ts:
 * Safari and the Chromium set); elsewhere the dictation is kept (cursor-policy.ts), and the line says so rather than promise more.
 */
export const SKIP_APPS_HELP = "Add an app by its bundle id, such as com.apple.Passwords.";
export const SKIP_SITES_HELP = "Add a website by its address, such as example.com. Safari and Chrome-based browsers say which site is open. Other browsers can't, so there a dictation is kept.";

/**
 * The apps a skip list comes with, by the name a person knows them by (DEFAULT_SKIP_APPS, in lower case as the privacy rule compares them).
 * Enpass has shipped under two ids, and the summary names it once. Any other app shows as the last part of its bundle id.
 */
const SKIP_APP_NAMES: Readonly<Record<string, string>> = {
  "com.1password.1password": "1Password",
  "com.agilebits.onepassword7": "1Password 7",
  "com.bitwarden.desktop": "Bitwarden",
  "com.apple.keychainaccess": "Keychain Access",
  "com.apple.passwords": "Passwords",
  "org.keepassxc.keepassxc": "KeePassXC",
  "com.lastpass.lastpass": "LastPass",
  "com.dashlane.dashlane": "Dashlane",
  "com.enpass.enpass": "Enpass",
  "in.sinew.enpass-desktop": "Enpass",
};

/** How many names a skip list's row shows before it counts the rest. */
const SUMMARY_NAMES = 3;

/** `names` once each, as a row says them: "None", "1Password, Bitwarden and Passwords", or the first three "and 6 more". */
function namesLine(names: readonly string[]): string {
  const once = [...new Set(names)];
  if (once.length === 0) return "None";
  if (once.length > SUMMARY_NAMES) return `${once.slice(0, SUMMARY_NAMES).join(", ")} and ${once.length - SUMMARY_NAMES} more`;
  if (once.length === 1) return once[0]!;
  return `${once.slice(0, -1).join(", ")} and ${once.at(-1)!}`;
}

/** What the apps' row says of the list the library keeps: the apps by name, not by bundle id, as a person knows them. */
export function skipAppsSummary(ids: readonly string[]): string {
  return namesLine(ids.map((id) => SKIP_APP_NAMES[id.toLowerCase()] ?? id.split(".").at(-1)!));
}

/** What the sites' row says of the list the library keeps, and where it holds: a promise of the row's own, as the field with its full reason may be shut. */
export const skipSitesSummary = (sites: readonly string[]): string => (sites.length ? `${namesLine(sites)}, in Safari and Chrome-based browsers` : namesLine(sites));

/** The Dictation pane when the history is empty: the one line, and how to start, which the switch above it changes. */
export const DICTATIONS_EMPTY = "Nothing dictated yet.";
export const dictationsStart = (enabled: boolean, key: DictationKey = "right-option"): string => {
  const start = key === "custom" ? "press the shortcut" : "tap the key";
  return `${enabled ? `${start[0]!.toUpperCase()}${start.slice(1)} and speak.` : `Turn it on above, ${start} and speak.`} What you say shows here.`;
};

/** The heading over the Dictation pane's history. */
export const DICTATIONS_RECENT = "Recent";

/** Under a dictation whose words were not pasted: they were only copied, and Copy gives them again. */
export const DICTATION_NOT_INSERTED = "These words didn't go in. Copy them to paste yourself.";

/** The title of the Notice for a Delete the history refused; main's message says what is safe and the one fix. */
export const DICTATION_NOT_DELETED = "That dictation couldn't be deleted.";

/** The body of that Notice: what is safe, and the one fix. Defined in shared/ipc.ts, as main sends it too; re-exported for the pane. */
export { DELETE_FAILED_BODY } from "../../shared/ipc.ts";

/** Under the list, when the history holds more than it lists: how many older dictations there are, and that they are kept. */
export const olderDictationsLine = (older: number): string =>
  `${older === 1 ? "1 older dictation is" : `${older} older dictations are`} kept on this Mac.`;

/** The button that lists another page of older dictations. */
export const SHOW_MORE_DICTATIONS = `Show ${DICTATION_PAGE} more`;

/** The Notice for a Copy the clipboard refused. Defined in shared/ipc.ts, as the menu tells it too; re-exported for the pane. */
export { DICTATION_NOT_COPIED, DICTATION_NOT_COPIED_BODY } from "../../shared/ipc.ts";

/**
 * When a dictation was said, in this Mac's time: "09:05" today, "Yesterday 23:59", "3 Nov 14:03" before that, and with the year
 * when it was not this year. A time that can't be read is nothing at all.
 */
export function dictationWhen(at: string, now: Date): string {
  const moment = new Date(at);
  if (Number.isNaN(moment.getTime())) return "";
  const time = `${twoDigits(moment.getHours())}:${twoDigits(moment.getMinutes())}`;
  const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(moment, now)) return time;
  if (sameDay(moment, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return `Yesterday ${time}`;
  const year = moment.getFullYear() === now.getFullYear() ? "" : ` ${moment.getFullYear()}`;
  return `${moment.getDate()} ${MONTHS[moment.getMonth()]}${year} ${time}`;
}

/** Where a dictation went: the app, and its window's title, or else the page's site, when it has either. */
export function dictationPlace({ app, title, site }: { app: string; title: string | null; site: string | null }): { app: string; detail: string | null } {
  return { app: app || "An app Avanzel couldn't see", detail: title || site || null };
}

/** The key row's description: a tap on its own is what counts. */
export const CURSOR_KEY_DESCRIPTION = "Tap it on its own. Used with another key, it does nothing.";

/** "a", "a and b", "a, b and c". */
const listed = (items: readonly string[]): string =>
  items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/**
 * The status line under the dictation switch, from what macOS has granted, and the label of the button that fixes it (none when
 * nothing needs fixing, or when nothing can: a Mac without the helper). It says which permissions are missing and why Avanzel wants
 * each: the microphone always, Input Monitoring only while a modifier key is tapped (a shortcut of the person's own needs none), and
 * Accessibility. The fix is Allow microphone while macOS hasn't asked about it, as macOS then asks itself; else Open System Settings.
 */
export function cursorStatus(state: DictationPermissionState, key: DictationKey = "right-option"): { line: string; fix: string | null } {
  if (!state.available) return { line: "Dictating into any app isn't available on this Mac.", fix: null };
  const listens = key !== "custom";
  const needs = [
    ...(state.microphone !== "granted" ? ["the microphone to hear you"] : []),
    ...(listens && !state.inputMonitoring ? ["Input Monitoring to see the key"] : []),
    ...(!state.accessibility ? ["Accessibility to paste for you"] : []),
  ];
  if (needs.length > 0) {
    return { line: `Avanzel needs ${listed(needs)}.`, fix: state.microphone === "not-determined" ? "Allow microphone" : "Open System Settings" };
  }
  return { line: listens ? "Avanzel can hear you, see the key and paste for you." : "Avanzel can hear you and paste for you.", fix: null };
}

/**
 * The Notice over a dictation that is on but can't work yet: what happened, and (its body, after `cursorStatus`'s line) what is safe.
 * Its button is the fix. Settings asks again when it has the focus back, and the helper then starts hearing the key, so no relaunch is needed.
 */
export const DICTATION_BLOCKED = "Dictating into any app can't work yet.";
export const DICTATION_BLOCKED_SAFE = "It stays on, and works once macOS allows it.";
/** The Notice of a dictation shortcut that doesn't work: what is safe, and its fix, which records another. */
export const CURSOR_SHORTCUT_SAFE = "Your other shortcuts still work.";
export const CHANGE_SHORTCUT = "Change shortcut";

/** The speech model row's description for a model the engine doesn't run: no name or languages, which its Notice says can't be used. */
export const SPEECH_MODEL_DESCRIPTION = "Turns your voice into text on this Mac. Nothing is sent anywhere.";

/**
 * The Dictionary row's description: how a line is written, and that the heard-as entry is the sure way. A name whose sound is
 * short (Priya) is matched only by its heard-as entry; the engine's sound-alike match leaves it alone.
 */
export const DICTIONARY_DESCRIPTION =
  "Add one at a time. Write a name the way it should appear. To fix a word the microphone gets wrong, add what it hears after an " +
  "equals sign: Ollama = Alema, Polymer. Short names such as Priya, and names with accents, are corrected only with an equals " +
  "entry. The names are also given to your filing agent.";

/**
 * Each speech model the engine runs as Settings → Voice tells it: its name, so a person knows which one hears them, the languages it
 * hears in short (the choice's options) and in full (the speech model row). The engine has no such fields, so they are decided here:
 * test/settings-copy.test.ts fails for a model the engine gains until it is added.
 */
export const SPEECH_MODEL_COPY: Readonly<Record<string, { name: string; maker: string; languages: string; hears: string }>> = {
  "nemo-parakeet-tdt-0.6b-v3": {
    name: "Parakeet TDT 0.6B v3",
    maker: "NVIDIA",
    languages: "25 European languages",
    hears: "in 25 European languages including English, Ukrainian and Russian",
  },
  "moondream-parakeet-ultra-0.6b": {
    name: "Parakeet Ultra 0.6B",
    maker: "Moondream",
    languages: "25 European languages",
    hears: "in 25 European languages including English, Ukrainian and Russian",
  },
  "nemo-parakeet-tdt-0.6b-v2": { name: "Parakeet TDT 0.6B v2", maker: "NVIDIA", languages: "English only", hears: "in English only" },
  "tinyasr-en-ru-uk": {
    name: "TinyASR",
    maker: "Telegram",
    languages: "English, Russian and Ukrainian",
    hears: "in English, Russian and Ukrainian",
  },
};

/** A speech model by its maker's name for it ("Parakeet TDT 0.6B v2"); one not added yet goes by the engine's (the test catches that). */
export const speechModelName = (id: string): string => SPEECH_MODEL_COPY[id]?.name ?? id;

/**
 * A speech model as Settings → Voice's choice offers it: its name, the languages it hears, and what it takes on disk, and that
 * choosing it downloads it when this Mac doesn't have it ("Parakeet TDT 0.6B v2: English only, 661 MB to download"). Whole megabytes, as the
 * download counts them.
 */
export function speechModelOption(info: SpeechModelInfo): string {
  const copy = SPEECH_MODEL_COPY[info.id];
  const name = copy ? `${copy.name}: ${copy.languages}` : info.id;
  if (info.bytes <= 0) return name;
  const size = `${Math.round(info.bytes / 1e6)} MB`;
  return info.onThisMac ? `${name}, ${size}` : `${name}, ${size} to download`;
}

/**
 * The Listening group's note, under the choice of model: why someone would choose, TinyASR only where the choice offers it. That a
 * download stops nothing is the download's row's to say.
 */
export function speechChoiceNote(models: readonly SpeechModelInfo[]): string {
  const english = "A model that hears English only never writes your words in another alphabet.";
  if (!models.some(({ id }) => id === "tinyasr-en-ru-uk")) return english;
  return `${english} TinyASR is new: it uses much less energy and memory, and may mishear more. It is made for one person speaking, so calls go on with a Parakeet model when this Mac has one.`;
}

/** The download row of a chosen speech model: which one downloads, and that dictation isn't stopped by it. */
export const speechSwitchLine = (id: string): string =>
  `${speechModelName(id)} downloads while Avanzel goes on hearing with the model in use.`;

/**
 * The Notice for a chosen speech model whose download stopped: why, in the download's own words, that the model in use goes on
 * hearing, and what Try again does (it continues from the part kept, when one was).
 */
export function speechSwitchFailedProblem(message: string, resumable: boolean): { title: string; body: string } {
  const tryAgain = resumable ? "continues where it stopped" : "downloads it again";
  return {
    title: "The new speech model didn't finish downloading.",
    body: [ownLine(message), `Avanzel goes on hearing with the model in use, and Try again ${tryAgain}.`].filter(Boolean).join(" "),
  };
}

/**
 * The speech model row's description, true of the library's own [voice] settings (SettingsSnapshot.voice): the model in use by
 * name, with the languages it hears; and for a command, only that it is the library's command, since it can hear any language
 * and send the voice anywhere. A model the engine doesn't run keeps the general line: the Notice under the row says its settings
 * can't be used.
 */
export function speechModelLine(voice: SettingsSnapshot["voice"]): string {
  if (voice.backend === "command") return "Turns your voice into text with the command in this library's settings.";
  const copy = SPEECH_MODEL_COPY[voice.model];
  if (!copy) return SPEECH_MODEL_DESCRIPTION;
  // One model hears everything, calls too, unless the engine hears calls with another: then the row says which hears what.
  if (voice.callModel !== voice.model) {
    return `${copy.maker} ${copy.name} turns your dictation, notes and questions into text, ${copy.hears}. ${speechModelName(voice.callModel)} does it for calls. Both run on this Mac, and nothing is sent anywhere.`;
  }
  return `${copy.maker} ${copy.name} turns your voice into text on this Mac, ${copy.hears}. Nothing is sent anywhere.`;
}

/**
 * What Privacy says leaves this Mac: the voice stays unless the library's own settings hand it to a command, which can send it
 * anywhere, and then the pane says where it goes. The words, and any screen captured with a comment, go to the agent. While the
 * owner's other agents are let in (`agentAccess`), it says they can read the library and that what they read goes to their providers.
 */
export function leavesThisMacLine(voice: Pick<SettingsSnapshot["voice"], "backend" | "model">, agentAccess = false): string {
  const where = voice.backend === "command" ? "Your voice goes to the command in this library's settings." : "Your voice never leaves this Mac.";
  // While other agents are let in, the words don't go only to the agent chosen.
  const line = `${where} Your words, and any screen you capture with a comment, go ${agentAccess ? "" : "only "}to the agent you chose, the same way your code already does.`;
  return agentAccess
    ? `${line} The agents you connect under Agents can read your library, unfiled captures and call notes included, and what they read goes to their providers.`
    : line;
}

/** Settings → Agents' switch that files the library's thoughts with Avanzel's own model (`file_harness = "librarian"`). */
export const OWN_MODEL_SWITCH = "File with Avanzel's own model";

/**
 * What that switch says under its label, by the library's `file_harness`: what the model does; or, while config.toml names another
 * agent to file with, set by hand, that this agent files now, and that turning the switch on files with the model in its place.
 */
export function ownModelLine(fileHarness: string, canTurnOn = true): string {
  if (fileHarness === "" || fileHarness === OWN_LIBRARIAN.harness) {
    const what =
      "A small model made only for filing, which runs on this Mac. It files each thought as it comes, and in the evening review. Everything else, such as asking and the weekly review, stays with your agent.";
    // A switch that can't be turned on yet says why: a disabled switch is skipped by the keyboard, so this line is all there is.
    return canTurnOn || fileHarness !== "" ? what : `${what} Download it below to turn this on.`;
  }
  return `Your library files with ${harnessName(fileHarness)}, as its config.toml says. Turn this on to file with Avanzel's own model in its place.`;
}

/**
 * Under the Notice of a switch that is on while its model can't run (`hostedModelProblem` is its title): what is safe meanwhile,
 * and the way out that is always there, which is the switch itself.
 */
export const OWN_MODEL_STOPPED = "Filing stops until the model can run on this Mac, or until you turn this off. Your thoughts wait in the inbox.";

/** Settings → Agents' "Your other agents": what letting them in does. */
export const OTHER_AGENTS_NOTE =
  "Claude Code, Codex, Cursor and others can look things up in your library and leave notes for the librarian. What they search and read is noted in your library's .avanzel/use folder, on this Mac only.";

/** Under the switch "Let your other agents use this library": what they can do, and what they can't. */
export const OTHER_AGENTS_SWITCH =
  "They can read your library the way Ask does, and leave notes in your inbox for the librarian to file. They can't change or delete anything themselves: the librarian decides what to file.";

/**
 * Under the clients' rows, the row that teaches them: its label, and what Copy instructions puts on the clipboard and where it goes.
 * An agent weighs its own instructions above anything a server tells it, so this is what makes it read and write without being asked.
 */
export const AGENT_BRIEF_LABEL = "Teach them to use it";
export const AGENT_BRIEF_NOTE =
  "Paste this into your agent's instructions, such as CLAUDE.md or AGENTS.md. It tells the agent to read a project's context before it works, and to save decisions as they are made. You confirm each decision in Library.";

/** The Notice when Add to Claude Code failed. */
export const CLAUDE_CODE_NOT_ADDED = "Avanzel couldn't be added to Claude Code.";

/**
 * Under CLAUDE_CODE_NOT_ADDED: what happened, what is safe, and the one fix that fits, as its button's label. Claude Code not installed
 * is fixed by installing it (its install command); anything else by running the command by hand, in Terminal.
 */
export function claudeCodeNotAdded(problem: { kind: "missing" } | { kind: "failed"; detail: string }): { body: string; fix: string } {
  return problem.kind === "missing"
    ? { body: "Claude Code isn't installed on this Mac. Nothing in your library changed. Install it, then add Avanzel again.", fix: "Copy install command" }
    : { body: `${problem.detail} Nothing in your library changed. Paste it into Terminal to add Avanzel by hand.`, fix: "Copy command for Terminal" };
}

/** What a client's row says: where its setup goes. */
export function mcpClientDescription(where: string): string {
  return `Paste this into ${where}.`;
}

/** The days a weekly review runs on, from Sunday: as a schedule writes each one ("sun"), and by its name. */
export const DAYS: readonly { value: string; label: string }[] = [
  { value: "sun", label: "Sunday" },
  { value: "mon", label: "Monday" },
  { value: "tue", label: "Tuesday" },
  { value: "wed", label: "Wednesday" },
  { value: "thu", label: "Thursday" },
  { value: "fri", label: "Friday" },
  { value: "sat", label: "Saturday" },
];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Two digits, as a clock shows hours and minutes. */
const twoDigits = (n: number) => String(n).padStart(2, "0");

/**
 * A review's schedule as its editor holds it: how often, the day, and the time. `schedule` is as main sends it ("daily
 * 21:00", "weekly sun 18:00"). A daily one's day is Sunday, the day it runs on if it is made weekly.
 */
export function scheduleParts(schedule: string): { every: "daily" | "weekly"; day: string; time: string } {
  const [every, ...rest] = schedule.trim().split(/\s+/);
  if (every === "weekly") return { every: "weekly", day: rest[0] ?? "sun", time: rest[1] ?? "" };
  return { every: "daily", day: "sun", time: rest[0] ?? "" };
}

/** The schedule a review's Save writes, as main reads it: "daily 07:30", "weekly mon 07:30". */
export function scheduleText(every: "daily" | "weekly", day: string, time: string): string {
  return every === "weekly" ? `weekly ${day} ${time}` : `daily ${time}`;
}

/** A daily schedule as main sends it, with its time: "daily 21:00". */
const DAILY = /^daily (\d\d:\d\d)$/;

/** When a review runs, as its row says it: "Every day at 21:00", "Sundays at 18:00". Any other schedule stays as given. */
export function whenLine(schedule: string): string {
  const daily = DAILY.exec(schedule);
  if (daily) return `Every day at ${daily[1]}`;
  const weekly = /^weekly (\w+) (\d\d:\d\d)$/.exec(schedule);
  const day = DAYS.find((each) => each.value === weekly?.[1]);
  return weekly && day ? `${day.label}s at ${weekly[2]}` : schedule;
}

/**
 * The description of General's "File each thought", from the library's evening review (null when it has none). Tonight
 * says when the review files only while it is on: at its time when it runs daily, or by its schedule as the Reviews pane
 * words it. While it is off, or missing, new thoughts wait in the inbox until it runs.
 */
export function fileModeLine(evening: Pick<TaskInfo, "schedule" | "enabled"> | null): string {
  const now = "Right away uses your agent now.";
  if (!evening?.enabled) return `${now} Tonight keeps new thoughts in the inbox until the evening review runs.`;
  const daily = DAILY.exec(evening.schedule);
  return daily
    ? `${now} Tonight waits for the evening review at ${daily[1]}.`
    : `${now} Tonight waits for the evening review, ${whenLine(evening.schedule)}.`;
}

/** The local midnight that starts `date`'s day. */
const midnight = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/**
 * When something past happened, as a sentence goes on: "today at 21:00", "yesterday at 21:00", "on Sunday at 21:00" for a day in
 * the last 6, "on 2 Oct at 21:00" before that ("on 30 Dec 2025 at 21:00" in another year). Formatted by hand, never with
 * toLocale*, so tests don't depend on locale.
 */
function pastWhen(then: Date, now: Date): string {
  const at = `at ${twoDigits(then.getHours())}:${twoDigits(then.getMinutes())}`;
  // Whole days between the two calendar days: a day that changes the clock is an hour short or long, which rounds away.
  const daysAgo = Math.round((midnight(now) - midnight(then)) / 86_400_000);
  if (daysAgo === 0) return `today ${at}`;
  if (daysAgo === 1) return `yesterday ${at}`;
  if (daysAgo > 1 && daysAgo < 7) return `on ${DAYS[then.getDay()]!.label} ${at}`;
  const year = then.getFullYear() === now.getFullYear() ? "" : ` ${then.getFullYear()}`;
  return `on ${then.getDate()} ${MONTHS[then.getMonth()]}${year} ${at}`;
}

/** "Running now…", "Not run yet.", or "Last run today at 21:00." and the rest of `pastWhen`'s ways of saying when. */
export function lastRunLine(task: Pick<TaskInfo, "running" | "lastRun">, now: Date): string {
  if (task.running) return "Running now…";
  if (!task.lastRun) return "Not run yet.";
  return `Last run ${pastWhen(new Date(task.lastRun), now)}.`;
}

/** The Updates row's name, in General: Avanzel and the version that runs, "Avanzel 0.2.0". */
export const versionLabel = (version: string): string => `Avanzel ${version}`;

/** An update that has downloaded: "Avanzel 0.3.1 is ready." */
export const updateReadyLine = (version: string): string => `Avanzel ${version} is ready.`;

/** What a restart to update waits for, as the line says it ends. A call's is the notes, as Stop taking notes ends them, not the call. */
const UPDATE_WAITS: Readonly<Record<UpdateWait, string>> = {
  recording: "the recording ends",
  transcription: "the recording is transcribed",
  filing: "the filing ends",
  call: "it stops taking notes on the call",
  answer: "the answer comes",
  save: "the answer is saved",
  review: "the review ends",
};

/** A restart to update asked for while something is in progress: it comes once that ends, and cuts nothing short. */
export const updateWaitLine = (wait: UpdateWait): string => `Avanzel restarts once ${UPDATE_WAITS[wait]}. Nothing is lost.`;

/** The button that calls off a restart to update that waits, leaving the update ready: as macOS defers its own updates. */
export const UPDATE_NOT_NOW = "Not now";

/** A restart to update that has begun. */
export const UPDATE_RESTARTING = "Restarting…";

/** What the panel's foot says of an update that is ready: that it is, what its restart waits for, or that the restart has begun. */
export function updateReadyState(status: Extract<UpdateStatus, { kind: "ready" }>): string {
  if (status.restarting) return UPDATE_RESTARTING;
  return status.waitingFor ? updateWaitLine(status.waitingFor) : updateReadyLine(status.version);
}

/**
 * The Updates row's line, under the version: what Avanzel's update is doing (`UpdateStatus`). A problem says what failed, then that the
 * next automatic check tries again, while Avanzel looks by itself (`automatic`, AppSettings.checkForUpdates); without, that nothing changed.
 */
export function updateLine(update: UpdateSnapshot, automatic: boolean, now: Date): string {
  const status = update.status;
  switch (status.kind) {
    case "off":
      return "This build doesn't check for updates.";
    case "idle":
      return "Not checked yet.";
    case "checking":
      return "Checking for updates…";
    case "current":
      return update.checkedAt ? `Up to date. Checked ${pastWhen(new Date(update.checkedAt), now)}.` : "Up to date.";
    case "downloading":
      return `Downloading Avanzel ${status.version}…`;
    case "ready":
      return status.restarting || status.waitingFor ? updateReadyState(status) : `${updateReadyLine(status.version)} It installs when you quit Avanzel.`;
    case "problem": {
      const failed = status.stage === "check" ? "check for updates" : status.stage === "download" ? "download the update" : "install the update";
      return `Avanzel couldn't ${failed}. ${automatic ? "It will try again later." : "Nothing has changed."}`;
    }
  }
}

/** HH:MM with an hour under 24 and minutes under 60, as parseSchedule takes it, zero-padded ("7:30" → "07:30"); else null. */
export function validTime(text: string): string | null {
  const time = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!time) return null;
  const hour = Number(time[1]);
  const minute = Number(time[2]);
  return hour < 24 && minute < 60 ? `${twoDigits(hour)}:${twoDigits(minute)}` : null;
}

/** Whether Avanzel runs reviews of `kind`: the evening review and the weekly review do, a custom one doesn't yet. */
const runsKind = (kind: string): boolean => kind === "evening-review" || kind === "review";

/**
 * The body of the Notice under a review whose save failed: main's reason, then only what is true of the review as the
 * snapshot stores it, which the switch above the Notice shows too (`task`; never the editor's draft). Main refuses with
 * noSuchReview when it lists no such review any more: its file, tasks/{id}.md, is missing or can't be used, so it
 * doesn't run. Any other refusal leaves that file as it was (saveTask writes a whole new file, then renames it), so the
 * review stays off when it is off, runs as last saved when it is on and of a kind Avanzel runs, and is otherwise a custom
 * review Avanzel doesn't run, whose file hasn't changed.
 */
export function failedSaveLine(task: Pick<TaskInfo, "id" | "enabled" | "kind">, reason: string): string {
  let now: string;
  if (reason === noSuchReview(task.id)) now = `Its file, tasks/${task.id}.md, is missing or can't be used, so it doesn't run.`;
  else if (!task.enabled) now = "It stays off, as last saved.";
  else if (runsKind(task.kind)) now = "It still runs as last saved.";
  else now = "Its file hasn't changed.";
  return `${asSentence(reason)} ${now}`;
}

/** What a review of `kind` does, under its switch. A kind Avanzel doesn't run (runsKind) is a custom one. */
export function kindLine(kind: string): string {
  if (!runsKind(kind)) return "Avanzel doesn't run custom reviews yet.";
  return kind === "evening-review" ? "Files anything still in the inbox and writes a short summary." : "Looks over the whole library and writes a report in reviews/.";
}

/**
 * An IPC rejection's message without Electron's "Error invoking remote method '…': " and the error's class name
 * ("AvanzelError: "), so it reads as main wrote it.
 */
export function remoteMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, "");
}

/** The title of the Notice for a change main refused: what happened. */
export const CHANGE_NOT_SAVED = "That change wasn't saved.";

/** What the Notice of a change that wasn't saved ends with: nothing was written, so the setting is what it was. */
export const SETTING_KEPT = "The setting keeps its old value.";

/**
 * What a refused permission (EACCES, EPERM) means, as a sentence, by the IPC channel of the call it refused. Each says what
 * that call was working at when the disk or macOS said no.
 */
const ACCESS_REFUSED: Readonly<Record<string, string>> = {
  "settings:set-app": "Avanzel can't write to its own settings.",
  // Choosing a library reads the folder, and makes the library in it, before it writes anything of Avanzel's own: the folder is
  // what the permission was refused for.
  "settings:choose-library": "Avanzel can't use that folder.",
  "settings:set-library": "Avanzel can't write to the library's settings.",
  "settings:save-task": "Avanzel can't write to the library's settings.", // a review is a file of the library
};

/** A refused permission of a call that writes no setting (a run, a check, a request, a download), or of one this table doesn't know. */
const FILE_REFUSED = "Avanzel was refused access to a file it needs.";

/** `message` without the file a system error names: ", open '/lib/.avanzel/config.toml.1.tmp'" or ", rename '/a.tmp' -> '/a'". */
const withoutFiles = (message: string): string => message.replace(/,\s+\w+\s+'[^']*'(?:\s+->\s+'[^']*')?/g, "");

/**
 * Why a call main refused was refused, in plain words, as a sentence. An IPC rejection arrives as "Error invoking remote
 * method 'settings:set-library': Error: EACCES: …". A disk that won't take a write is told by what it means: a refused
 * permission is told by the call that met it (ACCESS_REFUSED: the library's settings, Avanzel's own, the folder chosen), and
 * plainly (FILE_REFUSED) for any other call; a full disk and a read-only one are told as they are. Any other message is told as
 * an agent's line is (`ownLine`: no "Error:" label, a capital, a full stop) after its prefix, its error's class and the file a
 * system error names go (`remoteMessage`, `withoutFiles`). An error with nothing to say adds nothing.
 */
export function plainCause(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const message = remoteMessage(error);
  switch (/\b(EACCES|EPERM|ENOSPC|EROFS)\b/.exec(message)?.[1]) {
    case "ENOSPC":
      return "The disk is full.";
    case "EROFS":
      return "The disk is read-only.";
    case "EACCES":
    case "EPERM":
      return ACCESS_REFUSED[/^Error invoking remote method '([^']*)'/.exec(raw)?.[1] ?? ""] ?? FILE_REFUSED;
  }
  return ownLine(withoutFiles(message));
}

/** The body of the Notice of a change that wasn't saved: why (`plainCause`), and that the setting is as it was. */
export function notSavedLine(error: unknown): string {
  return [plainCause(error), SETTING_KEPT].filter(Boolean).join(" ");
}

/**
 * The Notice for a call main refused. A change that saves a setting (no `title`) is headed CHANGE_NOT_SAVED, and its body says why
 * and what the setting keeps. Any other call, such as a check or a run, saves nothing, so it has a title of its own, what didn't
 * happen, and its body tells only why.
 */
export function refusedCall(error: unknown, title?: string): { title: string; body: string } {
  return title === undefined ? { title: CHANGE_NOT_SAVED, body: notSavedLine(error) } : { title, body: plainCause(error) };
}

/** The title of the Notice for a review that Run now couldn't start. */
export const reviewNotStarted = (review: string): string => `${review} didn't start.`;

/** The title of the Notice for an agent whose Check was refused. */
export const agentNotChecked = (agent: string): string => `${agent} couldn't be checked.`;

/** The title of the Notice for the checks the Agents pane makes as it opens, which are of every agent. */
export const AGENTS_NOT_CHECKED = "The agents couldn't be checked.";

/** The title of the Notice for an Allow… that macOS could not be asked. */
export const PERMISSION_NOT_ASKED = "Avanzel couldn't ask macOS.";

/** The title of the Notice for a Download, or the Try again of one that failed, that did not start. */
export const DOWNLOAD_NOT_STARTED = "The download didn't start.";

/** The title of the Notice for a Check now, or the Try again of one that failed, that did not start. */
export const UPDATE_CHECK_NOT_STARTED = "The check for updates didn't start.";

/** The title of the Notice for a Restart to update that did not start. */
export const RESTART_NOT_STARTED = "Avanzel didn't restart.";

/** The title of the Notice for a Not now that didn't call off the restart that waits. */
export const RESTART_NOT_CALLED_OFF = "The restart wasn't called off.";

// ---------------------------------------------------------------- Your shelves (General)

/** The group's heading, and the sentence under it. */
export const SHELVES_LABEL = "Your shelves";
export const SHELVES_NOTE = "Shelves you add here are in your library's AGENTS.md, and the librarian files onto them.";
/** The row that stands in for the list while the owner has no shelf of their own. */
export const SHELVES_EMPTY = "None yet.";
export const ADD_SHELF = "Add shelf";
export const SAVE_SHELF = "Save shelf";
/** A shelf's row without a definition (a folder made by hand), and what adds one. */
export const NO_DEFINITION = "No definition yet";
export const ADD_DEFINITION = "Add definition";
/** The form's fields. */
export const SHELF_NAME_LABEL = "Name";
export const SHELF_FOLDER_LABEL = "Folder";
export const SHELF_DEFINITION_LABEL = "What belongs on it";
/** What the Folder field says while the name gives no folder to suggest (it has no letters or digits), and none is typed. */
export const FOLDER_HINT = "Type a folder name, such as projects.";

/** A folder's most characters, as the engine holds it (MAX_SHELF_FOLDER in shelves.ts); the renderer can't import the engine, so a test pins this to it. The name's and the definition's limits are the engine's to enforce, in its own words. */
export const MAX_SHELF_FOLDER = 40;

/** The form's and the rows' buttons. */
export const SHELF_CANCEL = "Cancel";
export const SHELF_EDIT = "Edit";
export const SHELF_REMOVE = "Remove";
/** Under the Name row of a form opened from a suggestion (Edit first): what Save does. */
export const SUGGESTED_SAVE_LINE = "Saving makes the shelf and moves the page it was suggested for onto it.";
/** Under the definition's field while a name is typed and it is empty. */
export const SAY_WHAT_BELONGS = "Say what belongs on it to save the shelf.";
/**
 * Under the Folder row of a folder made by hand whose name the folder rule refuses, after the rule's own first sentence (why): what is safe,
 * and the fix. It can't be given a definition until it is renamed.
 */
export const HAND_MADE_FOLDER_PROBLEM = "Its files stay where they are. Rename it in Finder, then add a definition.";

/**
 * Whether a row's Remove is offered: for a shelf of the owner's (it has a definition) that holds no page. A folder made by hand is no
 * shelf yet, and the engine has none to remove.
 */
export function canRemoveShelf(shelf: { definition: string; pages: number }): boolean {
  return shelf.definition !== "" && shelf.pages === 0;
}

/**
 * The remove question, over the Remove button of a shelf with no pages: its folder goes when it is `empty` (it holds nothing besides
 * .DS_Store and .localized), else it stays with what is in it.
 */
export const removeShelfQuestion = (name: string, empty: boolean): string =>
  empty ? `Remove the ${name} shelf? Its folder is empty, so nothing else changes.` : `Remove the ${name} shelf? Its folder keeps the files that aren't pages.`;

/** A shelf's row: what belongs on it (or that nothing is said), and how many pages it holds. */
export function shelfRowLine(definition: string, pages: number): string {
  return `${definition === "" ? NO_DEFINITION : definition} · ${pages} ${pages === 1 ? "page" : "pages"}`;
}

/**
 * The folder to suggest for a shelf name, as the engine's `suggestFolder` makes it: up to five of its words, in lowercase and joined by
 * dashes, in any language; Latin letters lose their accents. Empty when it has no letters or digits.
 */
export function folderHint(name: string): string {
  const plain = name.normalize("NFD").replace(/(\p{Script=Latin})\p{M}+/gu, "$1").normalize("NFC").toLowerCase();
  const words = (plain.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? []).slice(0, 5);
  return [...words.join("-")].slice(0, MAX_SHELF_FOLDER).join("").replace(/^-+|-+$/g, "");
}

/** What a folder name can't hold, as the engine's folder rule says (FORBIDDEN_IN_FOLDER in shelves.ts). */
const FORBIDDEN_IN_FOLDER = /[/\\:*?"<>|`[\]#^\p{Cc}\u2028\u2029]/u;
const folderKey = (folder: string): string => folder.normalize("NFC").toLowerCase();

/**
 * Why `folder` can't be a new shelf's folder, as the engine's `folderProblem` says it (null when it can); `taken` is the folders of the
 * owner's shelves. A test holds this equal to the engine's.
 */
export function folderProblemText(folder: string, taken: readonly string[]): string | null {
  if (folder === "") return "A shelf needs a folder name. Type one.";
  if (folder.startsWith(".")) return "A folder name can't start with a dot. Choose another folder name.";
  if (folder.trim() !== folder) return "A folder name can't start or end with a space. Remove the space.";
  const length = [...folder].length;
  if (length > MAX_SHELF_FOLDER) {
    return `A folder name can be at most ${MAX_SHELF_FOLDER} characters, and this one has ${length}. Choose a shorter folder name.`;
  }
  if (FORBIDDEN_IN_FOLDER.test(folder)) {
    return 'A folder name can\'t hold / \\ : * ? " < > | ` [ ] # ^ or a line break. Choose another folder name.';
  }
  const key = folderKey(folder);
  if (BUILT_IN_FOLDERS.includes(key)) return `${folder} is one of Avanzel's own shelves. Choose another folder name.`;
  if (SPECIAL_FOLDERS.includes(key)) return `${folder} is a folder Avanzel keeps for itself. Choose another folder name.`;
  if (taken.some((other) => folderKey(other) === key)) return `A shelf called ${folder} already exists. Choose another folder name.`;
  return null;
}

const BUILT_IN_FOLDERS: readonly string[] = [...SHELVES, "meetings"];
const SPECIAL_FOLDERS: readonly string[] = ["inbox", "raw", "reviews", "tasks"];

/**
 * Why a folder made by hand can't be a shelf, when the folder rule refuses its name (so the engine would refuse its shelf), else null: the
 * rule's own first sentence, which says why, then `HAND_MADE_FOLDER_PROBLEM`. The rule's "choose another folder name" is not this
 * folder's fix: it is renamed in Finder.
 */
export function handMadeFolderProblem(folder: string): string | null {
  const problem = folderProblemText(folder, []);
  if (problem === null) return null;
  const why = problem.slice(0, problem.indexOf(". ") + 1 || problem.length);
  return `${why} ${HAND_MADE_FOLDER_PROBLEM}`;
}

/** The line under the definition's field: it says what is missing once a name is typed, and says nothing before that. */
export function definitionLine(name: string, definition: string): string | undefined {
  return name.trim() !== "" && definition.trim() === "" ? SAY_WHAT_BELONGS : undefined;
}

/**
 * The line under the Folder field: the hint when the name has no letters or digits and no folder is typed, the folder's problem when
 * it has one, else none. Nothing is said before a name or a folder is typed.
 */
export function folderLine(name: string, folder: string, taken: readonly string[]): string | undefined {
  if (folder === "") return name.trim() === "" ? undefined : FOLDER_HINT;
  return folderProblemText(folder, taken) ?? undefined;
}

// ---------------------------------------------------------------- Learn this library (General → Your shelves)

/** The button under the shelves, and the offer's action: it shows what a study costs first. */
export const LEARN_LIBRARY = "Learn this library…";
/** The offer above the shelves, while the library has folders of the owner's own that no study learned. The panel's card says it too. */
export const STUDY_OFFER_TITLE = "This library has folders of its own.";
export const STUDY_OFFER_BODY = "Avanzel can study them and file the way you do. Nothing changes until you apply.";
/** Not now on Learn this library's offer, in Settings and in the panel's card alike: it puts the offer away in both. */
export const STUDY_OFFER_LATER = "Not now";
/**
 * The confirm's line: what a study reads and how many runs of the library's agent it takes, before it starts. `agent` is the agent's name
 * as people know it ("Claude Code"), or null when none is chosen yet.
 */
export const studyCostLine = (p: StudyPreview, agent: string | null): string =>
  `${agent ?? "Avanzel's agent"} reads up to ${p.notes} ${p.notes === 1 ? "note" : "notes"} in ${p.folders} ${p.folders === 1 ? "folder" : "folders"}, in ${p.steps} ${p.steps === 1 ? "run" : "runs"}, one folder at a time, and proposes how to file into them. Nothing changes until you apply.`;
export const START_STUDY = "Start study";
/** Start study, for a study that stopped part way or paused on a failed run: it goes on from where it was. */
export const RESUME_STUDY = "Go on with the study";
/** A paused study's other way on: it forgets what was studied so far and begins again. */
export const START_OVER = "Start over";
/**
 * How far a running study is: the folder it studies, or the last step, which puts the proposal together. Before its first step it
 * has no steps yet, and is getting ready.
 */
export const studyRunningLine = (s: { done: number; steps: number; current: string }): string =>
  s.steps === 0 ? "Getting the study ready…" : s.current ? `Studying ${s.current}, ${s.done + 1} of ${s.steps}.` : `Putting it together, ${s.done + 1} of ${s.steps}.`;
/** The running row's bar, for VoiceOver, and its Stop. */
export const STUDY_PROGRESS_LABEL = "Studying the library";
export const STUDY_STOP = "Stop";
/** What a refused preview or start says it didn't do (the window's Notice tells why). */
export const STUDY_NOT_STARTED = "The study didn't start.";
/** The panel's card once a study is ready for review. */
export const STUDY_READY_TITLE = "The study is ready.";
/** The review screen: what it is for, each folder's parts, the house style, and its two buttons. */
export const STUDY_REVIEW_NOTE = "Check what Avanzel learned. Turn off a folder to leave it alone. Nothing changes until you apply.";
export const FILE_HERE = "File here";
export const STUDY_MAP_LABEL = "Map";
/** Each folder's controls, named with the folder, as each repeats once per folder and a group doesn't name its rows. */
export const fileHereLabel = (name: string): string => `${FILE_HERE}: ${name}`;
export const definitionLabel = (name: string): string => `What belongs on ${name}`;
export const mapLabel = (name: string): string => `${STUDY_MAP_LABEL} of ${name}`;
export const NOT_STUDIED = "Not studied. Its notes couldn't be read this time. Start a new study to try again.";
export const LOW_CONFIDENCE = "Avanzel isn't sure about this folder.";
export const HOUSE_STYLE_LABEL = "How this library is written";
export const CURRENT_STYLE_LABEL = "The style in use now";
/** Under the house style on the review screen, when the library's AGENTS.md is the owner's own: Apply writes no style into it. */
export const STYLE_IN_SETTINGS =
  "Your AGENTS.md is your own, so the style is kept in Avanzel's settings and given to the agent with each filing.";
export const APPLY_STUDY = "Apply";
export const DISCARD_STUDY = "Discard";
/** Discard's question: what the study learned can't be had back but by studying again. */
export const DISCARD_STUDY_QUESTION = "Discard what the study learned?";
/** The house style's editor under the shelves, once there is one: Save (Edit and Remove are the shelves' own words), and Remove's question. */
export const HOUSE_STYLE_SAVE = "Save";
export const REMOVE_HOUSE_STYLE_QUESTION = "Remove the house style?";
/** Settings → General → Tags: the list agents choose from (`tags.md`), the tags held for the owner, and starting a list. */
export const TAGS_LABEL = "Tags";
export const TAGS_NOTE = "Agents choose tags from your library's tags.md. A tag not on it is held here until you accept it, or three pages carry it.";
export const NO_TAG_LIST_LABEL = "No tag list yet";
export const NO_TAG_LIST_LINE = "Without one, each agent invents tags. Start a list from the tags your pages share; you can edit it in tags.md.";
export const START_TAG_LIST = "Start a list";
export const TAGS_WAITING_NONE = "No tags waiting.";
export const ACCEPT_TAG = "Accept";
export const DROP_TAG = "Drop";
export const tagListLine = (tags: number): string => (tags === 1 ? "1 tag in tags.md. Edit the file to change it." : `${tags} tags in tags.md. Edit the file to change it.`);
/** A held tag's row: the pages that carried it, by name, at most four named. */
export function heldTagLine(pages: readonly string[]): string {
  if (pages.length === 0) return "Used by no page yet.";
  const shown = pages.slice(0, 4).join(", ");
  const rest = pages.length - Math.min(pages.length, 4);
  const count = pages.length === 1 ? "Used by 1 page" : `Used by ${pages.length} pages`;
  return `${count}: ${shown}${rest > 0 ? ` and ${rest} more` : ""}.`;
}
/** A study that paused on a failed run: its Notice's body, under the engine's words, with Go on with the study. */
export const STUDY_FAILED_SAFE = "Nothing in your library changed. What was studied so far is kept.";
/**
 * A folder of the owner's that holds notes under the name of one of Avanzel's own shelves (`StudyProposal.clashes`): what happened, then
 * what is safe and the fix (`CLASH_BODY`).
 */
export const clashLine = (folder: string): string => `Your ${folder} folder has the name of Avanzel's own ${folder}.`;
export const CLASH_BODY = "Its notes stay where they are and weren't studied. Rename the folder to have them studied.";

/**
 * What Settings → General says on its Voices row: what Avanzel does with voices and where they stay, who it knows, and how many voices
 * wait for a name in Library.
 */
export function voicesLine(voices: { named: number; unnamed: number }): string {
  const what = "After a one-to-one call, Avanzel names the person you spoke with by their voice. Voices stay on this Mac, never in your library.";
  const known =
    voices.named === 0 ? "Avanzel knows no one by voice yet." : `Avanzel knows ${voices.named} ${voices.named === 1 ? "person" : "people"} by voice.`;
  const waiting = voices.unnamed === 0 ? "" : ` ${voices.unnamed} ${voices.unnamed === 1 ? "voice waits" : "voices wait"} for a name in Library.`;
  return `${what} ${known}${waiting}`;
}
/** The Voices row's button, and the question it asks before every voice kept is forgotten. */
export const FORGET_VOICES = "Forget all voices…";
export const FORGET_VOICES_QUESTION = "Forget every voice Avanzel knows?";
export const FORGET_VOICES_VERB = "Forget";

/** A person's row under Voices: when Avanzel last heard them, "Last heard today" or "Last heard 1 December". */
export function lastHeardLine(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (at.toDateString() === now.toDateString()) return "Last heard today";
  return `Last heard ${at.toLocaleDateString("en-GB", { day: "numeric", month: "long", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) })}`;
}

/**
 * What a person's row says once they are renamed (`VoiceRenamed`): what changed (a join is two voices that are one person now), and what
 * became of the notes: the agent fixes the old name in their words, now or tonight; nothing, with no library open; or they still say it.
 */
export function renamedLine(renamed: VoiceRenamed, evening: boolean): string {
  const { from, to } = renamed;
  const done = renamed.joined ? `${from} and ${to} are one person now.` : `Renamed ${from} to ${to}.`;
  if (renamed.notes === "none") return done;
  if (renamed.notes === "failed") return `${done} Your notes still say ${from}, as the library couldn't be changed.`;
  return `${done} Your agent fixes the name in your notes${evening ? " tonight" : ""}.`;
}

/** What a person's row says when a rename changed nothing (someone else took the name meanwhile, say). */
export const RENAME_REFUSED = "That name couldn't be saved. Choose another.";

/** A person's Rename…, the field it opens, and its buttons. */
export const RENAME_PERSON = "Rename…";
export const PERSON_NAME_FIELD = "Their name";
export const RENAME_CANCEL = "Cancel";
export const RENAME_VERB = "Rename";
