// The tag list in Settings → General → Tags: a library without tags.md is offered Start a list, which writes the tags the pages share;
// a tag an agent used that isn't on the list waits in a row with Accept (it joins the list and goes back on its pages) and Drop (declined).
// Each change is one commit.
import { expect, test } from "@playwright/test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { launchOn } from "./capsule-helpers.ts";
import { gitOut, makeLibrary, openSettings, paneOf, settingsRow } from "./helpers.ts";

const read = (library: string, rel: string) => readFileSync(path.join(library, rel), "utf8");
const lastCommit = (library: string) => gitOut(library, "log", "-1", "--format=%s").trim();

/** A library with git, two goals that share a tag, and a topic with one of its own. */
async function taggedLibrary(): Promise<string> {
  const library = await makeLibrary({ git: true });
  writeFileSync(path.join(library, "goals", "run.md"), "---\ntitle: Run\ntags: [health, running]\n---\n# Run\n");
  writeFileSync(path.join(library, "goals", "swim.md"), "---\ntitle: Swim\ntags: [health]\n---\n# Swim\n");
  writeFileSync(path.join(library, "topics", "cars.md"), "---\ntitle: Cars\ntags: [cars]\n---\n# Cars\n");
  gitOut(library, "add", "-A");
  gitOut(library, "commit", "-qm", "pages");
  return library;
}

test("a library without a tag list is offered one, and Start a list writes tags.md from the tags the pages share", async () => {
  const library = await taggedLibrary();
  const { app } = await launchOn(library);
  const settings = await openSettings(app);
  const general = paneOf(settings, "General");
  const row = settingsRow(settings, "No tag list yet");
  await expect(row).toContainText("Without one, each agent invents tags.");
  await row.getByRole("button", { name: "Start a list", exact: true }).click();
  // The change is one commit, made once the file is written: wait for it, then read what it holds.
  await expect.poll(() => lastCommit(library), { timeout: 30_000 }).toBe("avanzel: start the tag list");
  expect(existsSync(path.join(library, "tags.md"))).toBe(true);
  expect(read(library, "tags.md")).toContain("\n- health\n");
  expect(read(library, "tags.md")).not.toContain("- running");
  await expect(settingsRow(settings, "1 tag in tags.md. Edit the file to change it.")).toContainText("No tags waiting.");
  await app.close();
});

test("a held tag is accepted (it joins the list and goes back on its pages) or dropped (declined), each as one commit", async () => {
  const library = await taggedLibrary();
  writeFileSync(
    path.join(library, "tags.md"),
    "# Tags\n\n- health\n\n## Proposed\n\n- running (1): [[run]]\n- cars (1): [[cars]]\n\n## Declined\n",
  );
  writeFileSync(path.join(library, "goals", "run.md"), "---\ntitle: Run\ntags: [health]\n---\n# Run\n");
  gitOut(library, "add", "-A");
  gitOut(library, "commit", "-qm", "a tag list with two tags waiting");
  const { app } = await launchOn(library);
  const settings = await openSettings(app);
  const general = paneOf(settings, "General");
  const running = settingsRow(settings, "running");
  await expect(running).toContainText("Used by 1 page: run.");
  await running.getByRole("button", { name: "Accept", exact: true }).click();
  await expect.poll(() => lastCommit(library), { timeout: 30_000 }).toBe("avanzel: accept the tag running");
  expect(read(library, "tags.md")).toContain("- running\n");
  expect(read(library, "goals/run.md")).toContain("tags: [health, running]\n");
  await expect(running).toHaveCount(0);
  const cars = settingsRow(settings, "cars");
  await cars.getByRole("button", { name: "Drop", exact: true }).click();
  await expect.poll(() => lastCommit(library), { timeout: 30_000 }).toBe("avanzel: decline the tag cars");
  expect(read(library, "tags.md")).toContain("## Declined\n\nTags you dropped: Avanzel takes them off pages and doesn't propose them again.\n\n- cars\n");
  await expect(cars).toHaveCount(0);
  await expect(settingsRow(settings, "2 tags in tags.md. Edit the file to change it.")).toContainText("No tags waiting.");
  await app.close();
});
