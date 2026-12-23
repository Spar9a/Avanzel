// The candidate pages a capture is shown with: the pages it names outright, then the best matches by shared word stems,
// rare stems counting more. The same search the model's training data was made with.

import type { Page } from "./prompts.ts";
import { escape, length, LETTER, removesuffix, slice, strip, sum, W } from "./py.ts";

const WORD = new RegExp(`${LETTER}{3,}`, "gu");
const LINK = /\[\[([^\]|#]+)\]\]/gu;
const FIELD_ITEMS = /[,[\]"']+/u;

/** Words cut to five letters: crude, but it joins "марафон" with "марафоне" and "running" with "runs" well enough. */
function stems(text: string): string[] {
  return (text.toLowerCase().match(WORD) ?? []).map((word) => slice(word, 0, 5));
}

function counted(items: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return counts;
}

/** Every page, best match for `query` first: shared stems weighted by how rare each is, over the page's size. */
function ranked(pages: readonly Page[], query: string): Page[] {
  const bags = pages.map((page) => counted(stems([page.title, page.title, page.summary, ...page.aliases, ...page.tags].join(" "))));
  const seen = counted(bags.flatMap((bag) => [...bag.keys()]));
  const asked = counted(stems(query));
  const scored = bags.map((bag, index) => {
    const parts = [...asked].filter(([stem]) => bag.has(stem)).map(([stem, count]) => Math.log(1 + pages.length / seen.get(stem)!) * Math.min(count, bag.get(stem)!));
    const size = [...bag.values()].reduce((total, count) => total + count, 0);
    return { score: sum(parts) / Math.sqrt(10 + size), index };
  });
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map(({ index }) => pages[index]!);
}

/**
 * The pages a capture names outright, in the order found: its [[links]], the pages its `related`, `project` and `supersedes`
 * fields give (notes from other agents carry those), and every page whose title or alias appears in its words.
 */
export function named(pages: readonly Page[], text: string, fields: ReadonlyMap<string, string> = new Map()): Page[] {
  const byName = new Map(pages.map((page) => [removesuffix(page.path.split("/").at(-1)!, ".md").toLowerCase(), page]));
  const found: Page[] = [];
  for (const [, link] of text.matchAll(LINK)) {
    const page = byName.get(link!.toLowerCase());
    if (page) found.push(page);
  }
  for (const key of ["related", "project", "supersedes"]) {
    for (const item of (fields.get(key) ?? "").split(FIELD_ITEMS)) {
      const page = byName.get(removesuffix(strip(item).toLowerCase(), ".md"));
      if (page) found.push(page);
    }
  }
  const low = text.toLowerCase();
  for (const page of pages) {
    for (const name of [page.title, ...page.aliases].map((each) => strip(each).toLowerCase())) {
      if (length(name) >= 4 && new RegExp(`(?<!${W})${escape(name)}(?!${W})`, "u").test(low)) {
        found.push(page);
        break;
      }
    }
  }
  const taken = new Set<string>();
  return found.filter((page) => !taken.has(page.path) && taken.add(page.path));
}

/** Up to `k` candidate pages for a capture: the pages it names first, then the best matches by shared words. */
export function candidates(pages: readonly Page[], text: string, k: number, fields: ReadonlyMap<string, string>): Page[] {
  const first = named(pages, text, fields).slice(0, k);
  const taken = new Set(first.map((page) => page.path));
  return [...first, ...ranked(pages, text).filter((page) => !taken.has(page.path)).slice(0, k - first.length)];
}

