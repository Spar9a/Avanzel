// Voices on calls: a voice heard on a call that no one has named waits in <userData>/voices.json, and Library asks who it was. Save name
// names it (later calls know them), Forget this voice drops it, and Settings → General's Forget all voices… forgets every voice.
// The voice model isn't run here: the engine's tests and call-voices.test.ts cover telling voices; this is the asking and the keeping.
import { expect, test, type Page } from "@playwright/test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { launchOn, panelOn, panelSnapshot } from "./capsule-helpers.ts";
import { call, makeLibrary, openSettings, paneOf } from "./helpers.ts";

const HEARD = new Date();
HEARD.setHours(14, 10, 0, 0);

/**
 * A userData with one voice that waits for a name, heard on a Zoom call at 14:10 today, and the calls whose transcripts call it "Unknown
 * speaker" (`calls`, in `library`). Its settings keep notes for the evening review, so a note left in the inbox stays there to be read.
 */
function withAVoice(calls: { library: string; capture: string }[] = []): string {
  const userData = mkdtempSync(path.join(tmpdir(), "avz-e2e-data-"));
  writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ version: 1, fileMode: "evening" }));
  const at = HEARD.toISOString();
  const voice = { id: "v1", name: null, vectors: [[1, 0, 0]], firstHeard: at, lastHeard: at, heard: { at, app: "Zoom", excerpt: "The budget is ready." }, calls };
  writeFileSync(path.join(userData, "voices.json"), JSON.stringify({ version: 1, voices: [voice] }));
  return userData;
}

/** A call's capture as `captureCall` writes it, its other side an unknown speaker: in the inbox, or filed under raw/. */
function unknownCall(library: string, id: string, where: "inbox" | "raw"): string {
  const dir = where === "inbox" ? path.join(library, "inbox") : path.join(library, "raw", id.slice(0, 4), id.slice(5, 7));
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.md`);
  writeFileSync(
    file,
    `---\nid: ${id}\ntype: capture\nsource: call\ncreated: 2026-12-01T14:10:00+08:00\napp: Zoom\nseconds: 60\nspeaker: Unknown speaker\n---\n\n` +
      "[00:00] You: Shall we start?\n\n[00:03] Unknown speaker: The budget is ready.\n",
  );
  return file;
}

const voicesIn = (userData: string) => JSON.parse(readFileSync(path.join(userData, "voices.json"), "utf8")).voices as { name: string | null }[];
const question = (panel: Page) => panel.getByRole("status").filter({ hasText: "Who did you speak with on the Zoom call at 14:10?" });

test("(a) Library asks who an unnamed voice was, and Save name names it for later calls", async () => {
  const userData = withAVoice();
  const { app } = await launchOn(await makeLibrary(), { AVANZEL_USER_DATA: userData });
  const panel = await panelOn(app, "library");
  const asked = question(panel);
  await expect(asked).toBeVisible();
  await expect(asked.getByText("They said: “The budget is ready.” Name them once, and later calls will know them.", { exact: true })).toBeVisible();
  await expect(asked.getByRole("button")).toHaveText(["Forget this voice", "Save name"]);
  await expect(asked.getByRole("button", { name: "Save name", exact: true })).toBeDisabled();
  await asked.getByRole("textbox", { name: "Their name", exact: true }).fill("Mark");
  await asked.getByRole("button", { name: "Save name", exact: true }).click();
  await expect.poll(() => voicesIn(userData).map((v) => v.name)).toEqual(["Mark"]);
  await expect(asked).toHaveCount(0);
  expect(statSync(path.join(userData, "voices.json")).mode & 0o777).toBe(0o600);
  expect((await panelSnapshot(app)).voiceAsks).toEqual([]);
  await call(app, "hidePanel");
  const settings = await openSettings(app);
  await expect(paneOf(settings, "General").getByText(/Avanzel knows 1 person by voice\./)).toBeVisible();
  await app.close();
});

test("(a2) Save name names the calls the voice was unknown on: one in the inbox in place, and a filed one with a note for the agent", async () => {
  const library = await makeLibrary();
  const waiting = unknownCall(library, "2026-12-01-141000-shall-we-start", "inbox");
  const filed = unknownCall(library, "2026-11-30-091500-shall-we-start", "raw");
  const userData = withAVoice([
    { library, capture: "2026-12-01-141000-shall-we-start" },
    { library, capture: "2026-11-30-091500-shall-we-start" },
  ]);
  const { app } = await launchOn(library, { AVANZEL_USER_DATA: userData });
  const panel = await panelOn(app, "library");
  await question(panel).getByRole("textbox", { name: "Their name", exact: true }).fill("Anna Petrova");
  await question(panel).getByRole("button", { name: "Save name", exact: true }).click();
  await expect.poll(() => voicesIn(userData).map((v) => v.name)).toEqual(["Anna Petrova"]);
  // Both transcripts name her now, on her lines and in their speaker field.
  for (const file of [waiting, filed]) {
    await expect.poll(() => readFileSync(file, "utf8")).toContain("[00:03] Anna Petrova: The budget is ready.");
    expect(readFileSync(file, "utf8")).toContain("speaker: Anna Petrova\n");
  }
  // The filed call's pages said she was unknown: a note waits for the agent to bring them up to date. The waiting call needs none.
  const notes = () =>
    readdirSync(path.join(library, "inbox"))
      .map((name) => readFileSync(path.join(library, "inbox", name), "utf8"))
      .filter((text) => text.includes("source: call-speaker"));
  await expect.poll(() => notes().length).toBe(1);
  expect(notes()[0]).toContain("call: 2026-11-30-091500-shall-we-start\nspeaker: Anna Petrova\n");
  expect(notes()[0]).toContain("The other person on the call [[2026-11-30-091500-shall-we-start]] was Anna Petrova.");
  // The voice keeps no call to name any more.
  expect(JSON.parse(readFileSync(path.join(userData, "voices.json"), "utf8")).voices[0].calls).toBeUndefined();
  await app.close();
});

test("(b) Forget this voice drops it, and Library asks nothing", async () => {
  const userData = withAVoice();
  const { app } = await launchOn(await makeLibrary(), { AVANZEL_USER_DATA: userData });
  const panel = await panelOn(app, "library");
  await question(panel).getByRole("button", { name: "Forget this voice", exact: true }).click();
  await expect.poll(() => voicesIn(userData)).toEqual([]);
  await expect(question(panel)).toHaveCount(0);
  await app.close();
});

test("(c) Forget all voices… asks first, then forgets every voice, and Library asks nothing", async () => {
  const userData = withAVoice();
  const { app } = await launchOn(await makeLibrary(), { AVANZEL_USER_DATA: userData });
  const settings = await openSettings(app);
  const general = paneOf(settings, "General");
  await expect(general.getByText(/1 voice waits for a name in Library\./)).toBeVisible();
  expect(general.getByRole("switch", { name: "Remember voices" })).toHaveCount(0); // always on: there is no switch
  await general.getByRole("button", { name: "Forget all voices…", exact: true }).click();
  await expect(general.getByText("Forget every voice Avanzel knows?", { exact: true })).toBeVisible();
  expect(existsSync(path.join(userData, "voices.json"))).toBe(true); // nothing goes before the answer
  await general.getByRole("button", { name: "Forget", exact: true }).click();
  await expect.poll(() => existsSync(path.join(userData, "voices.json"))).toBe(false);
  await expect(general.getByText(/Avanzel knows no one by voice yet\./)).toBeVisible();
  // The button stays, disabled, so that the focus of the Forget just made isn't lost with it.
  await expect(general.getByRole("button", { name: "Forget all voices…", exact: true })).toBeDisabled();
  expect((await panelSnapshot(app)).voiceAsks).toEqual([]);
  await app.close();
});
