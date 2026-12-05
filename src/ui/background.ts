import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const pidFile = (home: string) => path.join(home, ".studio", "ui.pid");

async function answers(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000) });
    return true;
  } catch {
    return false;
  }
}

/**
 * Start the web UI as a hidden background process (no window to close by accident) and wait until
 * it answers. If it is already running, that is all. Output goes to <home>/.studio/ui.log.
 */
export async function startUiInBackground(o: { home: string; port: number; entry: string }): Promise<string> {
  const url = `http://127.0.0.1:${o.port}/`;
  if (await answers(o.port)) return url;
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
    const child = spawn(process.execPath, [o.entry, "ui", "--foreground", "--no-open", "--port", String(o.port)], {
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
