import { promises as fs } from "node:fs";
import path from "node:path";
import { parseScript, type Script } from "./script.js";

/**
 * script-options.json in a project folder: the 3 drafts an agent wrote for the Script stage, side by
 * side, until the person picks one (it then becomes script.md). Each option is a whole script.md text.
 */
export interface ScriptOption {
  id: string; // "1", "2", "3"
  title: string; // short name, e.g. "The well is my manager"
  pitch?: string; // one line on why this version
  markdown: string; // full script.md text, front matter included
}

export interface ScriptOptions {
  /** Library style group the drafts were written for (a sty_* asset id), when one was given. */
  style?: string;
  createdAt: string;
  createdBy: string;
  options: ScriptOption[];
  pickedId?: string;
  pickedAt?: string;
  pickedBy?: string;
}

export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 4;

const file = (folder: string) => path.join(folder, "script-options.json");

export async function readOptions(folder: string): Promise<ScriptOptions | undefined> {
  const text = await fs.readFile(file(folder), "utf8").catch((e) => (e.code === "ENOENT" ? undefined : Promise.reject(e)));
  return text ? (JSON.parse(text) as ScriptOptions) : undefined;
}

export async function writeOptions(folder: string, o: ScriptOptions): Promise<void> {
  await fs.writeFile(`${file(folder)}.tmp`, JSON.stringify(o, null, 2) + "\n", "utf8");
  await fs.rename(`${file(folder)}.tmp`, file(folder));
}

/** What the page shows at a glance: the shots a person would need to film are the ones flagged NEW. */
export interface OptionSummary {
  hook?: string;
  beats: { title: string; vo: string; text: string; shots: string[] }[];
  newShots: number;
  haveShots: number;
}

export function summarize(script: Script): OptionSummary {
  const isNew = (s: string) => /\bNEW\b/.test(s);
  const all = script.beats.flatMap((b) => b.shots);
  return {
    hook: script.hook ?? script.hooks[0],
    beats: script.beats.map((b) => ({ title: b.title, vo: b.vo.join(" "), text: b.text.join(" / "), shots: b.shots })),
    newShots: all.filter(isNew).length,
    haveShots: all.filter((s) => !isNew(s)).length,
  };
}

export { parseScript };
