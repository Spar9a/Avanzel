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
