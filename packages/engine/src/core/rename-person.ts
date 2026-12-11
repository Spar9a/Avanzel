// The owner renamed a person Avanzel knows by voice: the same person, with a fixed spelling or a fuller name ("Marc" → "Mark",
// "Mark" → "Mark Johnson"). What the old name is written in by Avanzel itself, or as a link, follows at once, exactly: the call
// transcripts that name them, their person page's title and aliases, its file name (in the library's own style) and every link to it.
// What it says in running text ("Marc said the budget is ready") is left to the agent, through a `person-renamed` capture
// (`Librarian.renamePerson`), as a filing would bring it: Avanzel can't tell that "Marc" in a sentence means this person.

import { readdirSync, readFileSync, renameSync, type Dirent } from "node:fs";
import { basename, dirname, join } from "node:path";
import { visibleFiles } from "./changes.ts";
import { flowItems, frontmatterFields, scalarValue, splitFrontmatter, yamlScalar } from "./frontmatter.ts";
import { lstatOrNull, realFoldersTo, replaceInside } from "./inside.ts";
import { renameLearnedPath } from "./old-notes.ts";
import { folderKey } from "./shelves.ts";
import { slugify } from "./vault.ts";
import { voiceName } from "./voices.ts";

/** The `source` of the capture that asks the agent to write a person's new name where the pages still write the old one. */
export const PERSON_RENAMED_SOURCE = "person-renamed";

/** Folders whose files are captures, reviews or tasks, never a person's page. */
const NOT_PAGES = ["inbox", "raw", "reviews", "tasks"];
/** Folders of captures, whose links are the owner's words as they were said, or the agent's at filing: links there stay. */
const CAPTURES = ["inbox", "raw"];
/**
 * The folders a person's page is on: Avanzel's `people/`, and the folders a library learned from Obsidian keeps its people in. A page
 * elsewhere (a note on Paris the city, when the person is Paris) is never taken for the person's: the agent's note handles that.
 */
const PEOPLE_FOLDERS = new Set(["people", "persons", "person", "contacts", "friends", "team", "люди", "контакты", "персоны", "друзья", "команда"]);

/** What a rename changed in the library, as library-relative paths. */
export interface PersonRenamedFiles {
  /** The call captures (and call-speaker notes) whose transcripts now say the new name. */
  transcripts: string[];
  /** The person's page as it is now (under its new file name when it got one); null when no one page was theirs. */
  page: string | null;
  /** Several pages could be theirs: none was changed. */
  ambiguous: boolean;
  /** The pages whose links now point at the page's new file name. */
  links: string[];
  /** Another page that has the new name already (its file name or title): perhaps the same person, which the agent is told. */
  also: string | null;
}

/** A name as names are compared: one Unicode form, one case. */
export const key = (text: string): string => text.normalize("NFC").toLowerCase().trim();

const RUSSIAN: Readonly<Record<string, string>> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o",
  п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu",
  я: "ya", і: "i", ї: "yi", є: "ye", ґ: "g",
};

/** `text` with Cyrillic letters in Latin ones, as AGENTS.md asks file names to be ("Серёжа" → "seryozha"); other letters as they are. */
export function transliterate(text: string): string {
  return Array.from(text.normalize("NFC").toLowerCase(), (char) => RUSSIAN[char] ?? char).join("");
}

/** A person's page's file name in Avanzel's style: the name's slug, transliterated first ("Mark Johnson" → "mark-johnson"). */
export function personSlug(name: string): string {
  return slugify(transliterate(name), 8, 60);
}

/** A name as a file name in the Obsidian style ("Mark Smith"): what a file name or a wikilink can't hold left out. */
export function fileNameOf(name: string): string {
  return name.replace(/[/\\:*?"<>|[\]#^\p{Cc}]/gu, "").replace(/\s+/g, " ").trim().replace(/^\.+/, "");
}

/**
 * The file name (no `.md`) the person's page takes for its new name, in the style its old one was made: the old name's slug
 * (`marc` → `mark`), or the old name itself (`Marc Smith` → `Mark Smith`). Null when the old file name wasn't made from the old name
 * (it stays as it is), or when the new one would be empty or no more than a change of case.
 */
export function newStemFor(oldStem: string, from: string, to: string): string | null {
  let next: string;
  if (personSlug(from) !== "" && oldStem === personSlug(from)) next = personSlug(to);
  else if (key(oldStem) === key(fileNameOf(from))) next = fileNameOf(to);
  else return null;
  return next === "" || key(next) === key(oldStem) ? null : next;
}

/** `stem`, or when `taken` says a file has it already, the first free numbered one: `mark-2`, `mark-3`… (`Mark Smith 2` in the Obsidian style). */
export function freeStem(stem: string, taken: (stem: string) => boolean, obsidian: boolean): string {
  if (!taken(stem)) return stem;
  for (let n = 2; ; n++) {
    const numbered = obsidian ? `${stem} ${n}` : `${stem}-${n}`;
    if (!taken(numbered)) return numbered;
  }
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** [[target#heading|shown]], or the embed ![[…]]: the parts a rename looks at. In a table the pipe is written `\|`, which the shown part keeps. */
export const WIKILINK = /(!?\[\[)([^[\]|#\n\\]+)(#[^[\]|\n\\]*)?(\\?\|[^[\]\n]*)?\]\]/g;

/** Code (fenced blocks, and `inline` spans): what is written there is shown as it is, so a rename leaves it. */
const CODE = /^(```|~~~)[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))|`[^`\n]+`/gm;

/** `text` with `change` made to each part of it outside code. */
export function outsideCode(text: string, change: (part: string) => string): string {
  let out = "";
  let last = 0;
  for (const match of text.matchAll(CODE)) {
    out += change(text.slice(last, match.index)) + match[0];
    last = match.index + match[0].length;
  }
  return out + change(text.slice(last));
}

/** `text` as the functions here read it, line ends `\n` and no byte-order mark, and a way back to how it was written. */
export function plainText(text: string): { text: string; back: (out: string) => string } {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const crlf = text.includes("\r\n");
  const plain = text.slice(bom.length).replace(/\r\n/g, "\n");
  return { text: plain, back: (out) => bom + (crlf ? out.replace(/\n/g, "\r\n") : out) };
}

/**
 * `text` with every wikilink and embed to the file `oldStem` (`[[marc]]`, `[[people/marc]]`, `[[marc#Log]]`, `![[marc]]`, in any case)
 * pointing at `newStem` instead, in the same folder; a link's shown text that is the old name (`[[marc|Marc]]`) shows the new one.
 * Nothing else changes, not even a link to another file whose name only starts like it.
 */
export function withLinksRenamed(text: string, oldStem: string, newStem: string, from: string, to: string): string {
  return outsideCode(text, (part) =>
    part.replace(WIKILINK, (link, open: string, target: string, heading = "", shown = "") => {
      const slash = target.lastIndexOf("/");
      const folder = target.slice(0, slash + 1);
      const name = target.slice(slash + 1).replace(/\.md$/i, "");
      if (key(name) !== key(oldStem)) return link;
      const pipe = shown.startsWith("\\") ? "\\|" : "|";
      const label = shown && key(shown.slice(pipe.length)) === key(from) ? `${pipe}${to}` : shown;
      return `${open}${folder}${newStem}${heading}${label}]]`;
    }),
  );
}

/** Whether `text` has a wikilink or an embed to the file `stem`, outside code. */
export function linksTo(text: string, stem: string): boolean {
  let found = false;
  outsideCode(text, (part) => {
    for (const match of part.matchAll(WIKILINK)) {
      const target = match[2]!;
      if (key(target.slice(target.lastIndexOf("/") + 1).replace(/\.md$/i, "")) === key(stem)) found = true;
    }
    return part;
  });
  return found;
}

/** A frontmatter field's lines: `key: value`, or `key:` and the `  - item` lines under it. [start, end) in `lines`, or null. */
export function fieldLines(lines: readonly string[], field: string): [number, number] | null {
  const start = lines.findIndex((line) => new RegExp(`^${field}:(\\s|$)`).test(line));
  if (start === -1) return null;
  let end = start + 1;
  // A block list's items, indented or not (YAML lets a list under a key start at the key's own column).
  if (/^[\w-]+:\s*$/.test(lines[start]!)) while (end < lines.length && /^\s*-(\s|$)/.test(lines[end]!)) end++;
  return [start, end];
}

/** A list field's items: `[a, "b c"]`, a bare scalar, or (from a block list) one item each; quoted items unquoted. */
export function listItems(value: string): string[] {
  const trimmed = value.trim();
  if (trimmed.startsWith("[")) return flowItems(trimmed);
  return trimmed ? [scalarValue(trimmed)] : [];
}

/** The page's aliases, from `aliases: [a, b]`, `aliases: a`, or a block list under `aliases:`. */
export function aliasesIn(lines: readonly string[]): string[] {
  const at = fieldLines(lines, "aliases");
  if (!at) return [];
  const [start, end] = at;
  const inline = lines[start]!.replace(/^aliases:\s*/, "");
  if (end === start + 1) return listItems(inline);
  return lines.slice(start + 1, end).flatMap((line) => listItems(line.replace(/^\s*-\s*/, "")));
}

/** What a page is called: its `title`, its `aliases`, and its `shelf`. */
function pageNames(text: string): { title: string | null; aliases: string[]; shelf: string | null } {
  const [frontmatter] = splitFrontmatter(text);
  const fields = frontmatterFields(frontmatter);
  return { title: fields.get("title") || null, aliases: aliasesIn(frontmatter.split("\n")), shelf: fields.get("shelf") || null };
}

/**
 * The person's page `text` called `to` from now on. Found by its title or file name (`how: "title"`): its `title` (when it has one) and
 * a first `# from` heading say `to`, `from` joins its aliases and `to` leaves them. Found by an alias only (`"alias"`: the page is
 * "Mark Johnson", one of whose aliases is "Mark"), its title stays, and `to` joins the aliases beside `from`: a fuller name is never lost.
 * `updated` is `today` where the page has one. A page with no frontmatter gets one for its aliases.
 */
export function withPageRenamed(written: string, from: string, to: string, today: string, how: "title" | "alias"): string {
  const { text, back } = plainText(written);
  const [frontmatter, body] = splitFrontmatter(text);
  const lines = frontmatter ? frontmatter.split("\n") : [];
  const aliases = aliasesIn(lines);
  const has = (name: string) => aliases.some((alias) => key(alias) === key(name));
  const nextAliases =
    how === "title"
      ? [...aliases.filter((alias) => key(alias) !== key(to)), ...(has(from) || key(from) === key(to) ? [] : [from])]
      : [...aliases, ...(has(to) ? [] : [to])];
  const aliasLine = `aliases: [${nextAliases.map((alias) => yamlScalar(alias, true)).join(", ")}]`;
  const at = fieldLines(lines, "aliases");
  if (at) lines.splice(at[0], at[1] - at[0], aliasLine);
  else lines.push(aliasLine);
  const out = lines.map((line) => {
    if (how === "title" && /^title:(\s|$)/.test(line)) return `title: ${yamlScalar(to)}`;
    if (/^updated:(\s|$)/.test(line)) return `updated: ${today}`;
    return line;
  });
  let nextBody = body;
  if (how === "title") {
    const heading = /^#[ \t]+(.+?)[ \t]*$/m.exec(body);
    if (heading && key(heading[1]!) === key(from)) nextBody = body.slice(0, heading.index) + `# ${to}` + body.slice(heading.index + heading[0].length);
  }
  return back(`---\n${out.join("\n")}\n---\n${frontmatter ? nextBody : `\n${nextBody}`}`);
}

/**
 * `text` (a capture) saying `to` where it said `from` as the other person on a call: a call's transcript (`source: call`), on each line
 * of theirs and in its `speaker` field, or a call-speaker note waiting in the inbox (`source: call-speaker`: "… was Marc."), so that it
 * doesn't bring the old name back once it is filed. Null for any other capture, or one about someone else.
 */
export function withCallRenamed(written: string, from: string, to: string): string | null {
  const { text, back } = plainText(written);
  const [frontmatter, body] = splitFrontmatter(text);
  const fields = frontmatterFields(frontmatter);
  const source = fields.get("source");
  const speaker = fields.get("speaker") ?? "";
  if ((source !== "call" && source !== "call-speaker") || key(speaker) !== key(from)) return null;
  const nextFrontmatter = frontmatter.replace(/^speaker:.*$/m, () => `speaker: ${yamlScalar(to)}`);
  const nextBody =
    source === "call"
      ? body.replace(new RegExp(`^(\\[\\d+:\\d\\d(?::\\d\\d)?\\] )${escape(speaker)}: `, "gm"), (_, stamp: string) => `${stamp}${to}: `)
      : body.replace(new RegExp(`( was )${escape(speaker)}\\.`), (_, was: string) => `${was}${to}.`);
  return back(`---\n${nextFrontmatter}\n---\n${nextBody}`);
}

/** Whether `rel` is a plain file inside the library: not a link to one elsewhere (it would be replaced by a copy), not under a linked folder. */
export function plainFile(root: string, rel: string): boolean {
  return lstatOrNull(join(root, rel))?.isFile() === true && realFoldersTo(root, rel, false);
}

/** The Markdown files of a folder and the folders under it, library-relative (hidden ones, and links, left out). */
function markdownUnder(root: string, folder: string): string[] {
  const found: string[] = [];
  const walk = (rel: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) found.push(child);
    }
  };
  walk(folder);
  return found;
}

export const stemOf = (rel: string): string => basename(rel).replace(/\.md$/i, "");
export const topFolder = (rel: string): string => (rel.includes("/") ? rel.slice(0, rel.indexOf("/")) : "");

/**
 * The library's files as a rename changes them, all at once or not at all: each new text is written whole (`replaceInside`), the page's
 * file is renamed, and when anything fails on the way, what was written already is put back as it was, and the file named back, before
 * the failure goes on to the caller. So a rename never leaves some links pointing at a file that is no longer there.
 */
export class Journal {
  readonly #root: string;
  readonly #undo: (() => void)[] = [];

  constructor(root: string) {
    this.#root = root;
  }

  write(rel: string, before: string, after: string): void {
    if (!replaceInside(this.#root, rel, after)) throw new Error(`${rel} could not be written inside the library.`);
    this.#undo.push(() => replaceInside(this.#root, rel, before));
  }

  move(from: string, to: string): void {
    renameSync(join(this.#root, from), join(this.#root, to));
    this.#undo.push(() => renameSync(join(this.#root, to), join(this.#root, from)));
  }

  /** Put everything back, the newest first; a step that can't be undone doesn't keep the others from being undone. */
  rollBack(): void {
    for (const undo of this.#undo.reverse()) {
      try {
        undo();
      } catch {
        // gone meanwhile: nothing to put back
      }
    }
  }
}

/**
 * Rename the person `from` to `to` in the library at `root`, as the file says (see there). Every new text is worked out first, then
 * written, all or none (`Journal`): a write that fails puts back the ones before it and throws. `excluded` are the folders the owner left
 * out: nothing in them changes, and when one of their notes links to the person's page, the page keeps its file name, so that link
 * doesn't break. Only a page on a people folder (`PEOPLE_FOLDERS`, or `shelf: people`) is taken for the person's. Files that are links to
 * elsewhere are left as they are. `today` is the day (YYYY-MM-DD) a renamed page is `updated`. The caller holds the library's lock.
 */
export function renamePersonFiles(root: string, from: string, to: string, excluded: readonly string[], today: string): PersonRenamedFiles {
  const left = new Set(excluded.map((folder) => folderKey(folder.replace(/\/+$/, ""))).filter(Boolean));
  const outside = (rel: string) => left.has(folderKey(topFolder(rel)));
  const result: PersonRenamedFiles = { transcripts: [], page: null, ambiguous: false, links: [], also: null };
  const texts = new Map<string, string>();
  const read = (rel: string) => texts.get(rel) ?? texts.set(rel, readFileSync(join(root, rel), "utf8")).get(rel)!;
  const writes = new Map<string, string>(); // rel → its new text

  // The calls: in the inbox, and filed under raw/.
  for (const rel of [...markdownUnder(root, "inbox"), ...markdownUnder(root, "raw")]) {
    if (!plainFile(root, rel) || !/^source: call(-speaker)?\r?$/m.test(read(rel))) continue;
    const renamed = withCallRenamed(read(rel), from, to);
    if (renamed !== null && renamed !== read(rel)) {
      writes.set(rel, renamed);
      result.transcripts.push(rel);
    }
  }

  const markdown = visibleFiles(root).filter((rel) => rel.toLowerCase().endsWith(".md") && !CAPTURES.includes(topFolder(rel)));
  const pages = markdown.filter((rel) => rel.includes("/") && !NOT_PAGES.includes(topFolder(rel)) && !outside(rel) && plainFile(root, rel));

  // The person's page, on a people folder: by its title, an alias, or (with no title, as Obsidian keeps notes) its file name.
  const found: { rel: string; how: "title" | "alias" }[] = [];
  for (const rel of pages) {
    const names = pageNames(plainText(read(rel)).text);
    if (names.shelf !== "people" && !PEOPLE_FOLDERS.has(folderKey(topFolder(rel)))) continue;
    const byTitle = names.title ? key(names.title) === key(from) : key(stemOf(rel)) === key(fileNameOf(from));
    const byAlias = names.aliases.some((alias) => key(alias) === key(from));
    if (byTitle || byAlias) found.push({ rel, how: byTitle ? "title" : "alias" });
  }
  if (found.length > 1) result.ambiguous = true;
  let move: { from: string; to: string; oldStem: string; stem: string } | null = null;
  if (found.length === 1) {
    const { rel, how } = found[0]!;
    writes.set(rel, withPageRenamed(read(rel), from, to, today, how));
    result.page = rel;
    // Its file name, and the links to it: only for a page found by its own name, and only when every link to it can follow.
    const oldStem = stemOf(rel);
    const wanted = how === "title" ? newStemFor(oldStem, from, to) : null;
    const others = markdown.filter((other) => other !== rel);
    const clear =
      wanted !== null &&
      !others.some((other) => key(stemOf(other)) === key(oldStem)) && // [[marc]] can't be told apart
      !others.some((other) => (outside(other) || !plainFile(root, other)) && linksTo(read(other), oldStem)); // a link that can't follow
    if (wanted !== null && clear) {
      const taken = (stem: string) => others.some((other) => key(stemOf(other)) === key(stem));
      const holder = others.find((other) => key(stemOf(other)) === key(wanted) && !NOT_PAGES.includes(topFolder(other)) && !outside(other));
      if (holder) result.also = holder;
      const stem = freeStem(wanted, taken, wanted !== personSlug(to));
      const target = `${dirname(rel) === "." ? "" : `${dirname(rel)}/`}${stem}.md`;
      if (!lstatOrNull(join(root, target))) {
        move = { from: rel, to: target, oldStem, stem };
        writes.set(rel, withLinksRenamed(writes.get(rel)!, oldStem, stem, from, to)); // a page may link to itself
        for (const other of others.filter((page) => !outside(page) && plainFile(root, page))) {
          const linked = withLinksRenamed(read(other), oldStem, stem, from, to);
          if (linked !== read(other)) {
            writes.set(other, linked);
            result.links.push(other);
          }
        }
      }
    }
  }

  const changes = new Journal(root);
  try {
    for (const [rel, text] of writes) changes.write(rel, read(rel), text);
    if (move) {
      changes.move(move.from, move.to);
      renameLearnedPath(root, move.from, move.to);
      result.page = move.to;
    }
  } catch (error) {
    changes.rollBack();
    throw error;
  }
  return result;
}

/** The names of a rename as a capture keeps them (`voiceName`): null when either is empty. */
export function renameNames(from: string, to: string): { from: string; to: string } | null {
  const a = voiceName(from);
  const b = voiceName(to);
  return a && b ? { from: a, to: b } : null;
}
