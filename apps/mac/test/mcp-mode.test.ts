// Avanzel --mcp: the app's own binary serving the library to the owner's other agents (src/main/mcp-mode.ts).
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { endMcpServers, isMcpMode, mcpLaunch, runMcpMode, startedByAvanzel } from "../src/main/mcp-mode.ts";

/** Electron's app, and the two ways mcp-mode.ts starts a program: no test here opens an app or reads this Mac's process table. */
const fake = vi.hoisted(() => ({ app: null as unknown as EventEmitter & { isPackaged: boolean }, spawn: vi.fn(), spawnSync: vi.fn() }));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  fake.app = Object.assign(new EventEmitter(), { isPackaged: true, disableHardwareAcceleration() {}, getPath: () => "/data", setPath() {}, getVersion: () => "0.0.0", exit() {} });
  return { app: fake.app };
});
vi.mock("node:child_process", async (importOriginal) => ({ ...(await importOriginal<typeof import("node:child_process")>()), spawn: fake.spawn, spawnSync: fake.spawnSync }));
// A server that serves until the test ends: its agent never closes stdin.
vi.mock("@avanzel/engine", async (importOriginal) => ({ ...(await importOriginal<typeof import("@avanzel/engine")>()), serveStdio: () => new Promise(() => {}) }));

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

describe("MCP mode", () => {
  it("is on when the command line has --mcp, and only then", () => {
    expect(isMcpMode(["/Applications/Avanzel.app/Contents/MacOS/Avanzel", "--mcp"])).toBe(true);
    expect(isMcpMode(["/path/to/Electron", "/path/to/apps/mac", "--mcp"])).toBe(true);
    expect(isMcpMode(["/Applications/Avanzel.app/Contents/MacOS/Avanzel"])).toBe(false);
    expect(isMcpMode(["/Applications/Avanzel.app/Contents/MacOS/Avanzel", "--mcp=1", "mcp"])).toBe(false);
  });

  it("is launched as the packaged binary alone, or as Electron with the app's folder in development", () => {
    expect(mcpLaunch(true, "/Applications/Avanzel.app/Contents/MacOS/Avanzel", "/Applications/Avanzel.app/Contents/Resources/app.asar")).toEqual({
      command: "/Applications/Avanzel.app/Contents/MacOS/Avanzel",
      args: ["--mcp"],
    });
    expect(mcpLaunch(false, "/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron", "/repo/apps/mac")).toEqual({
      command: "/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
      args: ["/repo/apps/mac", "--mcp"],
    });
  });

  it("starts before the login shell, the single-instance lock and the controller, but after a release's debugger check", () => {
    const main = read("../src/main/index.ts");
    const at = main.indexOf("isMcpMode(");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeGreaterThan(main.indexOf("debugSwitch((name)"));
    expect(at).toBeLessThan(main.indexOf("widenedPath("));
    expect(at).toBeLessThan(main.indexOf("requestSingleInstanceLock"));
    expect(at).toBeLessThan(main.indexOf("new Controller("));
  });

  it("counts a process table it can't read as started by Avanzel, so remember fails closed", () => {
    const unreadable = () => {
      throw new Error("spawn /bin/ps ENOENT");
    };
    expect(startedByAvanzel("/A/Avanzel", 50, {}, unreadable)).toBe(true);
    const outside = (pid: number) => (pid === 50 ? { ppid: 40, path: "/A/Avanzel" } : pid === 40 ? { ppid: 1, path: "/bin/zsh" } : null);
    expect(startedByAvanzel("/A/Avanzel", 50, {}, outside)).toBe(false);
    expect(startedByAvanzel("/A/Avanzel", 50, { AVANZEL_AGENT_RUN: "1" }, outside)).toBe(true);
    const inside = (pid: number) => (pid === 50 ? { ppid: 40, path: "/bin/zsh" } : pid === 40 ? { ppid: 1, path: "/A/Avanzel" } : null);
    expect(startedByAvanzel("/A/Avanzel", 50, {}, inside)).toBe(true);
  });

  it("starts no GPU process: hardware acceleration is off before it serves", () => {
    const mode = read("../src/main/mcp-mode.ts");
    const at = mode.indexOf("app.disableHardwareAcceleration()");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(mode.indexOf("await serveStdio("));
  });

  it("has an npm script that builds and starts the dev app in MCP mode", () => {
    const { scripts } = JSON.parse(read("../package.json")) as { scripts: Record<string, string> };
    expect(scripts.mcp).toBe("node scripts/build.mjs && env -u ELECTRON_RUN_AS_NODE electron . --mcp");
  });
});

const AVANZEL = "/Applications/Avanzel.app/Contents/MacOS/Avanzel";

describe("opening Avanzel while only its servers run", () => {
  const { execPath } = process;
  const { log, info, debug } = console;
  beforeEach(() => {
    process.execPath = AVANZEL;
    fake.app.isPackaged = true;
    fake.spawn.mockReset().mockImplementation(() => new EventEmitter());
    vi.stubEnv("AVANZEL_USER_DATA", undefined);
  });
  afterEach(() => {
    process.execPath = execPath;
    Object.assign(console, { log, info, debug }); // the server sends them to stderr
    fake.app.removeAllListeners();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("starts the app when macOS hands the opening to the server, and only then", () => {
    void runMcpMode();
    expect(fake.spawn).not.toHaveBeenCalled();
    fake.app.emit("activate");
    expect(fake.spawn).toHaveBeenCalledTimes(1);
    const [command, args, options] = fake.spawn.mock.calls[0] as [string, string[], { stdio: unknown }];
    expect([command, ...args]).toEqual(["/usr/bin/open", "-n", "/Applications/Avanzel.app"]);
    expect(options.stdio).toBe("ignore"); // stdout is the protocol's
  });

  it("gives the app nothing of the agent's environment, unless the server runs on app data of its own", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "the agent's");
    void runMcpMode();
    fake.app.emit("activate");
    expect(fake.spawn.mock.calls[0]?.[2]).toMatchObject({ env: {} });
    expect(Object.keys(fake.spawn.mock.calls[0]?.[2].env)).toEqual([]);
    vi.stubEnv("AVANZEL_USER_DATA", "/tmp/a-test's");
    fake.app.emit("activate");
    expect(fake.spawn.mock.calls[1]?.[2].env).toMatchObject({ AVANZEL_USER_DATA: "/tmp/a-test's" });
  });

  it("goes on serving when the app can't be started", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const child = new EventEmitter();
    fake.spawn.mockReturnValue(child);
    void runMcpMode();
    fake.app.emit("activate");
    expect(() => child.emit("error", new Error("spawn /usr/bin/open EAGAIN"))).not.toThrow();
    expect(logged).toHaveBeenCalledTimes(1);
    // In a client's sandbox that forbids it, spawn throws instead.
    fake.spawn.mockImplementation(() => {
      throw new Error("spawn EPERM");
    });
    expect(() => fake.app.emit("activate")).not.toThrow();
    expect(logged).toHaveBeenCalledTimes(2);
  });

  it("does nothing in a development build", () => {
    fake.app.isPackaged = false;
    void runMcpMode();
    fake.app.emit("activate");
    expect(fake.spawn).not.toHaveBeenCalled();
  });
});

describe("ending Avanzel's servers for an update", () => {
  // Never a real process: each pid is the test's own table's, and `kill` is a stand-in throughout.
  let kill: MockInstance<typeof process.kill>;
  beforeEach(() => {
    kill = vi.spyOn(process, "kill").mockReturnValue(true);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const table = (...lines: string[]) => fake.spawnSync.mockReset().mockReturnValue({ status: 0, stdout: `${lines.join("\n")}\n` });

  it("asks each server of this copy to quit, and nothing else", () => {
    table(
      `  101 ${AVANZEL} --mcp`,
      `99102 ${AVANZEL} --mcp`,
      `  103 ${AVANZEL}`,
      `  104 /Users/a/review/Avanzel.app/Contents/MacOS/Avanzel --mcp`,
      `  105 /bin/zsh -c ${AVANZEL} --mcp`,
      `  106 ${AVANZEL} --mcp-other`,
      `  107 ${AVANZEL} Helper --type=utility`,
      `  108 grep ${AVANZEL} --mcp`,
      `${process.pid} ${AVANZEL} --mcp`,
    );
    endMcpServers(AVANZEL);
    expect(kill.mock.calls).toEqual([[101, "SIGTERM"], [99102, "SIGTERM"]]);
    expect(fake.spawnSync.mock.calls[0]?.[0]).toBe("/bin/ps");
  });

  it("goes on past a server that has ended already", () => {
    table(`101 ${AVANZEL} --mcp`, `102 ${AVANZEL} --mcp`);
    kill.mockImplementationOnce(() => {
      throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
    });
    expect(() => endMcpServers(AVANZEL)).not.toThrow();
    expect(kill.mock.calls.map(([pid]) => pid)).toEqual([101, 102]);
  });

  it("ends none when the process table can't be read", () => {
    fake.spawnSync.mockReset().mockReturnValue({ status: null, stdout: null, error: new Error("spawnSync /bin/ps ENOENT") });
    expect(() => endMcpServers(AVANZEL)).not.toThrow();
    expect(kill).not.toHaveBeenCalled();
  });
});
