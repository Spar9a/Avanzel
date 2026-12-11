// Backlinks in the panel's Library: a page that other pages link to shows them under Linked from, folded away like its log; a page nothing
// links to shows no such part. Avanzel reads the links from the library itself, so no page keeps a Related list by hand.
import { expect, test } from "@playwright/test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { launchOn, panelOn } from "./capsule-helpers.ts";
import { makeLibrary } from "./helpers.ts";

test("a page shows the pages that link to it under Linked from, and one nothing links to shows none", async () => {
  const library = await makeLibrary();
  writeFileSync(path.join(library, "problems", "knee-pain.md"), "---\ntitle: Knee pain\nshelf: problems\n---\n# Knee pain\n\nIt hurts.\n");
  writeFileSync(path.join(library, "goals", "run.md"), "---\ntitle: Run a marathon\nshelf: goals\n---\n# Run a marathon\n\nMind the [[Knee-Pain]].\n");
  writeFileSync(path.join(library, "people", "mark.md"), "---\ntitle: Mark\nshelf: people\n---\n# Mark\n\nCoaches [[run]]; his knee: [[problems/knee-pain|his knee]].\n");
  const { app } = await launchOn(library);
  const panel = await panelOn(app, "library");
  const row = (rel: string) => panel.locator(`[id="page-${rel}"]`);
  await row("problems/knee-pain.md").getByRole("button", { name: "Knee pain", exact: true }).click();
  const linked = row("problems/knee-pain.md").getByRole("button", { name: /^Linked from/ });
  await expect(linked).toBeVisible();
  await expect(linked).toContainText("2");
  await linked.click();
  await expect(row("problems/knee-pain.md").getByText("Run a marathon", { exact: true })).toBeVisible();
  await expect(row("problems/knee-pain.md").getByText("Mark", { exact: true })).toBeVisible();
  await row("people/mark.md").getByRole("button", { name: "Mark", exact: true }).click();
  await expect(row("people/mark.md").getByRole("button", { name: /^Linked from/ })).toHaveCount(0);
  await app.close();
});
