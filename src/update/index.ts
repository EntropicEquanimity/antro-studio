import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { Config } from "../config/config.js";
import { systemClock } from "../util/clock.js";
import { appRoot, buildInfo } from "./build.js";
import { StudioHome } from "./home.js";
import { systemRunner } from "./runner.js";
import { GitHubReleases } from "./source.js";
import { Updater } from "./updater.js";

/** Where the optional GitHub token lives: in the user profile, outside the studio home. */
export function tokenFile(): string {
  const base = process.env.APPDATA ?? path.join(homedir(), ".config");
  return path.join(base, "antro-studio", "update-token");
}

export function readToken(): string | undefined {
  if (process.env.STUDIO_UPDATE_TOKEN) return process.env.STUDIO_UPDATE_TOKEN.trim();
  const f = tokenFile();
  return existsSync(f) ? readFileSync(f, "utf8").trim() || undefined : undefined;
}

export function writeToken(token: string | undefined): void {
  const f = tokenFile();
  if (!token) return rmSync(f, { force: true });
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, token.trim() + "\n", { mode: 0o600 });
}

export function createUpdater(config: Config): Updater {
  const info = buildInfo();
  return new Updater({
    home: new StudioHome(config.home),
    source: new GitHubReleases({ repo: config.update.repo, tagPrefix: config.update.tagPrefix, token: readToken(), apiBase: config.update.apiBase }),
    version: info.version,
    publicKey: info.publicKey,
    config: { mode: config.update.mode, checkHours: config.update.checkHours, prerelease: config.update.prerelease, asset: config.update.asset },
    run: systemRunner,
    clock: systemClock,
    backup: {
      sources: [
        { name: "projects", dir: config.projectsDir },
        { name: "ideas", dir: config.ideasDir },
        { name: "niche", dir: config.nicheDir },
        { name: "library", dir: config.libraryDir },
      ],
      files: [
        { name: "studio.yaml", file: path.join(config.home, "studio.yaml") },
        { name: "studio.local.yaml", file: path.join(config.home, "studio.local.yaml") },
      ],
    },
  });
}

/**
 * Start a background check in its own process if one is due, so starting the CLI or the MCP
 * server never waits on the network or npm. It runs the current version through the launcher.
 */
export function checkInBackground(config: Config, updater = createUpdater(config)): boolean {
  try {
    if (!updater.due()) return false;
    const home = new StudioHome(config.home);
    const entry = existsSync(home.launcher) ? home.launcher : path.join(appRoot, "dist", "cli", "main.js");
    const child = spawn(process.execPath, [entry, "update", "check", "--background"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: { ...process.env, STUDIO_HOME: config.home, STUDIO_ACTOR: "studio:updater" },
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export { buildInfo, StudioHome, Updater };

/**
 * Keep checking while a long-running process (the web UI, the MCP server) stays open: a first look
 * soon after it starts, then every few minutes. Each look only does something when a check is due
 * (every checkHours), so this is cheap. Returns a function that stops it.
 */
export function startUpdateTimer(check: () => unknown, o: { firstMs?: number; everyMs?: number } = {}): () => void {
  const run = () => {
    try {
      check();
    } catch {
      /* updates must never break the studio */
    }
  };
  const first = setTimeout(run, o.firstMs ?? 30_000);
  const every = setInterval(run, o.everyMs ?? 15 * 60_000);
  first.unref();
  every.unref();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
