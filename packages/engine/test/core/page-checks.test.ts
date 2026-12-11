import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  checkPages,
  fixLinks,
  isCaptureStem,
  pageSlug,
  titleOf,
  trimTags,
  withDates,
  type Resolution,
} from "../../src/core/page-checks.ts";
import { useTmp, write } from "./helpers.ts";

const tmp = useTmp();
const read = (root: string, rel: string): string | null => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), "utf8") : null);

const TODAY = "2026-12-11";

describe("isCaptureStem and pageSlug", () => {
  it("knows a capture id's stamp from a date or a slug", () => {
    expect(isCaptureStem("2026-10-20-140312")).toBe(true);
    expect(isCaptureStem("2026-10-20-140312-i-want-to-run")).toBe(true);
    expect(isCaptureStem("2026-10-20-budget-call")).toBe(false);
    expect(isCaptureStem("idea-2026-10-20-140312")).toBe(false);
    expect(isCaptureStem("run-a-marathon")).toBe(false);
  });

  it("names a page after its title in Latin letters, and reads the title from the front matter or the heading", () => {
    expect(pageSlug("Run a marathon")).toBe("run-a-marathon");
    expect(pageSlug("Серёжа и бюджет")).toBe("seryozha-i-byudzhet");
    expect(titleOf("---\ntitle: Run a marathon\n---\n# Something else\n")).toBe("Run a marathon");
    expect(titleOf("---\nshelf: goals\n---\n# Run a marathon\n\ntext\n")).toBe("Run a marathon");
    expect(titleOf("just words\n")).toBeNull();
  });
});

describe("fixLinks", () => {
  const resolve = (target: string): Resolution => {
    const name = target.slice(target.lastIndexOf("/") + 1);
    if (name === "mark-smith" || name === "knee-pain" || name === "2026-10-20-140312") return "ok";
    if (name.toLowerCase() === "mark-smith" || name === "Mark Smith" || name === "Marky") return { stem: "mark-smith" };
    if (name === "Anna") return "ambiguous";
    return "none";
  };

  it("points links to nothing at the page they meant, keeps the rest as written, and reports what stays unresolved", () => {
    const text = "See [[Mark-Smith]] and [[people/mark-smith#Log|him]], [[Mark Smith]], ![[Marky]], [[Anna]], [[nowhere]], `[[Mark Smith]]`.";
    expect(fixLinks(text, resolve)).toEqual({
      text: "See [[mark-smith]] and [[people/mark-smith#Log|him]], [[mark-smith|Mark Smith]], ![[mark-smith|Marky]], [[Anna]], [[nowhere]], `[[Mark Smith]]`.",
      fixed: 3,
      unresolved: ["Anna", "nowhere"],
    });
  });

  it("leaves a page with only good links exactly as it is", () => {
    const text = "Cited ([[2026-10-20-140312]]) and [[knee-pain]], [[knee-pain^b1]].\r\n";
    expect(fixLinks(text, resolve)).toEqual({ text, fixed: 0, unresolved: [] });
  });

  it("escapes the pipe of a label it adds in a table row, and keeps a block reference", () => {
    const text = "| Who | What |\n|---|---|\n| [[Mark Smith]] | [[Mark-Smith^b1|him]] |\n\nAnd [[Mark Smith^b2]].\n";
    expect(fixLinks(text, resolve)).toEqual({
      text: "| Who | What |\n|---|---|\n| [[mark-smith\\|Mark Smith]] | [[mark-smith^b1|him]] |\n\nAnd [[mark-smith^b2|Mark Smith]].\n",
      fixed: 3,
      unresolved: [],
    });
  });
});

describe("trimTags", () => {
  const used = (tag: string) => ["health", "work"].includes(tag);

  it("keeps the tags other pages carry first, then the first written, up to four, as a flow list", () => {
    const text = "---\ntitle: Me\ntags: [pr-12, health, 2026-11-03, anna, work, running]\n---\n# Me\n";
    expect(trimTags(text, used)).toEqual({
      text: "---\ntitle: Me\ntags: [pr-12, health, 2026-11-03, work]\n---\n# Me\n",
      dropped: ["anna", "running"],
    });
  });

  it("reads a block list too, and leaves four or fewer tags alone", () => {
    const block = "---\ntitle: Me\ntags:\n  - a\n  - b\n  - c\n  - d\n  - e\nshelf: topics\n---\n# Me\n";
    expect(trimTags(block, used)).toEqual({ text: "---\ntitle: Me\ntags: [a, b, c, d]\nshelf: topics\n---\n# Me\n", dropped: ["e"] });
    const few = "---\ntags: [a, b, c, d]\n---\n# Me\n";
    expect(trimTags(few, used)).toEqual({ text: few, dropped: [] });
    expect(trimTags("# No front matter\n", used)).toEqual({ text: "# No front matter\n", dropped: [] });
  });
});

describe("withDates", () => {
  it("sets updated to today, keeps created, and takes a missing created from the earliest Log date", () => {
    expect(withDates("---\ntitle: A\ncreated: 2026-01-02\nupdated: 2026-03-04\n---\n# A\n", TODAY)).toBe(
      "---\ntitle: A\ncreated: 2026-01-02\nupdated: 2026-12-11\n---\n# A\n",
    );
    expect(withDates("---\ntitle: A\n---\n# A\n\n## Log\n- 2026-11-03 — later ([[x]])\n- 2026-10-20 — first ([[y]])\n", TODAY)).toBe(
      "---\ntitle: A\ncreated: 2026-10-20\nupdated: 2026-12-11\n---\n# A\n\n## Log\n- 2026-11-03 — later ([[x]])\n- 2026-10-20 — first ([[y]])\n",
    );
  });

  it("gives a page with no front matter one, fills an empty block, and keeps CRLF and a byte-order mark", () => {
    expect(withDates("# A\n\nwords\n", TODAY)).toBe("---\ncreated: 2026-12-11\nupdated: 2026-12-11\n---\n# A\n\nwords\n");
    expect(withDates("---\n---\n# A\n", TODAY)).toBe("---\ncreated: 2026-12-11\nupdated: 2026-12-11\n---\n# A\n");
    expect(withDates("﻿---\r\ntitle: A\r\n---\r\n# A\r\n", TODAY)).toBe("﻿---\r\ntitle: A\r\ncreated: 2026-12-11\r\nupdated: 2026-12-11\r\n---\r\n# A\r\n");
  });
});

describe("checkPages", () => {
  let root: string;

  beforeEach(() => {
    root = join(tmp(), "lib");
    mkdirSync(join(root, "inbox"), { recursive: true });
    write(root, "people/mark-smith.md", "---\ntitle: Mark Smith\nshelf: people\naliases: [Marky]\ntags: [work]\n---\n# Mark Smith\n");
    write(root, "goals/run-a-marathon.md", "---\ntitle: Run a marathon\nshelf: goals\ntags: [health, running]\n---\n# Run a marathon\n");
    write(root, "inbox/2026-10-20-140312-i-want.md", "---\nid: 2026-10-20-140312-i-want\ntype: capture\n---\nI want\n");
    write(root, "index.md", "# Index\n");
    write(root, "log.md", "- 2026-10-19 10:00 | file | [[old]] → [[older-page]]\n");
  });

  it("fixes links, trims tags and dates the pages a run wrote, and says so", () => {
    const page = write(
      root,
      "topics/budget.md",
      "---\ntitle: Budget\nshelf: topics\ntags: [money, work, pr-12, health, anna, dates]\n---\n# Budget\n\nWith [[Mark Smith]] and [[marky]] on [[Run-A-Marathon]]; see [[persons/mark-smith]], [[nobody]].\n\n## Log\n- 2026-11-03 — said so ([[2026-10-20-140312-i-want]])\n",
    );
    const checked = checkPages(root, { created: ["topics/budget.md"], modified: ["index.md"], today: TODAY });
    expect(checked.checks).toEqual({
      renamed: [],
      unnamed: [],
      linksFixed: [{ page: "topics/budget.md", count: 4 }],
      unresolved: [{ page: "topics/budget.md", targets: ["nobody"] }],
      tagsDropped: [{ page: "topics/budget.md", tags: ["anna", "dates"] }],
      tagsHeld: [],
      tagsPromoted: [],
    });
    expect(checked.created).toEqual(["topics/budget.md"]);
    expect(read(root, "topics/budget.md")).toBe(
      "---\ntitle: Budget\nshelf: topics\ntags: [money, work, pr-12, health]\ncreated: 2026-11-03\nupdated: 2026-12-11\n---\n# Budget\n\nWith [[mark-smith|Mark Smith]] and [[mark-smith|marky]] on [[run-a-marathon]]; see [[mark-smith]], [[nobody]].\n\n## Log\n- 2026-11-03 — said so ([[2026-10-20-140312-i-want]])\n",
    );
    expect(page).toBeTruthy();
    // index.md is a root file, not a page: left as it is
    expect(read(root, "index.md")).toBe("# Index\n");
  });

  it("renames a page named after a capture id after its title, and this run's links to it follow, in log.md only past where the run began", () => {
    const logBefore = Buffer.byteLength(read(root, "log.md")!);
    write(root, "ideas/2026-10-20-140312-i-want.md", "---\ntitle: Tiny greenhouse\nshelf: ideas\n---\n# Tiny greenhouse\n\nSee [[run-a-marathon]].\n");
    write(root, "goals/run-a-marathon.md", "---\ntitle: Run a marathon\nshelf: goals\ntags: [health, running]\nupdated: 2026-10-01\n---\n# Run a marathon\n\n## Related\n- [[2026-10-20-140312-i-want]]\n");
    writeFileSync(join(root, "index.md"), "# Index\n- [[2026-10-20-140312-i-want]] — Tiny greenhouse\n");
    writeFileSync(join(root, "log.md"), `${read(root, "log.md")}- 2026-12-11 10:00 | file | [[2026-10-20-140312-i-want]] → [[2026-10-20-140312-i-want]]\n`);
    const checked = checkPages(root, {
      created: ["ideas/2026-10-20-140312-i-want.md"],
      modified: ["goals/run-a-marathon.md", "index.md", "log.md"],
      today: TODAY,
      logBefore,
    });
    expect(checked.checks.renamed).toEqual([{ from: "ideas/2026-10-20-140312-i-want.md", to: "ideas/tiny-greenhouse.md", why: "capture-id" }]);
    expect(checked.created).toEqual(["ideas/tiny-greenhouse.md"]);
    expect(checked.modified).toEqual(["goals/run-a-marathon.md", "index.md", "log.md"]);
    expect(read(root, "ideas/2026-10-20-140312-i-want.md")).toBeNull();
    expect(read(root, "ideas/tiny-greenhouse.md")).toBe(
      "---\ntitle: Tiny greenhouse\nshelf: ideas\ncreated: 2026-12-11\nupdated: 2026-12-11\n---\n# Tiny greenhouse\n\nSee [[run-a-marathon]].\n",
    );
    expect(read(root, "goals/run-a-marathon.md")).toContain("- [[tiny-greenhouse]]\n");
    expect(read(root, "goals/run-a-marathon.md")).toContain("updated: 2026-12-11\n");
    expect(read(root, "index.md")).toBe("# Index\n- [[tiny-greenhouse]] — Tiny greenhouse\n");
    // the capture itself still resolves: the link in the log's new line meant the page, and the old line is history
    expect(read(root, "log.md")).toBe(
      "- 2026-10-19 10:00 | file | [[old]] → [[older-page]]\n- 2026-12-11 10:00 | file | [[2026-10-20-140312-i-want]] → [[tiny-greenhouse]]\n",
    );
  });

  it("renames a new page that shares its file name with a page on another shelf, and only links that give its folder follow", () => {
    write(root, "topics/mark-smith.md", "---\ntitle: Mark Smith\nshelf: topics\n---\n# Mark Smith\n\nThe person is [[mark-smith]]; this note is [[topics/mark-smith]].\n");
    writeFileSync(join(root, "index.md"), "# Index\n- [[mark-smith]] — Mark Smith (person)\n- [[topics/mark-smith]] — Mark Smith (topic)\n");
    const checked = checkPages(root, { created: ["topics/mark-smith.md"], modified: ["index.md"], today: TODAY });
    expect(checked.checks.renamed).toEqual([{ from: "topics/mark-smith.md", to: "topics/mark-smith-2.md", why: "duplicate" }]);
    expect(read(root, "topics/mark-smith-2.md")).toContain("The person is [[mark-smith]]; this note is [[topics/mark-smith-2]].\n");
    expect(read(root, "index.md")).toBe("# Index\n- [[mark-smith]] — Mark Smith (person)\n- [[topics/mark-smith-2]] — Mark Smith (topic)\n");
  });

  it("reads a link with folders as the end of the file's path, and takes the whole log as this run's when it is shorter than it was", () => {
    write(root, "raw/attachments/shot.png", "png");
    write(root, "ideas/2026-10-20-140312-i-want.md", "---\ntitle: Shot\n---\n# Shot\n\n![[attachments/shot.png]] and ![[raw/attachments/shot.png]], [[people/mark-smith]].\n");
    writeFileSync(join(root, "log.md"), "- 2026-12-11 10:00 | file | [[2026-10-20-140312-i-want]] → [[2026-10-20-140312-i-want]]\n");
    const checked = checkPages(root, { created: ["ideas/2026-10-20-140312-i-want.md"], modified: ["log.md"], today: TODAY, logBefore: 10_000 });
    expect(checked.checks.linksFixed).toEqual([]);
    expect(checked.checks.unresolved).toEqual([]);
    expect(read(root, "log.md")).toBe("- 2026-12-11 10:00 | file | [[2026-10-20-140312-i-want]] → [[shot]]\n");
  });

  it("reports a capture-id page with no title, and leaves alone the owner's notes, special folders and a page that is a link", () => {
    write(root, "ideas/2026-10-20-140312-i-want.md", "just words\n");
    write(root, "notes/owner.md", "---\ntags: [a, b, c, d, e]\n---\n# Owner's\n");
    write(root, "reviews/2026-12-11-evening.md", "# Evening review\n[[nobody]]\n");
    mkdirSync(join(root, "topics"), { recursive: true });
    symlinkSync(join(tmp(), "outside.md"), join(root, "topics", "linked.md"));
    writeFileSync(join(tmp(), "outside.md"), "---\ntags: [a, b, c, d, e]\n---\n# Outside\n");
    const checked = checkPages(root, {
      created: ["ideas/2026-10-20-140312-i-want.md", "topics/linked.md", "reviews/2026-12-11-evening.md"],
      modified: ["notes/owner.md"],
      skip: ["notes/owner.md"],
      today: TODAY,
    });
    expect(checked.checks.unnamed).toEqual(["ideas/2026-10-20-140312-i-want.md"]);
    expect(checked.checks.tagsDropped).toEqual([]);
    expect(checked.checks.unresolved).toEqual([]);
    expect(read(root, "ideas/2026-10-20-140312-i-want.md")).toBe("---\ncreated: 2026-12-11\nupdated: 2026-12-11\n---\njust words\n");
    expect(read(root, "notes/owner.md")).toBe("---\ntags: [a, b, c, d, e]\n---\n# Owner's\n");
    expect(read(tmp(), "outside.md")).toBe("---\ntags: [a, b, c, d, e]\n---\n# Outside\n");
    expect(read(root, "reviews/2026-12-11-evening.md")).toBe("# Evening review\n[[nobody]]\n");
  });

  it("holds tags off the library's list in tags.md, drops declined ones, and puts a tag back on its pages once three carry it", () => {
    write(
      root,
      "tags.md",
      "# Tags\n\n- health\n- work\n- project\n\n## Proposed\n\n- money (2): [[run-a-marathon]], [[mark-smith]]\n\n## Declined\n\n- pr-12\n",
    );
    write(root, "topics/budget.md", "---\ntitle: Budget\ntags: [work, pr-12, money, project/avanzel, dates]\n---\n# Budget\n");
    const checked = checkPages(root, { created: ["topics/budget.md"], modified: [], today: TODAY });
    expect(checked.checks.tagsHeld).toEqual([{ page: "topics/budget.md", tags: ["dates"] }]);
    expect(checked.checks.tagsPromoted).toEqual([{ tag: "money", pages: ["goals/run-a-marathon.md", "people/mark-smith.md"] }]);
    expect(checked.checks.tagsDropped).toEqual([]);
    expect(read(root, "topics/budget.md")).toContain("tags: [work, money, project/avanzel]\n");
    expect(read(root, "goals/run-a-marathon.md")).toContain("tags: [health, running, money]\n");
    expect(read(root, "people/mark-smith.md")).toContain("tags: [work, money]\n");
    expect(read(root, "tags.md")).toBe(
      "# Tags\n\nThe tags the librarian and your other agents choose from. One per line; a dash and a few words say what it means. Avanzel keeps the two sections below.\n\n" +
        "- health\n- work\n- project\n- money\n\n## Proposed\n\nTags an agent used that aren't on the list. Avanzel holds them until you accept them in Settings, or three pages carry them.\n\n" +
        "- dates (1): [[budget]]\n\n## Declined\n\nTags you dropped: Avanzel takes them off pages and doesn't propose them again.\n\n- pr-12\n",
    );
  });

  it("leaves a link alone when two pages could be meant", () => {
    write(root, "people/anna-k.md", "---\ntitle: Anna\nshelf: people\n---\n# Anna\n");
    write(root, "people/anna-p.md", "---\ntitle: Anna\nshelf: people\n---\n# Anna\n");
    write(root, "topics/call.md", "---\ntitle: Call\n---\n# Call\nWith [[Anna]].\n");
    const checked = checkPages(root, { created: ["topics/call.md"], modified: [], today: TODAY });
    expect(checked.checks.unresolved).toEqual([{ page: "topics/call.md", targets: ["Anna"] }]);
    expect(read(root, "topics/call.md")).toContain("With [[Anna]].");
  });
});
