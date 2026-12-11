// What the owner's other agents look up in the library: one line per `search` and per `read_page`, in `.avanzel/use.log`, so that later
// the tags and links that get used can be told from the ones that don't. Paths and queries only, never a page's or a capture's words.
// The file stays on this Mac (the library's .gitignore lists it) and is capped: at MAX_BYTES it is moved aside once and begun anew.

import { appendFileSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { lstatOrNull, realFoldersTo } from "./inside.ts";

/** The log, in a folder of its own whose `.gitignore` keeps it out of git in every library, however old its own `.gitignore` is. */
export const USE_LOG = ".avanzel/use/log.jsonl";
/** How big the log may grow before it is moved aside to `use.log.1` and begun anew. */
export const USE_LOG_MAX_BYTES = 10 * 1024 * 1024;
const MAX_QUERY = 300;
const MAX_PATHS = 50;

export interface UseEntry {
  /** When, ISO. */
  at: string;
  /** The agent, as it named itself. */
  agent: string;
  tool: "search" | "read_page" | "project_context";
  /** The words searched for (search). */
  query?: string;
  /** The tag and shelf a search was narrowed to. */
  tag?: string;
  shelf?: string;
  /** The pages a search returned, in its order, or the page a read opened; library-relative. */
  paths: string[];
}

/** Append one use to the library's log. Never throws: a log that can't be written (a link in the way, no room) is simply not written. */
export function recordUse(root: string, entry: UseEntry): boolean {
  try {
    if (!realFoldersTo(root, USE_LOG, true)) return false;
    const path = join(root, USE_LOG);
    const ignore = join(dirname(path), ".gitignore");
    if (lstatOrNull(ignore) === null) writeFileSync(ignore, "*\n", { encoding: "utf8", flag: "wx" });
    const there = lstatOrNull(path);
    if (there && !there.isFile()) return false; // a link, or a folder: not ours to write
    if (there && statSync(path).size >= USE_LOG_MAX_BYTES) {
      rmSync(`${path}.1`, { force: true });
      renameSync(path, `${path}.1`);
    }
    const line: UseEntry = {
      at: entry.at,
      agent: [...entry.agent].slice(0, 60).join(""),
      tool: entry.tool,
      ...(entry.query === undefined ? {} : { query: [...entry.query].slice(0, MAX_QUERY).join("") }),
      ...(entry.tag === undefined ? {} : { tag: [...entry.tag].slice(0, 60).join("") }),
      ...(entry.shelf === undefined ? {} : { shelf: [...entry.shelf].slice(0, 60).join("") }),
      paths: entry.paths.slice(0, MAX_PATHS),
    };
    appendFileSync(path, `${JSON.stringify(line)}\n`, { encoding: "utf8", mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/** The log's entries, oldest first; a line that isn't one is skipped. Empty without a log. */
export function readUseLog(root: string): UseEntry[] {
  const path = join(root, USE_LOG);
  if (!lstatOrNull(path)?.isFile() || !realFoldersTo(root, USE_LOG, false)) return [];
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const entries: UseEntry[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as Partial<UseEntry>;
      if (typeof parsed.at === "string" && (parsed.tool === "search" || parsed.tool === "read_page" || parsed.tool === "project_context") && Array.isArray(parsed.paths)) {
        entries.push(parsed as UseEntry);
      }
    } catch {
      // not a line of ours
    }
  }
  return entries;
}
