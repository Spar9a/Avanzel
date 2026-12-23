// A call: notes from its transcript in parts, one meeting page, and a log line on the page of each person it names.
//
// A call is hard for a small model only because it is long, and most of what notes need is local. So the transcript is cut
// into parts of about 3,000 tokens; each part is read with one line on what the call has held so far, and the notes of the
// parts are then merged by the model, which reads only the notes. The model only makes the notes: which people have pages is
// a lookup by name, and their lines are written from the notes, so nobody is invented and a person the library does not know
// gets no page.

import { join } from "node:path";
import { language } from "./checks.ts";
import { jsonReply, type Chat } from "./chat.ts";
import { appendLog, indexLine, pageNames, readPage, slugOf, updatePage, writeText } from "./library.ts";
import { CALL_CONTEXT, CALL_MERGE, CALL_PART, CALL_RULES, type CallLanguage, type Page } from "./prompts.ts";
import { named } from "./search.ts";
import { D, dumps, isDict, iterate, LETTER, or, replaceAll, slice, split, splitlines, stem, str, strip, truthy } from "./py.ts";

type Note = Record<string, unknown>;

const PART_TOKENS = 3000;
const OVERLAP_LINES = 6;
const NOTE_KEYS = ["title", "summary", "decisions", "todos"] as const;

/** `dict.get(key, fallback)`. */
function get(note: Note, key: string, fallback: unknown = null): unknown {
  return Object.hasOwn(note, key) ? note[key] : fallback;
}

/** A rough count without a tokenizer: Cyrillic runs near two and a half characters a token, Latin near four. */
function tokens(text: string): number {
  const cyrillic = (text.match(/[Ѐ-ӿ]/gu) ?? []).length;
  return Math.trunc(cyrillic / 2.5 + (Array.from(text).length - cyrillic) / 4);
}

/** The transcript in parts of about `limit` tokens, each starting with the last lines of the one before. */
function partsOf(transcript: string, limit: number): string[] {
  const parts: string[] = [];
  let current: string[] = [];
  let size = 0;
  for (const line of splitlines(transcript).filter((each) => strip(each))) {
    const cost = tokens(line) + 2;
    if (current.length && size + cost > limit) {
      parts.push(current.join("\n\n"));
      current = current.slice(-OVERLAP_LINES); // a few lines again, so a sentence cut at the edge is read whole once
      size = current.reduce((total, kept) => total + tokens(kept) + 2, 0);
    }
    current.push(line);
    size += cost;
  }
  if (current.length) parts.push(current.join("\n\n"));
  return parts;
}

function unique(items: readonly string[]): string[] {
  return [...new Set(items)];
}

/** One or two lines on what the call has held up to here: its title, who has spoken, what is decided. */
function soFar(notes: readonly Note[], limit = 600): string {
  if (!notes.length) return "";
  const title = notes.map((note) => get(note, "title")).find(truthy) ?? "";
  if (typeof title !== "string") throw new TypeError("a part's title is not a string");
  const people = unique(notes.flatMap((note) => iterate(or(get(note, "people"), [])).map(str)));
  const decided = notes.flatMap((note) => iterate(or(get(note, "decisions"), [])).map(str));
  const said = [title, people.length ? `people: ${people.slice(0, 8).join(", ")}` : "", decided.length ? `decided: ${decided.slice(-6).join(" | ")}` : ""];
  return slice(said.filter(Boolean).join("; "), 0, limit);
}

/** The model's notes as an object, or null for a reply that holds none. Only the reading is forgiven: a failed call stops the filing. */
async function ask(chat: Chat, system: string, user: string, maxTokens: number): Promise<Note | null> {
  const reply = await chat([{ role: "system", content: system }, { role: "user", content: user }], maxTokens);
  try {
    const found = jsonReply(reply);
    return isDict(found) ? found : null;
  } catch {
    return null;
  }
}

async function notesOn(chat: Chat, transcript: string, lang: CallLanguage): Promise<{ notes: Note; people: string[] }> {
  const parts = partsOf(transcript, PART_TOKENS);
  const notes: Note[] = [];
  for (const [index, part] of parts.entries()) {
    const context = notes.length ? replaceAll(CALL_CONTEXT[lang], "{so_far}", soFar(notes)) : "";
    let user = replaceAll(CALL_PART[lang], "{number}", String(index + 1));
    user = replaceAll(replaceAll(user, "{count}", String(parts.length)), "{context}", context);
    const found = await ask(chat, CALL_RULES[lang], `${user}\n\n${part}`, 1200);
    if (truthy(found)) notes.push(found!);
  }
  let final: Note | null;
  if (notes.length === 1) {
    final = notes[0]!;
  } else {
    const merged = notes.map((note, index) => `Part ${index + 1}:\n${dumps(Object.fromEntries(NOTE_KEYS.map((key) => [key, get(note, key)])))}`);
    final = await ask(chat, CALL_MERGE[lang], merged.join("\n\n"), 2000);
  }
  const kept: Note = truthy(final) ? final! : { title: "", summary: "", decisions: [], todos: [] };
  return {
    notes: Object.fromEntries(NOTE_KEYS.map((key) => [key, get(kept, key)])),
    people: unique(notes.flatMap((note) => iterate(or(get(note, "people"), [])).map(str))),
  };
}

function firstName(page: Page): string {
  const first = split(page.title)[0];
  if (first === undefined) throw new RangeError(`${page.path} has a blank title`);
  return first.toLowerCase();
}

/** Files the call transcript `transcript` (capture `captureId`) and says what it did. */
export async function fileCall(root: string, chat: Chat, transcript: string, captureId: string, today: string, now: string, signal?: AbortSignal): Promise<string> {
  const lang: CallLanguage = ["ru", "uk", "cyrillic"].includes(language(transcript)) ? "ru" : "en";
  const made = await notesOn(chat, transcript, lang);
  signal?.throwIfAborted();
  const { notes } = made;
  const title = strip(str(or(get(notes, "title"), ""))) || (lang === "ru" ? "Звонок" : "Call");
  const decisions = iterate(or(get(notes, "decisions"), [])).map((item) => strip(str(item))).filter(Boolean);
  const todos = iterate(or(get(notes, "todos"), [])).filter((item): item is Note => isDict(item) && truthy(get(item, "task")));
  const day = new RegExp(`^${D}{4}-${D}{2}-${D}{2}`, "u").test(captureId) ? slice(captureId, 0, 10) : today;
  const name = `${day}-${slugOf(title, `call-${slice(captureId, 11, 17)}`)}`;
  const peoplePages = pageNames(join(root, "people")).map((file) => readPage(root, `people/${file}`));
  const said = [...made.people, ...todos.map((item) => str(get(item, "owner", "")))].join(" ; ");
  const there = named(peoplePages, said);
  // A call says "Tom", the page is "Tom Becker". A first name counts when exactly one person in the library has it; with two
  // Toms nobody is guessed.
  const spoken = new Set((said.match(new RegExp(`${LETTER}+`, "gu")) ?? []).map((word) => word.toLowerCase()));
  const byFirst = new Map<string, Page[]>();
  for (const page of peoplePages) byFirst.set(firstName(page), [...(byFirst.get(firstName(page)) ?? []), page]);
  for (const [first, pages] of byFirst) {
    if (spoken.has(first) && pages.length === 1 && !there.some((page) => page.path === pages[0]!.path)) there.push(pages[0]!);
  }
  const ru = lang === "ru";
  const labels = ru
    ? { decisions: "Решения", promises: "Кто что обещал", noDecisions: "Ничего не решено.", noPromises: "Обещаний нет.", due: "срок" }
    : { decisions: "Decisions", promises: "Who promised what", noDecisions: "Nothing was decided.", noPromises: "No promises were made.", due: "due" };
  const due = (item: Note) => (truthy(get(item, "due")) ? ` (${labels.due}: ${str(item.due)})` : "");
  const stemOf = (page: Page) => stem(page.path.split("/").at(-1)!);
  const body = [
    "---", `title: ${title}`, "shelf: meetings", `created: ${today}`, `updated: ${today}`, "tags: []", "aliases: []",
    `sources: ["[[${captureId}]]"]`, "---", `# ${title}`, "", strip(str(or(get(notes, "summary"), ""))), "",
    `## ${labels.decisions}`, ...(decisions.length ? decisions.map((item) => `- ${item}`) : [labels.noDecisions]), "",
    `## ${labels.promises}`,
    ...(todos.length ? todos.map((item) => `- [ ] ${str(or(get(item, "owner"), "Unknown"))}: ${str(item.task)}${due(item)}`) : [labels.noPromises]), "",
    "## Log", `- ${today} — ${title}. ([[${captureId}]])`, "",
  ];
  if (there.length) body.push("## Related", ...there.map((page) => `- [[${stemOf(page)}]]`), "");
  writeText(root, `meetings/${name}.md`, body.join("\n"));
  indexLine(root, "Meetings", name, title, null);
  for (const page of there) {
    const known = [page.title.toLowerCase(), ...page.aliases.map((alias) => alias.toLowerCase())];
    const first = firstName(page);
    const theirs = todos.filter((item) => {
      const owner = str(get(item, "owner", "")).toLowerCase();
      return known.includes(owner) || owner === first;
    });
    const promised = theirs.map((item) => `${str(item.task)}${due(item)}`).join("; ");
    const line = promised
      ? ru ? `В звонке «${title}» обещано: ${promised}` : `In the call "${title}" promised: ${promised}`
      : ru ? `Участвовал(а) в звонке «${title}» или упомянут(а) в нём` : `Was on the call "${title}" or named in it`;
    updatePage(root, page.path, { log: `${line} ([[${name}]])` }, today, captureId, [name]);
  }
  const names = [name, ...there.map(stemOf)];
  appendLog(root, `- ${now} | file | [[${captureId}]] → ${names.map((item) => `[[${item}]]`).join(", ")}`);
  return `Created the meeting page ${name}.${there.length ? ` Updated ${names.slice(1).join(", ")}.` : ""}`;
}

