import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Shipped files: the parts of the studio home that come with a release (studio.yaml, the
 * starter library, Claude skills and agents). A release carries them under shipped/ with
 * shipped-manifest.json (home-relative path -> sha256).
 *
 * Merge rule (agreed with the person):
 * - missing here and new in this release: copied in;
 * - unchanged since the last release (or already identical): updated quietly;
 * - changed here by the person or an agent: kept; the new copy goes to .studio/merge/<path>
 *   (outside the library, so it is never indexed or loaded), replacing an older copy, and is
 *   listed until merged;
 * - removed here though an earlier release shipped it: stays removed;
 * - dropped from a release: left alone.
 */
export type Manifest = Record<string, string>;

export interface ShippedResult {
  /** Files this update wrote, for rollback: created (didn't exist) or replaced. */
  written: { path: string; created: boolean }[];
  /** Files kept because they were changed here, with the new copy saved beside them. */
  pending: { path: string; copy: string; version: string }[];
}

export const sha256File = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");

/** Hash every file under root (posix relative paths), e.g. to build a release manifest. */
export function buildManifest(root: string): Manifest {
  const out: Manifest = {};
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) out[path.relative(root, full).split(path.sep).join("/")] = sha256File(full);
    }
  };
  if (existsSync(root)) walk(root);
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** Where the new copy of a kept file goes: library/x.yaml -> .studio/merge/library/x.yaml */
export const pendingCopyName = (rel: string): string => `.studio/merge/${rel}`;

export function applyShipped(o: {
  home: string;
  /** Folder holding the release's shipped files. */
  from: string;
  next: Manifest;
  /** Manifest of the release installed before, if any. */
  previous?: Manifest;
  version: string;
  /** Called with a home-relative path before a file is replaced, so it can be backed up. */
  beforeReplace?: (rel: string) => void;
}): ShippedResult {
  const res: ShippedResult = { written: [], pending: [] };
  for (const [rel, hash] of Object.entries(o.next)) {
    const dest = path.join(o.home, ...rel.split("/"));
    const src = path.join(o.from, ...rel.split("/"));
    const before = o.previous?.[rel];
    if (!existsSync(dest)) {
      if (before) continue; // removed here on purpose
      mkdirSync(path.dirname(dest), { recursive: true });
      copyFileSync(src, dest);
      res.written.push({ path: rel, created: true });
      continue;
    }
    const cur = sha256File(dest);
    if (cur === hash) continue;
    if (before && cur === before) {
      o.beforeReplace?.(rel);
      copyFileSync(src, dest);
      res.written.push({ path: rel, created: false });
      continue;
    }
    // Changed here: keep it, and park the new one for merging (replacing an older copy).
    const copy = pendingCopyName(rel);
    const copyFile = path.join(o.home, ...copy.split("/"));
    mkdirSync(path.dirname(copyFile), { recursive: true });
    copyFileSync(src, copyFile);
    res.pending.push({ path: rel, copy, version: o.version });
  }
  return res;
}
