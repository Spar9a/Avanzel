// Projects: a page per project with a section Avanzel generates from the pages that name it (`project: <file name>` in their front
// matter), and the same, with more, for the owner's other agents (`project_context`). A project page is one on a `projects/` folder, or
// any page with `kind: project`. Decisions are pages with `kind: decision` (their `status`: proposed, decided or rejected); calls are the
// pages of `meetings/`, whose open `- [ ]` lines are the to-dos nothing has reached a coding agent with so far.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { linkIndex } from "./backlinks.ts";
import { flowItems, frontmatterFields, splitFrontmatter } from "./frontmatter.ts";
import { lstatOrNull, realFoldersTo, replaceInside } from "./inside.ts";
import { markdownFiles } from "./pages.ts";
import { aliasesIn, fieldLines, key, listItems, outsideCode, plainFile, plainText, stemOf, topFolder, WIKILINK } from "./rename-person.ts";
import { folderKey, SPECIAL_DIRS } from "./shelves.ts";

export const PROJECT_SECTION_START = "<!-- avanzel:project -->";
export const PROJECT_SECTION_END = "<!-- /avanzel:project -->";
const SECTION_HEADING = "## In this project";
/** How many days back "changed this week" reaches. */
const WEEK_DAYS = 7;
const MOST_LISTED = 30;
const MOST_TODOS = 20;

/** A page as the project index knows it. */
export interface ProjectPage {
  path: string;
  title: string;
  kind: string | null;
  status: string | null;
  updated: string | null;
  tags: string[];
  /** The projects it names (`project:`), by file name as written. */
  projects: string[];
  repo: string | null;
  /** The `- [ ]` lines, as written without the mark. */
  openTodos: string[];
  /** Mentions of pull requests: `#123`, `PR 123`, `!12` and GitHub or GitLab pull or merge request addresses. */
  pullRequests: string[];
  /** The pages it links to, library-relative (only pages that exist). */
  links: string[];
  /** The page's first paragraph, in plain words. */
  summary: string;
}

/** A project as agents and the generated section see it. */
export interface ProjectContext {
  project: { path: string; title: string; status: string | null; summary: string };
  decisions: Array<{ path: string; title: string; status: string | null; updated: string | null }>;
  calls: Array<{ path: string; title: string; updated: string | null; open_todos: string[] }>;
  people: Array<{ path: string; title: string }>;
  work: Array<{ path: string; title: string; status: string | null; updated: string | null }>;
  pull_requests: string[];
  neighbours: Array<{ path: string; title: string; shared: string[] }>;
  changed_elsewhere_this_week: Array<{ path: string; title: string; updated: string | null }>;
}

const isShelfPage = (rel: string): boolean => rel.toLowerCase().endsWith(".md") && rel.includes("/") && !SPECIAL_DIRS.includes(topFolder(rel));
const PULL_REQUEST = /\b(?:PR|MR)\s*#?\d+\b|(?<![\w/])#\d{1,5}\b|(?<![\w/])!\d{1,6}\b|https?:\/\/[^\s)]+\/(?:pull|merge_requests)\/\d+/g;

/** Words written into a generated section or a link's label, made unable to end or start a link, a cell, a heading or a marker. */
export function safeLabel(text: string): string {
  return [...text.replace(/<!--|-->/g, " ").replace(/[[\]|#\r\n`]/g, " ").replace(/\s+/g, " ").trim()].slice(0, 120).join("");
}

/** Whether `rel` is under one of the folders the owner left out (`Settings.excludedFolders`). */
export function underExcluded(rel: string, excluded: readonly string[]): boolean {
  const top = folderKey(topFolder(rel));
  return excluded.some((folder) => folderKey(folder.replace(/\/+$/, "")) === top);
}

/** The library's pages as projects need them, read once. */
export class ProjectIndex {
  readonly pages: ProjectPage[] = [];
  readonly #byStem = new Map<string, ProjectPage[]>();
  readonly #byName = new Map<string, ProjectPage[]>();
  readonly #root: string;
  #linkedTo: ReturnType<typeof linkIndex> | null = null;

  /** `excluded`: the folders the owner left out, whose pages are neither projects nor members. */
  constructor(root: string, options: { excluded?: readonly string[] } = {}) {
    this.#root = root;
    const excluded = options.excluded ?? [];
    const rels = markdownFiles(root).filter((rel) => isShelfPage(rel) && !underExcluded(rel, excluded) && plainFile(root, rel));
    const stems = new Map<string, string[]>();
    for (const rel of rels) stems.set(key(stemOf(rel)), [...(stems.get(key(stemOf(rel))) ?? []), rel]);
    for (const rel of rels) {
      let text: string;
      try {
        text = readFileSync(join(root, rel), "utf8");
      } catch {
        continue;
      }
      const page = readProjectPage(rel, plainText(text).text, stems);
      this.pages.push(page);
      const byStem = key(stemOf(rel));
      this.#byStem.set(byStem, [...(this.#byStem.get(byStem) ?? []), page]);
      for (const name of [page.title, ...aliasesIn(splitFrontmatter(plainText(text).text)[0].split("\n"))]) {
        this.#byName.set(key(name), [...(this.#byName.get(key(name)) ?? []), page]);
      }
    }
  }

  /** The library's links, read the first time a project's members are asked for. */
  get #links(): ReturnType<typeof linkIndex> {
    this.#linkedTo ??= linkIndex(this.#root);
    return this.#linkedTo;
  }

  /** The project pages: on a projects folder, or `kind: project`. */
  projects(): ProjectPage[] {
    return this.pages.filter((page) => isProjectPage(page));
  }

  /** The project page `name` means: its file name, else its title or an alias, each in any case; null for none or two. */
  find(name: string): ProjectPage | null {
    const given = name.replace(/\.md$/i, "").replace(/^\[\[|\]\]$/g, "");
    const byStem = (this.#byStem.get(key(given.slice(given.lastIndexOf("/") + 1))) ?? []).filter(isProjectPage);
    if (byStem.length === 1) return byStem[0]!;
    if (byStem.length > 1) return null;
    const byName = (this.#byName.get(key(given)) ?? []).filter(isProjectPage);
    return byName.length === 1 ? byName[0]! : null;
  }

  /** The pages that name `project` in their front matter, or link to it from a people or meetings page, the project page itself left out. */
  members(project: ProjectPage): ProjectPage[] {
    const stem = key(stemOf(project.path));
    const named = this.pages.filter((page) => page.path !== project.path && page.projects.some((name) => key(name.slice(name.lastIndexOf("/") + 1)) === stem));
    const linked = this.#links.backlinksOf(project.path).map((link) => link.path);
    const byLink = this.pages.filter((page) => linked.includes(page.path) && !named.includes(page) && page.path !== project.path && ["people", "meetings"].includes(key(topFolder(page.path))));
    return [...named, ...byLink];
  }

  /** Everything agents are told about `project`, as of `today` (YYYY-MM-DD). */
  context(project: ProjectPage, today: string): ProjectContext {
    const members = this.members(project);
    const inProject = new Set([project.path, ...members.map((page) => page.path)]);
    const people = new Map<string, ProjectPage>();
    for (const page of members) {
      if (key(topFolder(page.path)) === "people") people.set(page.path, page);
      for (const link of page.links) {
        const linked = this.pages.find((other) => other.path === link);
        if (linked && key(topFolder(linked.path)) === "people") people.set(linked.path, linked);
      }
    }
    for (const link of project.links) {
      const linked = this.pages.find((other) => other.path === link);
      if (linked && key(topFolder(linked.path)) === "people") people.set(linked.path, linked);
    }
    const decisions = members.filter((page) => isDecision(page)).sort(byDecision);
    const calls = members.filter((page) => key(topFolder(page.path)) === "meetings").sort(byUpdatedDesc);
    const work = members.filter((page) => !isDecision(page) && key(topFolder(page.path)) !== "meetings" && key(topFolder(page.path)) !== "people").sort(byUpdatedDesc);
    const pullRequests = [...new Set([project, ...members].flatMap((page) => page.pullRequests))];
    const since = daysBefore(today, WEEK_DAYS);
    const changedElsewhere = this.pages
      .filter((page) => !inProject.has(page.path) && !isProjectPage(page) && page.updated !== null && page.updated >= since && page.updated <= today)
      .sort(byUpdatedDesc)
      .slice(0, MOST_LISTED);
    const neighbours = this.projects()
      .filter((other) => other.path !== project.path)
      .map((other) => {
        const otherMembers = this.members(other);
        const otherPeople = new Set(otherMembers.filter((page) => key(topFolder(page.path)) === "people").map((page) => page.path));
        for (const page of [other, ...otherMembers]) for (const link of page.links) if (key(topFolder(link)) === "people") otherPeople.add(link);
        const sharedPeople = [...people.keys()].filter((path) => otherPeople.has(path)).map((path) => people.get(path)!.title);
        const sharedTags = project.tags.filter((tag) => other.tags.includes(tag));
        return { path: other.path, title: other.title, shared: [...sharedPeople, ...sharedTags] };
      })
      .filter((neighbour) => neighbour.shared.length > 0)
      .sort((a, b) => b.shared.length - a.shared.length || (a.path < b.path ? -1 : 1));
    return {
      project: { path: project.path, title: project.title, status: project.status, summary: project.summary },
      decisions: decisions.slice(0, MOST_LISTED).map(({ path, title, status, updated }) => ({ path, title, status, updated })),
      calls: calls.slice(0, MOST_LISTED).map(({ path, title, updated, openTodos }) => ({ path, title, updated, open_todos: openTodos.slice(0, MOST_TODOS) })),
      people: [...people.values()].sort((a, b) => (a.title < b.title ? -1 : 1)).slice(0, MOST_LISTED).map(({ path, title }) => ({ path, title })),
      work: work.slice(0, MOST_LISTED).map(({ path, title, status, updated }) => ({ path, title, status, updated })),
      pull_requests: pullRequests.slice(0, MOST_LISTED),
      neighbours: neighbours.slice(0, MOST_LISTED),
      changed_elsewhere_this_week: changedElsewhere.map(({ path, title, updated }) => ({ path, title, updated })),
    };
  }
}

export const isProjectPage = (page: Pick<ProjectPage, "path" | "kind">): boolean => key(topFolder(page.path)) === "projects" || key(page.kind ?? "") === "project";
const isDecision = (page: ProjectPage): boolean => key(page.kind ?? "") === "decision";

/** Decisions in force first (decided), then proposed, then the rest; newest first within each. */
function byDecision(a: ProjectPage, b: ProjectPage): number {
  const rank = (page: ProjectPage) => (key(page.status ?? "") === "decided" ? 0 : key(page.status ?? "") === "proposed" ? 1 : 2);
  return rank(a) - rank(b) || byUpdatedDesc(a, b);
}

const byUpdatedDesc = (a: ProjectPage, b: ProjectPage): number => (b.updated ?? "").localeCompare(a.updated ?? "") || (a.path < b.path ? -1 : 1);

function daysBefore(today: string, days: number): string {
  const date = new Date(`${today}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return today;
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

/** One page, read for what projects need. `stems` resolves its links. */
export function readProjectPage(rel: string, text: string, stems: ReadonlyMap<string, string[]>): ProjectPage {
  const [frontmatter, body] = splitFrontmatter(text);
  const fields = frontmatterFields(frontmatter);
  const lines = frontmatter.split("\n");
  const projectField = fields.get("project") ?? "";
  const rawProjects = projectField ? (projectField.trim().startsWith("[[") ? [projectField] : flowItems(projectField)) : blockList(lines, "project");
  const projects = rawProjects.map(projectName).filter(Boolean);
  const heading = /^#[ \t]+(.+?)[ \t]*$/m.exec(body)?.[1]?.trim();
  const title = fields.get("title") || heading || stemOf(rel);
  const links = new Set<string>();
  outsideCode(body, (part) => {
    for (const match of part.matchAll(WIKILINK)) {
      const target = match[2]!;
      const name = target.slice(target.lastIndexOf("/") + 1).replace(/\.md$/i, "").split("^")[0]!;
      const found = stems.get(key(name)) ?? [];
      if (found.length === 1 && found[0] !== rel) links.add(found[0]!);
    }
    return part;
  });
  const openTodos = body
    .split("\n")
    .map((line) => /^\s*[-*+]\s+\[ \]\s+(.*\S)\s*$/.exec(line)?.[1])
    .filter((line): line is string => line !== undefined);
  const pullRequests = [...new Set([...body.matchAll(PULL_REQUEST)].map((match) => match[0]))];
  return {
    path: rel,
    title,
    kind: fields.get("kind") || null,
    status: fields.get("status") || null,
    updated: fields.get("updated") || null,
    tags: tagsIn(lines),
    projects,
    repo: fields.get("repo") || null,
    openTodos,
    pullRequests,
    links: [...links],
    summary: firstParagraph(body),
  };
}

/** A project as named in `project:`, as the file name it means: `[[projects/avanzel|Avanzel]]`, `"avanzel"`, `avanzel.md` → `avanzel`. */
function projectName(raw: string): string {
  const inner = raw.trim().replace(/^["']|["']$/g, "").replace(/^\[\[|\]\]$/g, "").split("|")[0]!.split("#")[0]!.trim();
  return inner.slice(inner.lastIndexOf("/") + 1).replace(/\.md$/i, "");
}

/** The page's tags, from a flow list or a block list. */
function tagsIn(lines: readonly string[]): string[] {
  const at = fieldLines(lines, "tags");
  if (at === null) return [];
  const [start, end] = at;
  if (end === start + 1) return listItems(lines[start]!.replace(/^tags:\s*/, ""));
  return lines.slice(start + 1, end).map((line) => listItems(line.replace(/^\s*-\s*/, "")).join("")).filter(Boolean);
}

/** A block list field's items (`project:` then `- a` lines). */
function blockList(lines: readonly string[], field: string): string[] {
  const at = lines.findIndex((line) => new RegExp(`^${field}:\\s*$`).test(line));
  if (at === -1) return [];
  const items: string[] = [];
  for (let i = at + 1; i < lines.length && /^\s*-\s/.test(lines[i]!); i++) items.push(lines[i]!.replace(/^\s*-\s*/, "").replace(/^\[\[|\]\]$/g, "").trim());
  return items.filter(Boolean);
}

/** The first paragraph after the heading, as plain words, at most 300 characters. */
function firstParagraph(body: string): string {
  const outside = body.replace(new RegExp(`${escapeRegExp(PROJECT_SECTION_START)}[\\s\\S]*?${escapeRegExp(PROJECT_SECTION_END)}`, "g"), "");
  const paragraphs = outside.split(/\n\s*\n/).map((part) => part.trim());
  const first = paragraphs.find((part) => part !== "" && !part.startsWith("#") && !part.startsWith("<!--"));
  if (!first) return "";
  const words = first.replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_m, target: string, shown?: string) => shown ?? target).replace(/\s+/g, " ");
  return [...words].slice(0, 300).join("");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The generated section's text for a project, from its context. */
export function projectSection(context: ProjectContext): string {
  const link = (path: string, title: string) => {
    const label = safeLabel(title);
    return label && label !== stemOf(path) ? `[[${stemOf(path)}|${label}]]` : `[[${stemOf(path)}]]`;
  };
  const word = (text: string | null) => (text ? ` (${safeLabel(text)})` : "");
  const lines: string[] = [PROJECT_SECTION_START, SECTION_HEADING, ""];
  const list = (heading: string, items: string[]) => {
    if (items.length === 0) return;
    lines.push(`### ${heading}`, ...items.slice(0, MOST_LISTED).map((item) => `- ${item}`), "");
  };
  list(
    "Decisions",
    context.decisions.map(({ path, title, status }) => `${link(path, title)}${word(status)}`),
  );
  list(
    "Calls with open to-dos",
    context.calls.filter((call) => call.open_todos.length > 0).map(({ path, title, open_todos }) => `${link(path, title)}: ${open_todos.length} open`),
  );
  list(
    "People",
    context.people.map(({ path, title }) => link(path, title)),
  );
  list(
    "Work",
    context.work.map(({ path, title, status }) => `${link(path, title)}${word(status)}`),
  );
  // A pull request keeps its `#`: only what could end the list item or the section goes.
  const plainItem = (text: string) => text.replace(/<!--|-->/g, " ").replace(/[[\]|\r\n`]/g, " ").replace(/\s+/g, " ").trim();
  if (context.pull_requests.length) list("Pull requests", context.pull_requests.map(plainItem).filter(Boolean));
  if (lines.length === 3) lines.push("Nothing yet: pages that say `project: " + stemOf(context.project.path) + "` are listed here.", "");
  lines.push(PROJECT_SECTION_END);
  return lines.join("\n");
}

const SECTION_PAIR = new RegExp(`${escapeRegExp(PROJECT_SECTION_START)}(?:(?!${escapeRegExp(PROJECT_SECTION_START)})[\\s\\S])*?${escapeRegExp(PROJECT_SECTION_END)}`, "g");

/** `text` (a project page) with its generated section replaced, or added at the end; every other byte stays. */
export function withProjectSection(text: string, section: string): string {
  const plain = plainText(text);
  const pairs = [...plain.text.matchAll(SECTION_PAIR)];
  if (pairs.length > 0) {
    let out = "";
    let at = 0;
    pairs.forEach((pair, index) => {
      out += plain.text.slice(at, pair.index);
      let end = pair.index + pair[0].length;
      if (index === 0) out += section;
      else end += /^\n{1,2}/.exec(plain.text.slice(end))?.[0].length ?? 0;
      at = end;
    });
    return plain.back(out + plain.text.slice(at));
  }
  const gap = plain.text.endsWith("\n\n") ? "" : plain.text.endsWith("\n") ? "\n" : "\n\n";
  return plain.back(`${plain.text}${gap}${section}\n`);
}

/**
 * Rewrite every project page's generated section from the library as it is, as of `today`. Only a section that changed is written. The
 * paths written are returned. Nothing else on a page changes, not even `updated`: a generated list is not a change of the owner's.
 */
export function refreshProjectPages(root: string, today: string, excluded: readonly string[] = []): string[] {
  const index = new ProjectIndex(root, { excluded });
  const written: string[] = [];
  for (const project of index.projects()) {
    if (!plainFile(root, project.path) || !realFoldersTo(root, project.path, false) || lstatOrNull(join(root, project.path)) === null) continue;
    let text: string;
    try {
      text = readFileSync(join(root, project.path), "utf8");
    } catch {
      continue;
    }
    const next = withProjectSection(text, projectSection(index.context(project, today)));
    if (next !== text && replaceInside(root, project.path, next)) written.push(project.path);
  }
  return written;
}
