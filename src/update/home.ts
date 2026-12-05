import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * The studio home on the person's PC (e.g. D:\antro-studio). Data lives here and is never part
 * of an update; each installed version gets its own folder under app\.
 *
 *   studio.yaml  studio.local.yaml  projects\  ideas\  library\  .tools\  .claude\
 *   app\0.3.0\  app\0.4.0\  app\current.json      installed versions, and which one runs
 *   backups\                                      text backups taken before each update
 *   .studio\update-state.json  shipped-manifest.json  busy\  downloads\
 *   studio.mjs  studio.cmd  studio-ui.cmd  .mcp.json   launchers (studio-ui.cmd opens the web UI) (always start the current version)
 */
export class StudioHome {
  constructor(readonly dir: string) {}

  get appsDir() { return path.join(this.dir, "app"); }
  get currentFile() { return path.join(this.appsDir, "current.json"); }
  get stateDir() { return path.join(this.dir, ".studio"); }
  get stateFile() { return path.join(this.stateDir, "update-state.json"); }
  get manifestFile() { return path.join(this.stateDir, "shipped-manifest.json"); }
  get busyDir() { return path.join(this.stateDir, "busy"); }
  get downloadsDir() { return path.join(this.stateDir, "downloads"); }
  get lockFile() { return path.join(this.stateDir, "update.lock"); }
  get backupsDir() { return path.join(this.dir, "backups"); }
  get launcher() { return path.join(this.dir, "studio.mjs"); }
  appDir(version: string) { return path.join(this.appsDir, version); }

  /** True once the studio was installed here (rather than run from a git clone). */
  installed(): boolean {
    return existsSync(this.currentFile);
  }

  current(): { version: string; previous?: string } | undefined {
    if (!existsSync(this.currentFile)) return undefined;
    return JSON.parse(readFileSync(this.currentFile, "utf8"));
  }

  /** Switch which version starts next. Running processes keep the folder they started from. */
  setCurrent(c: { version: string; previous?: string }): void {
    writeJsonAtomic(this.currentFile, c);
  }

  /** Write studio.mjs, studio.cmd and the studio entry of .mcp.json (other servers are kept). */
  writeLaunchers(): void {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.launcher, LAUNCHER_JS);
    // The installer (AntroStudioSetup.exe) drops its own copy of Node in <home>\\runtime; use it when
    // it is there, otherwise whatever node is on PATH. Node's folder also holds npm, which updates need.
    const usePrivateNode = `if exist "%~dp0runtime\\node.exe" set "PATH=%~dp0runtime;%PATH%"\r\n`;
    writeFileSync(path.join(this.dir, "studio.cmd"), `@echo off\r\n${usePrivateNode}node "%~dp0studio.mjs" %*\r\n`);
    writeFileSync(path.join(this.dir, "studio-ui.cmd"), `@echo off\r\ntitle antro studio\r\n${usePrivateNode}node "%~dp0studio.mjs" ui\r\nif errorlevel 1 pause\r\n`);
    const mcpFile = path.join(this.dir, ".mcp.json");
    let mcp: any = {};
    if (existsSync(mcpFile)) {
      try {
        mcp = JSON.parse(readFileSync(mcpFile, "utf8"));
      } catch {
        mcp = {};
      }
    }
    const privateNode = path.join(this.dir, "runtime", "node.exe");
    mcp.mcpServers = { ...(mcp.mcpServers ?? {}), studio: { command: existsSync(privateNode) ? privateNode : "node", args: [this.launcher, "mcp"], env: { STUDIO_ACTOR: "agent:claude" } } };
    writeFileSync(mcpFile, JSON.stringify(mcp, null, 2) + "\n");
  }
}

/** Starts the version named in app/current.json with STUDIO_HOME set to this folder. */
const LAUNCHER_JS = `// antro-studio launcher, written by the updater. Starts the current version.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const home = path.dirname(fileURLToPath(import.meta.url));
process.env.STUDIO_HOME = home;
const { version } = JSON.parse(readFileSync(path.join(home, "app", "current.json"), "utf8"));
await import(pathToFileURL(path.join(home, "app", version, "dist", "cli", "main.js")).href);
`;

export function writeJsonAtomic(file: string, data: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  renameSync(tmp, file);
}

export function readJson<T>(file: string, fallback: T): T {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}
