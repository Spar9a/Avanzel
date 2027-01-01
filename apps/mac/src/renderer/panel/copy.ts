// The panel's words that are made from values: a page's date, a review's next run and how its last one ended, and the day's line.
import { SHELVES } from "@avanzel/ui";
import type { PanelPage, PanelReview } from "../../shared/ipc.ts";
import { REVIEW_STOPPING } from "../settings/copy.ts";

const MONTH_DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const MONTH_DAY_YEAR = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const WEEKDAY = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
const TIME = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

const localDay = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** A page's day, YYYY-MM-DD: "Today", "Yesterday", "6 Nov", or "6 Nov 2025" for another year. */
export function pageDay(day: string | null, now = new Date()): string {
  if (!day) return "";
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return day;
  const date = new Date(y, m - 1, d);
  if (day === localDay(now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (day === localDay(yesterday)) return "Yesterday";
  return (y === now.getFullYear() ? MONTH_DAY : MONTH_DAY_YEAR).format(date);
}

/** When, from an ISO time: "today at 21:00", "tomorrow at 21:00", "Sun at 18:00", "12 Nov at 18:00". */
export function when(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const time = TIME.format(date);
  const day = localDay(date);
  if (day === localDay(now)) return `today at ${time}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (day === localDay(tomorrow)) return `tomorrow at ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (day === localDay(yesterday)) return `yesterday at ${time}`;
  const days = (date.getTime() - now.getTime()) / 86_400_000;
  if (days > 0 && days < 6) return `${WEEKDAY.format(date)} at ${time}`;
  return `${MONTH_DAY.format(date)} at ${time}`;
}

/** What a review's line says of its next run: "Running…" or how far it is, "Stopping…", "Next today at 21:00", or "Off". */
export function reviewState(review: PanelReview, now = new Date()): string {
  if (review.stopping) return REVIEW_STOPPING;
  if (review.running) return review.progress ?? "Running…";
  if (!review.enabled) return "Off";
  return review.next ? `Next ${when(review.next, now)}` : "On";
}

/** How a review's last run ended, from its notification, with when: "Last today at 06:10: Nothing to file." */
export function reviewOutcome(review: PanelReview, now = new Date()): string | null {
  const outcome = review.outcome;
  if (outcome) {
    const told = outcome.title === review.name ? outcome.body : `${outcome.title.replace(`${review.name}: `, "")}. ${outcome.body}`;
    return `Last ${when(outcome.at, now)}: ${told}`;
  }
  return review.lastRun ? `Last ran ${when(review.lastRun, now)}.` : null;
}

/** The inbox's line on Capture, under the head that counts the day: "2 notes wait in the inbox." */
export function inboxLine(inbox: number): string {
  if (inbox === 0) return "The inbox is empty.";
  return `${inbox} ${inbox === 1 ? "note waits" : "notes wait"} in the inbox.`;
}

/** How Library's tab counts the library's pages, which the panel calls notes: "1 note", "12 notes". */
export const notesLabel = (count: number) => `${count} ${count === 1 ? "note" : "notes"}`;

/** Chat's words: the line before the first question, its field's name and hints, New chat, and Library's way into it. */
export const CHAT_EMPTY = "Ask your library a question, then keep asking about the answer. Answers come only from your notes, unless you ask for more.";
export const CHAT_FIELD = "Chat with your library";
export const CHAT_FIRST = "Ask a question";
export const CHAT_FOLLOW_UP = "Ask a follow-up";
export const NEW_CHAT = "New chat";
export const CHAT_CLEARED = "Chat cleared";
export const CONTINUE_IN_CHAT = "Continue in chat";

/** The orders Library can list its pages in. */
export const SORTS = ["changed", "made", "title", "shelf"] as const;
export type PageSort = (typeof SORTS)[number];

const SORT_LABELS: Record<PageSort, string> = {
  changed: "Newest change",
  made: "Newest made",
  title: "Title",
  shelf: "Shelf",
};
export const sortLabel = (sort: PageSort) => SORT_LABELS[sort];

/** What Library shows: every page, a shelf's (one of the six, or another, by its folder), or those of one status. */
export type PageFilter = { kind: "all" } | { kind: "shelf"; shelf: string } | { kind: "status"; status: string };

/**
 * Library's question about a shelf the librarian suggested, the Notice's title: its body is the shelf's definition, then what Make shelf
 * does (`shelfMakesLine`). The name comes after "called", so no "a" or "an" has to be guessed from its first letter.
 */
export function shelfQuestion(name: string): string {
  return `Make a shelf called ${name}?`;
}

/**
 * Library's For you: a pair of pages that belong together and aren't linked (the Notice's title), why (its body, from the engine's reasons:
 * "same capture", "one names the other", "same project", "same repo", "shared tags"), and the two answers; a decision an agent saved as
 * proposed, with since when, and its two answers.
 */
export function linkQuestion(a: string, b: string): string {
  return `Link ${a} and ${b}?`;
}
export function linkReasonsLine(reasons: readonly string[]): string {
  const said: Record<string, string> = {
    "same capture": "they came from the same thought",
    "one names the other": "one names the other",
    "same project": "they are in the same project",
    "same repo": "they name the same repository",
    "shared tags": "they share three tags or more",
  };
  const parts = reasons.map((reason) => said[reason] ?? reason);
  const sentence = parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}. Link adds the second page under the first one's Related; Not these asks no more about them.`;
}
export const LINK_PAGES = "Link";
export const NOT_THESE = "Not these";
export function decisionQuestion(title: string): string {
  return `Confirm the decision “${title}”?`;
}
export function decisionLine(summary: string, since: string | null): string {
  const waiting = since ? `Proposed since ${since}.` : "Proposed by an agent.";
  return `${summary ? `${summary} ` : ""}${waiting} Confirm makes it a decision agents can rely on; Reject turns it down.`;
}
export const CONFIRM_DECISION = "Confirm";
export const REJECT_DECISION = "Reject";

/** What Make shelf does, after the definition in Library's question: the suggestion's `pages` move onto the shelf, and Undo takes them back. */
export function shelfMakesLine(pages: number): string {
  return pages === 1
    ? "Making it moves the suggested page onto it, and Undo takes it back."
    : "Making it moves the suggested pages onto it, and Undo takes them back.";
}

const SHELF_ORDER: readonly string[] = SHELVES;

/** `pages` in the order `sort` names; ties keep the newest change first. A new list, the given one is left as it was. */
export function sortPages(pages: readonly PanelPage[], sort: PageSort): PanelPage[] {
  const newest = (a: string | null, b: string | null) => (b ?? "").localeCompare(a ?? "");
  const byChange = (a: PanelPage, b: PanelPage) => newest(a.updated ?? a.created, b.updated ?? b.created);
  const list = [...pages];
  if (sort === "changed") return list.sort(byChange);
  if (sort === "made") return list.sort((a, b) => newest(a.created, b.created) || byChange(a, b));
  if (sort === "title") return list.sort((a, b) => a.title.localeCompare(b.title) || byChange(a, b));
  // The six in their order, then the shelves outside them (the owner's, meetings) by folder, then the pages on none.
  const rank = (p: PanelPage) => (p.shelf === null ? SHELF_ORDER.length + 1 : SHELF_ORDER.includes(p.shelf) ? SHELF_ORDER.indexOf(p.shelf) : SHELF_ORDER.length);
  const other = (a: PanelPage, b: PanelPage) => (rank(a) === SHELF_ORDER.length ? (a.shelf ?? "").localeCompare(b.shelf ?? "") : 0);
  return list.sort((a, b) => rank(a) - rank(b) || other(a, b) || byChange(a, b));
}

/** Learn this library's card in Library on a study that is ready (Not now on the offer is settings/copy.ts's `STUDY_OFFER_LATER`). */
export const REVIEW_STUDY = "Review";
/** A study that paused on a failed run: its card opens Settings, which says why and goes on with it. */
export const STUDY_OPEN_SETTINGS = "Open Settings";

/** Library's question about a voice heard on a call (`VoiceQuestion`): its field, and its two answers. */
export const VOICE_NAME_FIELD = "Their name";
export const SAVE_VOICE_NAME = "Save name";
export const FORGET_VOICE = "Forget this voice";
