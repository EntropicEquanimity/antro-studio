import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** The antro agent token lives in the user profile (not the studio home); ANTRO_TOKEN wins. */
export function antroTokenFile(): string {
  return path.join(process.env.APPDATA ?? path.join(homedir(), ".config"), "antro-studio", "antro-token");
}

export function readAntroToken(): string | undefined {
  if (process.env.ANTRO_TOKEN) return process.env.ANTRO_TOKEN.trim();
  const f = antroTokenFile();
  return existsSync(f) ? readFileSync(f, "utf8").trim() || undefined : undefined;
}

export function writeAntroToken(token: string | undefined): void {
  const f = antroTokenFile();
  if (!token) return rmSync(f, { force: true });
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, token.trim() + "\n", { mode: 0o600 });
}
