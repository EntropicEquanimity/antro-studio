import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Busy markers: long jobs (render, transcription, review pack) leave a file in .studio/busy
 * while they run, so an update waits for them. Markers of dead processes or older than
 * six hours are ignored.
 */
export async function withBusy<T>(busyDir: string | undefined, label: string, fn: () => Promise<T>): Promise<T> {
  if (!busyDir) return fn();
  mkdirSync(busyDir, { recursive: true });
  const file = path.join(busyDir, `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.json`);
  writeFileSync(file, JSON.stringify({ pid: process.pid, label, startedAt: new Date().toISOString() }));
  try {
    return await fn();
  } finally {
    rmSync(file, { force: true });
  }
}

export function busyJobs(busyDir: string): { pid: number; label: string; startedAt: string }[] {
  let names: string[] = [];
  try {
    names = readdirSync(busyDir).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    const file = path.join(busyDir, n);
    try {
      const j = JSON.parse(readFileSync(file, "utf8"));
      const old = Date.now() - statSync(file).mtimeMs > 6 * 3600_000;
      if (old || !alive(j.pid)) {
        rmSync(file, { force: true });
        continue;
      }
      out.push(j);
    } catch {
      /* half-written marker: ignore */
    }
  }
  return out;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e.code === "EPERM";
  }
}


