// What links to each page: the wikilinks and embeds the shelf pages carry, read once for a library, resolved as a page's checks resolve
// them (by file name, any case; a folder in the link must be the end of the file's path). The app shows a page's backlinks and gives
// them to agents, so no rule asks the librarian to keep "Related" on both pages by hand.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { markdownFiles, pageMeta } from "./pages.ts";
import { key, outsideCode, plainFile, plainText, stemOf, topFolder, WIKILINK } from "./rename-person.ts";
import { SPECIAL_DIRS } from "./shelves.ts";

/** A page that links to another. */
export interface Backlink {
  path: string;
  title: string | null;
}

/** A page of a shelf: Markdown in a top-level folder that is not one Avanzel keeps for itself. */
const isShelfPage = (rel: string): boolean => rel.toLowerCase().endsWith(".md") && rel.includes("/") && !SPECIAL_DIRS.includes(topFolder(rel));

/** The library's links between its shelf pages, read once. */
export class LinkIndex {
  /** A page → the pages that link to it, sorted by path. */
  readonly #to = new Map<string, Backlink[]>();
  readonly #titles = new Map<string, string | null>();

  constructor(root: string) {
    const pages = markdownFiles(root).filter((rel) => isShelfPage(rel) && plainFile(root, rel));
    const stems = new Map<string, string[]>();
    const texts = new Map<string, string>();
    for (const rel of pages) {
      let text: string;
      try {
        text = readFileSync(join(root, rel), "utf8");
      } catch {
        continue;
      }
      texts.set(rel, text);
      this.#titles.set(rel, pageMeta(plainText(text).text).title);
      const stem = key(stemOf(rel));
      stems.set(stem, [...(stems.get(stem) ?? []), rel]);
    }
    for (const [rel, text] of texts) {
      const linked = new Set<string>();
      outsideCode(plainText(text).text, (part) => {
        for (const match of part.matchAll(WIKILINK)) {
          const target = resolve(match[2]!, stems);
          if (target !== null && target !== rel) linked.add(target);
        }
        return part;
      });
      for (const target of linked) {
        const list = this.#to.get(target) ?? [];
        list.push({ path: rel, title: this.#titles.get(rel) ?? null });
        this.#to.set(target, list);
      }
    }
    for (const list of this.#to.values()) list.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  /** The pages that link to `rel` (library-relative), sorted by path; none for a page nothing links to, or that isn't a shelf page. */
  backlinksOf(rel: string): Backlink[] {
    return [...(this.#to.get(rel.normalize("NFC")) ?? this.#to.get(rel) ?? [])];
  }

  count(rel: string): number {
    return this.backlinksOf(rel).length;
  }
}

/** The page a link's target means, or null: no page of that name, or two it could be. */
function resolve(target: string, stems: ReadonlyMap<string, string[]>): string | null {
  const slash = target.lastIndexOf("/");
  const folder = slash === -1 ? "" : target.slice(0, slash).normalize("NFC");
  const name = target.slice(slash + 1).replace(/\.md$/i, "");
  const stem = name.includes("^") ? name.slice(0, name.indexOf("^")) : name;
  const candidates = (stems.get(key(stem)) ?? []).filter((rel) => folder === "" || `/${rel.slice(0, rel.lastIndexOf("/")).normalize("NFC")}`.endsWith(`/${folder}`));
  return candidates.length === 1 ? candidates[0]! : null;
}

export const linkIndex = (root: string): LinkIndex => new LinkIndex(root);
