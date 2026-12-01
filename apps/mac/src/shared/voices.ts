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

/** The evening review's line about the voices waiting for a name, or null when none wait. */
export function voiceAskLine(asks: readonly VoiceAsk[], now: Date = new Date()): string | null {
  if (asks.length === 0) return null;
  if (asks.length > 1) return `Library asks who you spoke with on ${asks.length} calls.`;
  const [ask] = asks;
  return `Library asks who you spoke with on the ${ask!.app ? `${ask!.app} call` : "call"} ${callWhen(ask!.heardAt, now)}.`;
}
