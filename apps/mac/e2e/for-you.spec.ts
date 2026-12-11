// Library's For you: pages that belong together and aren't linked are asked about, with why, and Link writes the link under Related while
// Not these is kept so the pair is never asked again; a decision an agent saved as proposed is asked about, and Confirm or Reject sets
// its status. Each answer is one commit.
import { expect, test } from "@playwright/test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { launchOn, panelOn } from "./capsule-helpers.ts";
import { gitOut, makeLibrary } from "./helpers.ts";

const read = (library: string, rel: string) => readFileSync(path.join(library, rel), "utf8");
const lastCommit = (library: string) => gitOut(library, "log", "-1", "--format=%s").trim();
const today = () => new Date().toISOString().slice(0, 10);

test("Library asks about an unlinked pair and a proposed decision; Link, Not these, Confirm and Reject each change the right file", async () => {
  const library = await makeLibrary({ git: true });
  const day = today();
  writeFileSync(path.join(library, "goals", "run.md"), `---\ntitle: Run a marathon\nupdated: ${day}\n---\n# Run a marathon\n\nTraining.\n\n## Log\n- ${day} — started ([[2026-12-10-100000-run]])\n`);
  writeFileSync(path.join(library, "problems", "knee-pain.md"), `---\ntitle: Knee pain\nupdated: ${day}\n---\n# Knee pain\n\nHurts.\n\n## Log\n- ${day} — hurt ([[2026-12-10-100000-run]])\n`);
  writeFileSync(path.join(library, "topics", "cars.md"), `---\ntitle: Cars\nupdated: ${day}\nrepo: x/y\n---\n# Cars\n`);
  writeFileSync(path.join(library, "topics", "bikes.md"), `---\ntitle: Bikes\nupdated: ${day}\nrepo: x/y\n---\n# Bikes\n`);
  writeFileSync(path.join(library, "memories", "drop-intel.md"), "---\ntitle: Drop Intel\nkind: decision\nstatus: proposed\nupdated: 2026-12-01\n---\n# Drop Intel\n\nNo Intel builds.\n");
  writeFileSync(path.join(library, "memories", "use-pnpm.md"), "---\ntitle: Use pnpm\nkind: decision\nstatus: proposed\nupdated: 2026-12-02\n---\n# Use pnpm\n");
  gitOut(library, "add", "-A");
  gitOut(library, "commit", "-qm", "pages");
  const { app } = await launchOn(library);
  const panel = await panelOn(app, "library");
  const question = (title: string) => panel.getByRole("status").filter({ hasText: title });

  const pair = question("Link Run a marathon and Knee pain?");
  await expect(pair).toBeVisible();
  await expect(pair).toContainText("They came from the same thought.");
  await pair.getByRole("button", { name: "Link", exact: true }).click();
  await expect.poll(() => lastCommit(library), { timeout: 30_000 }).toBe("avanzel: link run and knee-pain");
  expect(read(library, "goals/run.md")).toContain("\n## Related\n- [[knee-pain|Knee pain]]\n");
  await expect(pair).toHaveCount(0);

  const other = question("Link Bikes and Cars?");
  await expect(other).toContainText("They name the same repository.");
  await other.getByRole("button", { name: "Not these", exact: true }).click();
  await expect.poll(() => lastCommit(library), { timeout: 30_000 }).toBe("avanzel: not bikes and cars");
  expect(existsSync(path.join(library, ".avanzel", "answers.json"))).toBe(true);
  expect(JSON.parse(read(library, ".avanzel/answers.json")).links["topics/bikes.md|topics/cars.md"]).toBe("no");
  await expect(other).toHaveCount(0);

  const decision = question("Confirm the decision “Drop Intel”?");
  await expect(decision).toContainText("No Intel builds. Proposed since 2026-12-01.");
  await decision.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect.poll(() => lastCommit(library), { timeout: 30_000 }).toBe("avanzel: confirm the decision drop-intel");
  expect(read(library, "memories/drop-intel.md")).toContain(`status: decided\nupdated: ${day}\ndecided: ${day}\n`);
  await expect(decision).toHaveCount(0);

  const rejected = question("Confirm the decision “Use pnpm”?");
  await rejected.getByRole("button", { name: "Reject", exact: true }).click();
  await expect.poll(() => lastCommit(library), { timeout: 30_000 }).toBe("avanzel: turn down the decision use-pnpm");
  expect(read(library, "memories/use-pnpm.md")).toContain("status: rejected\n");
  await expect(rejected).toHaveCount(0);
  await app.close();
});
