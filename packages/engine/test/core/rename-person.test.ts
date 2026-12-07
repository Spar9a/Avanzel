import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import * as git from "../../src/core/git.ts";
import { Librarian } from "../../src/core/librarian.ts";
import { LEARNED_NOTES } from "../../src/core/old-notes.ts";
import {
  fileNameOf,
  freeStem,
  linksTo,
  newStemFor,
  PERSON_RENAMED_SOURCE,
  personSlug,
  withCallRenamed,
  withLinksRenamed,
  withPageRenamed,
} from "../../src/core/rename-person.ts";
import { Vault } from "../../src/core/vault.ts";
import { NOW, envHome, gitIdentity, write } from "./helpers.ts";
import { fakeSettings, read, recordRuns, tmp } from "./librarian-fixtures.ts";

const CALL =
  "---\nid: 2026-11-30-091500-shall-we-start\ntype: capture\nsource: call\ncreated: 2026-11-30T09:15:00+08:00\napp: Zoom\nseconds: 60\nspeaker: Marc\n---\n\n" +
  "[00:00] You: Shall we start, Marc?\n\n[00:03] Marc: The budget is ready.\n\n[00:09] Marcus: Me too.\n\n[1:02:03] Marc: Bye.\n";

const PAGE =
  "---\ntitle: Marc\nshelf: people\ncreated: 2026-11-30\nupdated: 2026-11-30\ntags: [work]\naliases: []\n---\n# Marc\n\nWorks on the budget.\n";

describe("withLinksRenamed and linksTo", () => {
  it("points every link and embed to the old file at the new one, and shows the new name where the old one was shown", () => {
    const text =
      "Met [[marc]] and [[Marc]], see [[people/marc#Log|Marc]] or [[marc|my colleague]], ![[marc]], [[marc.md]]. Not [[marcus]], [[mark-twain]].";
    expect(withLinksRenamed(text, "marc", "mark", "Marc", "Mark")).toBe(
      "Met [[mark]] and [[mark]], see [[people/mark#Log|Mark]] or [[mark|my colleague]], ![[mark]], [[mark]]. Not [[marcus]], [[mark-twain]].",
    );
    expect(linksTo(text, "MARC")).toBe(true);
    expect(linksTo("Only [[marcus]] here, and Marc in words.", "marc")).toBe(false);
  });
});

describe("what real notes hold", () => {
  it("leaves code alone, and follows a link in a table, where its pipe is written \\|", () => {
    const text = "| who |\n| --- |\n| [[marc\\|Marc]] |\n\n`[[marc]]` and\n```\n[[marc]]\n```\nthen [[marc]].\n";
    expect(withLinksRenamed(text, "marc", "mark", "Marc", "Mark")).toBe(
      "| who |\n| --- |\n| [[mark\\|Mark]] |\n\n`[[marc]]` and\n```\n[[marc]]\n```\nthen [[mark]].\n",
    );
    expect(linksTo("`[[marc]]` only in code", "marc")).toBe(false);
  });

  it("reads aliases as Obsidian writes them: unindented or quoted block items, or one bare value", () => {
    const unindented = "---\ntitle: Marc\naliases:\n- Marky\n- \"Marc S.\"\ntags: [a]\n---\n# Marc\n";
    expect(withPageRenamed(unindented, "Marc", "Mark", "2026-12-07", "title")).toBe(
      "---\ntitle: Mark\naliases: [Marky, Marc S., Marc]\ntags: [a]\n---\n# Mark\n",
    );
    const bare = "---\ntitle: Marc Johnson\naliases: \"Marc\"\n---\n";
    expect(withPageRenamed(bare, "Marc", "Mark", "2026-12-07", "alias")).toBe("---\ntitle: Marc Johnson\naliases: [Marc, Mark]\n---\n");
  });

  it("keeps a page's Windows line ends and byte-order mark, and its frontmatter where it was", () => {
    const page = "\uFEFF---\r\ntitle: Marc\r\ntags: [a]\r\n---\r\n# Marc\r\n";
    expect(withPageRenamed(page, "Marc", "Mark", "2026-12-07", "title")).toBe(
      "\uFEFF---\r\ntitle: Mark\r\ntags: [a]\r\naliases: [Marc]\r\n---\r\n# Mark\r\n",
    );
  });

  it("writes a name with $ in it as it is", () => {
    expect(withPageRenamed(PAGE, "Marc", "Ke$$y", "2026-12-07", "title")).toContain("\n# Ke$$y\n");
    expect(withCallRenamed(CALL, "Marc", "A$'b")).toContain("speaker: A$'b\n");
    expect(withCallRenamed(CALL, "Marc", "A$'b")).toContain("[00:03] A$'b: The budget is ready.");
  });
});

describe("withCallRenamed", () => {
  it("renames the other person's lines and speaker field of a call, never a word that only starts like the name", () => {
    const renamed = withCallRenamed(CALL, "marc", "Mark Johnson")!;
    expect(renamed).toContain("speaker: Mark Johnson\n");
    expect(renamed).toContain("[00:03] Mark Johnson: The budget is ready.");
    expect(renamed).toContain("[1:02:03] Mark Johnson: Bye.");
    expect(renamed).toContain("[00:09] Marcus: Me too.");
    expect(renamed).toContain("[00:00] You: Shall we start, Marc?"); // the agent fixes words; a transcript is what was said
  });

  it("renames a call-speaker note waiting in the inbox, and leaves other captures and other people alone", () => {
    const note =
      "---\nid: x\ntype: capture\nsource: call-speaker\ncall: 2026-11-30-091500-shall-we-start\nspeaker: Marc\n---\n\nThe other person on the call [[2026-11-30-091500-shall-we-start]] was Marc.\n";
    const renamed = withCallRenamed(note, "Marc", "Mark")!;
    expect(renamed).toContain("speaker: Mark\n");
    expect(renamed).toContain("[[2026-11-30-091500-shall-we-start]] was Mark.");
    expect(withCallRenamed(CALL, "Anna", "Mark")).toBeNull();
    expect(withCallRenamed(CALL.replace("source: call", "source: voice"), "Marc", "Mark")).toBeNull();
  });
});

describe("withPageRenamed", () => {
  it("found by its title: the title and heading say the new name, the old one becomes an alias, and it is updated today", () => {
    const renamed = withPageRenamed(PAGE, "Marc", "Mark", "2026-12-07", "title");
    expect(renamed).toContain("title: Mark\n");
    expect(renamed).toContain("aliases: [Marc]\n");
    expect(renamed).toContain("updated: 2026-12-07\n");
    expect(renamed).toContain("\n# Mark\n");
    expect(renamed).toContain("tags: [work]\n");
    // A name that was an alias already leaves the aliases when it becomes the title; a block list is read and written as one line.
    const block = PAGE.replace("aliases: []", "aliases:\n  - Mark\n  - Марк");
    expect(withPageRenamed(block, "Marc", "Mark", "2026-12-07", "title")).toContain("aliases: [Марк, Marc]\n");
  });

  it("found by an alias: the fuller title stays, and the new name joins the aliases", () => {
    const page = PAGE.replace("title: Marc", "title: Marc Johnson").replace("aliases: []", "aliases: [Marc]").replace("# Marc", "# Marc Johnson");
    const renamed = withPageRenamed(page, "Marc", "Mark", "2026-12-07", "alias");
    expect(renamed).toContain("title: Marc Johnson\n");
    expect(renamed).toContain("# Marc Johnson\n");
    expect(renamed).toContain("aliases: [Marc, Mark]\n");
  });

  it("gives a note with no frontmatter one for its aliases", () => {
    expect(withPageRenamed("# Marc Smith\n\nNotes.\n", "Marc Smith", "Mark Smith", "2026-12-07", "title")).toBe(
      "---\naliases: [Marc Smith]\n---\n\n# Mark Smith\n\nNotes.\n",
    );
  });
});

describe("file names", () => {
  it("follows the old file name's style: a slug (Cyrillic transliterated), or the name itself", () => {
    expect(personSlug("Серёжа Иванов")).toBe("seryozha-ivanov");
    expect(newStemFor("marc", "Marc", "Mark Johnson")).toBe("mark-johnson");
    expect(newStemFor("Marc Smith", "Marc Smith", "Mark Smith")).toBe("Mark Smith");
    expect(newStemFor("seryozha", "Серёжа", "Сергей")).toBe("sergey");
    expect(newStemFor("Серёжа", "Серёжа", "Сергей")).toBe("Сергей");
    expect(newStemFor("budget-guy", "Marc", "Mark")).toBeNull(); // not made from the name: it stays
    expect(newStemFor("marc", "Marc", "MARC")).toBeNull(); // a change of case only
    expect(fileNameOf("Mark: from Berlin?")).toBe("Mark from Berlin");
  });

  it("numbers a name that is taken", () => {
    const taken = new Set(["mark", "mark-2", "Mark Smith"]);
    expect(freeStem("mark", (stem) => taken.has(stem), false)).toBe("mark-3");
    expect(freeStem("Mark Smith", (stem) => taken.has(stem), true)).toBe("Mark Smith 2");
    expect(freeStem("anna", (stem) => taken.has(stem), false)).toBe("anna");
  });
});

describe("Librarian.renamePerson", () => {
  let vault: Vault;
  let librarian: Librarian;
  let root: string;
  const at = (rel: string) => join(root, rel);

  beforeEach(async () => {
    vault = await Vault.init(join(tmp(), "lib"), { git: false });
    root = vault.root;
    librarian = new Librarian(vault, fakeSettings(), { clock: () => NOW });
  });

  /** A library that knows Marc: his page, a meeting page and the index linking it, a filed call and one in the inbox. */
  function knowsMarc(): void {
    write(root, "people/marc.md", PAGE + "\nSee [[marc#Log]].\n");
    write(root, "meetings/2026-11-30-budget.md", "---\ntitle: Budget\n---\n# Budget\n\nWith [[marc|Marc]]: Marc said the budget is ready.\n");
    write(root, "index.md", "# Index\n\n## People\n- [[marc]] — Marc, budget\n");
    write(root, "raw/2026/11/2026-11-30-091500-shall-we-start.md", CALL);
    write(root, "inbox/2026-12-01-141000-hello.md", CALL.replace("2026-11-30-091500-shall-we-start", "2026-12-01-141000-hello"));
  }

  it("renames the transcripts, the page, its file and every link at once, logs it, and leaves the agent a note", async () => {
    knowsMarc();
    const done = await librarian.renamePerson("Marc", "Mark Johnson");
    expect(done.page).toBe("people/mark-johnson.md");
    expect(existsSync(at("people/marc.md"))).toBe(false);
    const page = read(at("people/mark-johnson.md"));
    expect(page).toContain("title: Mark Johnson\n");
    expect(page).toContain("aliases: [Marc]\n");
    expect(page).toContain("See [[mark-johnson#Log]].");
    expect(read(at("meetings/2026-11-30-budget.md"))).toContain("With [[mark-johnson|Mark Johnson]]: Marc said the budget is ready.");
    expect(read(at("index.md"))).toContain("- [[mark-johnson]] — Marc, budget");
    expect(done.links.sort()).toEqual(["index.md", "meetings/2026-11-30-budget.md"]);
    expect(done.transcripts.sort()).toEqual(["inbox/2026-12-01-141000-hello.md", "raw/2026/11/2026-11-30-091500-shall-we-start.md"]);
    expect(read(at("raw/2026/11/2026-11-30-091500-shall-we-start.md"))).toContain("[00:03] Mark Johnson: The budget is ready.");
    expect(read(at("log.md"))).toMatch(/\| rename person \| Marc → Mark Johnson\n$/);
    const note = read(done.note.path);
    expect(note).toContain(`source: ${PERSON_RENAMED_SOURCE}\n`);
    expect(note).toContain("from: Marc\nto: Mark Johnson\npage: people/mark-johnson.md\n");
    expect(note).toContain("Marc is now called Mark Johnson.");
    expect(done.commit).toBeNull(); // no git here
  });

  it("the agent's note asks it to fix the old name in text, and only that", async () => {
    knowsMarc();
    await librarian.renamePerson("Marc", "Mark");
    const runs = recordRuns();
    await librarian.file([vault.pending().find((path) => read(path).includes(PERSON_RENAMED_SOURCE))!]);
    const [prompt] = runs().map((run) => run.prompt);
    expect(prompt).toContain("“Marc” is now “Mark”");
    expect(prompt).toContain("`people/mark.md`");
    expect(prompt).toContain("wherever they still write “Marc” for this person in their text, write “Mark”");
    expect(prompt).toContain("Don't rename or move files");
  });

  it("keeps the file name when [[marc]] could mean two files, or a note in an excluded folder links to it", async () => {
    knowsMarc();
    write(root, "topics/marc.md", "---\ntitle: MARC records\n---\n");
    const two = await librarian.renamePerson("Marc", "Mark");
    expect(two.page).toBe("people/marc.md");
    expect(read(at("people/marc.md"))).toContain("title: Mark\n");
    expect(read(at("meetings/2026-11-30-budget.md"))).toContain("[[marc|Marc]]");

    const other = await Vault.init(join(tmp(), "excluded"), { git: false });
    write(other.root, "people/marc.md", PAGE);
    write(other.root, "Private/diary.md", "Saw [[marc]].\n");
    const private_ = new Librarian(other, fakeSettings({ excludedFolders: ["Private"] }), { clock: () => NOW });
    expect((await private_.renamePerson("Marc", "Mark")).page).toBe("people/marc.md");
    expect(read(join(other.root, "Private/diary.md"))).toBe("Saw [[marc]].\n");
  });

  it("numbers a taken file name, and tells the agent about the page that has the name", async () => {
    knowsMarc();
    write(root, "people/mark.md", "---\ntitle: Mark\nshelf: people\n---\n# Mark\n");
    const done = await librarian.renamePerson("Marc", "Mark");
    expect(done.page).toBe("people/mark-2.md");
    expect(done.also).toBe("people/mark.md");
    expect(read(at("index.md"))).toContain("[[mark-2]]");
    expect(read(done.note.path)).toContain("also: people/mark.md\n");
  });

  it("adds an alias to a page found by one, changing no file; with no page, renames the transcripts and still leaves the note", async () => {
    knowsMarc();
    write(root, "people/marc.md", PAGE.replace("title: Marc", "title: Marc Johnson").replace("aliases: []", "aliases: [Marc]"));
    const alias = await librarian.renamePerson("Marc", "Mark");
    expect(alias.page).toBe("people/marc.md");
    expect(read(at("people/marc.md"))).toContain("title: Marc Johnson\n");
    expect(read(at("people/marc.md"))).toContain("aliases: [Marc, Mark]\n");
    expect(alias.links).toEqual([]);

    rmSync(at("people/marc.md"));
    const none = await librarian.renamePerson("Mark", "Marco");
    expect(none.page).toBeNull();
    expect(none.transcripts).toHaveLength(2);
    expect(read(none.note.path)).not.toContain("page:");
  });

  it("finds an Obsidian note by its file name, renames it in that style, and keeps it on the learned list", async () => {
    write(root, "Люди/Серёжа.md", "Друг из Берлина.\n");
    write(root, "Встречи/2026-11-30.md", "С [[Серёжа]] обсудили бюджет.\n");
    write(root, LEARNED_NOTES, JSON.stringify({ version: 1, notes: ["Люди/Серёжа.md"] }));
    const done = await librarian.renamePerson("Серёжа", "Сергей");
    expect(done.page).toBe("Люди/Сергей.md");
    expect(read(at("Люди/Сергей.md"))).toBe("---\naliases: [Серёжа]\n---\n\nДруг из Берлина.\n");
    expect(read(at("Встречи/2026-11-30.md"))).toBe("С [[Сергей]] обсудили бюджет.\n");
    expect(JSON.parse(read(at(LEARNED_NOTES))).notes).toEqual(["Люди/Сергей.md"]);
  });

  it("never takes a note off a people folder for the person's page", async () => {
    write(root, "travel/Paris.md", "Went in May. See [[Paris]].\n");
    const done = await librarian.renamePerson("Paris", "Paris Hilton");
    expect(done.page).toBeNull();
    expect(read(at("travel/Paris.md"))).toBe("Went in May. See [[Paris]].\n");
  });

  it("leaves a note that is a link to elsewhere as it is, and keeps the file name when one links to the page", async () => {
    knowsMarc();
    const elsewhere = join(tmp(), "elsewhere.md");
    writeFileSync(elsewhere, "See [[marc]].\n");
    symlinkSync(elsewhere, at("topics/linked.md"));
    const done = await librarian.renamePerson("Marc", "Mark");
    expect(done.page).toBe("people/marc.md"); // its link can't follow
    expect(read(elsewhere)).toBe("See [[marc]].\n");
    expect(read(at("topics/linked.md"))).toBe("See [[marc]].\n");
  });

  it("puts everything back when a write fails halfway, so no link is left pointing at nothing", async () => {
    knowsMarc();
    write(root, "zz/locked.md", "Also [[marc]].\n");
    const before = read(at("index.md"));
    chmodSync(at("zz"), 0o555);
    try {
      await expect(librarian.renamePerson("Marc", "Mark")).rejects.toThrow();
    } finally {
      chmodSync(at("zz"), 0o755);
    }
    expect(existsSync(at("people/mark.md"))).toBe(false);
    expect(read(at("people/marc.md"))).toContain("title: Marc\n");
    expect(read(at("index.md"))).toBe(before);
    expect(read(at("raw/2026/11/2026-11-30-091500-shall-we-start.md"))).toBe(CALL);
    expect(read(at("zz/locked.md"))).toBe("Also [[marc]].\n");
  });

  it("refuses an empty name or the same one", async () => {
    await expect(librarian.renamePerson("Marc", " : ")).rejects.toThrow("A person needs a new name. Type one.");
    await expect(librarian.renamePerson("Marc", "Marc")).rejects.toThrow("A person needs a new name. Type one.");
  });
});

describe.skipIf(!git.available())("Librarian.renamePerson with git", () => {
  it("is one commit", async () => {
    envHome(tmp());
    gitIdentity();
    const vault = await Vault.init(join(tmp(), "versioned"), { git: true });
    write(vault.root, "people/marc.md", PAGE);
    const librarian = new Librarian(vault, fakeSettings(), { clock: () => NOW });
    const done = await librarian.renamePerson("Marc", "Mark");
    expect(done.commit).toMatch(/^[0-9a-f]+$/);
    const subjects = execFileSync("git", ["log", "--format=%s"], { cwd: vault.root, encoding: "utf8" });
    expect(subjects.split("\n")[0]).toBe("avanzel: rename person Marc → Mark");
  });
});
