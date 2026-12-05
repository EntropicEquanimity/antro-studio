import { spawn } from "node:child_process";
import path from "node:path";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs external commands (tar, npm, the new version's smoke test). Faked in tests. */
export type Runner = (cmd: string, args: string[], o?: { cwd?: string; env?: NodeJS.ProcessEnv }) => Promise<RunResult>;

export const systemRunner: Runner = (cmd, args, o = {}) =>
  new Promise((resolve, reject) => {
    // npm is npm.cmd on Windows, which needs a shell.
    const shell = process.platform === "win32" && cmd === "npm";
    // Run tools from the folder of the node that is running us first: with the installer's private
    // Node, npm lives beside node.exe and is not on PATH.
    const env = { ...(o.env ?? process.env) };
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
    env[pathKey] = [path.dirname(process.execPath), env[pathKey]].filter(Boolean).join(path.delimiter);
    const p = spawn(cmd, args, { cwd: o.cwd, env, shell, windowsHide: true });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", reject);
    p.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });

/** Windows 10+ ships bsdtar; use it by full path so Git Bash's tar can't shadow it. */
export const tarCommand = (): string =>
  process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
