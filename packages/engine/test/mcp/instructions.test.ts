import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BUILT_IN_SHELVES } from "../../src/core/shelves.ts";
import { AGENT_BRIEF, MEMORY_RULES, REMEMBER_RULES, serverInstructions, WRITING_RULES } from "../../src/mcp/instructions.ts";

const STATE = { shelves: [...BUILT_IN_SHELVES, "work-notes"], pages: 42, waiting: 3, eveningReviewOn: true };

describe("serverInstructions", () => {
  it("names the shelves, the page count, the waiting notes and the review", () => {
    const text = serverInstructions(STATE);
    for (const shelf of STATE.shelves) expect(text).toContain(shelf);
    expect(text).toContain("42 pages");
    expect(text).toContain("3 notes from agents");
    expect(text).toContain("evening review is on");
    expect(serverInstructions({ ...STATE, eveningReviewOn: false })).toContain("evening review is off");
  });

  it("carries the writing rules", () => {
    const text = serverInstructions(STATE);
    expect(text).toContain(WRITING_RULES);
    expect(WRITING_RULES).toMatch(/search/i);
    expect(WRITING_RULES).toMatch(/one line/);
    expect(WRITING_RULES).toMatch(/ask before every/i);
    expect(WRITING_RULES).toMatch(/secrets/);
    expect(WRITING_RULES).toMatch(/supersedes/);
  });

  it("says to use the library as a memory: read the project first, and save decisions without being asked", () => {
    const text = serverInstructions(STATE);
    expect(text).toContain(MEMORY_RULES);
    expect(MEMORY_RULES).toMatch(/library_overview first/);
    expect(MEMORY_RULES).toMatch(/project_context/);
    expect(MEMORY_RULES).toMatch(/decisions in force/);
    expect(MEMORY_RULES).toMatch(/without being asked/);
    expect(MEMORY_RULES).toMatch(/proposed until the owner confirms/);
  });

  it("stays within about 200 words", () => {
    expect(serverInstructions(STATE).length).toBeLessThanOrEqual(1_450);
  });

  it("stays within its size when the owner has many shelves", () => {
    const shelves = [...BUILT_IN_SHELVES, ...Array.from({ length: 20 }, (_, i) => `a-rather-long-shelf-folder-name-${i}`)];
    const text = serverInstructions({ ...STATE, shelves });
    expect(text.length).toBeLessThanOrEqual(1_450);
    expect(text).toContain("library_overview");
  });

  it("counts the shelves when even the first name is too long to list", () => {
    const text = serverInstructions({ ...STATE, shelves: ["x".repeat(300), "goals"] });
    expect(text).toContain("Shelves: 2 (library_overview lists them).");
    expect(text.length).toBeLessThanOrEqual(1_450);
  });

  it("speaks of one page and one note in the singular", () => {
    const text = serverInstructions({ ...STATE, pages: 1, waiting: 1 });
    expect(text).toContain("1 page");
    expect(text).not.toContain("1 pages");
    expect(text).toContain("1 note from agents");
  });

  it("has a short form of the rules for the remember tool", () => {
    expect(REMEMBER_RULES.length).toBeLessThan(WRITING_RULES.length);
    expect(REMEMBER_RULES).toMatch(/search/i);
  });
});

describe("AGENT_BRIEF", () => {
  it("is a section for the agent's own instructions, in the owner's voice, that names every tool it asks for", () => {
    expect(AGENT_BRIEF.startsWith("## ")).toBe(true);
    for (const tool of ["library_overview", "project_context", "search", "read_page", "remember"]) expect(AGENT_BRIEF).toContain(`\`${tool}\``);
    for (const field of ["supersedes", "context", "related"]) expect(AGENT_BRIEF).toContain(`\`${field}\``);
  });

  it("asks for decisions to be saved without being asked, and says they wait for the owner", () => {
    expect(AGENT_BRIEF).toMatch(/without being asked/);
    expect(AGENT_BRIEF).toMatch(/make a decision/);
    expect(AGENT_BRIEF).toMatch(/proposed until I confirm/);
    expect(AGENT_BRIEF).toMatch(/Never save secrets/);
  });

  it("is in the user guide word for word, so what the guide shows is what Copy instructions gives", () => {
    const guide = readFileSync(new URL("../../../../docs/user/agents-and-mcp.md", import.meta.url), "utf8");
    expect(guide).toContain(AGENT_BRIEF.trim());
  });
});
