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

/** A userData that knows `named` by voice (each with its own direction, so no two sound alike) and, with `waiting`, one voice that waits for a name. */
function withPeople(named: string[], waiting = false): string {
  const userData = mkdtempSync(path.join(tmpdir(), "avz-e2e-data-"));
  writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ version: 1, fileMode: "evening" }));
  const at = HEARD.toISOString();
  const axis = (i: number) => Array.from({ length: named.length + 1 }, (_, j) => (j === i ? 1 : 0));
  const voices: object[] = named.map((name, i) => ({ id: `p${i}`, name, vectors: [axis(i)], firstHeard: at, lastHeard: at }));
  if (waiting) voices.push({ id: "v1", name: null, vectors: [axis(named.length)], firstHeard: at, lastHeard: at, heard: { at, app: "Zoom", excerpt: "The budget is ready." } });
  writeFileSync(path.join(userData, "voices.json"), JSON.stringify({ version: 1, voices }));
  return userData;
}

test("(d) Settings renames a person: the voice, their call, their page, its file name and every link, and a note waits for the agent", async () => {
  const library = await makeLibrary();
  const call = unknownCall(library, "2026-11-30-091500-shall-we-start", "raw");
  writeFileSync(call, readFileSync(call, "utf8").replace("speaker: Unknown speaker", "speaker: Marc").replace("Unknown speaker: ", "Marc: "));
  mkdirSync(path.join(library, "people"), { recursive: true });
  mkdirSync(path.join(library, "meetings"), { recursive: true });
  writeFileSync(path.join(library, "people", "marc.md"), "---\ntitle: Marc\nshelf: people\naliases: []\n---\n# Marc\n\nWorks on the budget.\n");
  const meeting = path.join(library, "meetings", "2026-11-30-budget.md");
  writeFileSync(meeting, "---\ntitle: Budget\n---\n# Budget\n\nWith [[marc|Marc]]: Marc said the budget is ready.\n");
  const userData = withPeople(["Marc", "Anna"]);
  const { app } = await launchOn(library, { AVANZEL_USER_DATA: userData });
  const settings = await openSettings(app);
  const general = paneOf(settings, "General");
  await expect(general.getByText("Last heard today")).toHaveCount(2);
  await general.getByRole("button", { name: "Rename…" }).nth(1).click(); // sorted by name: Anna, then Marc
  const field = general.getByRole("textbox", { name: "Their name", exact: true });
  await expect(field).toHaveValue("Marc");
  await expect(general.getByRole("button", { name: "Rename", exact: true })).toBeDisabled(); // the name they have
  // A name someone else has, whose voice sounds different, asks first; Someone else asks for a way to tell them apart.
  await field.fill("Anna");
  await general.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(general.getByText("You already know someone called Anna, whose voice sounds different. Is this the same person?")).toBeVisible();
  await expect(general.getByRole("button", { name: "Same person", exact: true })).toBeFocused();
  await settings.keyboard.press("Escape"); // Esc is Someone else
  await expect(general.getByText(/Two people can't share a name\./)).toBeVisible();
  await expect(field).toBeFocused();
  await expect(general.getByRole("button", { name: "Rename", exact: true })).toBeDisabled();
  await field.fill("Mark Johnson");
  await general.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(general.getByText("Renamed Marc to Mark Johnson. Your agent fixes the name in your notes tonight.")).toBeVisible();
  await expect(general.getByRole("button", { name: "Rename…" }).nth(1)).toBeFocused(); // back on the row's Rename…
  expect(voicesIn(userData).map((v) => v.name).sort()).toEqual(["Anna", "Mark Johnson"]);
  // The library: the call, the page under its new file name, the link to it; the words are the agent's to fix.
  expect(readFileSync(call, "utf8")).toContain("[00:03] Mark Johnson: The budget is ready.");
  expect(existsSync(path.join(library, "people", "marc.md"))).toBe(false);
  expect(readFileSync(path.join(library, "people", "mark-johnson.md"), "utf8")).toContain("title: Mark Johnson\n");
  expect(readFileSync(meeting, "utf8")).toContain("With [[mark-johnson|Mark Johnson]]: Marc said the budget is ready.");
  const notes = readdirSync(path.join(library, "inbox")).map((name) => readFileSync(path.join(library, "inbox", name), "utf8"));
  expect(notes.filter((text) => text.includes("source: person-renamed"))).toEqual([expect.stringContaining("Marc is now called Mark Johnson.")]);
  await app.close();
});

test("(e) Library asks whether a name someone has is the same person: Same person joins the voices", async () => {
  const userData = withPeople(["Mark"], true);
  const { app } = await launchOn(await makeLibrary(), { AVANZEL_USER_DATA: userData });
  const panel = await panelOn(app, "library");
  await question(panel).getByRole("textbox", { name: "Their name", exact: true }).fill("mark");
  await question(panel).getByRole("button", { name: "Save name", exact: true }).click();
  await expect(question(panel).getByText("You already know someone called mark, whose voice sounds different. Is this the same person?")).toBeVisible();
  expect(voicesIn(userData)).toHaveLength(2); // nothing joins before the answer
  await question(panel).getByRole("button", { name: "Same person", exact: true }).click();
  await expect.poll(() => voicesIn(userData).map((v) => v.name)).toEqual(["mark"]);
  await expect(question(panel)).toHaveCount(0);
  await app.close();
});

test("(f) Someone else keeps two people apart: Save name waits for a name no one has", async () => {
  const userData = withPeople(["Mark"], true);
  const { app } = await launchOn(await makeLibrary(), { AVANZEL_USER_DATA: userData });
  const panel = await panelOn(app, "library");
  const field = question(panel).getByRole("textbox", { name: "Their name", exact: true });
  await field.fill("Mark");
  await question(panel).getByRole("button", { name: "Save name", exact: true }).click();
  await expect(question(panel).getByRole("button", { name: "Same person", exact: true })).toBeFocused();
  await question(panel).getByRole("button", { name: "Someone else", exact: true }).click();
  await expect(question(panel).getByText(/Two people can't share a name\. Add their surname, or something only they are called, such as Mark from Berlin\./)).toBeVisible();
  await expect(question(panel).getByRole("button", { name: "Save name", exact: true })).toBeDisabled();
  await expect(field).toBeFocused();
  await field.fill("Mark Petrov");
  await question(panel).getByRole("button", { name: "Save name", exact: true }).click();
  await expect.poll(() => voicesIn(userData).map((v) => v.name).sort()).toEqual(["Mark", "Mark Petrov"]);
  await app.close();
});
