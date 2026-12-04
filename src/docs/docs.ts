import { promises as fs } from "node:fs";
import path from "node:path";
import type { Clock } from "../util/clock.js";

/** The text documents stages write, by name. Data, not logic: add a row to add a document. */
export const DOCS = {
  idea: "idea.md",
  brief: "brief.md",
  research: "research.md",
  script: "script.md",
  recording: "recording.md",
  package: "package.md",
} as const;

export type DocName = keyof typeof DOCS;

export function isDocName(s: string): s is DocName {
  return Object.hasOwn(DOCS, s);
}

export interface DocVersion {
  file: string;
  at: string;
  actor: string;
}

/**
 * Stage documents in a project folder, with history.
 * Every write keeps the previous text under history/<doc>/. If the file changed since the
 * last recorded version (the person edited it in their own editor), that change is saved
 * first as a "person" version: hand edits are taste signals (spec 6.3).
 */
export class ProjectDocs {
  constructor(private readonly folder: (id: string) => string, private readonly clock: Clock) {}

  async read(id: string, doc: DocName): Promise<string | undefined> {
    return fs.readFile(path.join(this.folder(id), DOCS[doc]), "utf8").catch((e) => {
      if (e.code === "ENOENT") return undefined;
      throw e;
    });
  }

  async write(id: string, doc: DocName, text: string, actor: string): Promise<DocVersion> {
    const file = path.join(this.folder(id), DOCS[doc]);
    const current = await this.read(id, doc);
    const versions = await this.history(id, doc);
    const last = versions.at(-1);
    let n = versions.length;
    if (current !== undefined && (!last || (await fs.readFile(last.file, "utf8")) !== current)) {
      await this.record(id, doc, current, "person", ++n);
    }
    await fs.writeFile(`${file}.tmp`, text, "utf8");
    await fs.rename(`${file}.tmp`, file);
    return this.record(id, doc, text, actor, ++n);
  }

  /** Versions oldest first. */
  async history(id: string, doc: DocName): Promise<DocVersion[]> {
    const dir = this.historyDir(id, doc);
    const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith(".md")).sort();
    return names.map((n) => {
      const m = n.match(/^\d{4}-(\d{8}T\d{9})-(.+)\.md$/);
      return { file: path.join(dir, n), at: m ? m[1] : "", actor: m ? m[2].replace("_", ":") : "unknown" };
    });
  }

  private historyDir(id: string, doc: DocName): string {
    return path.join(this.folder(id), "history", doc);
  }

  /** Files are named <seq>-<time>-<actor>.md; the sequence number keeps the order. */
  private async record(id: string, doc: DocName, text: string, actor: string, seq: number): Promise<DocVersion> {
    const at = this.clock.now().toISOString().replace(/[-:]/g, "").replace(".", "").replace("Z", "");
    const dir = this.historyDir(id, doc);
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${String(seq).padStart(4, "0")}-${at}-${actor.replace(/[^\w-]/g, "_")}.md`);
    await fs.writeFile(file, text, "utf8");
    return { file, at, actor };
  }
}
