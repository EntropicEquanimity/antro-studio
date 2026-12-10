import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { Config } from "../config/config.js";
import type { LocalLlm } from "../ai/ollama.js";
import { readAntroToken } from "../antro/token.js";

export interface SetupItem {
  id: string;
  title: string;
  ok: boolean;
  /** Plain words for the person: what is wrong and the one thing to do. */
  help?: string;
  /** Optional: needed for everything (true) or a nice extra (false). */
  required: boolean;
}

function runs(cmd: string, args: string[]): boolean {
  try {
    return spawnSync(cmd, args, { stdio: "ignore", timeout: 5000, windowsHide: true }).status === 0;
  } catch {
    return false;
  }
}

/** The first-run checklist (and the Settings page): each item says in plain words what to do. */
export async function setupChecks(config: Config, llm: LocalLlm, antroConnected: () => Promise<boolean>, antroError?: string): Promise<SetupItem[]> {
  const items: SetupItem[] = [];
  items.push({
    id: "ffmpeg", title: "Video tools (FFmpeg)", required: true,
    ok: runs(config.ffmpeg, ["-version"]) && runs(config.ffprobe, ["-version"]),
    help: "FFmpeg was not found. Install it (winget install Gyan.FFmpeg), then reopen the studio.",
  });
  const whisper = existsSync(path.join(config.toolsDir, "whisper.cpp")) || existsSync(path.join(config.toolsDir, "whisper"));
  items.push({
    id: "whisper", title: "Speech to text (Whisper)", required: false, ok: whisper,
    help: "Not installed yet. It installs itself the first time you add a recording; nothing to do now.",
  });
  const token = readAntroToken();
  const connected = token ? await antroConnected() : false;
  items.push({
    id: "antro", title: "Link to antro (publishing)", required: false, ok: Boolean(token) && connected,
    help: !token
      ? "No antro token yet. In antro open Agents, add one named studio, and paste it under Settings here."
      : /token/i.test(antroError ?? "")
        ? "antro is running but did not accept this token. In antro open Agents, make a new token named studio, and paste it under Settings here."
        : "antro is not running. Start antro, then reload this page.",
  });
  const o = await llm.status();
  items.push({
    id: "ollama", title: "Local assistant (Ollama)", required: false, ok: o.running && o.installed,
    help: !o.running ? "Ollama is not running. The studio works without it; it just uses it for small jobs like suggesting tags."
      : `Model ${o.model} is not installed. Run: ollama pull ${o.model}`,
  });
  items.push({
    id: "library", title: "Music, sound effects and styles", required: false,
    ok: existsSync(config.libraryDir),
    help: "Your library folder is missing. Add music under Library.",
  });
  return items;
}
