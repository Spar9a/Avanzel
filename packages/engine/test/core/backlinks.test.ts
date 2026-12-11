import { join } from "node:path";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { linkIndex } from "../../src/core/backlinks.ts";
import { useTmp, write } from "./helpers.ts";

const tmp = useTmp();

describe("linkIndex", () => {
  it("knows which pages link to a page: body and Log links count, code and links to nothing don't, case and a folder in the link don't matter", () => {
    const root = join(tmp(), "lib");
    write(root, "goals/run-a-marathon.md", "---\ntitle: Run a marathon\n---\n# Run\n\nMind the [[Knee-Pain]].\n\n## Log\n- 2026-10-20 — hurt ([[2026-10-20-140312]])\n");
    write(root, "people/mark.md", "---\ntitle: Mark\n---\n# Mark\n\nCoaches [[goals/run-a-marathon]]; `[[knee-pain]]` is only code. [[nobody]] links to nothing. [[knee-pain#Log|his knee]].\n");
    write(root, "problems/knee-pain.md", "---\ntitle: Knee pain\n---\n# Knee pain\n\nSee [[run-a-marathon]] and [[knee-pain]] itself.\n");
    write(root, "raw/2026-10-20-140312.md", "---\nid: 2026-10-20-140312\ntype: capture\n---\nwords [[knee-pain]]\n");
    write(root, "reviews/2026-10-20-evening.md", "# Review\n[[knee-pain]]\n");
    const index = linkIndex(root);
    expect(index.backlinksOf("problems/knee-pain.md")).toEqual([
      { path: "goals/run-a-marathon.md", title: "Run a marathon" },
      { path: "people/mark.md", title: "Mark" },
    ]);
    expect(index.backlinksOf("goals/run-a-marathon.md")).toEqual([
      { path: "people/mark.md", title: "Mark" },
      { path: "problems/knee-pain.md", title: "Knee pain" },
    ]);
    expect(index.backlinksOf("people/mark.md")).toEqual([]);
    expect(index.count("problems/knee-pain.md")).toBe(2);
  });

  it("leaves out a link that two pages could be, and a page that is a link to somewhere else", () => {
    const root = join(tmp(), "lib");
    write(root, "people/anna.md", "---\ntitle: Anna\n---\n# Anna\n");
    write(root, "topics/anna.md", "---\ntitle: Anna the topic\n---\n# Anna\n");
    write(root, "goals/x.md", "# X\n\n[[anna]] and [[topics/anna]].\n");
    mkdirSync(join(root, "ideas"), { recursive: true });
    writeFileSync(join(tmp(), "outside.md"), "[[anna]] [[x]]\n");
    symlinkSync(join(tmp(), "outside.md"), join(root, "ideas", "linked.md"));
    const index = linkIndex(root);
    expect(index.backlinksOf("people/anna.md")).toEqual([]);
    expect(index.backlinksOf("topics/anna.md")).toEqual([{ path: "goals/x.md", title: null }]);
    expect(index.backlinksOf("goals/x.md")).toEqual([]);
  });
});
