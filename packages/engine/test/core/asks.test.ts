import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { pairKey, readAnswers, recordLinkAnswer, reviewAsks, withDecision, withRelatedLink } from "../../src/core/asks.ts";
import { useTmp, write } from "./helpers.ts";

const tmp = useTmp();
const TODAY = "2026-12-11";

let root: string;
beforeEach(() => {
  root = join(tmp(), "lib");
  write(root, "goals/run.md", "---\ntitle: Run a marathon\nupdated: 2026-12-10\ntags: [health, running, spring]\nproject: avanzel\n---\n# Run a marathon\n\nTraining for the spring race.\n\n## Log\n- 2026-12-10 — started ([[2026-12-10-100000-run]])\n");
  write(root, "problems/knee-pain.md", "---\ntitle: Knee pain\nupdated: 2026-11-01\ntags: [health, running, spring]\n---\n# Knee pain\n\nHurts after a run a marathon day.\n\n## Log\n- 2026-12-10 — hurt ([[2026-12-10-100000-run]])\n");
  write(root, "people/coach.md", "---\ntitle: Coach\nupdated: 2026-01-01\n---\n# Coach\n\nSee [[run]].\n");
  write(root, "topics/cars.md", "---\ntitle: Cars\nupdated: 2026-12-09\nrepo: x/y\n---\n# Cars\n");
  write(root, "topics/bikes.md", "---\ntitle: Bikes\nupdated: 2026-01-01\nrepo: x/y\n---\n# Bikes\n");
  write(root, "memories/drop-intel.md", "---\ntitle: Drop Intel\nkind: decision\nstatus: proposed\nupdated: 2026-12-01\nproject: avanzel\n---\n# Drop Intel\n\nNo Intel builds.\n");
  write(root, "memories/use-pnpm.md", "---\ntitle: Use pnpm\nkind: decision\nstatus: decided\nupdated: 2026-12-01\n---\n# Use pnpm\n");
});

describe("reviewAsks", () => {
  it("suggests unlinked pairs with their reasons, strongest first, from pages changed lately; linked and answered pairs are left out; proposed decisions are listed", () => {
    const asks = reviewAsks(root, TODAY);
    expect(asks.links).toEqual([
      {
        a: { path: "goals/run.md", title: "Run a marathon" },
        b: { path: "problems/knee-pain.md", title: "Knee pain" },
        reasons: ["same capture", "one names the other", "shared tags"],
        score: 7,
      },
      { a: { path: "goals/run.md", title: "Run a marathon" }, b: { path: "memories/drop-intel.md", title: "Drop Intel" }, reasons: ["same project"], score: 2 },
      { a: { path: "topics/cars.md", title: "Cars" }, b: { path: "topics/bikes.md", title: "Bikes" }, reasons: ["same repo"], score: 2 },
    ]);
    // the coach links to run already, and the old pages aren't the first of a pair
    expect(asks.links.some((pair) => pair.a.path === "people/coach.md" || pair.b.path === "people/coach.md")).toBe(false);
    expect(asks.decisions).toEqual([{ path: "memories/drop-intel.md", title: "Drop Intel", summary: "No Intel builds.", project: "avanzel", since: "2026-12-01" }]);
    expect(recordLinkAnswer(root, "problems/knee-pain.md", "goals/run.md", "no")).toBe(true);
    expect(readAnswers(root)).toEqual({ links: { [pairKey("goals/run.md", "problems/knee-pain.md")]: "no" } });
    expect(reviewAsks(root, TODAY).links.map((pair) => pair.b.path)).toEqual(["memories/drop-intel.md", "topics/bikes.md"]);
  });
});

describe("withRelatedLink and withDecision", () => {
  it("adds the link under Related, making the section when there is none, and never twice", () => {
    expect(withRelatedLink("# A\n\nwords\n", "knee-pain", "Knee pain")).toBe("# A\n\nwords\n\n## Related\n- [[knee-pain|Knee pain]]\n");
    const withSection = "# A\n\n## Related\n- [[x]]\n\n## Log\n- 2026-12-10 — y\n";
    expect(withRelatedLink(withSection, "knee-pain", null)).toBe("# A\n\n## Related\n- [[x]]\n- [[knee-pain]]\n\n## Log\n- 2026-12-10 — y\n");
    const linked = "# A\n\n## Related\n- [[problems/Knee-Pain|his knee]]\n";
    expect(withRelatedLink(linked, "knee-pain", "Knee pain")).toBe(linked);
  });

  it("sets a decision's status and dates it", () => {
    expect(withDecision("---\ntitle: D\nkind: decision\nstatus: proposed\nupdated: 2026-12-01\n---\n# D\n", "decided", TODAY)).toBe(
      "---\ntitle: D\nkind: decision\nstatus: decided\nupdated: 2026-12-11\ndecided: 2026-12-11\n---\n# D\n",
    );
    expect(withDecision("# D\n", "rejected", TODAY)).toBe("---\nstatus: rejected\ndecided: 2026-12-11\nupdated: 2026-12-11\n---\n# D\n");
    expect(readFileSync(join(root, "memories/use-pnpm.md"), "utf8")).toContain("status: decided");
  });
});
