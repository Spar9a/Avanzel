// The words about voices heard on calls ("Remember voices") that the main process (the evening review's notification) and the panel
// (Library's question) share.
import type { VoiceAsk } from "./ipc.ts";

/** "at 14:10" on the day of `now`, else "on 30 Nov at 14:10": when the call was, in the person's own time. */
export function callWhen(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (at.toDateString() === now.toDateString()) return `at ${time}`;
  return `on ${at.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} at ${time}`;
}

/**
 * Library's question about a voice: "Who did you speak with on the Zoom call at 14:10?", or "…on the call at 14:10?" when the app isn't
 * known. One person: a call where several spoke is never asked about.
 */
export function voiceQuestion(ask: Pick<VoiceAsk, "app" | "heardAt">, now: Date = new Date()): string {
  return `Who did you speak with on the ${ask.app ? `${ask.app} call` : "call"} ${callWhen(ask.heardAt, now)}?`;
}

/** What Library's question says under its title: the first words the voice said, and the name it sounded a little like. */
export function voiceAskBody(ask: Pick<VoiceAsk, "excerpt" | "maybe">): string {
  const said = ask.excerpt ? `They said: “${ask.excerpt}”` : "";
  const like = ask.maybe ? `The voice sounded a little like ${ask.maybe}.` : "";
  return [said, like, "Name them once, and later calls will know them."].filter(Boolean).join(" ");
}

/** A name as names are compared: one Unicode form, one case, no spaces around it. */
const nameKey = (name: string): string => name.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * What saving `name` for a voice would do, given the name it has (`own`, null for a voice no one named), the people Avanzel knows by
 * voice (`names`) and those it sounds alike to (`alike`): `same`, its own name again (nothing to save); `free`, no one has it; `join`,
 * someone it sounds alike to has it, so they are one person and become one; `ask`, someone it doesn't sound like has it, so the owner
 * is asked whether they are the same person first. Two people never share a name.
 */
export function sameNameCheck(name: string, own: string | null, names: readonly string[], alike: readonly string[]): "same" | "free" | "join" | "ask" {
  const key = nameKey(name);
  if (own !== null && key === nameKey(own)) return name.trim() === own ? "same" : "free"; // a change of case is a rename
  if (!names.some((known) => nameKey(known) === key)) return "free";
  return alike.some((known) => nameKey(known) === key) ? "join" : "ask";
}

/** The question when a name typed for a voice is someone's whose voice sounds different. */
export function sameNameQuestion(name: string): string {
  return `You already know someone called ${name.trim()}, whose voice sounds different. Is this the same person?`;
}

/** The answers to `sameNameQuestion`. */
export const SOMEONE_ELSE = "Someone else";
export const SAME_PERSON = "Same person";

/** What the field says after Someone else, until the name is one no one has. */
export function nameTakenLine(name: string): string {
  return `Two people can't share a name. Add their surname, or something only they are called, such as ${name.trim()} from Berlin.`;
}

/** The evening review's line about the voices waiting for a name, or null when none wait. */
export function voiceAskLine(asks: readonly VoiceAsk[], now: Date = new Date()): string | null {
  if (asks.length === 0) return null;
  if (asks.length > 1) return `Library asks who you spoke with on ${asks.length} calls.`;
  const [ask] = asks;
  return `Library asks who you spoke with on the ${ask!.app ? `${ask!.app} call` : "call"} ${callWhen(ask!.heardAt, now)}.`;
}
