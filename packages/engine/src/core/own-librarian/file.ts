// Avanzel's own librarian: files one capture with a small model tuned only for that, in this process. It does in code what an
// agent does with tools, and asks the model only for judgment and words:
//
// 1. reads the capture named in the file task's prompt, and every page on the shelves (front matter, summary, next steps);
// 2. picks ten candidate pages by search;
// 3. asks the model which pages to update or create (one call), then for each page's words (one call a page, together);
// 4. writes the pages, index.md and the log.md line in the library's format.
//
// A call is filed as a meeting page instead (calls.ts). It never deletes or moves anything, and never writes outside the
// shelves, meetings/, index.md and log.md. A port of the Python prototype the model was tuned with: own-librarian.test.ts
// holds it to the prototype's messages and files, byte for byte (test/fixtures/own-librarian/generate.py makes the cases).

import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { AvanzelError } from "../../types.ts";
import type { HostedEndpoint, HostedProvider } from "../hosted-model.ts";
import { fileCall } from "./calls.ts";
import { chatWith, jsonReply, type Chat } from "./chat.ts";
import { appendLog, createPage, eventDay, exists, frontMatter, grounded, indexLine, pageNames, readPage, readText, shelvesOf, slugOf, updatePage, type Words } from "./library.ts";
import { DECISION_SYSTEM, decisionTurn, newPageName, WRITE_SYSTEM, writeTurn, type Page } from "./prompts.ts";
import { candidates } from "./search.ts";
import { D, isDict, iterate, or, S, slice, sorted, split, stem, str, strip } from "./py.ts";

const CANDIDATES = 10;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** What the file task's prompt names: the capture, its id, the day and the minute of the filing. */
interface Task {
  capturePath: string;
  captureId: string;
  today: string;
  now: string;
}

function parsePrompt(prompt: string): Task {
  const capture = /File this new capture: `([^`]+)` \(capture id: ([^)]+)\)/u.exec(prompt);
  const today = new RegExp(`set \`updated: (${D}{4}-${D}{2}-${D}{2})\``, "u").exec(prompt);
  const now = new RegExp(`(?<![^\\n])${S}*- (${D}{4}-${D}{2}-${D}{2} ${D}{2}:${D}{2}) \\| file \\|`, "u").exec(prompt);
  if (!capture || !today || !now) throw new Error("This is not the file task's prompt: the capture, the date or the log line is missing.");
  return { capturePath: capture[1]!, captureId: capture[2]!, today: today[1]!, now: now[1]! };
}

interface Job {
  op: "update" | "create";
  path: string;
}

/** Files the capture the file task's `prompt` names into the library at `root`, asking `chat`; says what it did. */
export async function fileCapture(root: string, prompt: string, chat: Chat, signal?: AbortSignal): Promise<string> {
  const { capturePath, captureId, today, now } = parsePrompt(prompt);
  const [fields, body] = frontMatter(readText(join(root, capturePath)));
  const source = fields.get("source");
  if (source === "call" || source === "call-speaker") return fileCall(root, chat, body, captureId, today, now, signal);
  const note = source === "agent" ? body : "";
  let capture = split(body).join(" ");
  if (source === "agent") {
    // A note from another agent says what it is about in its fields; the model reads them with the words.
    let head = ["title", "shelf", "project", "related", "supersedes"].filter((key) => fields.get(key)).map((key) => `${key}: ${fields.get(key)}`).join("; ");
    // The note's own day: what it reports happened then, not on the day it is filed.
    if (fields.get("created")) head += `; written on ${slice(fields.get("created")!, 0, 10)}`;
    if (head) capture = `(A note from the agent ${fields.get("agent") ?? "unknown"}. ${head})\n${capture}`;
  }
  const shelves = shelvesOf(root);
  const pages = shelves.flatMap((shelf) => pageNames(join(root, shelf.name)).map((name) => readPage(root, `${shelf.name}/${name}`)));
  const known = new Map(candidates(pages, capture, CANDIDATES, fields).map((page) => [page.path, page]));
  const tags = sorted(new Set(pages.flatMap((page) => page.tags)));

  const decision = [{ role: "system", content: DECISION_SYSTEM }, { role: "user", content: decisionTurn(today, shelves, [...known.values()], capture, tags) }] as const;
  const answer = jsonReply(await chat(decision, 400));
  if (!isDict(answer)) throw new TypeError("The model's decision is not a JSON object.");
  const shelfNames = new Set(shelves.map((shelf) => shelf.name));
  const jobs: Job[] = [
    ...iterate(Object.hasOwn(answer, "update") ? answer.update : []).filter((path) => typeof path === "string" && known.has(path)).map((path) => ({ op: "update" as const, path: path as string })),
    ...iterate(Object.hasOwn(answer, "create") ? answer.create : []).filter((shelf) => typeof shelf === "string" && shelfNames.has(shelf)).map((shelf) => ({ op: "create" as const, path: `${shelf}/new.md` })),
  ];
  if (!jobs.length) {
    // The owner's words are never dropped: when the model finds no page for a capture, it is kept as a note of its own.
    const fallback = shelfNames.has("memories") ? "memories" : shelves[0]?.name;
    if (fallback === undefined) throw new Error("The library has no shelf to file on.");
    jobs.push({ op: "create", path: `${fallback}/new.md` });
  }
  const pageOf = (job: Job): Page | null => (job.op === "update" ? (known.get(job.path) ?? null) : null);
  const titles = jobs.map((job) => pageOf(job)?.title ?? newPageName(job.path.split("/")[0]!));
  const title = strip(fields.get("title") ?? "", "\"'");

  const wordsFor = async (number: number): Promise<Words> => {
    const job = jobs[number]!;
    const page = pageOf(job);
    const turn = writeTurn(today, capture, job.path, page, titles.filter((_, other) => other !== number));
    const found = jsonReply(await chat([{ role: "system", content: WRITE_SYSTEM }, { role: "user", content: turn }], 900));
    if (!isDict(found) || typeof found.log !== "string" || !strip(found.log)) throw new Error("no log sentence");
    return grounded(found as Words, capture, today, title, page ? `${page.title} ${page.summary} ${page.steps.join(" ")}` : "");
  };
  // One page that cannot be written must not lose the others.
  const written = await Promise.all(jobs.map((_, number) => wordsFor(number).catch(() => null)));
  signal?.throwIfAborted(); // a stopped run writes nothing, as a stopped process would not

  // Settle the paths first, so the pages can name each other under Related.
  const done: Array<{ job: Job; words: Words; rel: string }> = [];
  for (const [number, wrote] of written.entries()) {
    if (wrote === null) continue;
    let words = wrote;
    let job = jobs[number]!;
    if (job.op === "create") {
      const shelf = job.path.split("/")[0]!;
      let slug = str(Object.hasOwn(words, "slug") ? words.slug : "");
      if (!SLUG.test(slug) || slug.split("-").length - 1 >= 8) {
        // No usable name from the model, or a whole sentence as one: a short name from the title.
        slug = slugOf(str(or(words.title, slug)), `note-${slice(captureId, 0, 17)}`);
      }
      job = { op: "create", path: `${shelf}/${slug}.md` };
      if (exists(root, job.path)) {
        // The thing has a page after all: add to it. The model never saw that page, so its summary can't replace the page's.
        job = { op: "update", path: job.path };
        words = { ...words, summary: null };
      }
    }
    done.push({ job, words, rel: job.path });
  }
  if (!done.length) throw new Error("The model wrote nothing usable for this capture.");
  const names = done.map(({ rel }) => stem(rel.split("/").at(-1)!));
  const day = eventDay(fields.get("created") ?? "", today);
  for (const [number, { job, words, rel }] of done.entries()) {
    const own = names[number]!;
    const related = names.filter((name) => name !== own);
    // The whole note goes on the first page only; the others carry their summary line and link to it.
    const detail = isDeepStrictEqual(done[number], done[0]) ? note : "";
    if (job.op === "update") {
      updatePage(root, rel, words, today, captureId, related, detail, day);
    } else {
      createPage(root, rel, words, today, captureId, related, detail, day);
      const [made] = frontMatter(readText(join(root, rel)));
      indexLine(root, rel.split("/")[0]!, own, made.get("title") ?? own, made.get("status") ?? null);
    }
  }
  appendLog(root, `- ${now} | file | [[${captureId}]] → ${names.map((name) => `[[${name}]]`).join(", ")}`);
  const updated = done.flatMap(({ job }, index) => (job.op === "update" ? [names[index]!] : []));
  const created = done.flatMap(({ job }, index) => (job.op === "create" ? [names[index]!] : []));
  return [updated.length ? `Updated ${updated.join(", ")}.` : "", created.length ? `Created ${created.join(", ")}.` : ""].filter(Boolean).join(" ");
}

/** Holds the model's server for a run; a run stopped while the server starts lets it go as soon as it has started. */
async function acquire(provider: HostedProvider, signal: AbortSignal): Promise<HostedEndpoint> {
  signal.throwIfAborted();
  const acquiring = provider.acquire();
  let onAbort = () => {};
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([acquiring, stopped]);
  } catch (error) {
    void acquiring.then((endpoint) => endpoint.release(), () => {});
    throw error;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * The librarian as a harness runs it (`HarnessSpec.run`): it files the capture the file task's prompt names, on the filing
 * model's server (`ownModel`), which it holds for the run. It says why it can't run, as an AvanzelError, for any other task and
 * where that server isn't available.
 */
export async function runOwnLibrarian(prompt: string, vault: string, { signal, ownModel }: { signal: AbortSignal; ownModel: HostedProvider | null }): Promise<string> {
  if (!prompt.startsWith("Avanzel task: file")) {
    throw new AvanzelError("The Avanzel librarian only files captures. Asking, reviews and studying need another agent: choose one in Settings → Agents.");
  }
  if (!ownModel) throw new AvanzelError("The Avanzel librarian's model isn't available here.");
  const endpoint = await acquire(ownModel, signal);
  try {
    return await fileCapture(vault, prompt, chatWith(endpoint, signal), signal);
  } finally {
    endpoint.release();
  }
}
