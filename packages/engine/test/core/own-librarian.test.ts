// The librarian against the Python prototype its model was tuned with. Each case of the fixture (made by
// test/fixtures/own-librarian/generate.py, which runs the prototype) is an invented library, a capture and the model's replies;
// the TypeScript librarian must ask the model the same things, byte for byte, and leave the same files.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import type { Message } from "../../src/core/own-librarian/chat.ts";
import { fileCapture } from "../../src/core/own-librarian/file.ts";
import { useTmp } from "./helpers.ts";

interface Call {
  messages: Message[];
  temperature: number;
  max_tokens: number;
  json_mode: boolean;
  reply: string;
}

interface Case {
  name: string;
  library: string;
  capture: { path: string; text: string };
  prompt: string;
  candidates: string[] | null;
  calls: Call[];
  output: string;
  error: string | null;
  changed: Record<string, string>;
  removed: string[];
}

const fixture = JSON.parse(readFileSync(new URL("../fixtures/own-librarian/cases.json", import.meta.url), "utf8")) as {
  libraries: Record<string, Record<string, string>>;
  cases: Case[];
};

const tmp = useTmp();

function filesOf(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) files[relative(root, join(entry.parentPath, entry.name))] = readFileSync(join(entry.parentPath, entry.name), "utf8");
  }
  return files;
}

const asAsked = (calls: ReadonlyArray<{ messages: readonly Message[]; max_tokens: number }>) =>
  calls.map(({ messages, max_tokens }) => ({ messages, max_tokens })).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));

describe("the librarian, against the Python prototype", () => {
  it("has cases that ask the model at temperature 0 for JSON, as the librarian always does", () => {
    expect(fixture.cases.length).toBeGreaterThan(5);
    expect(fixture.cases.flatMap((each) => each.calls).every((call) => call.temperature === 0 && call.json_mode)).toBe(true);
  });

  for (const each of fixture.cases) {
    it(each.name, async () => {
      const root = join(tmp(), "library");
      const before = { ...fixture.libraries[each.library], [each.capture.path]: each.capture.text };
      for (const [rel, text] of Object.entries(before)) {
        mkdirSync(dirname(join(root, rel)), { recursive: true });
        writeFileSync(join(root, rel), text);
      }
      const asked: Array<{ messages: readonly Message[]; max_tokens: number }> = [];
      const chat = async (messages: readonly Message[], maxTokens: number) => {
        asked.push({ messages, max_tokens: maxTokens });
        const call = each.calls.find((made) => made.max_tokens === maxTokens && isDeepStrictEqual(made.messages, messages));
        if (!call) throw new Error("the prototype never asked this");
        return call.reply;
      };

      const outcome = await fileCapture(root, each.prompt, chat).then(
        (output) => ({ output }),
        (error: Error) => ({ error: error.message }),
      );

      expect(asAsked(asked)).toEqual(asAsked(each.calls));
      expect(outcome).toEqual(each.error === null ? { output: each.output } : { error: each.error });
      const after = { ...before, ...each.changed };
      for (const rel of each.removed) delete after[rel];
      expect(filesOf(root)).toEqual(after);
    });
  }
});

// The model is shown the first 700 characters of a page's summary. What it was not shown, it cannot have kept in its own.
describe("a summary the model did not see whole", () => {
  const LEAD = "The home server runs backups.";
  const READ = `Read by the model: ${"a".repeat(300)}.`;
  const CUT = `Cut half way: ${"b".repeat(600)}.`;
  const UNREAD = "- Past the cut, first line\n- Past the cut, second line";
  const AFTER = "\n\n## Next steps\n- [ ] Buy a disk\n\n## Log\n- 2026-12-01 — Set it up ([[2026-12-01-090000-server]])\n";
  const FRONT = "---\ntitle: Home server\nshelf: ideas\nstatus: exploring\ncreated: 2026-11-02\nupdated: 2026-12-01\ntags: []\naliases: []\n---\n";

  /** The page's text above its first section, after a thought is filed on it with the summary "The model's summary.". */
  async function summaryAfter(summary: string, decision: object = { update: ["ideas/home-server.md"], create: [] }): Promise<string> {
    const root = join(tmp(), "library");
    mkdirSync(join(root, "ideas"), { recursive: true });
    mkdirSync(join(root, "inbox"), { recursive: true });
    writeFileSync(join(root, "ideas/home-server.md"), `${FRONT}# Home server\n\n${summary}${AFTER}`);
    writeFileSync(join(root, "inbox/one.md"), "---\nsource: text\ncreated: 2026-12-24T10:00:00+04:00\n---\n\nThe home server has a new disk.\n");
    const prompt = "File this new capture: `inbox/one.md` (capture id: one)\nset `updated: 2026-12-24`\n- 2026-12-24 10:00 | file | x\n";
    const words = { title: "Home server", slug: "home-server", log: "It has a new disk.", summary: "The model's summary.", status: null, steps_add: [], steps_done: ["Buy a disk"] };
    let asked = 0;
    await fileCapture(root, prompt, async () => JSON.stringify(asked++ === 0 ? decision : words));
    const page = readFileSync(join(root, "ideas/home-server.md"), "utf8");
    expect(page).toContain("- 2026-12-24 — It has a new disk. ([[one]])");
    expect(page).toContain("- [x] Buy a disk");
    return page.slice(page.indexOf("# Home server\n\n") + "# Home server\n\n".length, page.indexOf("\n\n## Next steps"));
  }

  it("is replaced whole when the model saw all of it", async () => {
    expect(await summaryAfter(`${LEAD}\n\n${READ}`)).toBe("The model's summary.");
    expect(await summaryAfter("c".repeat(700))).toBe("The model's summary.");
  });

  it("keeps every paragraph from the one the cut falls in, below the new summary", async () => {
    expect(await summaryAfter(`${LEAD}\n\n${READ}\n\n${CUT}\n\n${UNREAD}`)).toBe(`The model's summary.\n\n${CUT}\n\n${UNREAD}`);
  });

  it("stays as it was when the cut falls in its first paragraph", async () => {
    expect(await summaryAfter("c".repeat(701))).toBe("c".repeat(701));
    expect(await summaryAfter(`${"d".repeat(900)}\n\n\n${UNREAD}`)).toBe(`${"d".repeat(900)}\n\n\n${UNREAD}`);
  });

  it("stays as it was on a page the model took for a new one", async () => {
    expect(await summaryAfter(LEAD, { update: [], create: ["ideas"] })).toBe(LEAD);
  });
});
