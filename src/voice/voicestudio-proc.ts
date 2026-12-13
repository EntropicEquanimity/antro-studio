// Starting and stopping the local VoiceStudio server from the studio. Process work sits behind
// VoiceProcs so tests never spawn or kill anything real.
import { spawn, execFile } from "node:child_process";
import { mkdirSync, openSync, closeSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface VoiceProcs {
  /** Starts the start script, output appended to logFile. Not detached: a detached PowerShell with file output exits at once on Windows without running the script. Returns the new process id. */
  spawnStart(o: { script: string; dir: string; logFile: string }): number | undefined;
  /** Process ids listening on a TCP port on this PC. */
  listeningPids(port: number): Promise<number[]>;
  /** Kills a process and everything it started. */
  killTree(pid: number): Promise<void>;
}

export const START_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "tools", "voicestudio-start.ps1");

export const realVoiceProcs: VoiceProcs = {
  spawnStart({ script, dir, logFile }) {
    mkdirSync(path.dirname(logFile), { recursive: true });
    const fd = openSync(logFile, "a");
    try {
      const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-Dir", dir], { windowsHide: true, stdio: ["ignore", fd, fd] });
      child.on("error", () => undefined);
      child.unref();
      return child.pid;
    } finally {
      closeSync(fd);
    }
  },
  listeningPids(port) {
    const p = Math.trunc(port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) return Promise.resolve([]);
    return new Promise((resolve) => {
      execFile("powershell.exe", ["-NoProfile", "-Command", `Get-NetTCPConnection -LocalPort ${p} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess`], { windowsHide: true, timeout: 15_000 }, (err, out) => {
        if (err) return resolve([]);
        const pids = String(out).split(/\s+/).map(Number).filter((n) => Number.isInteger(n) && n > 0);
        resolve([...new Set(pids)]);
      });
    });
  },
  killTree(pid) {
    return new Promise((resolve) => {
      execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => resolve());
    });
  },
};
