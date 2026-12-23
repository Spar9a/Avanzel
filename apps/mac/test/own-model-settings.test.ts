// Settings → Agents' switch that files with Avanzel's own model: what it says, what it saves in config.toml's file_harness, when it
// can be turned on, and what removing the model does to it.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultSettings, LIBRARIAN, LIBRARIAN_MODEL, loadSettings, saveSettings, Vault } from "@avanzel/engine";
import { describe, expect, it } from "vitest";
import { patchedSettings, withoutHostedModel } from "../src/main/dictionary-settings.ts";
import { ownModelLine } from "../src/renderer/settings/copy.ts";
import { hostedModelProblem, OWN_LIBRARIAN, type HostedModelInfo } from "../src/shared/ipc.ts";

const library = async () => (await Vault.init(mkdtempSync(path.join(tmpdir(), "avz-own-model-")), { git: false })).root;

describe("Avanzel's own librarian, as Settings names it", () => {
  it("is the engine's: the switch saves the name the engine files with, and shows the model that agent runs on", () => {
    expect(OWN_LIBRARIAN).toEqual({ harness: LIBRARIAN.name, model: LIBRARIAN_MODEL });
  });
});

describe("what the switch says", () => {
  it("says what the model does while the library files with its agent, and while it files with the model", () => {
    const line =
      "A small model made only for filing, which runs on this Mac. It files each thought as it comes, and in the evening review. Everything else, such as asking and the weekly review, stays with your agent.";
    expect(ownModelLine("")).toBe(line);
    expect(ownModelLine("librarian")).toBe(line);
  });

  it("says how to turn it on while it can't be turned on yet, and not once it is on", () => {
    expect(ownModelLine("", false)).toMatch(/stays with your agent\. Download it below to turn this on\.$/);
    expect(ownModelLine("librarian", false)).not.toMatch(/Download it below/);
  });

  it("names an agent set by hand in config.toml, as a person reads it, and says turning it on files with the model in its place", () => {
    expect(ownModelLine("my-filer")).toBe("Your library files with my-filer, as its config.toml says. Turn this on to file with Avanzel's own model in its place.");
    expect(ownModelLine("codex")).toMatch(/^Your library files with Codex, /);
  });
});

describe("whether the model can file on this Mac", () => {
  const model = (state: HostedModelInfo["state"], problem: string | null = null): HostedModelInfo => ({
    id: "avanzel-librarian",
    label: "Avanzel librarian",
    licence: "Apache 2.0",
    memoryBytes: 4.5e9,
    problem,
    state,
  });

  it("can once it is downloaded, so the switch can be turned on", () => {
    expect(hostedModelProblem(model({ kind: "ready" }))).toBeNull();
  });

  it("can't while it isn't here, is on its way, or its download failed, and says so in plain words", () => {
    for (const state of [
      { kind: "missing", bytes: 3e9 },
      { kind: "downloading", receivedBytes: 1, totalBytes: 2 },
      { kind: "error", message: "Could not download it.", resumable: true },
    ] as const) {
      expect(hostedModelProblem(model(state))).toBe("Avanzel librarian isn't downloaded yet.");
    }
  });

  it("can't on a Mac with too little memory, downloaded or not, and says that first", () => {
    const small = "This Mac has 4 GB of memory and Avanzel librarian needs about 5 GB free while it runs.";
    expect(hostedModelProblem(model({ kind: "ready" }, small))).toBe(small);
    expect(hostedModelProblem(model({ kind: "missing", bytes: 3e9 }, small))).toBe(small);
  });
});

describe("file_harness, as the switch saves it", () => {
  it("is written to config.toml, trimmed, read back, and the rest of the settings are kept", async () => {
    const root = await library();
    saveSettings(root, patchedSettings(loadSettings(root), { harness: "codex", models: { codex: "small" }, dictationLog: true }));
    saveSettings(root, patchedSettings(loadSettings(root), { fileHarness: ` ${OWN_LIBRARIAN.harness} ` }));
    expect(readFileSync(path.join(root, ".avanzel", "config.toml"), "utf8")).toMatch(/^file_harness = "librarian"$/m);
    expect(loadSettings(root)).toMatchObject({ harness: "codex", fileHarness: "librarian", models: { codex: "small" }, dictation: { log: true } });

    saveSettings(root, patchedSettings(loadSettings(root), { fileHarness: "" }));
    expect(loadSettings(root)).toMatchObject({ harness: "codex", fileHarness: "", models: { codex: "small" }, dictation: { log: true } });
  });

  it("is left as it is by a change that doesn't name it, as an agent set by hand", () => {
    const own = { ...defaultSettings(), fileHarness: "my-filer" };
    expect(patchedSettings(own, { harness: "claude" }).fileHarness).toBe("my-filer");
  });
});

describe("removing a hosted model from this Mac", () => {
  const filingWith = (fileHarness: string) => ({ ...defaultSettings(), harness: "claude", fileHarness });

  it("turns the switch off when it removes the model the librarian files with", () => {
    expect(withoutHostedModel(filingWith("librarian"), LIBRARIAN_MODEL)).toEqual(filingWith(""));
  });

  it("leaves the library as it is when it files with another agent, or another model goes", () => {
    for (const settings of [filingWith(""), filingWith("my-filer")]) expect(withoutHostedModel(settings, LIBRARIAN_MODEL)).toBe(settings);
    const on = filingWith("librarian");
    expect(withoutHostedModel(on, "qwen3.5-4b")).toBe(on);
  });
});
