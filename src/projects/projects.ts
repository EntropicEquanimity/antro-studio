import { promises as fs } from "node:fs";
import path from "node:path";
import type { BrandConfig, Format, StageDef } from "../config/config.js";
import type { Clock } from "../util/clock.js";
import { projectId } from "../util/ids.js";
import type { Language } from "../i18n/language.js";

export type StageStatus = "pending" | "active" | "awaiting_person" | "done" | "skipped";

export interface StageState {
  name: string;
  status: StageStatus;
  startedAt?: string;
  doneAt?: string;
  doneBy?: string;
}

export interface ProjectEvent {
  at: string;
  actor: string; // "person" | "agent:<name>" | "studio"
  verb: string;
  stage?: string;
  note?: string;
}

/** project.json: the state of one piece of content moving through the pipeline. */
export interface Project {
  id: string;
  title: string;
  brand: string;
  format: Format;
  /** Spoken and written language; Chinese projects carry their script (zh-Hant or zh-Hans). */
  language?: Language;
  style?: string;
  parent?: string;
  createdAt: string;
  createdBy: string;
  /** Set while the person has taken over; agents may not change the project. */
  lockedBy?: string;
  /** Set when the person cancelled this video (hidden from the active board; helpers cannot touch it). */
  cancelledAt?: string;
  cancelNote?: string;
  stages: StageState[];
  events: ProjectEvent[];
  antroDraftId?: string;
  /** Made with Go: a helper runs the whole job (src/jobs); the preview check replaces the script gate. */
  go?: boolean;
}

export function isPerson(actor: string): boolean {
  return actor === "person";
}

export class ProjectError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/**
 * Projects are folders: projects/<id>/project.json plus each stage's files.
 * Stage names, order and gates come from config, so the pipeline can change without code.
 */
export class Projects {
  constructor(
    private readonly dir: string,
    private readonly stages: StageDef[],
    private readonly brands: Record<string, BrandConfig>,
    private readonly clock: Clock,
  ) {}

  folder(id: string): string {
    return path.join(this.dir, id);
  }

  async create(input: { title: string; brand: string; format: Format; language?: Language; style?: string; parent?: string; go?: boolean; actor: string }): Promise<Project> {
    if (!this.brands[input.brand]) {
      throw new ProjectError("unknown_brand", `unknown brand ${input.brand}; known: ${Object.keys(this.brands).join(", ")}`);
    }
    const now = this.clock.now().toISOString();
    const stages: StageState[] = this.stages.map((s) => ({
      name: s.name,
      status: s.skipFor?.includes(input.format) ? "skipped" : "pending",
    }));
    const first = stages.find((s) => s.status === "pending");
    if (first) Object.assign(first, { status: "active", startedAt: now });
    const p: Project = {
      id: projectId(this.clock.now()),
      title: input.title,
      brand: input.brand,
      format: input.format,
      language: input.language ?? this.brands[input.brand].language ?? "en",
      ...(input.style ? { style: input.style } : {}),
      ...(input.parent ? { parent: input.parent } : {}),
      ...(input.go ? { go: true } : {}),
      createdAt: now,
      createdBy: input.actor,
      stages,
      events: [{ at: now, actor: input.actor, verb: "created" }],
    };
    await fs.mkdir(path.join(this.folder(p.id), "media", "raw"), { recursive: true });
    await fs.mkdir(path.join(this.folder(p.id), "renders"), { recursive: true });
    await this.save(p);
    return p;
  }

  async get(id: string): Promise<Project> {
    try {
      return JSON.parse(await fs.readFile(path.join(this.folder(id), "project.json"), "utf8"));
    } catch (e: any) {
      if (e.code === "ENOENT") throw new ProjectError("not_found", `no project ${id}`);
      throw e;
    }
  }

  async list(): Promise<Project[]> {
    let names: string[] = [];
    try {
      names = await fs.readdir(this.dir);
    } catch (e: any) {
      if (e.code !== "ENOENT") throw e;
    }
    const out: Project[] = [];
    for (const n of names.sort().reverse()) {
      try {
        out.push(await this.get(n));
      } catch {
        // not a project folder
      }
    }
    return out;
  }

  current(p: Project): StageState | undefined {
    return p.stages.find((s) => s.status === "active" || s.status === "awaiting_person");
  }

  /**
   * Finish the current stage and start the next.
   * - A paused gate stops an agent: the stage waits for the person (awaiting_person).
   * - A person stage (recording) can only be finished by the person.
   * - The person can always advance; agents cannot touch a project the person took over.
   */
  async advance(id: string, actor: string, note?: string): Promise<Project> {
    const p = await this.get(id);
    this.guardLock(p, actor);
    const cur = this.current(p);
    if (!cur) throw new ProjectError("finished", "project has no active stage");
    const def = this.stages.find((s) => s.name === cur.name);
    const now = this.clock.now().toISOString();

    if (!isPerson(actor)) {
      // A Go project already paused at preview (by the old rule) may be finished by an agent: the rough-preview check replaced that gate.
      if (cur.status === "awaiting_person" && !(p.go && cur.name === "preview")) {
        throw new ProjectError("awaiting_person", `stage ${cur.name} is waiting for the person`);
      }
      if (def?.doneBy === "person") {
        cur.status = "awaiting_person";
        p.events.push({ at: now, actor, verb: "needs_person", stage: cur.name, note });
        await this.save(p);
        return p;
      }
      if (this.brands[p.brand]?.gates[cur.name] === "pause" && !(p.go && (cur.name === "script" || cur.name === "preview"))) {
        cur.status = "awaiting_person";
        p.events.push({ at: now, actor, verb: "gate_paused", stage: cur.name, note });
        await this.save(p);
        return p;
      }
    }

    Object.assign(cur, { status: "done", doneAt: now, doneBy: actor });
    p.events.push({ at: now, actor, verb: "stage_done", stage: cur.name, note });
    const next = p.stages.find((s) => s.status === "pending");
    if (next) Object.assign(next, { status: "active", startedAt: now });
    else p.events.push({ at: now, actor: "studio", verb: "finished" });
    await this.save(p);
    return p;
  }

  /** Add an event (and optionally set fields like antroDraftId) without changing stages. */
  /** Mark a project as run by Go (a helper does the whole job; the preview check replaces the script gate). */
  async markGo(id: string): Promise<void> {
    const p = await this.get(id);
    const cur = this.current(p);
    // A draft already waiting at the script gate is let through: the preview check replaces that gate.
    const release = cur?.name === "script" && cur.status === "awaiting_person";
    if (p.go && !release) return;
    p.go = true;
    if (release) {
      cur!.status = "active";
      p.events.push({ at: this.clock.now().toISOString(), actor: "studio", verb: "gate_released", stage: "script", note: "Go replaces the script gate with the preview check" });
    }
    await this.save(p);
  }

  async recordEvent(id: string, ev: Omit<ProjectEvent, "at">, patch: Partial<Pick<Project, "antroDraftId">> = {}): Promise<Project> {
    const p = await this.get(id);
    Object.assign(p, patch);
    p.events.push({ at: this.clock.now().toISOString(), ...ev });
    await this.save(p);
    return p;
  }

  /** Stop the current stage until the person acts (e.g. the judge ran out of revise rounds). */
  async requestPerson(id: string, actor: string, note?: string): Promise<Project> {
    const p = await this.get(id);
    this.guardLock(p, actor);
    const cur = this.current(p);
    if (!cur) throw new ProjectError("finished", "project has no active stage");
    cur.status = "awaiting_person";
    p.events.push({ at: this.clock.now().toISOString(), actor, verb: "needs_person", stage: cur.name, note });
    await this.save(p);
    return p;
  }

  /** Send the project back to an earlier stage with notes (person or the judge). */
  async sendBack(id: string, stage: string, actor: string, note: string): Promise<Project> {
    const p = await this.get(id);
    this.guardLock(p, actor);
    const idx = p.stages.findIndex((s) => s.name === stage);
    if (idx < 0) throw new ProjectError("unknown_stage", `no stage ${stage}`);
    if (p.stages[idx].status === "skipped") throw new ProjectError("skipped", `stage ${stage} is skipped for this format`);
    const now = this.clock.now().toISOString();
    p.stages.forEach((s, i) => {
      if (i < idx || s.status === "skipped") return;
      if (i === idx) Object.assign(s, { status: "active", startedAt: now, doneAt: undefined, doneBy: undefined });
      else Object.assign(s, { status: "pending", startedAt: undefined, doneAt: undefined, doneBy: undefined });
    });
    p.events.push({ at: now, actor, verb: "sent_back", stage, note });
    await this.save(p);
    return p;
  }

  async takeOver(id: string): Promise<Project> {
    const p = await this.get(id);
    p.lockedBy = "person";
    p.events.push({ at: this.clock.now().toISOString(), actor: "person", verb: "took_over" });
    await this.save(p);
    return p;
  }

  async handBack(id: string, note?: string): Promise<Project> {
    const p = await this.get(id);
    delete p.lockedBy;
    p.events.push({ at: this.clock.now().toISOString(), actor: "person", verb: "handed_back", note });
    await this.save(p);
    return p;
  }

  /** Soft-cancel a video: hides it from the active board and blocks helpers, keeping its files on disk. */
  async cancel(id: string, note?: string): Promise<Project> {
    const p = await this.get(id);
    const now = this.clock.now().toISOString();
    p.cancelledAt = now;
    if (note?.trim()) p.cancelNote = note.trim();
    p.events.push({ at: now, actor: "person", verb: "cancelled", note: p.cancelNote });
    await this.save(p);
    return p;
  }

  /** Restore a previously cancelled video back onto the active board. */
  async restore(id: string): Promise<Project> {
    const p = await this.get(id);
    delete p.cancelledAt;
    delete p.cancelNote;
    p.events.push({ at: this.clock.now().toISOString(), actor: "person", verb: "restored" });
    await this.save(p);
    return p;
  }

  /** Permanently delete a project folder from disk (person-only). */
  async delete(id: string): Promise<void> {
    await this.get(id);
    const root = path.resolve(this.dir);
    const target = path.resolve(this.folder(id));
    if (!target.startsWith(root + path.sep)) {
      throw new ProjectError("bad_path", `refusing to delete path outside projects dir: ${id}`);
    }
    await fs.rm(target, { recursive: true, force: true });
  }

  private guardLock(p: Project, actor: string): void {
    if (p.cancelledAt && !isPerson(actor)) {
      throw new ProjectError("cancelled", "this project was cancelled by the person");
    }
    if (p.lockedBy && !isPerson(actor)) {
      throw new ProjectError("locked", "the person has taken over this project");
    }
  }

  private async save(p: Project): Promise<void> {
    const file = path.join(this.folder(p.id), "project.json");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(`${file}.tmp`, JSON.stringify(p, null, 2) + "\n", "utf8");
    await fs.rename(`${file}.tmp`, file);
  }
}
