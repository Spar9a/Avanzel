import { mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readUseLog, recordUse, USE_LOG, USE_LOG_MAX_BYTES } from "../../src/core/use-log.ts";
import { useTmp } from "./helpers.ts";

const tmp = useTmp();

describe("recordUse", () => {
  it("appends one JSON line per use, makes .avanzel when it is missing, and reads them back", () => {
    const root = join(tmp(), "lib");
    mkdirSync(root);
    expect(recordUse(root, { at: "2026-12-11T10:00:00.000Z", agent: "claude", tool: "search", query: "knee", tag: "health", paths: ["goals/run.md"] })).toBe(true);
    expect(recordUse(root, { at: "2026-12-11T10:00:01.000Z", agent: "claude", tool: "read_page", paths: ["goals/run.md"] })).toBe(true);
    const text = readFileSync(join(root, USE_LOG), "utf8");
    expect(text).toBe(
      '{"at":"2026-12-11T10:00:00.000Z","agent":"claude","tool":"search","query":"knee","tag":"health","paths":["goals/run.md"]}\n' +
        '{"at":"2026-12-11T10:00:01.000Z","agent":"claude","tool":"read_page","paths":["goals/run.md"]}\n',
    );
    expect(statSync(join(root, USE_LOG)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(root, ".avanzel/use/.gitignore"), "utf8")).toBe("*\n");
    expect(readUseLog(root)).toHaveLength(2);
    expect(readUseLog(join(tmp(), "nowhere"))).toEqual([]);
  });

  it("moves a full log aside once and begins anew, and keeps a long query and a long list short", () => {
    const root = join(tmp(), "lib");
    mkdirSync(join(root, ".avanzel/use"), { recursive: true });
    writeFileSync(join(root, USE_LOG), "x".repeat(USE_LOG_MAX_BYTES));
    const paths = Array.from({ length: 80 }, (_, i) => `topics/t${i}.md`);
    expect(recordUse(root, { at: "2026-12-11T10:00:00.000Z", agent: "a".repeat(100), tool: "search", query: "q".repeat(500), paths })).toBe(true);
    expect(statSync(join(root, `${USE_LOG}.1`)).size).toBe(USE_LOG_MAX_BYTES);
    const [entry] = readUseLog(root);
    expect(entry?.agent).toHaveLength(60);
    expect(entry?.query).toHaveLength(300);
    expect(entry?.paths).toHaveLength(50);
  });

  it("writes nothing through a link, and says so without throwing", () => {
    const root = join(tmp(), "lib");
    mkdirSync(join(root, ".avanzel/use"), { recursive: true });
    const outside = join(tmp(), "outside.log");
    writeFileSync(outside, "");
    symlinkSync(outside, join(root, USE_LOG));
    expect(recordUse(root, { at: "2026-12-11T10:00:00.000Z", agent: "claude", tool: "read_page", paths: ["goals/run.md"] })).toBe(false);
    expect(readFileSync(outside, "utf8")).toBe("");
    expect(readUseLog(root)).toEqual([]);
  });
});
