// What the engine puts right on the pages a filing run wrote, once the run is over and before it is committed: a page named after a
// capture id or after a page on another shelf gets its title's name; a wikilink to nothing is pointed at the page it meant when that is
// plain (its case, a folder in the link, a title or an alias for the file name); a page keeps at most MAX_PAGE_TAGS tags; and every
// page has `created` and `updated`. Front matter and link targets only: a page's words, and every capture, stay as the agent and the
// owner wrote them. A check that can't be made leaves the page as it is; a check never fails a filing.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { visibleFiles } from "./changes.ts";
import { lstatOrNull } from "./inside.ts";
import { frontmatterFields, splitFrontmatter, yamlScalar } from "./frontmatter.ts";
import { logBullets } from "./pages.ts";
import {
  aliasesIn,
  fieldLines,
  freeStem,
  Journal,
  key,
  listItems,
  outsideCode,
  plainFile,
  plainText,
  stemOf,
  topFolder,
  transliterate,
  WIKILINK,
} from "./rename-person.ts";
import { SPECIAL_DIRS } from "./shelves.ts";
import { slugify } from "./vault.ts";
import { holdTags, readVocabulary, renderVocabulary, VOCABULARY_FILE, type Held } from "./vocabulary.ts";

/** The most tags a page keeps. */
export const MAX_PAGE_TAGS = 4;

/** What the checks did to a run's pages, as library-relative paths. */
export interface PageChecks {
  /** Pages given their title's file name: from the old path to the new one, and why. */
  renamed: Array<{ from: string; to: string; why: "capture-id" | "duplicate" }>;
  /** Pages that needed a new name and had no title or heading to take it from. */
  unnamed: string[];
  /** Pages whose links were pointed at the page they meant, with how many. */
  linksFixed: Array<{ page: string; count: number }>;
  /** Pages with links to nothing that could not be resolved, with the targets as written. */
  unresolved: Array<{ page: string; targets: string[] }>;
  /** Pages trimmed to MAX_PAGE_TAGS tags, with the tags dropped. */
  tagsDropped: Array<{ page: string; tags: string[] }>;
  /** Pages whose tags off the library's list were taken off and recorded as proposals in tags.md (declined ones just taken off). */
  tagsHeld: Array<{ page: string; tags: string[] }>;
  /** Proposals that joined the list this run, three pages carrying them, with the pages the tag went back on. */
  tagsPromoted: Array<{ tag: string; pages: string[] }>;
}

export const emptyChecks = (): PageChecks => ({ renamed: [], unnamed: [], linksFixed: [], unresolved: [], tagsDropped: [], tagsHeld: [], tagsPromoted: [] });

export interface PageCheckOptions {
  /** The run's new files and changed files, library-relative. */
  created: readonly string[];
  modified: readonly string[];
  /** Files the checks leave alone whatever the run did to them: the owner's notes, and files under excluded folders. */
  skip?: Iterable<string>;
  /** Today, as `updated` is written: YYYY-MM-DD. */
  today: string;
  /** How long log.md was before the run: only what the run appended is rewritten when a page is renamed. */
  logBefore?: number;
}

/** The outcome: the checks, and the run's created and modified paths as they are now (a renamed page under its new name). */
export interface Checked {
  checks: PageChecks;
  created: string[];
  modified: string[];
}

/** Whether a file stem starts with a capture id's stamp (`2026-10-20-140312`): a page named after the capture, not after its title. */
export function isCaptureStem(stem: string): boolean {
  return /^\d{4}-\d{2}-\d{2}-\d{6}(?:-|$)/.test(stem);
}

/** A page's file name from its title, as AGENTS.md asks: a short lowercase slug in Latin letters, transliterated. */
export function pageSlug(title: string): string {
  return slugify(transliterate(title), 8, 60);
}

/** The page's `title`, else its first `# heading`; null with neither. */
export function titleOf(text: string): string | null {
  const [frontmatter, body] = splitFrontmatter(plainText(text).text);
  const title = frontmatterFields(frontmatter).get("title");
  if (title) return title;
  const heading = /^#[ \t]+(.+?)[ \t]*$/m.exec(body)?.[1];
  return heading?.trim() || null;
}

/** How a link's target came out: a file by that name, the stem to point it at instead, or neither (two candidates, or none). */
export type Resolution = "ok" | "ambiguous" | "none" | { stem: string };

/**
 * `text` with each wikilink and embed outside code that `resolve` says points at nothing pointed at the stem it gives, the `!`, heading
 * and shown text kept; a link with no shown text whose written name differs from the new stem beyond its case shows the written name
 * (`[[Mark Smith]]` → `[[mark-smith|Mark Smith]]`). The targets left as they were, as written, are `unresolved`.
 */
export function fixLinks(text: string, resolve: (target: string) => Resolution): { text: string; fixed: number; unresolved: string[] } {
  let fixed = 0;
  const unresolved: string[] = [];
  const out = outsideCode(text, (part) =>
    part
      .split("\n")
      .map((line) => {
        // In a table row a pipe is a cell's end, so a label added there is written `\|`, as Obsidian does.
        const pipe = /^\s*\|/.test(line) ? "\\|" : "|";
        return line.replace(WIKILINK, (link, open: string, target: string, heading = "", shown = "") => {
          const [written, block = ""] = splitBlock(target);
          const found = resolve(written);
          if (found === "ok") return link;
          if (found === "ambiguous" || found === "none") {
            if (!unresolved.includes(target)) unresolved.push(target);
            return link;
          }
          fixed += 1;
          const name = written.slice(written.lastIndexOf("/") + 1).replace(/\.md$/i, "");
          const label = shown || (key(name) === key(found.stem) ? "" : `${pipe}${name}`);
          return `${open}${found.stem}${block}${heading}${label}]]`;
        });
      })
      .join("\n"),
  );
  return { text: out, fixed, unresolved };
}

/** A target and its block reference (`mark^abc` → `mark`, `^abc`): the reference names a block, not a file. */
function splitBlock(target: string): [string, string] {
  const at = target.indexOf("^");
  return at === -1 ? [target, ""] : [target.slice(0, at), target.slice(at)];
}

/**
 * `text` with its `tags:` cut to `max`: first, in their written order, the tags `used` elsewhere, then the rest. The field is written
 * as a flow list. Nothing changes when the page has `max` tags or fewer.
 */
export function trimTags(text: string, used: (tag: string) => boolean, max = MAX_PAGE_TAGS): { text: string; dropped: string[] } {
  const plain = plainText(text);
  const [frontmatter, body] = splitFrontmatter(plain.text);
  if (frontmatter === "") return { text, dropped: [] };
  const lines = frontmatter.split("\n");
  const at = fieldLines(lines, "tags");
  if (at === null) return { text, dropped: [] };
  const [start, end] = at;
  const tags = listField(lines, start, end);
  const unique = tags.filter((tag, index) => tag !== "" && tags.indexOf(tag) === index);
  if (unique.length <= max) return { text, dropped: [] };
  const kept = [...unique.filter((tag) => used(tag)), ...unique.filter((tag) => !used(tag))].slice(0, max);
  const inOrder = unique.filter((tag) => kept.includes(tag));
  const dropped = unique.filter((tag) => !kept.includes(tag));
  lines.splice(start, end - start, `tags: [${inOrder.map((tag) => yamlScalar(tag, true)).join(", ")}]`);
  return { text: plain.back(`---\n${lines.join("\n")}\n---\n${body}`), dropped };
}

/** The page's tags as written, and the page with `tags` instead (the field written as a flow list; a page with no `tags:` field is left as it is). */
export function withTags(text: string, change: (tags: string[]) => string[]): { text: string; before: string[]; after: string[] } {
  const plain = plainText(text);
  const [frontmatter, body] = splitFrontmatter(plain.text);
  if (frontmatter === "") return { text, before: [], after: [] };
  const lines = frontmatter.split("\n");
  const at = fieldLines(lines, "tags");
  if (at === null) return { text, before: [], after: [] };
  const before = listField(lines, at[0], at[1]).filter((tag, index, all) => tag !== "" && all.indexOf(tag) === index);
  const after = change(before);
  if (after.join("\u0000") === before.join("\u0000")) return { text, before, after };
  lines.splice(at[0], at[1] - at[0], `tags: [${after.map((tag) => yamlScalar(tag, true)).join(", ")}]`);
  return { text: plain.back(`---\n${lines.join("\n")}\n---\n${body}`), before, after };
}

/** The items of a list field at lines [start, end): a flow list or bare value on the key's line, or a block list's items under it. */
function listField(lines: readonly string[], start: number, end: number): string[] {
  if (end === start + 1) return listItems(lines[start]!.replace(/^[\w-]+:\s*/, ""));
  return lines
    .slice(start + 1, end)
    .map((line) => listItems(line.replace(/^\s*-\s*/, "")).join(""))
    .filter(Boolean);
}

/** The items of the list field `field` in a front matter's lines, however it is written. */
function listOf(lines: readonly string[], field: string): string[] {
  const at = fieldLines(lines, field);
  return at === null ? [] : listField(lines, at[0], at[1]);
}

/**
 * `text` with `updated: today`, and `created` kept, else set to the earliest date its `## Log` says, else today. A page with no front
 * matter gets one with these two fields.
 */
export function withDates(text: string, today: string): string {
  const plain = plainText(text);
  const [frontmatter, body] = splitFrontmatter(plain.text);
  const created = earliestLogDate(plain.text) ?? today;
  const empty = plain.text.startsWith("---\n---\n"); // a block with nothing in it
  if (frontmatter === "" && !empty) return plain.back(`---\ncreated: ${created}\nupdated: ${today}\n---\n${plain.text}`);
  const lines = empty ? [] : frontmatter.split("\n");
  const updatedAt = fieldLines(lines, "updated");
  if (updatedAt) lines.splice(updatedAt[0], updatedAt[1] - updatedAt[0], `updated: ${today}`);
  else lines.push(`updated: ${today}`);
  if (fieldLines(lines, "created") === null) lines.splice(fieldLines(lines, "updated")![0], 0, `created: ${created}`);
  return plain.back(`---\n${lines.join("\n")}\n---\n${body}`);
}

function earliestLogDate(text: string): string | null {
  const dates = logBullets(text).map((bullet) => bullet.date);
  return dates.length ? dates.reduce((min, date) => (date < min ? date : min)) : null;
}

const isMarkdown = (rel: string): boolean => rel.toLowerCase().endsWith(".md");
/** A page of a shelf: Markdown in a top-level folder that is not one Avanzel keeps for itself. */
const isShelfPage = (rel: string): boolean => isMarkdown(rel) && rel.includes("/") && !SPECIAL_DIRS.includes(topFolder(rel));

/** Every file of the library by name, for links to find their files, and the shelf pages by title and alias, read when first needed. */
class Index {
  readonly #root: string;
  /** NFC lowercase stem → Markdown files with it. */
  readonly #stems = new Map<string, string[]>();
  /** NFC lowercase file name (with extension) → files with it. */
  readonly #names = new Map<string, string[]>();
  #titles: Map<string, string[]> | null = null;
  #aliases: Map<string, string[]> | null = null;
  #tags: Map<string, Set<string>> | null = null;

  constructor(root: string) {
    this.#root = root;
    for (const rel of visibleFiles(root)) this.add(rel);
  }

  add(rel: string): void {
    const nfc = rel.normalize("NFC");
    push(this.#names, key(nfc.slice(nfc.lastIndexOf("/") + 1)), rel);
    if (isMarkdown(rel)) push(this.#stems, key(stemOf(nfc)), rel);
  }

  remove(rel: string): void {
    const nfc = rel.normalize("NFC");
    drop(this.#names, key(nfc.slice(nfc.lastIndexOf("/") + 1)), rel);
    if (isMarkdown(rel)) drop(this.#stems, key(stemOf(nfc)), rel);
  }

  /** The Markdown files whose stem is `stem`, in any case. */
  withStem(stem: string): string[] {
    return this.#stems.get(key(stem)) ?? [];
  }

  /** Whether some Markdown file has the stem, in any case. */
  taken(stem: string): boolean {
    return this.withStem(stem).length > 0;
  }

  /** The files named `name` (extension included) in any case. */
  named(name: string): string[] {
    return this.#names.get(key(name)) ?? [];
  }

  /** How a target as written in a link resolves. */
  resolve(target: string): Resolution {
    const slash = target.lastIndexOf("/");
    const folder = slash === -1 ? "" : target.slice(0, slash);
    const name = target.slice(slash + 1);
    const stem = name.replace(/\.md$/i, "");
    // Written as the file is named (one Unicode form, same case), and when the link gives folders, as the file's path ends
    // (`[[attachments/x.png]]` for raw/attachments/x.png): left as it is.
    const nfc = (text: string) => text.normalize("NFC");
    const inFolder = (rel: string) => folder === "" || `/${nfc(topPath(rel))}`.endsWith(`/${nfc(folder)}`);
    const exactName = (rel: string) => nfc(rel.slice(rel.lastIndexOf("/") + 1)) === nfc(name) && inFolder(rel);
    const exactStem = (rel: string) => nfc(stemOf(rel)) === nfc(stem) && inFolder(rel);
    if (this.named(name).some(exactName) || this.withStem(stem).some(exactStem)) return "ok";
    const candidates = [
      () => this.withStem(stem),
      () => this.byTitle().get(key(stem)) ?? [],
      () => this.byAlias().get(key(stem)) ?? [],
      () => (pageSlug(stem) === "" ? [] : this.withStem(pageSlug(stem))),
    ];
    for (const find of candidates) {
      const found = [...new Set(find())];
      if (found.length === 1) return { stem: stemOf(found[0]!) };
      if (found.length > 1) return "ambiguous";
    }
    return "none";
  }

  /** Whether a shelf page other than `page` carries `tag`. */
  usedElsewhere(tag: string, page: string): boolean {
    const pages = this.tags().get(tag);
    return pages !== undefined && [...pages].some((other) => other !== page);
  }

  byTitle(): Map<string, string[]> {
    if (this.#titles === null) this.#readPages();
    return this.#titles!;
  }

  byAlias(): Map<string, string[]> {
    if (this.#aliases === null) this.#readPages();
    return this.#aliases!;
  }

  tags(): Map<string, Set<string>> {
    if (this.#tags === null) this.#readPages();
    return this.#tags!;
  }

  #readPages(): void {
    this.#titles = new Map();
    this.#aliases = new Map();
    this.#tags = new Map();
    for (const rels of this.#stems.values()) {
      for (const rel of rels) {
        if (!isShelfPage(rel) || !plainFile(this.#root, rel)) continue;
        let text: string;
        try {
          text = readFileSync(join(this.#root, rel), "utf8");
        } catch {
          continue;
        }
        const [frontmatter] = splitFrontmatter(plainText(text).text);
        const lines = frontmatter.split("\n");
        const title = frontmatterFields(frontmatter).get("title");
        if (title) push(this.#titles, key(title), rel);
        for (const alias of aliasesIn(lines)) push(this.#aliases, key(alias), rel);
        for (const tag of new Set(listOf(lines, "tags"))) {
          const pages = this.#tags.get(tag) ?? new Set<string>();
          pages.add(rel);
          this.#tags.set(tag, pages);
        }
      }
    }
  }
}

/** The folder part of a library path (`people/mark.md` → `people`, `a/b/c.md` → `a/b`). */
const topPath = (rel: string): string => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");

function push(map: Map<string, string[]>, at: string, rel: string): void {
  const list = map.get(at);
  if (list) list.push(rel);
  else map.set(at, [rel]);
}

function drop(map: Map<string, string[]>, at: string, rel: string): void {
  const list = map.get(at)?.filter((other) => other !== rel);
  if (list === undefined) return;
  if (list.length) map.set(at, list);
  else map.delete(at);
}

/** A capture cited as AGENTS.md asks, `([[capture-id]])`: never a link to a page. */
const CITATION = /\(\[\[[^[\]\n]*\]\]\)/g;

/**
 * `text` with its links to the page `oldStem` pointing at `newStem`, leaving what cites a capture of the same name (a page named after
 * its capture shares the name): the front matter (`sources:`), citations in parentheses, and in `log.md` (`log`) what comes before a
 * line's arrow. With `folder`, only a link that gives the page's folder follows (`[[topics/mark-smith]]`): a bare name means another
 * page too.
 */
export function withPageLinksRenamed(text: string, oldStem: string, newStem: string, options: { log?: boolean; folder?: string | null } = {}): string {
  const rename = (part: string) =>
    outsideCode(part, (outside) =>
      outside.replace(WIKILINK, (link, open: string, target: string, heading = "", shown = "") => {
        const slash = target.lastIndexOf("/");
        const dir = target.slice(0, slash + 1);
        const [name, block] = splitBlock(target.slice(slash + 1).replace(/\.md$/i, ""));
        if (key(name) !== key(oldStem)) return link;
        if (options.folder != null && key(dir) !== key(`${options.folder}/`)) return link;
        return `${open}${dir}${newStem}${block}${heading}${shown}]]`;
      }),
    );
  if (options.log) {
    return text
      .split("\n")
      .map((line) => {
        const arrow = line.indexOf("→");
        return arrow === -1 ? line : line.slice(0, arrow) + rename(line.slice(arrow));
      })
      .join("\n");
  }
  const plain = plainText(text);
  const [frontmatter, body] = splitFrontmatter(plain.text);
  let out = "";
  let last = 0;
  for (const match of body.matchAll(CITATION)) {
    out += rename(body.slice(last, match.index)) + match[0];
    last = match.index + match[0].length;
  }
  out += rename(body.slice(last));
  return plain.back(frontmatter === "" ? out : `---\n${frontmatter}\n---\n${out}`);
}

/** Why a created page is renamed, or null when its name stays. */
function renameReason(rel: string, index: Index): "capture-id" | "duplicate" | null {
  const stem = stemOf(rel);
  if (isCaptureStem(stem)) return "capture-id";
  const elsewhere = index.withStem(stem).filter((other) => other !== rel && isShelfPage(other) && key(topFolder(other)) !== key(topFolder(rel)));
  return elsewhere.length ? "duplicate" : null;
}

/**
 * Check the pages a run created or changed (`options`) in the library at `root`, writing the fixes, and say what was done and where the
 * run's files are now. Everything is written or nothing: a failure on the way puts back what was written and reports no checks.
 */
export function checkPages(root: string, options: PageCheckOptions): Checked {
  const skip = new Set([...(options.skip ?? [])].map((rel) => rel.normalize("NFC")));
  const checks = emptyChecks();
  const now = new Map<string, string>(); // a run file's path as the run left it → as it is now
  for (const rel of [...options.created, ...options.modified]) now.set(rel, rel);
  const checkable = (rel: string) => isShelfPage(rel) && !skip.has(rel.normalize("NFC")) && plainFile(root, rel);
  const index = new Index(root);
  const journal = new Journal(root);
  const read = (rel: string) => readFileSync(join(root, rel), "utf8");
  try {
    // Names first, so links are checked against the names the pages end up with.
    for (const rel of options.created.filter(checkable)) {
      const why = renameReason(rel, index);
      if (why === null) continue;
      const title = titleOf(read(rel));
      const slug = title === null ? "" : pageSlug(title);
      if (slug === "") {
        checks.unnamed.push(rel);
        continue;
      }
      const stem = freeStem(slug, (candidate) => index.taken(candidate), false);
      const to = `${topPath(rel)}/${stem}.md`;
      if (lstatOrNull(join(root, to)) !== null || !plainFile(root, rel)) continue;
      journal.move(rel, to);
      index.remove(rel);
      index.add(to);
      now.set(rel, to);
      checks.renamed.push({ from: rel, to, why });
      // A page named after a capture is the only thing its links can mean; a duplicate's bare name means the other page
      // too, so only links that give its folder follow (`[[topics/mark-smith]]`): the rest keep pointing at the page that
      // had the name first, as Obsidian reads them.
      const oldStem = stemOf(rel);
      const only = { folder: why === "duplicate" ? topPath(rel) : null };
      const followers = [...new Set([...now.values()].filter((page) => isShelfPage(page) && !skip.has(page.normalize("NFC"))))].filter((page) => plainFile(root, page));
      if (plainFile(root, "index.md")) followers.push("index.md");
      for (const page of followers) {
        const before = read(page);
        const after = withPageLinksRenamed(before, oldStem, stem, only);
        if (after !== before) journal.write(page, before, after);
      }
      if (plainFile(root, "log.md")) {
        const log = readFileSync(join(root, "log.md"));
        // A log shorter than when the run began was rewritten (as `logMentions` reads it): all of it is this run's.
        const since = (options.logBefore ?? 0) <= log.length ? (options.logBefore ?? 0) : 0;
        const tail = log.subarray(since).toString("utf8");
        const renamed = withPageLinksRenamed(tail, oldStem, stem, { ...only, log: true });
        if (renamed !== tail) journal.write("log.md", log.toString("utf8"), log.subarray(0, since).toString("utf8") + renamed);
      }
    }
    const vocabulary = readVocabulary(root);
    const vocabularyBefore = vocabulary === null ? null : renderVocabulary(vocabulary);
    const promotedTo = new Map<string, string[]>(); // a promoted tag → the other pages it goes back on, by file name
    for (const page of [...new Set(now.values())].filter(checkable)) {
      const before = read(page);
      const links = fixLinks(before, (target) => index.resolve(target));
      if (links.fixed) checks.linksFixed.push({ page, count: links.fixed });
      if (links.unresolved.length) checks.unresolved.push({ page, targets: links.unresolved });
      // With a vocabulary, the page's tags are held against it first: what is off the list comes off the page and is proposed.
      let heldNow: Held | null = null;
      const held =
        vocabulary === null
          ? null
          : withTags(links.text, (tags) => {
              heldNow = holdTags(vocabulary, page, tags);
              return heldNow.kept;
            });
      if (heldNow !== null) {
        const { held: off, promoted } = heldNow as Held;
        if (off.length) checks.tagsHeld.push({ page, tags: off });
        for (const { tag, pages } of promoted) promotedTo.set(tag, pages);
      }
      const tags = trimTags(held?.text ?? links.text, (tag) => index.usedElsewhere(tag, page));
      if (tags.dropped.length) checks.tagsDropped.push({ page, tags: tags.dropped });
      const after = withDates(tags.text, options.today);
      if (after !== before) journal.write(page, before, after);
    }
    // A tag that joined the list goes back on the pages that proposed it, where there is room under the cap.
    for (const [tag, names] of promotedTo) {
      const tagged: string[] = [];
      for (const other of names.flatMap((name) => index.withStem(name))) {
        if (!isShelfPage(other) || skip.has(other.normalize("NFC")) || !plainFile(root, other)) continue;
        const before = read(other);
        const retagged = withTags(before, (tags) => (tags.includes(tag) || tags.length >= MAX_PAGE_TAGS ? tags : [...tags, tag]));
        if (retagged.text !== before) {
          journal.write(other, before, withDates(retagged.text, options.today));
          tagged.push(other);
        }
      }
      checks.tagsPromoted.push({ tag, pages: tagged });
    }
    if (vocabulary !== null && vocabularyBefore !== null) {
      const rendered = renderVocabulary(vocabulary);
      if (rendered !== vocabularyBefore && plainFile(root, VOCABULARY_FILE)) journal.write(VOCABULARY_FILE, read(VOCABULARY_FILE), rendered);
    }
  } catch {
    journal.rollBack();
    return { checks: emptyChecks(), created: [...options.created], modified: [...options.modified] };
  }
  return {
    checks,
    created: options.created.map((rel) => now.get(rel) ?? rel).sort(),
    modified: options.modified.map((rel) => now.get(rel) ?? rel).sort(),
  };
}
