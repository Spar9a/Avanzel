import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  allows,
  decline,
  holdTags,
  parseVocabulary,
  promote,
  readVocabulary,
  renderVocabulary,
  startingVocabulary,
  updateVocabularyText,
  writeVocabulary,
  type Vocabulary,
} from "../../src/core/vocabulary.ts";
import { useTmp, write } from "./helpers.ts";

const tmp = useTmp();

const FILE = `# Tags

The tags the librarian and your other agents choose from, one per line above the headings; a dash and a few words say what it means. Avanzel keeps the two sections below.

- health — body, sleep, sport
- project — a project, as project/<name>
- work

## Proposed

Tags an agent used that aren't on the list. Avanzel holds them until you accept them in Settings, or three pages carry them.

- running (2): [[run-a-marathon]], [[knee-pain]]

## Declined

Tags you dropped: Avanzel takes them off pages and doesn't propose them again.

- pr-12
`;

const parsed = (): Vocabulary => ({
  tags: [
    { tag: "health", meaning: "body, sleep, sport" },
    { tag: "project", meaning: "a project, as project/<name>" },
    { tag: "work", meaning: "" },
  ],
  proposed: [{ tag: "running", pages: ["run-a-marathon", "knee-pain"] }],
  declined: ["pr-12"],
});

describe("parseVocabulary and renderVocabulary", () => {
  it("reads the list, the proposals with their pages and the declined tags, and writes them back the same", () => {
    expect(parseVocabulary(FILE)).toEqual(parsed());
    expect(renderVocabulary(parsed())).toBe(FILE);
  });

  it("takes the owner's own ways of writing an item, and skips prose", () => {
    const text = "# My tags\nSome words about tags.\n- `health`: the body\n* work\n- Health — twice, the same tag\n## Proposed\n- running\n## Notes\n- not a tag\n";
    expect(parseVocabulary(text)).toEqual({
      tags: [
        { tag: "health", meaning: "the body" },
        { tag: "work", meaning: "" },
      ],
      proposed: [{ tag: "running", pages: [] }],
      declined: [],
    });
  });

  it("allows a tag on the list and a group's tags, in any case", () => {
    const vocabulary = parsed();
    expect(allows(vocabulary, "health")).toBe(true);
    expect(allows(vocabulary, "Work")).toBe(true);
    expect(allows(vocabulary, "project/avanzel")).toBe(true);
    expect(allows(vocabulary, "area/home")).toBe(false);
    expect(allows(vocabulary, "running")).toBe(false);
  });
});

describe("holdTags", () => {
  it("keeps allowed tags, drops declined ones, proposes the rest, and promotes a tag the third page carries", () => {
    const vocabulary = parsed();
    const first = holdTags(vocabulary, "topics/budget.md", ["work", "pr-12", "money", "project/avanzel"]);
    expect(first).toEqual({ kept: ["work", "project/avanzel"], held: ["money"], declined: ["pr-12"], promoted: [] });
    expect(vocabulary.proposed).toEqual([
      { tag: "running", pages: ["run-a-marathon", "knee-pain"] },
      { tag: "money", pages: ["budget"] },
    ]);
    // the same page again adds nothing
    holdTags(vocabulary, "topics/budget.md", ["money"]);
    expect(vocabulary.proposed[1]).toEqual({ tag: "money", pages: ["budget"] });
    const third = holdTags(vocabulary, "goals/run.md", ["running", "health"]);
    expect(third).toEqual({ kept: ["running", "health"], held: [], declined: [], promoted: [{ tag: "running", pages: ["run-a-marathon", "knee-pain"] }] });
    expect(vocabulary.tags.map((entry) => entry.tag)).toEqual(["health", "project", "work", "running"]);
    expect(vocabulary.proposed.map((entry) => entry.tag)).toEqual(["money"]);
  });

  it("promotes and declines by hand", () => {
    const vocabulary = parsed();
    expect(promote(vocabulary, "running")).toEqual(["run-a-marathon", "knee-pain"]);
    expect(vocabulary.tags.at(-1)).toEqual({ tag: "running", meaning: "" });
    expect(vocabulary.proposed).toEqual([]);
    decline(vocabulary, "work");
    expect(vocabulary.tags.map((entry) => entry.tag)).toEqual(["health", "project", "running"]);
    expect(vocabulary.declined).toEqual(["pr-12", "work"]);
    // a declined tag accepted later comes back
    promote(vocabulary, "pr-12");
    expect(vocabulary.declined).toEqual(["work"]);
    expect(allows(vocabulary, "pr-12")).toBe(true);
  });
});

describe("updateVocabularyText", () => {
  it("replaces the items and keeps the owner's prose, their own sections and line ends", () => {
    const owners = "# My tags\r\n\r\nI keep these short.\r\n\r\n- health\r\n- old\r\n\r\nMore words after the list.\r\n\r\n## Notes\r\n\r\n- not a tag\r\n\r\n## Proposed\r\n\r\n- gone (1): [[x]]\r\n";
    const vocabulary: Vocabulary = { tags: [{ tag: "health", meaning: "" }, { tag: "work", meaning: "jobs" }], proposed: [], declined: ["old"] };
    expect(updateVocabularyText(owners, vocabulary)).toBe(
      "# My tags\r\n\r\nI keep these short.\r\n\r\n- health\r\n- work — jobs\r\n\r\nMore words after the list.\r\n\r\n## Notes\r\n\r\n- not a tag\r\n\r\n## Proposed\r\n\r\n" +
        "## Declined\r\n\r\nTags you dropped: Avanzel takes them off pages and doesn't propose them again.\r\n\r\n- old\r\n",
    );
    // the file Avanzel writes comes back the same through the updater
    expect(updateVocabularyText(FILE, parsed())).toBe(FILE);
    expect(parseVocabulary(updateVocabularyText(owners, vocabulary))).toEqual(vocabulary);
  });
});

describe("the file in a library", () => {
  it("is read and written in the library root, and a library without one has no vocabulary", () => {
    const root = join(tmp(), "lib");
    write(root, "goals/run.md", "---\ntags: [health, running]\n---\n# Run\n");
    expect(readVocabulary(root)).toBeNull();
    expect(writeVocabulary(root, parsed())).toBe(true);
    expect(readFileSync(join(root, "tags.md"), "utf8")).toBe(FILE);
    expect(readVocabulary(root)).toEqual(parsed());
    const changed = parsed();
    decline(changed, "work");
    expect(writeVocabulary(root, changed)).toBe(true);
    expect(readVocabulary(root)?.declined).toEqual(["pr-12", "work"]);
  });

  it("starts a list from the tags two or more pages carry, else from every tag", () => {
    const root = join(tmp(), "lib");
    write(root, "goals/run.md", "---\ntags: [health, running]\n---\n# Run\n");
    write(root, "goals/swim.md", "---\ntags: [health]\n---\n# Swim\n");
    write(root, "topics/cars.md", "---\ntags: [cars]\n---\n# Cars\n");
    expect(startingVocabulary(root)).toEqual({ tags: [{ tag: "health", meaning: "" }], proposed: [], declined: [] });
    const lonely = join(tmp(), "lonely");
    write(lonely, "goals/run.md", "---\ntags: [running]\n---\n# Run\n");
    write(lonely, "topics/cars.md", "---\ntags: [cars]\n---\n# Cars\n");
    expect(startingVocabulary(lonely).tags.map((entry) => entry.tag)).toEqual(["cars", "running"]);
  });
});
