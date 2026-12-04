import { mkdirSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import type { Asset, LibraryIndex, SearchHit, SearchQuery } from "./types.js";

/**
 * Search index in SQLite (node:sqlite, no native build step). Disposable: deleting the
 * file loses nothing, `studio lib reindex` rebuilds it from the sidecar files.
 */
export class SqliteIndex implements LibraryIndex {
  private db: DatabaseSync;

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
    // Loaded lazily so the CLI can hide Node's "experimental" notice first (src/cli/quiet.ts).
    const { DatabaseSync: Db } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    this.db = new Db(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS asset (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, file TEXT NOT NULL,
        tags TEXT NOT NULL, mood TEXT NOT NULL, description TEXT, brands TEXT NOT NULL,
        duration_ms INTEGER, license_status TEXT NOT NULL, json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS asset_tag (id TEXT NOT NULL, tag TEXT NOT NULL, field TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS asset_tag_tag ON asset_tag(tag, field);
      CREATE TABLE IF NOT EXISTS asset_use (id TEXT NOT NULL, at TEXT NOT NULL, project TEXT, account TEXT);
      CREATE INDEX IF NOT EXISTS asset_use_id ON asset_use(id, account);
      CREATE VIRTUAL TABLE IF NOT EXISTS asset_fts USING fts5(id UNINDEXED, title, tags, mood, description);
    `);
  }

  rebuild(assets: Asset[]): void {
    this.db.exec("BEGIN");
    try {
      this.db.exec("DELETE FROM asset; DELETE FROM asset_tag; DELETE FROM asset_use; DELETE FROM asset_fts;");
      for (const a of assets) this.insert(a);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  upsert(a: Asset): void {
    this.db.exec("BEGIN");
    try {
      for (const t of ["asset", "asset_tag", "asset_use", "asset_fts"]) {
        this.db.prepare(`DELETE FROM ${t} WHERE id = ?`).run(a.id);
      }
      this.insert(a);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private insert(a: Asset): void {
    this.db
      .prepare(
        `INSERT INTO asset (id, kind, title, file, tags, mood, description, brands, duration_ms, license_status, json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(a.id, a.kind, a.title, a.file, a.tags.join(","), a.mood.join(","), a.description ?? null,
        a.brands.join(","), a.probe.durationMs ?? null, a.license.status, JSON.stringify(a));
    const tag = this.db.prepare("INSERT INTO asset_tag (id, tag, field) VALUES (?, ?, ?)");
    for (const t of a.tags) tag.run(a.id, t.toLowerCase(), "tag");
    for (const m of a.mood) tag.run(a.id, m.toLowerCase(), "mood");
    const use = this.db.prepare("INSERT INTO asset_use (id, at, project, account) VALUES (?, ?, ?, ?)");
    for (const u of a.uses) use.run(a.id, u.at, u.project ?? null, u.account ?? null);
    this.db
      .prepare("INSERT INTO asset_fts (id, title, tags, mood, description) VALUES (?, ?, ?, ?, ?)")
      .run(a.id, a.title, a.tags.join(" "), a.mood.join(" "), a.description ?? "");
  }

  search(q: SearchQuery): SearchHit[] {
    const where: string[] = [];
    const args: (string | number | null)[] = [];
    if (q.kind) {
      where.push("a.kind = ?");
      args.push(q.kind);
    }
    for (const t of q.tags ?? []) {
      where.push("EXISTS (SELECT 1 FROM asset_tag t WHERE t.id = a.id AND t.field = 'tag' AND t.tag = ?)");
      args.push(t.toLowerCase());
    }
    for (const m of q.mood ?? []) {
      where.push("EXISTS (SELECT 1 FROM asset_tag t WHERE t.id = a.id AND t.field = 'mood' AND t.tag = ?)");
      args.push(m.toLowerCase());
    }
    if (q.minDurationMs != null) {
      where.push("a.duration_ms >= ?");
      args.push(q.minDurationMs);
    }
    if (q.maxDurationMs != null) {
      where.push("a.duration_ms <= ?");
      args.push(q.maxDurationMs);
    }
    if (q.publishable) where.push("a.license_status IN ('ok', 'attribution')");
    if (q.text?.trim()) {
      where.push("a.id IN (SELECT id FROM asset_fts WHERE asset_fts MATCH ?)");
      args.push(ftsQuery(q.text));
    }

    // Usage on the given account (or anywhere when no account is given) drives
    // "least recently used first", so agents don't reuse the same track every video.
    const acct = q.account ?? null;
    const sql = `
      SELECT a.id, a.kind, a.title, a.file, a.tags, a.mood, a.duration_ms, a.license_status,
        (SELECT MAX(u.at) FROM asset_use u WHERE u.id = a.id AND (? IS NULL OR u.account = ?)) AS last_used,
        (SELECT COUNT(*) FROM asset_use u WHERE u.id = a.id) AS use_count
      FROM asset a
      ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY last_used IS NOT NULL, last_used ASC, use_count ASC, a.title ASC
      LIMIT ?`;
    const rows = this.db.prepare(sql).all(acct, acct, ...args, q.limit ?? 20) as any[];
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      file: r.file,
      tags: r.tags ? r.tags.split(",") : [],
      mood: r.mood ? r.mood.split(",") : [],
      durationMs: r.duration_ms ?? undefined,
      licenseStatus: r.license_status,
      lastUsedAt: r.last_used ?? undefined,
      useCount: Number(r.use_count),
    }));
  }

  count(): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM asset").get() as any).n);
  }

  close(): void {
    this.db.close();
  }
}

/** Turns free text into a safe FTS5 query: every word must match, as a prefix. */
function ftsQuery(text: string): string {
  return text
    .split(/\s+/)
    .map((w) => w.replace(/["*^:()]/g, ""))
    .filter(Boolean)
    .map((w) => `"${w}"*`)
    .join(" ");
}
