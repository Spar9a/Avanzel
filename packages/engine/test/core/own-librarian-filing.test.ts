// Filing with Avanzel's own librarian (`file_harness = "librarian"`) through the Librarian, as the app does: on a fake filing
// model's server, which answers like llama-server's chat completions.
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultSettings } from "../../src/core/config.ts";
import { LIBRARIAN, NoAgentError, selectHarness } from "../../src/core/harness.ts";
import type { HostedProvider } from "../../src/core/hosted-model.ts";
import { Librarian } from "../../src/core/librarian.ts";
import { DECISION_SYSTEM } from "../../src/core/own-librarian/prompts.ts";
import { Vault } from "../../src/core/vault.ts";
import { FAKE_AGENT, NOW } from "./helpers.ts";
import { fakeSettings, only, recordRuns, tmp } from "./librarian-fixtures.ts";

interface Asked {
  authorization: string | undefined;
  body: { model: string; messages: Array<{ role: string; content: string }>; temperature: number; max_tokens: number; response_format: unknown };
}

const DECISION = JSON.stringify({ lang: "en", update: [], create: ["ideas"] });
const WORDS = JSON.stringify({
  title: "Tiny greenhouse",
  slug: "tiny-greenhouse",
  log: "Wants to build a tiny greenhouse.",
  summary: "A tiny greenhouse for the balcony.",
  status: "seed",
  steps_add: [],
  steps_done: [],
});

let vault: Vault;
let server: Server | null = null;

beforeEach(async () => {
  vault = await Vault.init(join(tmp(), "lib"), { git: false });
});

afterEach(async () => {
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
  server = null;
});

function body(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let text = "";
    request.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
    request.on("end", () => resolve(text));
  });
}

/** A filing model's server that answers the decision and each page's words, or never answers (`hang`); and its provider. */
async function filingModel({ hang = false } = {}): Promise<{ provider: HostedProvider; asked: Asked[]; held: () => number; acquired: () => number }> {
  const asked: Asked[] = [];
  server = createServer(async (request, response) => {
    const sent = JSON.parse(await body(request)) as Asked["body"];
    asked.push({ authorization: request.headers.authorization, body: sent });
    if (hang) return;
    const content = sent.messages[0]?.content === DECISION_SYSTEM ? DECISION : WORDS;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }));
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  let holders = 0;
  let acquisitions = 0;
  const provider: HostedProvider = {
    acquire: async () => {
      holders += 1;
      acquisitions += 1;
      let released = false;
      return { baseUrl, model: "avanzel-librarian", key: "avz-test", contextWindow: 32_768, release: () => void (released || ((released = true), (holders -= 1))) };
    },
  };
  return { provider, asked, held: () => holders, acquired: () => acquisitions };
}

const filing = (overrides = {}) => fakeSettings({ fileHarness: "librarian", ...overrides });

describe("the built-in librarian", () => {
  it("files a capture on its model's server: the page, index.md and log.md, then the capture is archived", async () => {
    const model = await filingModel();
    const librarian = new Librarian(vault, filing(), { clock: () => NOW, ownModel: model.provider });
    const capture = librarian.captureText("Build a tiny greenhouse");
    const progress: string[] = [];
    const outcome = await only(librarian.file(undefined, { progress: (message) => progress.push(message) }));
    expect([outcome.ok, outcome.error]).toEqual([true, ""]);
    expect(outcome.message).toBe("Created tiny-greenhouse.");
    expect(outcome.changes.created).toContain("ideas/tiny-greenhouse.md");
    const page = readFileSync(join(vault.root, "ideas", "tiny-greenhouse.md"), "utf8");
    expect(page).toContain("status: seed");
    expect(page).toContain(`- 2026-10-20 — Wants to build a tiny greenhouse. ([[${capture.id}]])`);
    expect(readFileSync(join(vault.root, "index.md"), "utf8")).toContain("[[tiny-greenhouse]] — Tiny greenhouse (seed)");
    expect(readFileSync(join(vault.root, "log.md"), "utf8")).toContain(`| file | [[${capture.id}]] → [[tiny-greenhouse]]`);
    expect(existsSync(capture.path)).toBe(false);
    expect(progress.some((message) => message.includes("with librarian"))).toBe(true);
    // One decision and one page's words, each at temperature 0 for a JSON object, with the server's key; the server was let go.
    expect(model.asked.map(({ body: sent }) => [sent.model, sent.temperature, sent.max_tokens, sent.response_format])).toEqual([
      ["avanzel-librarian", 0, 400, { type: "json_object" }],
      ["avanzel-librarian", 0, 900, { type: "json_object" }],
    ]);
    expect(model.asked.every(({ authorization }) => authorization === "Bearer avz-test")).toBe(true);
    expect([model.acquired(), model.held()]).toEqual([1, 0]);
  });

  it("files in the evening review too, whichever agent the review runs with", async () => {
    const model = await filingModel();
    const runs = recordRuns();
    const librarian = new Librarian(vault, filing(), { clock: () => NOW, ownModel: model.provider, harnessName: "fake" });
    librarian.captureText("Build a tiny greenhouse");
    const review = await librarian.eveningReview();
    expect(review.outcomes.map((outcome) => [outcome.ok, outcome.error])).toEqual([[true, ""]]);
    expect(model.asked).toHaveLength(2);
    expect(runs().filter((run) => run.prompt.startsWith("Avanzel task: file"))).toEqual([]);
  });

  it("files in a library that uses a private model on this Mac, without that model's server", async () => {
    const model = await filingModel();
    const settings = filing({ private: { ...defaultSettings().private, enabled: true, source: "hosted" as const } });
    const librarian = new Librarian(vault, settings, { clock: () => NOW, ownModel: model.provider, hosted: null });
    librarian.captureText("Build a tiny greenhouse");
    const outcome = await only(librarian.file());
    expect([outcome.ok, outcome.error]).toEqual([true, ""]);
  });

  it("says its model isn't available where no server is given, and the capture waits in the inbox", async () => {
    const librarian = new Librarian(vault, filing(), { clock: () => NOW });
    const capture = librarian.captureText("Build a tiny greenhouse");
    const outcome = await only(librarian.file());
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toBe("The Avanzel librarian's model isn't available here.");
    expect(existsSync(capture.path)).toBe(true);
  });

  it("only files: asking with it says so, before the model is started", async () => {
    const model = await filingModel();
    const librarian = new Librarian(vault, fakeSettings({ harness: "librarian" }), { clock: () => NOW, ownModel: model.provider });
    await expect(librarian.ask("What are my ideas?")).rejects.toThrow("The Avanzel librarian only files captures.");
    expect(model.acquired()).toBe(0);
  });

  it("stops at the library's time limit, writes nothing, and lets its server go", async () => {
    const model = await filingModel({ hang: true });
    const librarian = new Librarian(vault, filing({ timeoutSeconds: 1 }), { clock: () => NOW, ownModel: model.provider });
    const capture = librarian.captureText("Build a tiny greenhouse");
    const outcome = await only(librarian.file());
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toMatch(/librarian timed out after 1s/);
    expect(outcome.failure?.kind).toBe("timeout");
    expect(existsSync(join(vault.root, "ideas", "tiny-greenhouse.md"))).toBe(false);
    expect(existsSync(capture.path)).toBe(true);
    expect(model.held()).toBe(0);
  });

  it("gives way to a harness of the library's own named librarian", async () => {
    const runs = recordRuns();
    const settings = filing({ harnesses: { librarian: { name: "librarian", headless: [process.execPath, FAKE_AGENT, "{prompt}"], interactive: [] } } });
    const librarian = new Librarian(vault, settings, { clock: () => NOW });
    librarian.captureText("Build a tiny greenhouse");
    expect((await only(librarian.file())).ok).toBe(true);
    expect(runs()).toHaveLength(1);
  });

  it("is never what Automatic picks, with or without a private model, and needs nothing on PATH", () => {
    vi.stubEnv("PATH", join(tmp(), "nothing"));
    expect(() => selectHarness(defaultSettings())).toThrow(NoAgentError);
    const privately = { ...defaultSettings(), private: { ...defaultSettings().private, enabled: true } };
    expect(() => selectHarness(privately)).toThrow(NoAgentError);
    expect(selectHarness(defaultSettings(), "librarian")).toBe(LIBRARIAN);
  });
});
