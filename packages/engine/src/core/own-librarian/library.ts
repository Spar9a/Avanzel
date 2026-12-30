// The library as the librarian reads and writes it: pages, shelves, index.md and log.md, in the library's format. Every
// mechanical rule of a filing lives here, so the model only decides and writes words. Writes never follow a symlink or leave
// the library (`replaceInside`); Python's prototype wrote through them.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { replaceInside } from "../inside.ts";
import { digitGroups, spokenNumbers } from "./checks.ts";
import { statusesOf, type Page, type Shelf } from "./prompts.ts";
import { compare, D, escape, iterate, lstrip, or, rstrip, S, slice, sorted, split, splitlines, stem, str, strip, truthy } from "./py.ts";

/** What the model wrote for one page, as parsed from its reply: "log" is a string with words in it. */
export type Words = Record<string, unknown> & { log: string };

/** Front matter fields, by name. */
export type Fields = ReadonlyMap<string, string>;

const BASE_SHELVES: ReadonlyArray<readonly [string, string]> = [
  ["goals", "Outcomes the owner wants to achieve: why, status, next steps, progress"],
  ["ideas", "Things the owner might make, do or explore"],
  ["problems", "Open problems, frictions and questions the owner is wrestling with"],
  ["memories", "Facts, events, experiences, decisions and lessons from the owner's life"],
  ["people", "People the owner mentions: who they are, context, commitments"],
  ["topics", "Knowledge and recurring themes; saved answers and syntheses"],
];
const NOT_SHELVES = new Set(["inbox", "raw", "reviews", "tasks", "meetings", "node_modules"]);
const SHELF_ROW = /(?<![^\n])\| `([^`/]+)\/` \| ([^|]+) \|/gu;
const FIELD = new RegExp(`^([A-Za-z_][\\p{L}\\p{N}_-]*):${S}*([^\\n]*)$`, "u");

/** A file's text with its line ends made "\n", as Python reads a text file. */
export function readText(path: string): string {
  return readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
}

/** Writes `rel` inside the library at `root`, or throws: never through a symlink, never outside the library. */
export function writeText(root: string, rel: string, text: string): void {
  if (!replaceInside(root, rel, text)) throw new Error(`Could not write ${rel}: a folder on the way is a link, or not a folder.`);
}

/** Adds a line to log.md, making it when it is missing. */
export function appendLog(root: string, line: string): void {
  const path = join(root, "log.md");
  writeText(root, "log.md", `${isFile(path) ? readFileSync(path, "utf8") : ""}${line}\n`);
}

export function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The pages of a folder by name, as Python's sorted(folder.glob("*.md")) gives them: hidden ones too. */
export function pageNames(folder: string): string[] {
  try {
    return sorted(readdirSync(folder).filter((name) => name.endsWith(".md") && isFile(join(folder, name))));
  } catch {
    return [];
  }
}

/** The front matter's fields and the text after it; no fields and the whole text when it has none. */
export function frontMatter(text: string): [Fields, string] {
  const lines = text.split("\n");
  if (strip(lines[0]!) !== "---") return [new Map(), text];
  const end = lines.findIndex((line, index) => index > 0 && strip(line) === "---");
  if (end < 0) return [new Map(), text];
  const fields = new Map<string, string>();
  for (const line of lines.slice(1, end)) {
    const found = FIELD.exec(line);
    if (found) fields.set(found[1]!, strip(found[2]!));
  }
  return [fields, lines.slice(end + 1).join("\n")];
}

/** A front matter list ("[a, "b"]") as its items. */
function listed(value: string): string[] {
  return strip(value, "[]")
    .split(",")
    .map((item) => strip(strip(item), "\"'"))
    .filter(Boolean);
}

/** A page's summary as the model is shown it: the text above the first section on one line, cut at 700 characters. */
function shownSummary(body: string): string {
  const sections = body.search(/(?<![^\n])## /u);
  const beforeSections = sections < 0 ? body : body.slice(0, sections);
  const summary = splitlines(beforeSections)
    .filter((line) => strip(line) && !line.startsWith("# "))
    .map((line) => strip(line))
    .join(" ");
  return slice(summary, 0, 700);
}

/**
 * `old`, a page's summary, with the model's `summary` in place of the paragraphs it was shown whole. The rest, from the first
 * paragraph that is not in `shown`, stays below it. When that is all of them, `old` stays as it was.
 */
function rewritten(old: string, shown: string, summary: string): string {
  const paragraphs = strip(old, "\n").split(/\n(?:[ \t]*\n)+/);
  const unread = paragraphs.findIndex((paragraph) => !shown.includes(splitlines(paragraph).map((line) => strip(line)).join(" ")));
  if (unread === 0) return old;
  return `\n${[summary, ...(unread < 0 ? [] : paragraphs.slice(unread))].join("\n\n")}\n\n`;
}

/** The page at `rel` as the search and the model see it. */
export function readPage(root: string, rel: string): Page {
  const [fields, body] = frontMatter(readText(join(root, rel)));
  const stepsPart = /(?<![^\n])## Next steps\n([\s\S]*?)(?=(?<![^\n])## |$)/u.exec(body);
  const steps = stepsPart ? [...stepsPart[1]!.matchAll(/(?<![^\n])- \[ \] ([^\n]+)(?![^\n])/gu)].map((found) => found[1]!) : [];
  return {
    path: rel,
    title: strip(fields.get("title") ?? "", "\"'") || stem(basename(rel)),
    summary: shownSummary(body),
    status: fields.get("status") || null,
    tags: listed(fields.get("tags") ?? ""),
    aliases: listed(fields.get("aliases") ?? ""),
    steps,
  };
}

/** The shelves: the standard ones that exist, then any other folder of pages, described from AGENTS.md when it says. */
export function shelvesOf(root: string): Shelf[] {
  const agents = join(root, "AGENTS.md");
  const said = new Map<string, string>();
  if (isFile(agents)) for (const [, name, holds] of readText(agents).matchAll(SHELF_ROW)) said.set(name!, strip(holds!));
  const base = new Map(BASE_SHELVES);
  const names = [...base.keys()].filter((name) => isDir(join(root, name)) || said.has(name));
  const others = sorted(
    readdirSync(root).filter(
      (name) => isDir(join(root, name)) && !name.startsWith(".") && !NOT_SHELVES.has(name) && !names.includes(name) && pageNames(join(root, name)).length > 0,
    ),
  );
  return [...names, ...others].map((name) => ({ name, holds: base.get(name) || said.get(name) || `The owner's ${name} shelf` }));
}

/** Sets a front matter field, adding it before the closing line when it is not there. */
function setField(text: string, name: string, value: string): string {
  if (!text.startsWith("---\n")) return text;
  const inner = text.slice(4);
  const close = inner.indexOf("\n---");
  if (close < 0) return text;
  let head = inner.slice(0, close);
  const line = new RegExp(`(?<![^\\n])${escape(name)}:[^\\n]*(?![^\\n])`, "u");
  head = line.test(head) ? head.replace(line, () => `${name}: ${value}`) : `${rstrip(head, "\n")}\n${name}: ${value}`;
  return `---\n${head}\n---${inner.slice(close + 4)}`;
}

/** `text` with group `group` of `found` put in place of what it matched. */
function spliceGroup(text: string, found: RegExpExecArray, group: number, replacement: string, after = (rest: string) => rest): string {
  const end = found.index + found[0].length;
  const start = end - found[group]!.length;
  return text.slice(0, start) + replacement + after(text.slice(end));
}

/**
 * Adds lines to a section, making the section (before another one, or at the end) when the page lacks it. A section ends at
 * the next heading, or at a block Avanzel keeps itself (`<!-- avanzel:project -->`): a line put inside such a block is thrown
 * away when the engine writes the block again.
 */
function addUnder(text: string, heading: string, lines: readonly string[], before: string | null = null): string {
  if (!lines.length) return text;
  const block = lines.join("\n");
  const section = new RegExp(`(?<![^\\n])## ${escape(heading)}\\n([\\s\\S]*?)(?=(?<![^\\n])## |(?<![^\\n])<!-- avanzel:|$)`, "u").exec(text);
  if (section) {
    const body = rstrip(section[1]!, "\n");
    return spliceGroup(text, section, 1, `${body ? `${body}\n` : ""}${block}\n\n`, (rest) => lstrip(rest, "\n"));
  }
  const made = `## ${heading}\n${block}\n`;
  const spot = (before ? new RegExp(`(?<![^\\n])## ${escape(before)}\\n`, "u").exec(text) : null) ?? /(?<![^\n])<!-- avanzel:/u.exec(text);
  if (spot) return `${text.slice(0, spot.index)}${made}\n${text.slice(spot.index)}`;
  return `${rstrip(text, "\n")}\n\n${made}`;
}

/**
 * A note from an agent, whole, as a quote under its log line: the line is the model's summary, and a dense note (sizes,
 * versions, what was rejected) loses nothing by it. Empty for the owner's own captures, which stay in raw/.
 */
function keptNote(detail: string): string[] {
  return strip(detail) ? splitlines(strip(detail)).map((line) => (strip(line) ? `  > ${line}` : "  >")) : [];
}

/**
 * The day a page's log line carries: the day the capture was made when that is a real earlier day (a note filed by a later
 * review reports what happened then), else the filing day. `updated` is always the filing day.
 */
export function eventDay(created: string, today: string): string {
  const day = slice(strip(created, "\"' "), 0, 10);
  return new RegExp(`^${D}{4}-${D}{2}-${D}{2}$`, "u").test(day) && compare(day, today) <= 0 ? day : today;
}

/** A string the prototype called a string method on: anything else stops the filing, as it stopped Python's. */
function text(value: unknown, what: string): string {
  if (typeof value !== "string") throw new TypeError(`${what} is not a string`);
  return value;
}

/**
 * The model's words, kept to what the capture says. A log line with a number the capture does not have is about something else
 * (the model has been seen to retell the page it was adding to): the capture's own title, or its first sentence, goes in its
 * place. A summary may also use the page's numbers; one with others is dropped, and the page keeps the summary it had.
 */
export function grounded(words: Words, capture: string, today: string, title: string, page: string): Words {
  const said = new Set([...digitGroups(`${capture} ${today}`), ...spokenNumbers(capture)]);
  const unsaid = (found: Set<string>, ...known: Set<string>[]) => [...found].some((number) => !said.has(number) && !known.some((set) => set.has(number)));
  let kept = words;
  if (unsaid(digitGroups(words.log))) {
    const line = strip(capture.split("\n").at(-1)!);
    const cut = new RegExp(`(?<=[.!?…])${S}`, "u").exec(line);
    kept = { ...kept, log: title || slice(cut ? line.slice(0, cut.index) : line, 0, 300) };
  }
  if (truthy(kept.summary) && unsaid(digitGroups(str(kept.summary)), digitGroups(page))) {
    const { summary: _dropped, ...rest } = kept;
    kept = rest as Words;
  }
  return kept;
}

function shelfOf(rel: string): string {
  return rel.split("/").at(-2) ?? "";
}

function replaceFirst(page: string, old: string, replacement: string): string {
  const at = page.indexOf(old);
  return at < 0 ? page : page.slice(0, at) + replacement + page.slice(at + old.length);
}

/**
 * Adds what `words` say to the page at `rel`: its date, status, summary, steps, a log line citing the capture, and links. A new
 * summary replaces only what the model was shown of the old one (`rewritten`); where it stays as it was, the log line has the news.
 */
export function updatePage(root: string, rel: string, words: Words, today: string, captureId: string, related: readonly string[], detail = "", day = ""): void {
  let page = setField(readText(join(root, rel)), "updated", today);
  const statuses = statusesOf(shelfOf(rel));
  if (truthy(words.status) && statuses?.includes(words.status as string)) page = setField(page, "status", words.status as string);
  if (truthy(words.summary)) {
    // The summary is the text between the title and the first section.
    const found = /(?<![^\n])(# [^\n]*\n)([\s\S]*?)(?=(?<![^\n])## |(?<![^\n])<!-- avanzel:|$)/u.exec(page);
    if (found) page = spliceGroup(page, found, 2, rewritten(found[2]!, shownSummary(frontMatter(page)[1]), strip(text(words.summary, "summary"))));
  }
  for (const step of iterate(or(words.steps_done, []))) page = replaceFirst(page, `- [ ] ${str(step)}`, `- [x] ${str(step)}`);
  page = addUnder(page, "Next steps", iterate(or(words.steps_add, [])).map((step) => `- [ ] ${str(step)}`), "Log");
  page = addUnder(page, "Log", [`- ${day || today} — ${strip(words.log)} ([[${captureId}]])`, ...keptNote(detail)], "Related");
  page = addUnder(page, "Related", related.filter((name) => !page.includes(`[[${name}]]`)).map((name) => `- [[${name}]]`));
  writeText(root, rel, page);
}

/** Makes the page at `rel` from `words`, in the library's page format. */
export function createPage(root: string, rel: string, words: Words, today: string, captureId: string, related: readonly string[], detail = "", day = ""): void {
  const shelf = shelfOf(rel);
  const statuses = statusesOf(shelf);
  const status = statuses ? (statuses.includes(words.status as string) ? (words.status as string) : statuses[0]!) : null;
  const title = strip(str(or(words.title, stem(basename(rel)))));
  const head = ["---", `title: ${title}`, `shelf: ${shelf}`, ...(status ? [`status: ${status}`] : [])];
  head.push(`created: ${today}`, `updated: ${today}`, "tags: []", "aliases: []", `sources: ["[[${captureId}]]"]`, "---");
  const body = [`# ${title}`, "", strip(str(or(words.summary, words.log))), ""];
  if (truthy(words.steps_add)) body.push("## Next steps", ...iterate(words.steps_add).map((step) => `- [ ] ${str(step)}`), "");
  body.push("## Log", `- ${day || today} — ${strip(words.log)} ([[${captureId}]])`, ...keptNote(detail), "");
  if (related.length) body.push("## Related", ...related.map((name) => `- [[${name}]]`), "");
  writeText(root, rel, [...head, ...body].join("\n"));
}

/** Lists a new page in index.md under its shelf's heading, in order, making the heading when there is none. */
export function indexLine(root: string, shelf: string, name: string, title: string, status: string | null): void {
  const path = join(root, "index.md");
  let index = isFile(path) ? readText(path) : "# Index\n";
  if (index.includes(`[[${name}]]`)) return;
  const line = `- [[${name}]] — ${title}${status ? ` (${status})` : ""}`;
  const section = new RegExp(`(?<![^\\n])## ${escape(shelf)}[ \\t]*\\n([\\s\\S]*?)(?=(?<![^\\n])## |$)`, "iu").exec(index);
  if (section) {
    const lines = [...splitlines(section[1]!).filter((found) => strip(found)), line].sort((a, b) => compare(a.toLowerCase(), b.toLowerCase()));
    index = spliceGroup(index, section, 1, `${lines.join("\n")}\n\n`, (rest) => lstrip(rest, "\n"));
  } else {
    index = `${rstrip(index, "\n")}\n\n## ${shelf}\n${line}\n`;
  }
  writeText(root, "index.md", index);
}

const TRANSLIT = new Map(
  Array.from("абвгдеёжзийклмнопрстуфхцчшщъыьэюяіїєґ", (letter, index) => [
    letter,
    ["a", "b", "v", "g", "d", "e", "e", "zh", "z", "i", "y", "k", "l", "m", "n", "o", "p", "r", "s", "t", "u", "f", "h", "ts", "ch", "sh", "sch", "", "y", "", "e", "yu", "ya", "i", "yi", "ye", "g"][index]!,
  ]),
);

/** A file name from a title: lowercase Latin kebab-case, Cyrillic transliterated, at most eight words. */
export function slugOf(title: string, fallback: string): string {
  const latin = Array.from(title.toLowerCase(), (letter) => TRANSLIT.get(letter) ?? letter).join("");
  return split(latin.replace(/[^a-z0-9]+/g, " ")).slice(0, 8).join("-") || fallback;
}

/** Whether `rel` is there already, as Python's Path.exists() says: following a link, so a dangling one is not. */
export function exists(root: string, rel: string): boolean {
  try {
    statSync(join(root, rel));
    return true;
  } catch {
    return false;
  }
}
