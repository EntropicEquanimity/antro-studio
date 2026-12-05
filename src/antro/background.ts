import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { Config } from "../config/config.js";
import { readJson, writeJsonAtomic } from "../update/home.js";
import { appRoot } from "../update/build.js";
import { readAntroToken } from "./token.js";

const stateFile = (c: Config) => path.join(c.home, ".studio", "antro-sync.json");

/** Start `antro sync` in the background when a token is set and syncMinutes have passed. */
export function syncInBackground(config: Config, now = Date.now()): boolean {
  try {
    if (!readAntroToken()) return false;
    const last = readJson<{ at?: string }>(stateFile(config), {}).at;
    if (last && now - Date.parse(last) < config.antro.syncMinutes * 60_000) return false;
    writeJsonAtomic(stateFile(config), { at: new Date(now).toISOString() });
    const launcher = path.join(config.home, "studio.mjs");
    const entry = existsSync(launcher) ? launcher : path.join(appRoot, "dist", "cli", "main.js");
    if (!existsSync(entry)) return false;
    spawn(process.execPath, [entry, "antro", "sync", "--background"], {
      detached: true, stdio: "ignore", windowsHide: true,
      env: { ...process.env, STUDIO_HOME: config.home, STUDIO_ACTOR: "agent:antro-sync" },
    }).unref();
    return true;
  } catch {
    return false;
  }
}
