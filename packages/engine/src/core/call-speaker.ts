// The owner named a voice that a call's transcript called "Unknown speaker": the call is brought up to date, so that nothing heard on it
// is lost to the name coming late. Its capture says the name, on every line of the other side and in its `speaker` field. A capture still
// in the inbox is then filed with the name in it; one filed already has pages that said the speaker was unknown, so a capture is left for
// the agent (source `call-speaker`) to bring those pages up to date and link the person.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { splitFrontmatter, yamlScalar } from "./frontmatter.ts";
import type { Capture, Vault } from "./vault.ts";
import { UNKNOWN_SPEAKER, voiceName } from "./voices.ts";

/** The `source` of the capture that asks the agent to name the other person on a call filed earlier. */
export const CALL_SPEAKER_SOURCE = "call-speaker";

/** A capture id as the vault makes them: no path in it. */
const CAPTURE_ID = /^[\w.-]+$/;

export interface NamedCall {
  /** The call's capture, now naming the speaker; null when it is gone, or names no unknown speaker. */
  capture: string | null;
  /** The capture left for the agent, when the call had been filed already; null otherwise. */
  note: Capture | null;
}

/** `text` (a call's capture) with its unknown speaker named `name`: each line of theirs, and the `speaker` field. Null when it has none. */
export function withSpeakerNamed(text: string, name: string): string | null {
  const [frontmatter, body] = splitFrontmatter(text);
  const lines = new RegExp(`^(\\[\\d+:\\d\\d\\] )${UNKNOWN_SPEAKER}: `, "gm");
  const field = new RegExp(`^speaker:[ \\t]*${UNKNOWN_SPEAKER}[ \\t]*$`, "m");
  if (!lines.test(body) && !field.test(frontmatter)) return null;
  const named = body.replace(lines, (_, stamp: string) => `${stamp}${name}: `);
  if (!frontmatter) return named;
  return `---\n${frontmatter.replace(field, `speaker: ${yamlScalar(name)}`)}\n---\n${named}`;
}

/**
 * Names the other side of the call captured as `captureId` in `vault` `name` (`voiceName`): its capture, in the inbox or filed under raw/,
 * is written again with the name (whole, through a file beside it). When it was filed already, a `call-speaker` capture is left in the
 * inbox, which tells the agent to bring the call's pages up to date. Nothing for an id that isn't a capture's, an empty name, a capture
 * that is gone, or one with no unknown speaker left in it.
 */
export function nameCallSpeaker(vault: Vault, captureId: string, name: string, now = new Date()): NamedCall {
  const clean = voiceName(name);
  if (!clean || !CAPTURE_ID.test(captureId)) return { capture: null, note: null };
  const inbox = join(vault.inbox, `${captureId}.md`);
  const filed = vault.archivePath(inbox);
  const path = existsSync(inbox) ? inbox : existsSync(filed) ? filed : null;
  if (!path) return { capture: null, note: null };
  const named = withSpeakerNamed(readFileSync(path, "utf8"), clean);
  if (named === null) return { capture: null, note: null };
  const partial = `${path}.naming`;
  writeFileSync(partial, named);
  renameSync(partial, path);
  if (path === inbox) return { capture: path, note: null };
  const note = vault.newCapture(`The other person on the call [[${captureId}]] was ${clean}.`, {
    source: CALL_SPEAKER_SOURCE,
    context: { call: captureId, speaker: clean },
    now,
  });
  return { capture: path, note };
}
