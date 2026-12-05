// Undo history for hand edits: every edit keeps the timeline it replaced, so it can be undone.
// Lives in the project folder as edits/log.json + edits/<n>.json (the "before" timelines).
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Timeline } from "./types.js";

export interface EditEntry {
  n: number;
  at: string;
  actor: string;
  label: string;
  op: unknown;
  /** Set once undone. */
  undone?: boolean;
}

const dir = (folder: string) => path.join(folder, "edits");

export async function readLog(folder: string): Promise<EditEntry[]> {
  try {
    return JSON.parse(await fs.readFile(path.join(dir(folder), "log.json"), "utf8")) as EditEntry[];
  } catch {
    return [];
  }
}

async function writeLog(folder: string, log: EditEntry[]): Promise<void> {
  const file = path.join(dir(folder), "log.json");
  await fs.writeFile(`${file}.tmp`, JSON.stringify(log, null, 2) + "\n", "utf8");
  await fs.rename(`${file}.tmp`, file);
}

/** Keep `before` as the state to return to, and record the edit. */
export async function recordEdit(folder: string, before: Timeline, e: Omit<EditEntry, "n">): Promise<EditEntry> {
  await fs.mkdir(dir(folder), { recursive: true });
  const log = await readLog(folder);
  const entry = { ...e, n: (log.at(-1)?.n ?? 0) + 1 };
  await fs.writeFile(path.join(dir(folder), `${entry.n}.json`), JSON.stringify(before), "utf8");
  await writeLog(folder, [...log, entry]);
  return entry;
}

/** The newest edit not yet undone, with the timeline from before it. */
export async function lastEdit(folder: string): Promise<{ entry: EditEntry; before: Timeline } | undefined> {
  const log = await readLog(folder);
  const entry = [...log].reverse().find((e) => !e.undone);
  if (!entry) return undefined;
  const before = JSON.parse(await fs.readFile(path.join(dir(folder), `${entry.n}.json`), "utf8")) as Timeline;
  return { entry, before };
}

export async function markUndone(folder: string, n: number): Promise<void> {
  const log = await readLog(folder);
  await writeLog(folder, log.map((e) => (e.n === n ? { ...e, undone: true } : e)));
}
