import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Format } from "../config/config.js";
import type { Clock } from "../util/clock.js";
import { parseFrontMatter, withFrontMatter } from "../util/frontmatter.js";
import { slug } from "../util/ids.js";
import type { Language } from "../i18n/language.js";

export type IdeaStatus = "new" | "kept" | "promoted" | "dropped";

/** Stage 1 output: one card in ideas/<id>.md. Front matter is the data, the body is free notes. */
export interface Idea {
  id: string;
  title: string;
  brand: string;
  format: Format;
  language?: Language;
  /** Hook options; the brief or script picks one. */
  hooks: string[];
  /** Library hook asset behind each hook option, same order as `hooks` ("" when none). */
  hookAssets?: string[];
  /** The angle: the one-line take that makes this video different from the obvious one. */
  angle?: string;
  /** Why it should work for this audience. */
  why?: string;
  /** The person asked for more ideas like this one. */
  moreLikeThis?: boolean;
  /** Where it came from: "person", "git:<repo>", "research", "antro-stats", ... */
  source?: string;
  status: IdeaStatus;
  project?: string;
  createdAt: string;
  createdBy: string;
  notes: string;
}

export interface NewIdea {
  title: string;
  brand: string;
  format: Format;
  language?: Language;
  hooks?: string[];
  hookAssets?: string[];
  angle?: string;
  why?: string;
  source?: string;
  notes?: string;
  actor: string;
}

export class Ideas {
  constructor(private readonly dir: string, private readonly clock: Clock) {}

  async add(i: NewIdea): Promise<Idea> {
    const now = this.clock.now();
    const id = `i_${now.toISOString().slice(0, 10).replaceAll("-", "")}_${slug(i.title).slice(0, 24).replace(/-+$/, "") || "idea"}_${randomBytes(2).toString("hex")}`;
    const idea: Idea = {
      id,
      title: i.title,
      brand: i.brand,
      format: i.format,
      language: i.language,
      hooks: i.hooks ?? [],
      ...(i.hookAssets?.some(Boolean) ? { hookAssets: (i.hooks ?? []).map((_, k) => i.hookAssets![k] ?? "") } : {}),
      ...(i.angle ? { angle: i.angle } : {}),
      ...(i.why ? { why: i.why } : {}),
      source: i.source,
      status: "new",
      createdAt: now.toISOString(),
      createdBy: i.actor,
      notes: i.notes ?? "",
    };
    await this.save(idea);
    return idea;
  }

  async get(id: string): Promise<Idea> {
    let text: string;
    try {
      text = await fs.readFile(this.file(id), "utf8");
    } catch (e: any) {
      if (e.code === "ENOENT") throw Object.assign(new Error(`no idea ${id}`), { code: "not_found" });
      throw e;
    }
    const { data, body } = parseFrontMatter<Omit<Idea, "notes">>(text);
    return { ...data, id, hooks: data.hooks ?? [], status: data.status ?? "new", notes: body.trim() };
  }

  /** Newest first. Cards the person drops into the folder by hand are listed too. */
  async list(status?: IdeaStatus): Promise<Idea[]> {
    const names = await fs.readdir(this.dir).catch(() => [] as string[]);
    const out: Idea[] = [];
    for (const n of names.filter((n) => n.endsWith(".md")).sort().reverse()) {
      const idea = await this.get(n.slice(0, -3)).catch(() => undefined);
      if (idea && (!status || idea.status === status)) out.push(idea);
    }
    return out;
  }

  async update(id: string, patch: Partial<Omit<Idea, "id" | "createdAt" | "createdBy">>): Promise<Idea> {
    const idea = { ...(await this.get(id)), ...patch };
    await this.save(idea);
    return idea;
  }

  private file(id: string): string {
    if (!/^[\w.-]+$/.test(id)) throw new Error(`bad idea id ${id}`);
    return path.join(this.dir, `${id}.md`);
  }

  private async save(idea: Idea): Promise<void> {
    const { notes, id, ...data } = idea;
    await fs.mkdir(this.dir, { recursive: true });
    const f = this.file(id);
    await fs.writeFile(`${f}.tmp`, withFrontMatter(data, notes), "utf8");
    await fs.rename(`${f}.tmp`, f);
  }
}
