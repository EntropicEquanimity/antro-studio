import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

/**
 * Text backups taken before an update. Project media never changes in an update, so only the
 * text that can (yaml, md, json, jsonl, txt) is copied. The search index is rebuilt instead.
 */
const TEXT = /\.(ya?ml|md|json|jsonl|txt)$/i;
const SKIP_DIRS = new Set([".index", "node_modules", ".git"]);

export interface BackupSource {
  /** Name inside the backup, e.g. "projects". */
  name: string;
  dir: string;
}

export function backupText(dest: string, sources: BackupSource[], files: { name: string; file: string }[]): number {
  let n = 0;
  const copy = (from: string, to: string) => {
    mkdirSync(path.dirname(to), { recursive: true });
    copyFileSync(from, to);
    n++;
  };
  const walk = (dir: string, out: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), path.join(out, e.name));
      } else if (e.isFile() && TEXT.test(e.name)) copy(path.join(dir, e.name), path.join(out, e.name));
    }
  };
  mkdirSync(dest, { recursive: true });
  for (const s of sources) if (existsSync(s.dir)) walk(s.dir, path.join(dest, s.name));
  for (const f of files) if (existsSync(f.file)) copy(f.file, path.join(dest, f.name));
  return n;
}

/** Copy a backup back over the sources (files made since are left alone). */
export function restoreText(from: string, sources: BackupSource[], files: { name: string; file: string }[]): number {
  let n = 0;
  const walk = (dir: string, out: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const src = path.join(dir, e.name);
      const dst = path.join(out, e.name);
      if (e.isDirectory()) walk(src, dst);
      else {
        mkdirSync(path.dirname(dst), { recursive: true });
        copyFileSync(src, dst);
        n++;
      }
    }
  };
  for (const s of sources) if (existsSync(path.join(from, s.name))) walk(path.join(from, s.name), s.dir);
  for (const f of files) {
    const src = path.join(from, f.name);
    if (existsSync(src)) {
      copyFileSync(src, f.file);
      n++;
    }
  }
  return n;
}

/** Keep the newest `keep` backups. */
export function pruneBackups(dir: string, keep: number): void {
  if (!existsSync(dir)) return;
  const all = readdirSync(dir).sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) rmSync(path.join(dir, old), { recursive: true, force: true });
}
