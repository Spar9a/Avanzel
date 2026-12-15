// Avanzel --mcp: the app's own binary as the MCP server the owner's other agents start (their MCP client runs
// `/Applications/Avanzel.app/Contents/MacOS/Avanzel --mcp`). It opens no window, tray or helper, takes no single-instance lock,
// so it runs beside the open app, and serves on stdin and stdout until the client closes stdin. Settings' switch decides,
// call by call, whether the library is open to it.
import { app } from "electron";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { launchedBy, serveStdio, type AgentAccess, type ParentOf } from "@avanzel/engine";
import { SettingsStore } from "./store.ts";

/** Whether Avanzel was started as the MCP server rather than as the app. */
export function isMcpMode(argv: readonly string[]): boolean {
  return argv.includes("--mcp");
}

/** The command an agent's MCP client runs to start Avanzel's server: the app's binary, and in development Electron with the app's folder. */
export function mcpLaunch(packaged: boolean, execPath: string, appPath: string): { command: string; args: string[] } {
  return packaged ? { command: execPath, args: ["--mcp"] } : { command: execPath, args: [appPath, "--mcp"] };
}

/**
 * Whether one of Avanzel's own runs started this server, so it may read but not remember. A process table that can't be read
 * counts as yes: a note refused by mistake costs less than the librarian filing its own words.
 */
export function startedByAvanzel(execPath: string, pid: number, env: NodeJS.ProcessEnv, parentOf?: ParentOf): boolean {
  return launchedBy(execPath, pid, parentOf) !== false || env.AVANZEL_AGENT_RUN === "1";
}

/**
 * Starts the app from one of its servers. macOS counts a server as Avanzel running, so when Finder, Spotlight or macOS's updater opens
 * Avanzel while only servers run, it starts nothing and sends one of them "activate". `open -n` starts the app all the same; an app
 * that is open already shows its window (its single-instance lock). `open` hands its environment on, so it gets none, as from Finder:
 * nothing of the agent's session reaches the app. Only a server on app data of its own (a test's) has the app open on the same.
 */
function openApp(): void {
  const bundle = path.resolve(process.execPath, "../../..");
  const env = process.env.AVANZEL_USER_DATA ? process.env : {};
  const failed = (error: unknown) => console.error("Avanzel couldn't be opened:", error);
  try {
    spawn("/usr/bin/open", ["-n", bundle], { stdio: "ignore", env }).on("error", failed);
  } catch (error) {
    failed(error); // EPERM is thrown: a client's sandbox that forbids `open`
  }
}

/**
 * Asks this copy of Avanzel's servers to quit (`<execPath> --mcp`, exactly: never another copy's, nor this process), before it returns.
 * macOS's updater installs an update only once every running copy has quit, and a server runs for as long as its agent does.
 */
export function endMcpServers(execPath: string): void {
  // In UTF-8, or ps escapes the letters outside ASCII in a path; -ww, or COLUMNS cuts its lines.
  const env = { LC_ALL: "en_US.UTF-8" };
  const ps = spawnSync("/bin/ps", ["-xww", "-o", "pid=,args="], { encoding: "utf8", env, timeout: 5_000, maxBuffer: 64 * 1024 * 1024 });
  if (ps.error) console.warn("Avanzel's servers couldn't be looked for:", ps.error);
  for (const line of (ps.stdout ?? "").split("\n")) {
    const [, pid, args] = /^\s*(\d+) (.*)$/.exec(line) ?? [];
    if (args !== `${execPath} --mcp` || Number(pid) === process.pid) continue;
    try {
      process.kill(Number(pid), "SIGTERM");
    } catch (error) {
      console.warn("A server had ended already:", error);
    }
  }
}

/**
 * Serves one agent until it closes stdin, then quits. Settings are read from the file on every call, so turning access on or off,
 * or choosing another library, counts at once. Remembering is refused when one of Avanzel's own runs started this server.
 */
export async function runMcpMode(): Promise<never> {
  // The protocol owns stdout: anything else logged goes to stderr, which MCP clients keep as the server's log.
  console.log = console.info = console.debug = (...args: unknown[]) => console.error(...args);
  app.dock?.hide();
  // A server on stdin and stdout draws nothing, so it starts no GPU process (this has to be said before `ready`).
  app.disableHardwareAcceleration();
  if (app.isPackaged) app.on("activate", openApp);
  const userData = app.getPath("userData");
  const file = path.join(userData, "settings.json");
  // Chromium's own state (Local State, GPU caches) goes to a folder of its own, still before `ready`: its caches aren't made for two
  // browser processes at once, and this one runs beside the open app, without the lock that would keep them apart.
  app.setPath("userData", path.join(userData, "mcp"));
  const settings = () => new SettingsStore(file).get();
  const access: AgentAccess = {
    root: () => settings().libraryPath || null,
    enabled: () => settings().agentAccess,
    fromAvanzel: () => startedByAvanzel(process.execPath, process.pid, process.env),
  };
  try {
    await serveStdio(access, app.getVersion());
    app.exit(0);
  } catch (error) {
    console.error("Avanzel couldn't serve other agents:", error);
    app.exit(1);
  }
  return new Promise<never>(() => {});
}
