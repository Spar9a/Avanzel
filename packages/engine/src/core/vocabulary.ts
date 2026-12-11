// The tags a library allows, in its `tags.md`: the list the librarian and the owner's other agents choose from, the tags held as
// proposals until the owner accepts them (or three pages carry them), and the ones the owner declined. The owner edits the file by
// hand; Avanzel rewrites its items and keeps the prose (`updateVocabularyText`). A library with no `tags.md` has no vocabulary, and tags
// are as they were. Only the items above the first `##` heading are the list; the items under "Proposed" and "Declined" are Avanzel's.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInside, lstatOrNull, realFoldersTo, replaceInside } from "./inside.ts";
import { tagCounts } from "./pages.ts";
import { key, stemOf } from "./rename-person.ts";

export const VOCABULARY_FILE = "tags.md";
/** How many pages must carry a held tag for it to join the list on its own. */
export const PROMOTE_AT = 3;

export interface Vocabulary {
  /** The tags agents may use, with what each means ("" for none), in the file's order. */
  tags: Array<{ tag: string; meaning: string }>;
  /** Tags an agent used that aren't on the list, each with the pages that carried it, by file name (as a wikilink names a page). */
  proposed: Array<{ tag: string; pages: string[] }>;
  /** Tags the owner dropped: taken off pages from then on, and never proposed again. */
  declined: string[];
}

const TITLE = "# Tags";
const INTRO =
  "The tags the librarian and your other agents choose from, one per line above the headings; a dash and a few words say what it means. Avanzel keeps the two sections below.";
const PROPOSED = "## Proposed";
const PROPOSED_INTRO = `Tags an agent used that aren't on the list. Avanzel holds them until you accept them in Settings, or ${PROMOTE_AT === 3 ? "three" : PROMOTE_AT} pages carry them.`;
const DECLINED = "## Declined";
const DECLINED_INTRO = "Tags you dropped: Avanzel takes them off pages and doesn't propose them again.";

const ITEM = /^\s*[-*+]\s+(.*?)\s*$/;
const LINK = /\[\[([^\]|#]+)[^\]]*\]\]/g;

/** A vocabulary with nothing in it, for a library that is starting a list. */
export const emptyVocabulary = (): Vocabulary => ({ tags: [], proposed: [], declined: [] });

/** The tag and its meaning from a list item: `health — body, sleep` or `health: body`; a bare word has no meaning. */
function tagItem(item: string): { tag: string; meaning: string } | null {
  const match = /^`?([^\s`—:(]+)`?(?:\s*(?:—|-{1,2}|:)\s*(.*))?$/.exec(item.trim());
  if (!match?.[1]) return null;
  return { tag: match[1].normalize("NFC"), meaning: (match[2] ?? "").trim() };
}

/** The file's vocabulary. Prose is skipped; only list items under the right heading count. */
export function parseVocabulary(text: string): Vocabulary {
  const vocabulary = emptyVocabulary();
  let section: "tags" | "proposed" | "declined" | "other" = "tags";
  for (const raw of text.replace(/^﻿/, "").split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (/^##\s/.test(line)) {
      const heading = line.replace(/^##\s+/, "").trim().toLowerCase();
      section = heading === "proposed" ? "proposed" : heading === "declined" ? "declined" : "other";
      continue;
    }
    const item = ITEM.exec(line)?.[1];
    if (item === undefined || item === "") continue;
    if (section === "tags") {
      const parsed = tagItem(item);
      if (parsed && !vocabulary.tags.some((entry) => key(entry.tag) === key(parsed.tag))) vocabulary.tags.push(parsed);
    } else if (section === "proposed") {
      const head = /^`?([^\s`(:]+)`?/.exec(item)?.[1];
      if (!head) continue;
      const pages = [...item.matchAll(LINK)].map((match) => match[1]!.trim()).filter(Boolean);
      const tag = head.normalize("NFC");
      const existing = vocabulary.proposed.find((entry) => key(entry.tag) === key(tag));
      if (existing) existing.pages.push(...pages.filter((page) => !existing.pages.includes(page)));
      else vocabulary.proposed.push({ tag, pages });
    } else if (section === "declined") {
      const tag = /^`?([^\s`]+)`?/.exec(item)?.[1]?.normalize("NFC");
      if (tag && !vocabulary.declined.some((other) => key(other) === key(tag))) vocabulary.declined.push(tag);
    }
  }
  return vocabulary;
}

/** The file as Avanzel writes it: the prose is its own, the items are the vocabulary's. */
export function renderVocabulary(vocabulary: Vocabulary): string {
  const tags = vocabulary.tags.map(({ tag, meaning }) => (meaning ? `- ${tag} — ${meaning}` : `- ${tag}`));
  const proposed = vocabulary.proposed.map(({ tag, pages }) => {
    const links = pages.map((page) => `[[${stemOf(page)}]]`).join(", ");
    return pages.length ? `- ${tag} (${pages.length}): ${links}` : `- ${tag}`;
  });
  const declined = vocabulary.declined.map((tag) => `- ${tag}`);
  const section = (heading: string, intro: string, items: string[]) => [heading, "", intro, ...(items.length ? ["", ...items] : [])];
  return [TITLE, "", INTRO, ...(tags.length ? ["", ...tags] : []), "", ...section(PROPOSED, PROPOSED_INTRO, proposed), "", ...section(DECLINED, DECLINED_INTRO, declined), ""].join("\n");
}

/** The library's vocabulary, or null when it has no `tags.md` (or the file is not a plain file inside the library). */
export function readVocabulary(root: string): Vocabulary | null {
  const path = join(root, VOCABULARY_FILE);
  if (!lstatOrNull(path)?.isFile() || !realFoldersTo(root, VOCABULARY_FILE, false)) return null;
  try {
    return parseVocabulary(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** Write the vocabulary as `tags.md`: a file that is there keeps its prose, its items replaced; false when it could not be written inside the library. */
export function writeVocabulary(root: string, vocabulary: Vocabulary): boolean {
  const path = join(root, VOCABULARY_FILE);
  if (lstatOrNull(path)?.isFile() && realFoldersTo(root, VOCABULARY_FILE, false)) {
    let existing: string;
    try {
      existing = readFileSync(path, "utf8");
    } catch {
      return false;
    }
    return replaceInside(root, VOCABULARY_FILE, updateVocabularyText(existing, vocabulary));
  }
  if (lstatOrNull(path)) return false; // a link, or a folder: not ours to write
  return createInside(root, VOCABULARY_FILE, renderVocabulary(vocabulary));
}

/**
 * `existing` (tags.md as the owner keeps it) with its items replaced by the vocabulary's and everything else kept: the prose, the order of
 * the headings, and any section of the owner's own. The list's items go where its first item was (else at the end of the part above the
 * first heading); the Proposed and Declined sections' items likewise, and a missing one of those is added at the end. Line ends and a
 * byte-order mark stay as written.
 */
export function updateVocabularyText(existing: string, vocabulary: Vocabulary): string {
  const bom = existing.startsWith("\uFEFF") ? "\uFEFF" : "";
  const crlf = existing.includes("\r\n");
  const lines = existing.slice(bom.length).replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  const items = {
    tags: vocabulary.tags.map(({ tag, meaning }) => (meaning ? `- ${tag} — ${meaning}` : `- ${tag}`)),
    proposed: vocabulary.proposed.map(({ tag, pages }) => (pages.length ? `- ${tag} (${pages.length}): ${pages.map((page) => `[[${stemOf(page)}]]`).join(", ")}` : `- ${tag}`)),
    declined: vocabulary.declined.map((tag) => `- ${tag}`),
  };
  const out: string[] = [];
  let section: keyof typeof items | "other" = "tags";
  let placed = false;
  let pending: string[] = items.tags;
  const flush = () => {
    if (!placed && section !== "other") {
      // no item was in this part: the items go at its end, after one blank line
      if (out.length && out.at(-1) !== "") out.push("");
      out.push(...pending);
    }
  };
  const seen = new Set<string>();
  for (const line of lines) {
    if (/^##\s/.test(line)) {
      flush();
      const heading = line.replace(/^##\s+/, "").trim().toLowerCase();
      section = heading === "proposed" ? "proposed" : heading === "declined" ? "declined" : "other";
      if (section !== "other") seen.add(section);
      pending = section === "other" ? [] : items[section];
      placed = false;
      out.push(line);
      continue;
    }
    if (section !== "other" && ITEM.test(line)) {
      if (!placed) {
        out.push(...pending);
        placed = true;
      }
      continue; // the old items go, wherever they were
    }
    out.push(line);
  }
  flush();
  for (const name of ["proposed", "declined"] as const) {
    if (seen.has(name)) continue;
    if (out.at(-1) !== "") out.push("");
    out.push(name === "proposed" ? PROPOSED : DECLINED, "", name === "proposed" ? PROPOSED_INTRO : DECLINED_INTRO);
    if (items[name].length) out.push("", ...items[name]);
  }
  const text = `${out.join("\n").replace(/\n{3,}/g, "\n\n")}\n`;
  return bom + (crlf ? text.replace(/\n/g, "\r\n") : text);
}

/** Whether the vocabulary allows `tag`: on the list, or in a group that is (`project/avanzel` with `project` listed). */
export function allows(vocabulary: Vocabulary, tag: string): boolean {
  const wanted = key(tag);
  const group = wanted.includes("/") ? wanted.slice(0, wanted.indexOf("/")) : null;
  return vocabulary.tags.some(({ tag: listed }) => {
    const have = key(listed);
    return have === wanted || (group !== null && have === group);
  });
}

export function isDeclined(vocabulary: Vocabulary, tag: string): boolean {
  return vocabulary.declined.some((declined) => key(declined) === key(tag));
}

/** What holding a page's tags against the vocabulary came to. The vocabulary given is changed in place. */
export interface Held {
  /** The page's tags as they stay: the allowed ones, and any promoted now, in their written order. */
  kept: string[];
  /** Tags taken off the page and recorded as proposals. */
  held: string[];
  /** Tags taken off the page because the owner declined them. */
  declined: string[];
  /** Proposals that reached PROMOTE_AT pages with this page and joined the list, with the other pages that carried them, by file name. */
  promoted: Array<{ tag: string; pages: string[] }>;
}

/**
 * Hold the tags of `page` (a library path, recorded by its file name) against `vocabulary`: an allowed tag stays; a declined one goes;
 * any other is recorded as a proposal from this page, and a proposal that `PROMOTE_AT` pages carry joins the list (`promoted`), this
 * page keeping it.
 */
export function holdTags(vocabulary: Vocabulary, page: string, tags: readonly string[]): Held {
  const result: Held = { kept: [], held: [], declined: [], promoted: [] };
  for (const tag of tags) {
    if (allows(vocabulary, tag)) {
      result.kept.push(tag);
      continue;
    }
    if (isDeclined(vocabulary, tag)) {
      result.declined.push(tag);
      continue;
    }
    let proposal = vocabulary.proposed.find((entry) => key(entry.tag) === key(tag));
    if (!proposal) {
      proposal = { tag, pages: [] };
      vocabulary.proposed.push(proposal);
    }
    const name = stemOf(page);
    if (!proposal.pages.some((other) => key(other) === key(name))) proposal.pages.push(name);
    if (proposal.pages.length >= PROMOTE_AT) {
      promote(vocabulary, proposal.tag);
      result.kept.push(tag);
      result.promoted.push({ tag: proposal.tag, pages: proposal.pages.filter((other) => key(other) !== key(name)) });
    } else {
      result.held.push(tag);
    }
  }
  return result;
}

/** Move a proposal onto the list (or a declined tag back), in place; the pages that proposed it, for the caller to tag again. */
export function promote(vocabulary: Vocabulary, tag: string): string[] {
  const at = vocabulary.proposed.findIndex((entry) => key(entry.tag) === key(tag));
  const pages = at === -1 ? [] : vocabulary.proposed[at]!.pages;
  if (at !== -1) vocabulary.proposed.splice(at, 1);
  vocabulary.declined = vocabulary.declined.filter((declined) => key(declined) !== key(tag));
  if (!vocabulary.tags.some((entry) => key(entry.tag) === key(tag))) vocabulary.tags.push({ tag, meaning: "" });
  return pages;
}

/** Drop a proposal, in place: the tag is declined from now on. */
export function decline(vocabulary: Vocabulary, tag: string): void {
  vocabulary.proposed = vocabulary.proposed.filter((entry) => key(entry.tag) !== key(tag));
  vocabulary.tags = vocabulary.tags.filter((entry) => key(entry.tag) !== key(tag));
  if (!isDeclined(vocabulary, tag)) vocabulary.declined.push(tag);
}

/**
 * A first list for a library that has none: the tags two or more shelf pages carry, most used first; when no tag repeats, every tag
 * found. The rest are not proposals: they stay on their pages until a run touches those, and are held then.
 */
export function startingVocabulary(root: string): Vocabulary {
  const counts = tagCounts(root);
  const repeated = counts.filter(({ count }) => count >= 2);
  const chosen = repeated.length ? repeated : counts;
  return { tags: chosen.map(({ tag }) => ({ tag, meaning: "" })), proposed: [], declined: [] };
}
