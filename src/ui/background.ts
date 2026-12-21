import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const pidFile = (home: string) => path.join(home, ".studio", "ui.pid");

/** Whether something answers on the port, and which version of the studio it runs ("" if it doesn't say). */
export async function probe(port: number): Promise<{ up: boolean; version: string }> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/version`, { signal: AbortSignal.timeout(1000) });
    if (!res.ok) return { up: true, version: "" };
    const j = (await res.json().catch(() => ({}))) as { version?: string };
    return { up: true, version: String(j?.version ?? "") };
  } catch {
    return { up: false, version: "" };
  }
}

async function answers(port: number): Promise<boolean> {
  return (await probe(port)).up;
}

/** True when a studio that runs a different version than `want` holds the port (a pre-/version studio counts as older). */
export function isStale(found: { up: boolean; version: string }, want: string): boolean {
  return found.up && want !== "dev" && found.version !== want;
}

/**
 * Start the web UI as a hidden background process (no window to close by accident) and wait until
 * it answers. If it is already running, that is all. Output goes to <home>/.studio/ui.log.
 */
export async function startUiInBackground(o: { home: string; port: number; entry: string; version?: string }): Promise<string> {
  const url = `http://127.0.0.1:${o.port}/`;
  const found = await probe(o.port);
  if (found.up && !(o.version && isStale(found, o.version))) return url;
  if (found.up) {
    // An older studio is still running (for example after reinstalling): stop it, then start this version.
    stopBackgroundUi(o.home);
    for (let i = 0; i < 20 && (await answers(o.port)); i++) await new Promise((r) => setTimeout(r, 250));
    if (await answers(o.port)) throw new Error("An older version of the studio is still running. Use the Quit studio button in Settings, or restart the computer, then open it again.");
  }
  spawnBackgroundUi(o);
  for (let i = 0; i < 60; i++) {
    if (await answers(o.port)) return url;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`The studio did not start. Details are in ${path.join(o.home, ".studio", "ui.log")}`);
}

/** Start the hidden background process without waiting for it. */
export function spawnBackgroundUi(o: { home: string; port: number; entry: string }): void {
  mkdirSync(path.join(o.home, ".studio"), { recursive: true });
  const log = openSync(path.join(o.home, ".studio", "ui.log"), "a");
  try {
    const child = spawn(process.execPath, [...process.execArgv, o.entry, "ui", "--foreground", "--no-open", "--port", String(o.port)], {
      detached: true,
      stdio: ["ignore", log, log],
      windowsHide: true,
      env: process.env,
    });
    child.on("error", () => undefined);
    if (child.pid) writeFileSync(pidFile(o.home), String(child.pid));
    child.unref();
  } finally {
    closeSync(log);
  }
}

/** Stop the background studio started by startUiInBackground. Returns false when none was running. */
export function stopBackgroundUi(home: string): boolean {
  const f = pidFile(home);
  if (!existsSync(f)) return false;
  const pid = Number(readFileSync(f, "utf8"));
  rmSync(f, { force: true });
  try {
    process.kill(pid);
    return true;
  } catch {
    return false;
  }
}
