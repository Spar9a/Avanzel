import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { ProjectIndex, projectSection, refreshProjectPages, withProjectSection } from "../../src/core/projects.ts";
import { useTmp, write } from "./helpers.ts";

const tmp = useTmp();
const TODAY = "2026-12-11";

let root: string;
beforeEach(() => {
  root = join(tmp(), "lib");
  write(root, "projects/avanzel.md", "---\ntitle: Avanzel\nshelf: projects\nstatus: active\ntags: [work, mac]\n---\n# Avanzel\n\nA voice-first second brain, see [[mark]].\n");
  write(root, "projects/shop.md", "---\ntitle: Web shop\nkind: project\ntags: [work]\n---\n# Web shop\n");
  write(root, "memories/use-pnpm.md", "---\ntitle: Use pnpm\nkind: decision\nstatus: decided\nproject: avanzel\nupdated: 2026-12-10\n---\n# Use pnpm\n");
  write(root, "memories/drop-intel.md", "---\ntitle: Drop Intel\nkind: decision\nstatus: proposed\nproject: [avanzel]\nupdated: 2026-12-01\n---\n# Drop Intel\n");
  write(root, "meetings/2026-12-09-sync.md", "---\ntitle: Sync with Anna\nproject: avanzel\nupdated: 2026-12-09\nrepo: avanzel/avanzel\n---\n# Sync\n\nWith [[anna]].\n\n- [ ] Anna: review PR #12\n- [x] Mark: ship 0.14\n- [ ] Mark: fix https://github.com/x/y/pull/34\n");
  write(root, "people/anna.md", "---\ntitle: Anna\n---\n# Anna\n");
  write(root, "people/mark.md", "---\ntitle: Mark\n---\n# Mark\n\nAlso on [[shop]].\n");
  write(root, "ideas/dark-mode.md", "---\ntitle: Dark mode\nproject: avanzel\nstatus: seed\nupdated: 2026-12-11\n---\n# Dark mode\n");
  write(root, "topics/cooking.md", "---\ntitle: Cooking\nupdated: 2026-12-08\n---\n# Cooking\n");
  write(root, "topics/old.md", "---\ntitle: Old\nupdated: 2026-11-01\n---\n# Old\n");
});

describe("ProjectIndex", () => {
  it("finds a project by file name, title or alias, and gives its context", () => {
    const index = new ProjectIndex(root);
    expect(index.projects().map((page) => page.path).sort()).toEqual(["projects/avanzel.md", "projects/shop.md"]);
    expect(index.find("avanzel")?.path).toBe("projects/avanzel.md");
    expect(index.find("Web shop")?.path).toBe("projects/shop.md");
    expect(index.find("[[projects/avanzel]]")?.path).toBe("projects/avanzel.md");
    expect(index.find("cooking")).toBeNull();
    const context = index.context(index.find("avanzel")!, TODAY);
    expect(context).toEqual({
      project: { path: "projects/avanzel.md", title: "Avanzel", status: "active", summary: "A voice-first second brain, see mark." },
      decisions: [
        { path: "memories/use-pnpm.md", title: "Use pnpm", status: "decided", updated: "2026-12-10" },
        { path: "memories/drop-intel.md", title: "Drop Intel", status: "proposed", updated: "2026-12-01" },
      ],
      calls: [{ path: "meetings/2026-12-09-sync.md", title: "Sync with Anna", updated: "2026-12-09", open_todos: ["Anna: review PR #12", "Mark: fix https://github.com/x/y/pull/34"] }],
      people: [
        { path: "people/anna.md", title: "Anna" },
        { path: "people/mark.md", title: "Mark" },
      ],
      work: [{ path: "ideas/dark-mode.md", title: "Dark mode", status: "seed", updated: "2026-12-11" }],
      pull_requests: ["PR #12", "https://github.com/x/y/pull/34"],
      neighbours: [{ path: "projects/shop.md", title: "Web shop", shared: ["Mark", "work"] }],
      changed_elsewhere_this_week: [{ path: "topics/cooking.md", title: "Cooking", updated: "2026-12-08" }],
    });
  });
});

describe("the generated section", () => {
  it("is written between markers at the end of the page, replaced in place the next time, and says when there is nothing", () => {
    const written = refreshProjectPages(root, TODAY);
    expect(written.sort()).toEqual(["projects/avanzel.md", "projects/shop.md"]);
    const page = readFileSync(join(root, "projects/avanzel.md"), "utf8");
    expect(page).toBe(
      "---\ntitle: Avanzel\nshelf: projects\nstatus: active\ntags: [work, mac]\n---\n# Avanzel\n\nA voice-first second brain, see [[mark]].\n\n" +
        "<!-- avanzel:project -->\n## In this project\n\n" +
        "### Decisions\n- [[use-pnpm|Use pnpm]] (decided)\n- [[drop-intel|Drop Intel]] (proposed)\n\n" +
        "### Calls with open to-dos\n- [[2026-12-09-sync|Sync with Anna]]: 2 open\n\n" +
        "### People\n- [[anna|Anna]]\n- [[mark|Mark]]\n\n" +
        "### Work\n- [[dark-mode|Dark mode]] (seed)\n\n" +
        "### Pull requests\n- PR #12\n- https://github.com/x/y/pull/34\n\n" +
        "<!-- /avanzel:project -->\n",
    );
    const shop = readFileSync(join(root, "projects/shop.md"), "utf8");
    expect(shop).toContain("<!-- avanzel:project -->\n## In this project\n\n### People\n- [[mark|Mark]]\n\n<!-- /avanzel:project -->\n");
    // nothing changed: nothing is written again
    expect(refreshProjectPages(root, TODAY)).toEqual([]);
    // a new member page changes only the section
    write(root, "ideas/light-mode.md", "---\ntitle: Light mode\nproject: avanzel\n---\n# Light mode\n");
    expect(refreshProjectPages(root, TODAY)).toEqual(["projects/avanzel.md"]);
    const again = readFileSync(join(root, "projects/avanzel.md"), "utf8");
    expect(again.match(/avanzel:project -->/g)).toHaveLength(2);
    expect(again).toContain("- [[light-mode|Light mode]]\n");
    expect(again.startsWith("---\ntitle: Avanzel\nshelf: projects\nstatus: active\ntags: [work, mac]\n---\n# Avanzel\n\nA voice-first second brain, see [[mark]].\n\n<!-- avanzel:project -->")).toBe(true);
  });

  it("keeps the owner's text around the section, CRLF included, and writes the empty section's line", () => {
    const text = "---\r\ntitle: P\r\n---\r\n# P\r\n\r\n<!-- avanzel:project -->\r\nold\r\n<!-- /avanzel:project -->\r\n\r\nAfter.\r\n";
    const section = projectSection({ project: { path: "projects/p.md", title: "P", status: null, summary: "" }, decisions: [], calls: [], people: [], work: [], pull_requests: [], neighbours: [], changed_elsewhere_this_week: [] });
    expect(withProjectSection(text, section)).toBe(
      "---\r\ntitle: P\r\n---\r\n# P\r\n\r\n<!-- avanzel:project -->\r\n## In this project\r\n\r\nNothing yet: pages that say `project: p` are listed here.\r\n\r\n<!-- /avanzel:project -->\r\n\r\nAfter.\r\n",
    );
  });
});
