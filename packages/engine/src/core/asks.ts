// What the library asks the owner after a filing, with an answer in the app: pairs of pages that belong together and aren't linked (the
// five strongest, each with why), and decisions agents saved as proposed that nothing has confirmed. An answer is kept in
// `.avanzel/answers.json`, so a pair turned down is never asked about again, and the evening review lists both under "For you".

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { linkIndex } from "./backlinks.ts";
import { frontmatterFields, splitFrontmatter } from "./frontmatter.ts";
import { lstatOrNull, realFoldersTo, writeInside } from "./inside.ts";
import { logBullets, markdownFiles } from "./pages.ts";
import { readProjectPage, safeLabel, underExcluded, type ProjectPage } from "./projects.ts";
import { aliasesIn, key, plainFile, plainText, stemOf, topFolder } from "./rename-person.ts";
import { SPECIAL_DIRS } from "./shelves.ts";

export const ANSWERS_FILE = ".avanzel/answers.json";
/** How many link suggestions the review and the panel show at once. */
export const MOST_SUGGESTIONS = 5;
/** Only a page changed this recently is the first of a suggested pair: the review asks about recent work, not the whole library. */
const RECENT_DAYS = 14;
const MIN_NAME = 4;

/** Why two pages may belong together. */
export type LinkReason = "same capture" | "one names the other" | "same project" | "same repo" | "shared tags";

export interface LinkSuggestion {
  a: { path: string; title: string };
  b: { path: string; title: string };
  reasons: LinkReason[];
  score: number;
}

export interface DecisionAsk {
  path: string;
  title: string;
  /** The page's first paragraph, in plain words. */
  summary: string;
  project: string | null;
  /** The page's `updated`, when it says since when it waits. */
  since: string | null;
}

export interface ReviewAsks {
  links: LinkSuggestion[];
  decisions: DecisionAsk[];
}

/** The owner's answers so far: a pair, as `pairKey` writes it, → "no" (never ask again) or "yes" (linked). */
export interface Answers {
  links: Record<string, "yes" | "no">;
}

const WEIGHT: Record<LinkReason, number> = { "same capture": 3, "one names the other": 3, "same project": 2, "same repo": 2, "shared tags": 1 };

const isShelfPage = (rel: string): boolean => rel.toLowerCase().endsWith(".md") && rel.includes("/") && !SPECIAL_DIRS.includes(topFolder(rel));

/** One key for a pair, whichever way round. */
export function pairKey(a: string, b: string): string {
  return [a.normalize("NFC"), b.normalize("NFC")].sort().join("|");
}

export function readAnswers(root: string): Answers {
  const path = join(root, ANSWERS_FILE);
  if (!lstatOrNull(path)?.isFile() || !realFoldersTo(root, ANSWERS_FILE, false)) return { links: {} };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<Answers>;
    const links: Answers["links"] = {};
    for (const [pair, answer] of Object.entries(parsed.links ?? {})) if (answer === "yes" || answer === "no") links[pair] = answer;
    return { links };
  } catch {
    return { links: {} };
  }
}

/** Keep the owner's answer about a pair. False when the file could not be written inside the library. */
export function recordLinkAnswer(root: string, a: string, b: string, answer: "yes" | "no"): boolean {
  const answers = readAnswers(root);
  answers.links[pairKey(a, b)] = answer;
  if (!realFoldersTo(root, ANSWERS_FILE, true)) return false;
  const there = lstatOrNull(join(root, ANSWERS_FILE));
  if (there && !there.isFile()) return false;
  writeInside(root, ANSWERS_FILE, `${JSON.stringify(answers, null, 2)}\n`);
  return true;
}

interface Read {
  page: ProjectPage;
  captures: Set<string>;
  /** The page's title and aliases as whole-word patterns, compiled once. */
  names: RegExp[];
  body: string;
}

/** The pages of the library as the asks read them, the owner's excluded folders left out. */
function readAll(root: string, excluded: readonly string[]): Read[] {
  const rels = markdownFiles(root).filter((rel) => isShelfPage(rel) && !underExcluded(rel, excluded) && plainFile(root, rel));
  const stems = new Map<string, string[]>();
  for (const rel of rels) stems.set(key(stemOf(rel)), [...(stems.get(key(stemOf(rel))) ?? []), rel]);
  const pages: Read[] = [];
  for (const rel of rels) {
    let text: string;
    try {
      text = plainText(readFileSync(join(root, rel), "utf8")).text;
    } catch {
      continue;
    }
    const page = readProjectPage(rel, text, stems);
    const [frontmatter, body] = splitFrontmatter(text);
    const fields = frontmatterFields(frontmatter);
    const captures = new Set(logBullets(text).map((bullet) => bullet.captureId).filter((id): id is string => id !== null));
    for (const match of (fields.get("sources") ?? "").matchAll(/\[\[([^\]|#]+)/g)) captures.add(match[1]!.trim());
    const names = [page.title, ...aliasesIn(frontmatter.split("\n"))]
      .map((name) => name.trim())
      .filter((name) => [...name].length >= MIN_NAME)
      .map(namePattern);
    pages.push({ page, captures, names, body: body.toLowerCase() });
  }
  return pages;
}

function daysBefore(today: string, days: number): string {
  const date = new Date(`${today}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return today;
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

/** `name` as a whole word in lower-case text. */
function namePattern(name: string): RegExp {
  const escaped = name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "u");
}

/**
 * The strongest unlinked pairs among the pages changed in the last two weeks and the rest of the library (the owner's excluded folders
 * left out), each with its reasons, at most MOST_SUGGESTIONS; pairs linked either way or answered already are left out. Then the
 * decisions still proposed, oldest first.
 */
export function reviewAsks(root: string, today: string, excluded: readonly string[] = []): ReviewAsks {
  const all = readAll(root, excluded);
  const links = linkIndex(root);
  const answers = readAnswers(root);
  const since = daysBefore(today, RECENT_DAYS);
  const recent = all.filter(({ page }) => page.updated !== null && page.updated >= since);
  const linked = (a: string, b: string) => links.backlinksOf(b).some((link) => link.path === a) || links.backlinksOf(a).some((link) => link.path === b);
  const seen = new Set<string>();
  const found: LinkSuggestion[] = [];
  for (const one of recent) {
    for (const other of all) {
      if (other.page.path === one.page.path) continue;
      const pair = pairKey(one.page.path, other.page.path);
      if (seen.has(pair) || answers.links[pair] !== undefined || linked(one.page.path, other.page.path)) continue;
      const reasons: LinkReason[] = [];
      if ([...one.captures].some((id) => other.captures.has(id))) reasons.push("same capture");
      if (one.names.some((name) => name.test(other.body)) || other.names.some((name) => name.test(one.body))) reasons.push("one names the other");
      const projects = (page: ProjectPage) => page.projects.map((name) => key(name.slice(name.lastIndexOf("/") + 1)));
      if (projects(one.page).some((project) => projects(other.page).includes(project))) reasons.push("same project");
      if (one.page.repo !== null && one.page.repo === other.page.repo) reasons.push("same repo");
      if (one.page.tags.filter((tag) => other.page.tags.includes(tag)).length >= 3) reasons.push("shared tags");
      if (reasons.length === 0) continue;
      seen.add(pair);
      found.push({
        a: { path: one.page.path, title: one.page.title },
        b: { path: other.page.path, title: other.page.title },
        reasons,
        score: reasons.reduce((sum, reason) => sum + WEIGHT[reason], 0),
      });
    }
  }
  found.sort((x, y) => y.score - x.score || (x.a.path < y.a.path ? -1 : x.a.path > y.a.path ? 1 : x.b.path < y.b.path ? -1 : 1));
  const decisions = all
    .filter(({ page }) => key(page.kind ?? "") === "decision" && key(page.status ?? "") === "proposed")
    .sort((x, y) => (x.page.updated ?? "").localeCompare(y.page.updated ?? "") || (x.page.path < y.page.path ? -1 : 1))
    .map(({ page }) => ({ path: page.path, title: page.title, summary: page.summary, project: page.projects[0] ?? null, since: page.updated }));
  return { links: found.slice(0, MOST_SUGGESTIONS), decisions };
}

/** The reasons as the review and the panel say them. */
export function reasonsLine(reasons: readonly LinkReason[]): string {
  return reasons.join(", ");
}

/**
 * `text` (a page) with `- [[stem|Title]]` under its `## Related` heading, made at the end when there is none; the page as it was when the
 * link is there already.
 */
export function withRelatedLink(text: string, stem: string, title: string | null): string {
  const plain = plainText(text);
  const label = title ? safeLabel(title) : "";
  const line = label && label !== stem ? `- [[${stem}|${label}]]` : `- [[${stem}]]`;
  const lines = plain.text.split("\n");
  const at = lines.findIndex((candidate) => /^##[ \t]+Related[ \t]*$/i.test(candidate));
  if (at === -1) {
    const gap = plain.text.endsWith("\n\n") ? "" : plain.text.endsWith("\n") ? "\n" : "\n\n";
    return plain.back(`${plain.text}${gap}## Related\n${line}\n`);
  }
  let end = at + 1;
  while (end < lines.length && !/^#{1,6}[ \t]/.test(lines[end]!)) end++;
  const section = lines.slice(at + 1, end);
  if (section.some((candidate) => new RegExp(`\\[\\[(?:[^\\]|#]*/)?${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[#|][^\\]]*)?\\]\\]`, "i").test(candidate))) return text;
  // after the last list item of the section, before any blank lines that end it
  let insertAt = at + 1;
  for (let i = at + 1; i < end; i++) if (lines[i]!.trim() !== "") insertAt = i + 1;
  lines.splice(insertAt, 0, line);
  return plain.back(lines.join("\n"));
}

/** `text` (a decision page) with its `status` set and `decided` dated, in the front matter (one made when there is none). */
export function withDecision(text: string, status: "decided" | "rejected", today: string): string {
  const plain = plainText(text);
  const [frontmatter, body] = splitFrontmatter(plain.text);
  const lines = frontmatter === "" ? [] : frontmatter.split("\n");
  const set = (field: string, value: string) => {
    const at = lines.findIndex((line) => new RegExp(`^${field}:(\\s|$)`).test(line));
    if (at === -1) lines.push(`${field}: ${value}`);
    else lines[at] = `${field}: ${value}`;
  };
  set("status", status);
  set("decided", today);
  set("updated", today);
  return plain.back(`---\n${lines.join("\n")}\n---\n${frontmatter === "" ? plain.text : body}`);
}
