import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import type { Studio } from "../app/compose.js";
import type { CheckResult } from "../checks/checks.js";
import type { Format } from "../config/config.js";
import { DOCS, isDocName, type DocName } from "../docs/docs.js";
import type { Idea, IdeaStatus } from "../ideas/ideas.js";
import type { AddOptions } from "../library/library.js";
import type { AssetKind, LicenseStatus, SearchQuery } from "../library/types.js";
import type { AssembleOptions, MediaRole } from "../production/production.js";
import { isPerson, ProjectError, type Project, type StageState } from "../projects/projects.js";
import { checkScript, estimateMs, parseScript, recordingSheet } from "../script/script.js";
import { gameActivity } from "../sources/gamedev.js";
import { listStyles, loadFormat } from "../styles/styles.js";
import type { Verdict } from "../references/references.js";
import type { Timeline } from "../timeline/types.js";

export interface ProjectView {
  project: Project;
  stage?: StageState;
  /** True when nothing moves until the person acts (a paused gate or a person stage). */
  waitingForPerson: boolean;
  /** Notes sent back to the current stage since it started; read these before redoing it. */
  notes: string[];
  files: string[];
}

/**
 * The studio's operations, as one object per actor. The CLI and the MCP server are thin
 * layers over this, so the person and agents always get the same behaviour and rules.
 *
 * Rules for agents (spec 6.1, 6.3), enforced here:
 * - nothing changes on a project the person has taken over;
 * - nothing changes while the project waits for the person (a paused gate or recording),
 *   so an agent can never pass its own gate;
 * - take over, hand back and licence changes are the person's alone; there is no delete.
 */
export class StudioApi {
  constructor(private readonly s: Studio, readonly actor: string) {}

  get person(): boolean {
    return isPerson(this.actor);
  }

  // ------------------------------------------------------------ ideas (stage 1)

  async ideaAdd(i: { title: string; brand: string; format: Format; hooks?: string[]; source?: string; notes?: string }): Promise<Idea> {
    if (!this.s.config.brands[i.brand]) throw new ProjectError("unknown_brand", `unknown brand ${i.brand}`);
    return this.s.ideas.add({ ...i, actor: this.actor });
  }

  ideaList(status?: IdeaStatus): Promise<Idea[]> {
    return this.s.ideas.list(status);
  }

  ideaGet(id: string): Promise<Idea> {
    return this.s.ideas.get(id);
  }

  async ideaDrop(id: string, note?: string): Promise<Idea> {
    const idea = await this.s.ideas.get(id);
    const notes = note ? `${idea.notes}\n\nDropped by ${this.actor}: ${note}`.trim() : idea.notes;
    return this.s.ideas.update(id, { status: "dropped", notes });
  }

  /** Turn an idea into a project: the card becomes idea.md and Ideate is done. */
  async ideaPromote(id: string, o: { title?: string; style?: string } = {}): Promise<ProjectView> {
    const idea = await this.s.ideas.get(id);
    if (idea.status === "promoted") throw new ProjectError("promoted", `idea ${id} is already project ${idea.project}`);
    const p = await this.s.projects.create({
      title: o.title ?? idea.title, brand: idea.brand, format: idea.format, style: o.style, actor: this.actor,
    });
    const card = [`# ${idea.title}`, "", `Brand ${idea.brand}, ${idea.format}. Source: ${idea.source ?? "unknown"}.`, "",
      "## Hooks", "", ...(idea.hooks.length ? idea.hooks.map((h) => `- ${h}`) : ["(none yet)"]), "", "## Notes", "", idea.notes || "(none)", ""];
    await this.s.docs.write(p.id, "idea", card.join("\n"), this.actor);
    if (this.s.projects.current(p)?.name === "ideate") await this.s.projects.advance(p.id, this.actor, `from idea ${id}`);
    await this.s.ideas.update(id, { status: "promoted", project: p.id });
    return this.projectStatus(p.id);
  }

  // ------------------------------------------------------------ projects

  async projectNew(i: { title: string; brand: string; format: Format; style?: string; parent?: string }): Promise<ProjectView> {
    const p = await this.s.projects.create({ ...i, actor: this.actor });
    return this.projectStatus(p.id);
  }

  async projectList(o: { waiting?: boolean } = {}): Promise<ProjectView[]> {
    const views = await Promise.all((await this.s.projects.list()).map((p) => this.view(p)));
    return o.waiting ? views.filter((v) => v.waitingForPerson) : views;
  }

  async projectStatus(id: string): Promise<ProjectView> {
    return this.view(await this.s.projects.get(id));
  }

  async advance(id: string, note?: string): Promise<ProjectView> {
    await this.s.projects.advance(id, this.actor, note);
    return this.projectStatus(id);
  }

  async sendBack(id: string, stage: string, note: string): Promise<ProjectView> {
    await this.guard(id);
    await this.s.projects.sendBack(id, stage, this.actor, note);
    return this.projectStatus(id);
  }

  async takeOver(id: string): Promise<ProjectView> {
    this.personOnly("take over a project");
    await this.s.projects.takeOver(id);
    return this.projectStatus(id);
  }

  async handBack(id: string, note?: string): Promise<ProjectView> {
    this.personOnly("hand a project back");
    await this.s.projects.handBack(id, note);
    return this.projectStatus(id);
  }

  // ------------------------------------------------------------ stage documents

  async docRead(id: string, doc: string): Promise<{ doc: DocName; text: string | undefined }> {
    const d = this.docName(doc);
    await this.s.projects.get(id);
    return { doc: d, text: await this.s.docs.read(id, d) };
  }

  async docWrite(id: string, doc: string, text: string): Promise<{ doc: DocName; file: string }> {
    const d = this.docName(doc);
    await this.guard(id);
    await this.s.docs.write(id, d, text, this.actor);
    return { doc: d, file: path.join(this.s.projects.folder(id), DOCS[d]) };
  }

  async scriptCheck(id: string): Promise<{ results: CheckResult[]; pass: boolean; estimatedSeconds: number }> {
    const p = await this.s.projects.get(id);
    const text = await this.s.docs.read(id, "script");
    if (!text) throw new ProjectError("no_script", "no script.md yet");
    const script = parseScript(text);
    const results = checkScript(script, loadFormat(this.s.config.libraryDir, p.format === "carousel" ? "short" : p.format));
    return { results, pass: !results.some((r) => !r.pass && r.severity === "block"), estimatedSeconds: Math.round(estimateMs(script) / 1000) };
  }

  /** Writes recording.md (voiceover and shot list) and recording.html (a teleprompter). */
  async recordSheet(id: string): Promise<{ markdown: string; html: string }> {
    const p = await this.guard(id);
    const text = await this.s.docs.read(id, "script");
    if (!text) throw new ProjectError("no_script", "no script.md yet");
    const sheet = recordingSheet(p.title, parseScript(text));
    await this.s.docs.write(id, "recording", sheet.markdown, this.actor);
    const html = path.join(this.s.projects.folder(id), "recording.html");
    await fs.writeFile(html, sheet.html, "utf8");
    return { markdown: path.join(this.s.projects.folder(id), DOCS.recording), html };
  }

  // ------------------------------------------------------------ production (stages 5-7)

  async mediaAdd(id: string, files: string[], role: MediaRole): Promise<string[]> {
    await this.guard(id);
    return this.s.production.addMedia(id, files, role);
  }

  async transcribe(id: string): Promise<{ words: number; file: string }> {
    await this.guard(id);
    const words = await this.s.production.transcribe(id);
    return { words: words.length, file: path.join(this.s.projects.folder(id), "transcript.json") };
  }

  /** Defaults come from script.md: its hook becomes the title text, its style the style. */
  async assemble(id: string, o: AssembleOptions = {}): Promise<Timeline> {
    await this.guard(id);
    const text = await this.s.docs.read(id, "script");
    const script = text ? parseScript(text) : undefined;
    return this.s.production.assemble(id, { ...o, title: o.title ?? script?.hook, style: o.style ?? script?.style });
  }

  timelineGet(id: string): Promise<Timeline> {
    return this.s.production.timeline(id);
  }

  /** Replace timeline.json (an agent's hand edit of the cut); checks run on the next render. */
  async timelinePut(id: string, t: Timeline): Promise<{ file: string }> {
    await this.guard(id);
    if (t?.version !== 1 || !Array.isArray(t.video) || !Array.isArray(t.captions) || typeof t.durationMs !== "number") {
      throw new ProjectError("bad_timeline", "not a version 1 timeline (needs version, durationMs, video, captions, ...)");
    }
    const file = path.join(this.s.projects.folder(id), "timeline.json");
    await fs.writeFile(`${file}.tmp`, JSON.stringify({ ...t, project: id }, null, 2) + "\n", "utf8");
    await fs.rename(`${file}.tmp`, file);
    return { file };
  }

  /** A passing preview render while the project is at Preview finishes that stage. */
  async render(id: string, quality: "preview" | "final", onProgress?: (f: number) => void) {
    await this.guard(id);
    const res = await this.s.production.render(id, quality, onProgress);
    const p = await this.s.projects.get(id);
    const cur = this.s.projects.current(p);
    if (quality === "preview" && res.report.pass && cur?.name === "preview" && cur.status === "active") {
      await this.s.projects.advance(id, "studio", "preview rendered and checks passed");
    }
    return res;
  }

  check(id: string) {
    return this.s.production.check(id);
  }

  // ------------------------------------------------------------ library

  libSearch(q: SearchQuery) {
    return this.s.library.search(q);
  }

  async libShow(id: string) {
    const a = await this.s.library.get(id);
    if (!a) throw new ProjectError("not_found", `no asset ${id}`);
    return a;
  }

  libAdd(paths: string[], o: AddOptions) {
    return this.s.library.add(paths, { ...o, addedBy: this.actor });
  }

  /** Agents may add tags and moods; licence changes are the person's. */
  async libTag(id: string, o: { tags?: string[]; mood?: string[]; license?: { status?: LicenseStatus; type?: string; proof?: string } }) {
    const cur = await this.libShow(id);
    if (o.license && Object.values(o.license).some((v) => v !== undefined)) this.personOnly("change a licence");
    return this.s.library.update(id, {
      tags: [...new Set([...cur.tags, ...(o.tags ?? [])])],
      mood: [...new Set([...cur.mood, ...(o.mood ?? [])])],
      license: { ...cur.license, ...Object.fromEntries(Object.entries(o.license ?? {}).filter(([, v]) => v !== undefined)) },
    });
  }

  // ------------------------------------------------------------ references

  refList(q: SearchQuery & { by?: string }) {
    const { by, ...rest } = q;
    const query = { kind: "reference" as const, limit: 500, ...rest };
    return by ? this.s.library.groupBy(by, query) : this.s.library.search(query);
  }

  async refFacet(id: string, facets: Record<string, string[]>, replace = false) {
    const r = await this.s.references.setFacets(id, facets, replace);
    if (r.violations.length) throw new ProjectError("vocabulary", `not in library/taxonomy.yaml: ${r.violations.map((v) => `${v.facet}${v.value ? "=" + v.value : ""}`).join(", ")}`);
    return r.asset;
  }

  async refVerdict(id: string, v: Verdict) {
    this.personOnly("set a reference verdict");
    return this.s.references.setVerdict(id, v);
  }

  refVocab() {
    return Object.fromEntries([...this.s.taxonomy.facets].map(([k, v]) => [k, [...v]]));
  }

  styles(): string[] {
    return listStyles(this.s.config.libraryDir);
  }

  // ------------------------------------------------------------ idea sources

  /** Recent commits in the person's game projects (read-only), active folders first. */
  gameActivity(since = "14 days ago", maxPerRepo = 40) {
    return gameActivity(this.s.config.gameDirs, { since, maxPerRepo });
  }

  // ------------------------------------------------------------ helpers

  private async view(p: Project): Promise<ProjectView> {
    const stage = this.s.projects.current(p);
    const notes = stage
      ? p.events.filter((e) => e.verb === "sent_back" && e.stage === stage.name && e.note && (!stage.startedAt || e.at >= stage.startedAt)).map((e) => `${e.actor}: ${e.note}`)
      : [];
    const folder = this.s.projects.folder(p.id);
    const candidates = [...Object.values(DOCS), "recording.html", "transcript.json", "timeline.json", "checks.json", "renders/preview.mp4", "renders/final.mp4"];
    const files = candidates.filter((f) => existsSync(path.join(folder, f)));
    const raw = await fs.readdir(path.join(folder, "media", "raw")).catch(() => [] as string[]);
    files.push(...raw.filter((f) => !f.endsWith(".16k.wav")).map((f) => `media/raw/${f}`));
    return { project: p, stage, waitingForPerson: stage?.status === "awaiting_person", notes, files };
  }

  /** Agents may not change a project the person took over or one waiting for the person. */
  private async guard(id: string): Promise<Project> {
    const p = await this.s.projects.get(id);
    if (this.person) return p;
    if (p.lockedBy) throw new ProjectError("locked", "the person has taken over this project");
    const cur = this.s.projects.current(p);
    if (cur?.status === "awaiting_person") {
      throw new ProjectError("awaiting_person", `project is waiting for the person at ${cur.name}; nothing changes until they act`);
    }
    return p;
  }

  private personOnly(what: string): void {
    if (!this.person) throw new ProjectError("person_only", `only the person can ${what}`);
  }

  private docName(doc: string): DocName {
    if (!isDocName(doc)) throw new ProjectError("unknown_doc", `unknown document ${doc}; one of ${Object.keys(DOCS).join(", ")}`);
    return doc;
  }
}

export type { AssetKind };
