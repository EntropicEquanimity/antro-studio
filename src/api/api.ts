import { withBusy } from "../update/busy.js";
import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import type { Studio } from "../app/compose.js";
import type { CheckResult } from "../checks/checks.js";
import type { Format } from "../config/config.js";
import { DOCS, isDocName, type DocName } from "../docs/docs.js";
import type { NicheInput } from "../niche/niche.js";
import type { Idea, IdeaStatus } from "../ideas/ideas.js";
import type { AddOptions } from "../library/library.js";
import type { Asset, AssetKind, LicenseStatus, SearchQuery } from "../library/types.js";
import type { AssembleOptions, MediaRole } from "../production/production.js";
import { decide, jobPrompt, markStep, newJob, nextStep, readJob, requestCheck, sweepAutoPass, waitingOn, writeJob, type Job, type PreviewPolicy, type StepKey, type StepStatus } from "../jobs/job.js";
import { isPerson, ProjectError, type Project, type StageState } from "../projects/projects.js";
import { normalizeReport, type ResearchInput, type ResearchReport } from "../research/research.js";
import { slug } from "../util/ids.js";
import { MAX_OPTIONS, MIN_OPTIONS, readOptions, summarize, writeOptions, type ScriptOption } from "../script/options.js";
import { checkScript, estimateMs, parseScript, recordingSheet } from "../script/script.js";
import { gameActivity } from "../sources/gamedev.js";
import { voiceLines, type VoiceLine } from "../voice/voice.js";
import { tmpdir } from "node:os";
import { realVoiceProcs, START_SCRIPT, type VoiceProcs } from "../voice/voicestudio-proc.js";
import { parseLanguage } from "../i18n/language.js";
import type { Narrator } from "../voice/narrators.js";
import { listStyles, loadFormat, loadStyle, renderStyle } from "../styles/styles.js";
import { addScreeningNote, compileStoryboardToTimeline, mergeShotOverride } from "../storyboard/compile.js";
import { exportTimelineToEdl } from "../storyboard/edl.js";
import { createEmptyStoryboard, StoryboardStore } from "../storyboard/store.js";
import type { ScreeningNote, ShotOverride, Storyboard, TimelineOverrides } from "../storyboard/types.js";
import { EntroShotProvider } from "../providers/entro.js";
import { OpenAiCompatProvider } from "../providers/openai-compat.js";
import { defaultProvidersConfig, type FrameCritique } from "../providers/types.js";
import type { Verdict } from "../references/references.js";
import type { Timeline } from "../timeline/types.js";
import { applyOp, EditError, type EditOp } from "../timeline/ops.js";
import { lastEdit, markUndone, recordEdit, readLog } from "../timeline/edits.js";
import { buildCockpit, type Cockpit } from "../timeline/cockpit.js";
import { buildReviewPack, closestReferences as pickClosestReferences, type PackReference } from "../taste/pack.js";
import type { EvalItem, EvalJudgeRecord, EvalLabel, EvalListEntry, EvalNext, EvalSource, EvalStatus, EvalVerdict, VariantKind } from "../taste/eval.js";
import { ensurePoster, type PosterInfo } from "../media/poster.js";
import { ensurePeaks, ensureThumb, limiter } from "../media/visual.js";
import { videoForJudge } from "../taste/judge-proxy.js";
import { judgeWithVideo, type Runner } from "../taste/video-judge.js";
import { dismissProposal, listProposals, saveRubric, type RubricPatch } from "../taste/rubric-edit.js";
import { listRubrics, loadRubric, settleReview, type JudgeInput, type Review } from "../taste/rubric.js";

export interface BoardCard {
  id: string; title: string; brand: string; format: string; language?: string;
  /** Stage name, or "done" once every stage is finished. */
  stage: string;
  holder: "agent" | "idle" | "person" | "person_editing" | "done";
  needsPerson: boolean;
  /** Short plain-words reason the video is waiting for the person (e.g. "Record your voiceover", "Check the rough preview"). */
  askLabel?: string;
  /** File inside the project folder, served at /file/project/<id>/poster.jpg. */
  poster?: string;
  durationMs?: number;
  score?: number; verdict?: string; notes: string[]; updatedAt?: string;
}
export interface Board { columns: { name: string; title: string }[]; cards: BoardCard[] }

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
const STARTING_WINDOW_MS = 3 * 60_000;
type VoiceProcState = { starting: boolean; startedAt: number; pid?: number };
const voiceProcStates = new WeakMap<object, VoiceProcState>();
/** One start-up record per studio, shared by every StudioApi made on it. */
function voiceProcState(s: object): VoiceProcState {
  let v = voiceProcStates.get(s);
  if (!v) voiceProcStates.set(s, (v = { starting: false, startedAt: 0 }));
  return v;
}

export class StudioApi {
  /** `procs` lets tests replace the real process spawning and killing for VoiceStudio. */
  constructor(private readonly s: Studio, readonly actor: string, private readonly procs: VoiceProcs = realVoiceProcs) {}

  /** Long jobs leave a busy marker so an update waits for them (src/update/busy.ts). */
  private busy<T>(label: string, fn: () => Promise<T>): Promise<T> {
    return withBusy(path.join(this.s.config.home, ".studio", "busy"), label, fn);
  }

  get person(): boolean {
    return isPerson(this.actor);
  }

  // ------------------------------------------------------------ niche profile

  async nicheGet(brand?: string) {
    const local = brand ? await this.s.niche.get(brand) : await this.s.niche.list();
    // Prefer canonical brand profiles from antro when connected; fall back to local cache.
    const antroBrands = await this.s.antro.brands();
    if (!antroBrands.length) return local;
    const mergeOne = (p: any) => {
      const want = (this.s.config.brands[p.brand]?.antro ?? p.brand).toLowerCase();
      const match = antroBrands.find((b) => b.id.toLowerCase() === want || b.name.toLowerCase() === want);
      const prof = match?.profile;
      if (!prof || (!prof.niche && !prof.audience && !prof.tone && !prof.notes)) return p;
      return {
        ...p,
        niche: prof.niche || p.niche,
        audience: prof.audience || p.audience,
        tone: prof.tone || p.tone,
        notes: prof.notes || p.notes,
        ...(prof.languages?.length ? { languages: prof.languages } : {}),
        ...(prof.exampleChannels?.length ? { exampleChannels: prof.exampleChannels } : {}),
        ...(prof.topics?.length ? { topics: prof.topics } : {}),
        saved: true,
        source: "antro",
      };
    };
    return Array.isArray(local) ? local.map(mergeOne) : mergeOne(local);
  }

  nicheSet(brand: string, patch: NicheInput) {
    return this.s.niche.set(brand, patch, this.actor);
  }

  // ------------------------------------------------------------ ideas (stage 1)

  async ideaAdd(i: { title: string; brand: string; format: Format; language?: string; hooks?: string[]; hookAssets?: string[]; angle?: string; why?: string; source?: string; notes?: string }): Promise<Idea> {
    const brand = this.s.config.brands[i.brand];
    if (!brand) throw new ProjectError("unknown_brand", `unknown brand ${i.brand}`);
    return this.s.ideas.add({ ...i, language: parseLanguage(i.language, brand.language), actor: this.actor });
  }

  ideaList(status?: IdeaStatus): Promise<Idea[]> {
    return this.s.ideas.list(status);
  }

  ideaGet(id: string): Promise<Idea> {
    return this.s.ideas.get(id);
  }

  private async ideaVerdict(idea: Idea, verdict: "keep" | "drop" | "more" | "make", note?: string): Promise<void> {
    await this.s.taste.ideaSignal({ idea: idea.id, brand: idea.brand, title: idea.title, angle: idea.angle, hooks: idea.hooks, verdict, ...(note ? { note } : {}), actor: this.actor });
  }

  /** Keep: the idea is good, leave it in the backlog marked as wanted. Counts as a taste signal. */
  async ideaKeep(id: string): Promise<Idea> {
    const idea = await this.s.ideas.get(id);
    if (idea.status === "promoted") throw new ProjectError("promoted", `idea ${id} is already project ${idea.project}`);
    await this.ideaVerdict(idea, "keep");
    return this.s.ideas.update(id, { status: "kept" });
  }

  async ideaDrop(id: string, note?: string): Promise<Idea> {
    const idea = await this.s.ideas.get(id);
    const notes = note ? `${idea.notes}\n\nDropped by ${this.actor}: ${note}`.trim() : idea.notes;
    await this.ideaVerdict(idea, "drop", note);
    return this.s.ideas.update(id, { status: "dropped", notes });
  }

  /** "More like this": flags the card so the next brainstorm leans toward it. Keeps it too. */
  async ideaMoreLike(id: string, note?: string): Promise<Idea> {
    const idea = await this.s.ideas.get(id);
    await this.ideaVerdict(idea, "more", note);
    return this.s.ideas.update(id, { moreLikeThis: true, status: idea.status === "new" ? "kept" : idea.status });
  }

  /** What the person kept, dropped and asked more of, newest last. Read before brainstorming. */
  ideaFeedback(brand?: string, limit = 50) {
    return this.s.taste.ideaSignals(brand, limit);
  }

  /**
   * The text the person pastes into their own Claude (the studio cannot call it). It says what to do
   * and which tools to use, and carries nothing the agent cannot fetch itself.
   */
  async ideaPrompt(brand: string, count = 5): Promise<string> {
    if (!this.s.config.brands[brand]) throw new ProjectError("unknown_brand", `unknown brand ${brand}`);
    return [
      `Use the studio tools to brainstorm ${count} new video ideas for ${brand}.`,
      "1. niche_get to learn what the channel is about.",
      `2. idea_feedback for brand ${brand} to see what I kept, dropped and asked for more of. Lean toward the kept and "more" ones, away from the dropped.`,
      "3. idea_list so you do not repeat an idea.",
      "4. Follow the studio-ideate skill: for each idea call idea_add with a title, an angle, why it should work, and three hook options, each tied to a different library hook (hookAssets).",
      "Do not make videos yet. Tell me when the cards are ready in the Ideas tab.",
    ].join("\n");
  }

  /** Turn an idea into a project: the card becomes idea.md and Ideate is done. */
  async ideaPromote(id: string, o: { title?: string; style?: string } = {}): Promise<ProjectView> {
    const idea = await this.s.ideas.get(id);
    if (idea.status === "promoted") throw new ProjectError("promoted", `idea ${id} is already project ${idea.project}`);
    const p = await this.s.projects.create({
      title: o.title ?? idea.title, brand: idea.brand, format: idea.format, language: idea.language, style: o.style, actor: this.actor,
    });
    const card = [`# ${idea.title}`, "", `${idea.brand}, ${idea.format}. Source: ${idea.source ?? "unknown"}.`, "",
      ...(idea.angle ? ["## Angle", "", idea.angle, ""] : []), ...(idea.why ? ["## Why it should work", "", idea.why, ""] : []),
      "## Hooks", "", ...(idea.hooks.length ? idea.hooks.map((h) => `- ${h}`) : ["(none yet)"]), "", "## Notes", "", idea.notes || "(none)", ""];
    await this.s.docs.write(p.id, "idea", card.join("\n"), this.actor);
    if (this.s.projects.current(p)?.name === "ideate") await this.s.projects.advance(p.id, this.actor, `from idea ${id}`);
    await this.ideaVerdict(idea, "make");
    await this.s.ideas.update(id, { status: "promoted", project: p.id });
    return this.projectStatus(p.id);
  }

  // ------------------------------------------------------------ script options (S7c)

  /** An agent's drafts for the Script stage. Replaces earlier drafts that nobody picked. */
  async scriptOptionsSet(id: string, i: { style?: string; options: { title: string; pitch?: string; markdown: string }[] }) {
    const p = await this.guard(id);
    if (i.options.length < MIN_OPTIONS || i.options.length > MAX_OPTIONS) {
      throw new ProjectError("bad_options", `give ${MIN_OPTIONS} to ${MAX_OPTIONS} options (3 is the usual)`);
    }
    if (i.style && !(await this.s.library.get(i.style))) throw new ProjectError("unknown_style", `no library style ${i.style}`);
    const options: ScriptOption[] = i.options.map((o, k) => {
      const script = parseScript(o.markdown);
      if (!o.title.trim()) throw new ProjectError("bad_options", `option ${k + 1} needs a short title`);
      if (script.beats.length === 0 || !(script.hook ?? script.hooks[0])) {
        throw new ProjectError("bad_options", `option ${k + 1} is not in script.md format: it needs a hook in the front matter and ## beats with VO:/SHOT:/TEXT: lines`);
      }
      return { id: String(k + 1), title: o.title.trim(), pitch: o.pitch?.trim() || undefined, markdown: o.markdown.trim() + "\n" };
    });
    await writeOptions(this.s.projects.folder(id), { style: i.style ?? p.style, createdAt: this.s.clock.now().toISOString(), createdBy: this.actor, options });
    return this.scriptOptionsGet(id);
  }

  /** The drafts with what the page needs to compare them: hook, length, beats, new footage, hard checks. */
  async scriptOptionsGet(id: string) {
    const p = await this.s.projects.get(id);
    const set = await readOptions(this.s.projects.folder(id));
    if (!set) return undefined;
    const profile = loadFormat(this.s.config.libraryDir, p.format === "carousel" ? "short" : p.format);
    return {
      ...set,
      options: set.options.map((o) => {
        const script = parseScript(o.markdown);
        const results = checkScript(script, profile, p.language);
        return {
          ...o, ...summarize(script),
          seconds: Math.round(estimateMs(script, p.language) / 1000),
          problems: results.filter((r) => !r.pass).map((r) => ({ severity: r.severity, message: r.message })),
        };
      }),
    };
  }

  /** Make one option the project's script.md. `markdown` is the person's edited text, if they changed it. */
  async scriptOptionPick(id: string, optionId: string, o: { markdown?: string; note?: string } = {}) {
    const p = await this.guard(id);
    const set = await readOptions(this.s.projects.folder(id));
    const opt = set?.options.find((x) => x.id === optionId);
    if (!set || !opt) throw new ProjectError("no_option", `no script option ${optionId} on ${id}`);
    const text = o.markdown?.trim() ? o.markdown.trim() + "\n" : opt.markdown;
    const script = parseScript(text);
    if (script.beats.length === 0) throw new ProjectError("bad_options", "the script has no beats");
    await this.s.docs.write(id, "script", text, this.actor);
    await writeOptions(this.s.projects.folder(id), { ...set, pickedId: optionId, pickedAt: this.s.clock.now().toISOString(), pickedBy: this.actor });
    await this.s.taste.scriptSignal({
      project: id, brand: p.brand, options: set.options.map((x) => x.title), picked: opt.title, hook: script.hook, style: script.style ?? set.style,
      edited: text.trim() !== opt.markdown.trim(), ...(o.note ? { note: o.note } : {}), actor: this.actor,
    });
    return this.scriptCheck(id);
  }

  /** Which script options the person picked before, newest last. Read before writing new options. */
  scriptFeedback(brand?: string, limit = 50) {
    return this.s.taste.scriptSignals(brand, limit);
  }

  /** The text the person pastes into their own Claude to get 3 script options for this video. */
  async scriptOptionsPrompt(id: string): Promise<string> {
    const p = await this.s.projects.get(id);
    return [
      `Use the studio tools to write 3 script options for the video "${p.title}" (project ${id}).`,
      "1. project_status and doc_read (idea, brief, research) to learn the video, and niche_get for the channel.",
      `2. script_feedback for brand ${p.brand} to see which scripts I picked before. Lean toward those.`,
      "3. lib_search for the style group and hooks to use, then follow the studio-script skill.",
      "4. Write 3 really different versions (different hook, angle or pacing), each in script.md format with VO, SHOT and TEXT lines. Mark any footage I would have to film with NEW.",
      "5. Save them with script_options_set. Do not pick one and do not write script.md: I choose in the Script tab.",
    ].join("\n");
  }

  // ------------------------------------------------------------ "What's working" research (S7d)

  /** Save a dated report for a brand. The agent did the research; this checks it and files it. Same brand and day replaces. */
  async researchSet(brand: string, input: ResearchInput) {
    if (!this.s.config.brands[brand]) throw new ProjectError("unknown_brand", `unknown brand ${brand}`);
    const report = normalizeReport(input);
    for (const h of report.hooks) {
      if (h.hookAsset && (await this.s.library.get(h.hookAsset))?.kind !== "hook") throw new ProjectError("bad_report", `no library hook ${h.hookAsset}`);
    }
    for (const r of report.fromReferences) {
      if ((await this.s.library.get(r))?.kind !== "reference") throw new ProjectError("bad_report", `no library reference ${r}`);
    }
    const date = this.s.clock.now().toISOString().slice(0, 10);
    const prev = await this.s.library.get(`rsh_${slug(`${brand}-${date}`)}`);
    // A re-run the same day keeps standouts already saved as references.
    const saved = new Map(((prev?.data as { report?: ResearchReport } | undefined)?.report?.standouts ?? []).filter((x) => x.referenceId).map((x) => [x.url, x]));
    report.standouts = report.standouts.map((x) => saved.get(x.url) ?? x);
    const { asset } = await this.s.library.putDocument({
      kind: "research", slug: `${brand}-${date}`, title: `What's working, ${brand}, ${date}`,
      description: report.summary, brands: [brand], tags: ["research", ...report.topics.slice(0, 5).map((t) => t.name.toLowerCase())],
      data: { brand, date, report }, addedBy: this.actor,
    });
    return this.researchView(asset);
  }

  private researchView(a: { id: string; title: string; data?: unknown }) {
    const d = a.data as { brand: string; date: string; report: ResearchReport };
    return { id: a.id, title: a.title, brand: d.brand, date: d.date, ...d.report };
  }

  /** Reports newest first, optionally for one brand. */
  async researchList(brand?: string) {
    const hits = this.s.library.search({ kind: "research", limit: 200 });
    const out = [];
    for (const h of hits) {
      const a = await this.s.library.get(h.id);
      if (a?.data && (!brand || (a.data as any).brand === brand)) out.push(this.researchView(a));
    }
    return out.sort((x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : x.id.localeCompare(y.id)));
  }

  async researchGet(id: string) {
    const a = await this.s.library.get(id);
    if (!a || a.kind !== "research" || !a.data) throw new ProjectError("no_report", `no research report ${id}`);
    return this.researchView(a);
  }

  /** Save one standout video as a reference through the existing downloader and breakdown flow, and remember which one it became. */
  async researchStandoutSave(id: string, url: string) {
    const a = await this.s.library.get(id);
    if (!a || a.kind !== "research" || !a.data) throw new ProjectError("no_report", `no research report ${id}`);
    const data = a.data as { report: ResearchReport };
    const st = data.report.standouts.find((x) => x.url === url);
    if (!st) throw new ProjectError("no_standout", `${url} is not a standout in ${id}`);
    if (st.referenceId) return { reference: st.referenceId, already: true };
    const ref = await this.refAddUrl(url, { title: st.title });
    st.referenceId = ref.id;
    st.savedAt = this.s.clock.now().toISOString();
    await this.s.library.update(id, { data });
    return { reference: ref.id, already: false };
  }

  /** The text the person pastes into their own Claude to get a fresh "What's working" report. */
  researchPrompt(brand: string): string {
    if (!this.s.config.brands[brand]) throw new ProjectError("unknown_brand", `unknown brand ${brand}`);
    return [
      `Use the studio tools to research what is working right now for ${brand}.`,
      "1. niche_get to learn what the channel is about, and research_list to see what earlier reports already said.",
      "2. ref_list to see the videos I saved and liked. Use them as the starting point.",
      "3. Follow the studio-niche-research skill: search the web (no logging in to accounts) for trending topics, common hooks and formats in this niche.",
      "4. Save one report with research_set. Every topic, hook and format must cite its sources by number.",
      "5. Flag the few videos worth saving as standouts. I decide which become references. Do not start any videos.",
    ].join("\n");
  }

  // ------------------------------------------------------------ Go: the agent-driven job

  private policy(brand: string): PreviewPolicy {
    return this.s.config.brands[brand]?.preview ?? { pass: "ask", vetoHours: 12 };
  }

  /** Auto-pass a preview whose veto window ran out, then return the job. Called whenever the job is read. */
  private async jobLoad(id: string): Promise<Job | undefined> {
    const folder = this.s.projects.folder(id);
    const j = await readJob(folder);
    if (j && sweepAutoPass(j, this.s.clock.now())) {
      await writeJob(folder, j);
      await this.s.projects.recordEvent(id, { actor: "studio", verb: "preview passed", note: "no veto in the window" });
    }
    return j;
  }

  /** The one Go button: make a project (or use `project`) and its job. A helper then runs it; `prompt` is what to hand it. */
  async goStart(i: { topic: string; brand: string; project?: string; format?: Format; language?: string; style?: string; research?: boolean }) {
    let id = i.project;
    if (!id) {
      // Never make a second project for a draft that is already there: same title and brand, no Go job yet.
      const same = (await this.s.projects.list()).filter((x) => !x.cancelledAt && x.brand === i.brand && x.title.trim().toLowerCase() === i.topic.trim().toLowerCase() && this.s.projects.current(x));
      for (const x of same) {
        if (!(await readJob(this.s.projects.folder(x.id)))) id = x.id;
        else throw new ProjectError("already_go", `"${i.topic}" is already running as project ${x.id}; open that one instead of starting it again`);
      }
    }
    if (!id) {
      const brand = this.s.config.brands[i.brand];
      const p = await this.s.projects.create({ title: i.topic, brand: i.brand, format: i.format ?? "short", language: i.language ? parseLanguage(i.language) : brand?.language, style: i.style && i.style !== "default" ? i.style : undefined, go: true, actor: this.actor });
      id = p.id;
    } else {
      // An existing draft may be waiting at a gate (for example the script gate): Go replaces that gate, so it is allowed in.
      const cur = await this.s.projects.get(id);
      if (!this.person && cur.lockedBy) throw new ProjectError("locked", "the person has taken over this project");
      if (await readJob(this.s.projects.folder(id))) throw new ProjectError("already_go", `project ${id} already has a Go job; read it with go_get instead of starting another`);
    }
    const p = await this.s.projects.get(id);
    await this.s.projects.markGo(id);
    const job = newJob({ topic: i.topic, style: i.style, research: i.research }, this.s.clock.now());
    await writeJob(this.s.projects.folder(id), job);
    await this.s.projects.recordEvent(id, { actor: this.actor, verb: "go", note: `style ${job.style}${job.research ? ", with research" : ""}` });
    return { id, job, prompt: jobPrompt(id, job, p.brand) };
  }

  async goGet(id: string) {
    const p = await this.s.projects.get(id);
    const job = await this.jobLoad(id);
    if (!job) return { id, job: null as Job | null };
    const tl = await this.s.production.timeline(id).catch(() => undefined);
    const warnings = tl ? [this.musicWarning(tl, {})].filter((w): w is string => !!w) : [];
    const cur = this.s.projects.current(p);
    const wait = cur?.name === "review" && cur.status === "awaiting_person" ? ("person-review" as const) : waitingOn(job);
    return { id, title: p.title, job, warnings, policy: this.policy(p.brand), waitingOn: wait, next: nextStep(job)?.key ?? null, rough: await this.s.production.isRough(id) };
  }

  async goPrompt(id: string): Promise<string> {
    const p = await this.s.projects.get(id);
    const job = await this.jobLoad(id);
    if (!job) throw new ProjectError("no_job", "this project has no Go job; start one with go_start");
    return jobPrompt(id, job, p.brand);
  }

  /** Tick a step off. Steps after the preview check cannot be touched until the check is approved. */
  async goStep(id: string, key: StepKey, status: StepStatus, note?: string) {
    await this.guard(id);
    const job = await this.jobLoad(id);
    if (!job) throw new ProjectError("no_job", "this project has no Go job");
    if (!this.person && ["voice", "final", "handoff"].includes(key) && job.check.status !== "approved") {
      throw new ProjectError("check_pending", "the rough preview has not been approved yet; nothing after it can be done");
    }
    if (!this.person && key === "check") throw new ProjectError("person_only", "only the person (or the veto window) passes the preview check");
    markStep(job, key, status, this.s.clock.now(), note);
    await writeJob(this.s.projects.folder(id), job);
    return this.goGet(id);
  }

  /** The helper says the rough preview is rendered: the check starts (and the veto clock, for auto brands). */
  async goReadyForCheck(id: string) {
    await this.guard(id);
    const p = await this.s.projects.get(id);
    const job = await this.jobLoad(id);
    if (!job) throw new ProjectError("no_job", "this project has no Go job");
    if (!(await this.s.production.isRough(id))) throw new ProjectError("no_rough", "build the rough preview first (assemble_rough, then render preview)");
    requestCheck(job, this.policy(p.brand), this.s.clock.now());
    await writeJob(this.s.projects.folder(id), job);
    await this.s.projects.recordEvent(id, { actor: this.actor, verb: "preview ready", note: job.check.autoPassAt ? `passes at ${job.check.autoPassAt} unless vetoed` : "waiting for the person" });
    return this.goGet(id);
  }

  /** The person's decision on the rough preview. A veto sends the rough step back to the helper with the note. */
  async goDecide(id: string, verdict: "approve" | "veto", note?: string) {
    this.personOnly("approve or veto the preview");
    const job = await this.jobLoad(id);
    if (!job) throw new ProjectError("no_job", "this project has no Go job");
    if (verdict === "veto" && !note?.trim()) throw new ProjectError("note_needed", "say what to change so the helper can fix it");
    decide(job, verdict, "person", this.s.clock.now(), note);
    await writeJob(this.s.projects.folder(id), job);
    await this.s.projects.recordEvent(id, { actor: this.actor, verb: verdict === "approve" ? "preview approved" : "preview vetoed", note });
    return this.goGet(id);
  }

  // ------------------------------------------------------------ projects

  async projectNew(i: { title: string; brand: string; format: Format; language?: string; style?: string; parent?: string }): Promise<ProjectView> {
    const brand = this.s.config.brands[i.brand];
    const language = i.language ? parseLanguage(i.language) : brand?.language;
    const p = await this.s.projects.create({ ...i, language, actor: this.actor });
    return this.projectStatus(p.id);
  }

  async projectList(o: { waiting?: boolean; includeCancelled?: boolean } = {}): Promise<ProjectView[]> {
    const all = await this.s.projects.list();
    const filtered = o.includeCancelled ? all : all.filter((p) => !p.cancelledAt);
    const views = await Promise.all(filtered.map((p) => this.view(p)));
    return o.waiting ? views.filter((v) => v.waitingForPerson) : views;
  }

  async projectCancel(id: string, note?: string): Promise<ProjectView> {
    this.personOnly("cancel a video");
    return this.view(await this.s.projects.cancel(id, note));
  }

  async projectRestore(id: string): Promise<ProjectView> {
    this.personOnly("restore a video");
    return this.view(await this.s.projects.restore(id));
  }

  async projectDelete(id: string): Promise<{ deleted: string }> {
    this.personOnly("delete a video");
    await this.s.projects.delete(id);
    return { deleted: id };
  }

  /** A real frame of the project's video (made once, cached). No video yet means no file. */
  async poster(id: string): Promise<PosterInfo> {
    await this.s.projects.get(id);
    return ensurePoster(this.s.projects.folder(id), { ffmpeg: this.s.config.ffmpeg, ffprobe: this.s.config.ffprobe });
  }

  /**
   * The pipeline board: one column per stage, one card per video with its poster, who holds it
   * (the person, a helper, or the person editing by hand) and what is asked of the person.
   * The web page, the CLI and MCP all read this.
   */
  async board(o: { brand?: string } = {}): Promise<Board> {
    const views = await this.projectList();
    const cards: BoardCard[] = [];
    for (const v of views) {
      const p = v.project;
      if (o.brand && p.brand !== o.brand) continue;
      const poster = await this.poster(p.id).catch((): PosterInfo => ({}));
      const last = (await this.reviews(p.id).catch(() => [])).at(-1);
      let stage = v.stage?.name ?? "done";
      const finished = !v.stage;
      let holder: BoardCard["holder"] = finished ? "done" : p.lockedBy ? "person_editing" : v.waitingForPerson || this.s.config.stages.find((d) => d.name === v.stage!.name)?.doneBy === "person" ? "person" : this.stale(p) ? "idle" : "agent";
      let needsPerson = v.waitingForPerson;
      let askLabel: string | undefined;

      // Sync Go jobs so Home / Videos reflects real progress (rough preview check, VO needed, final approval).
      if (p.go && !p.lockedBy) {
        const job = await this.jobLoad(p.id).catch(() => undefined);
        if (job) {
          const done = (k: StepKey) => job.steps.find((st) => st.key === k)?.status === "done";
          const next = nextStep(job);
          if (done("handoff")) {
            stage = "done"; holder = "done"; needsPerson = false;
          } else if (job.check.status === "waiting") {
            stage = "preview"; holder = "person"; needsPerson = true; askLabel = "Check the rough preview";
          } else if (job.check.status === "approved" && !done("voice")) {
            stage = "record"; holder = "person"; needsPerson = true; askLabel = "Record your voiceover";
          } else if (done("final") && !done("handoff")) {
            stage = "review"; holder = "person"; needsPerson = true; askLabel = "Approve final video before sending to antro";
          } else {
            const map: Record<string, string> = { research: "research", script: "script", clips: "assemble", rough: "preview", voice: "record", final: "assemble", handoff: "handoff" };
            stage = (next && map[next.key]) || stage;
            holder = this.stale(p) ? "idle" : "agent";
            needsPerson = false;
          }
        }
      }

      cards.push({
        id: p.id, title: p.title, brand: p.brand, format: p.format, language: p.language,
        stage, holder, needsPerson, ...(askLabel ? { askLabel } : {}),
        poster: poster.file ? `poster.jpg` : undefined, durationMs: poster.durationMs,
        score: last ? Number(last.weighted) : undefined, verdict: last?.verdict, notes: v.notes,
        updatedAt: p.events.at(-1)?.at,
      });
    }
    const columns = this.s.config.stages.map((st) => ({ name: st.name, title: st.title }));
    return { columns, cards };
  }

  /** No helper activity for an hour: do not claim a helper is working. */
  private stale(p: Project): boolean {
    const last = p.events.at(-1)?.at ?? p.createdAt;
    return this.s.clock.now().getTime() - new Date(last).getTime() > 3_600_000;
  }

  async projectStatus(id: string): Promise<ProjectView> {
    return this.view(await this.s.projects.get(id));
  }

  async advance(id: string, note?: string): Promise<ProjectView> {
    await this.recordAgreement(id, "approved");
    await this.s.projects.advance(id, this.actor, note);
    return this.projectStatus(id);
  }

  async sendBack(id: string, stage: string, note: string): Promise<ProjectView> {
    await this.guard(id);
    await this.recordAgreement(id, "sent_back");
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

  // ------------------------------------------------------------ antro link (S4)

  antroStatus() {
    return this.s.antro.status();
  }

  /** What a hand off would send, with its checks. Sends nothing. */
  async handoffPlan(id: string) {
    return (await this.s.antro.handoff(id, this.actor, { dryRun: true })).plan;
  }

  /** Create or update the antro draft and submit its posts; antro's release rules take over. */
  async handoff(id: string) {
    await this.guard(id);
    const { plan, record } = await this.s.antro.handoff(id, this.actor);
    return { contentId: record!.contentId, posts: record!.posts, checks: plan.checks };
  }

  /** Read back handed-off posts: published, vetoed (back to Review), the person's edits, failed. */
  antroSync(id?: string) {
    return this.s.antro.sync(id);
  }

  async antroRecord(id: string) {
    return this.s.antro.record(id);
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
    const results = checkScript(script, loadFormat(this.s.config.libraryDir, p.format === "carousel" ? "short" : p.format), p.language);
    return { results, pass: !results.some((r) => !r.pass && r.severity === "block"), estimatedSeconds: Math.round(estimateMs(script, p.language) / 1000) };
  }

  /** Writes recording.md (voiceover and shot list) and recording.html (a teleprompter). */
  async recordSheet(id: string): Promise<{ markdown: string; html: string }> {
    const p = await this.guard(id);
    const text = await this.s.docs.read(id, "script");
    if (!text) throw new ProjectError("no_script", "no script.md yet");
    const sheet = recordingSheet(p.title, parseScript(text), p.language);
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

  /** File names of the voice recording and game clips in the project. */
  async mediaList(id: string): Promise<{ voice?: string; captures: string[] }> {
    await this.s.projects.get(id);
    const m = await this.s.production.rawMedia(id);
    return { voice: m.voice && path.basename(m.voice), captures: m.captures.map((c) => path.basename(c)) };
  }

  // ------------------------------------------------------------ voiceover takes

  private async voiceScriptLines(id: string): Promise<VoiceLine[]> {
    const text = await this.s.docs.read(id, "script");
    return text ? voiceLines(parseScript(text)) : [];
  }

  /** The script's voiceover lines with every take recorded so far. */
  async voiceState(id: string) {
    await this.s.projects.get(id);
    return this.s.voice.state(id, await this.voiceScriptLines(id));
  }

  /** Keep a recording as the newest take of a script line (0 = the whole script) and pick it. */
  async voiceTakeAdd(id: string, line: number, file: string) {
    await this.guard(id);
    const lines = await this.voiceScriptLines(id);
    const l = line === 0 ? { n: 0, beat: "Whole script", text: lines.map((x) => x.text).join(" ") } : lines.find((x) => x.n === line);
    if (!l) throw new ProjectError("no_such_line", `the script has no voiceover line ${line}`);
    const take = await this.s.voice.add(id, l, file);
    return { take, state: await this.s.voice.state(id, lines) };
  }

  async voicePick(id: string, line: number, take: number) {
    await this.guard(id);
    await this.s.voice.pick(id, line, take);
    return this.voiceState(id);
  }

  async voiceDiscard(id: string, line: number, take: number) {
    await this.guard(id);
    await this.s.voice.discard(id, line, take);
    return this.voiceState(id);
  }

  /** Join the picked takes into the project's voice file (replaces the old one and the transcript). */
  async voiceBuild(id: string) {
    await this.guard(id);
    const dir = await fs.mkdtemp(path.join(tmpdir(), "studio-voice-"));
    try {
      const built = await this.s.voice.build(id, await this.voiceScriptLines(id), path.join(dir, "voice.wav"));
      await this.s.production.addMedia(id, [built.file], "voice");
      await this.s.projects.recordEvent(id, { actor: this.actor, verb: "recorded voiceover", note: `${Math.round(built.durationMs / 1000)} s` });
      const job = await readJob(this.s.projects.folder(id));
      if (job) { markStep(job, "voice", "done", this.s.clock.now()); await writeJob(this.s.projects.folder(id), job); }
      return { durationMs: built.durationMs };
    } catch (e: any) {
      if (/no takes picked|take is missing/.test(String(e?.message))) throw new ProjectError("no_takes", e.message);
      throw e;
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  // ------------------------------------------------------------ narrators (VoiceStudio)

  /** Is VoiceStudio up? Never throws: the page shows the message. */
  async voiceStudioStatus(): Promise<{ running: boolean; message: string; url: string }> {
    const url = this.s.config.voiceStudio.url;
    try {
      await this.s.voiceStudio.health();
      return { running: true, message: "VoiceStudio is running.", url };
    } catch (e: any) {
      return { running: false, message: String(e?.message ?? e), url };
    }
  }

  /** Starts VoiceStudio unless it is already up or already starting. Returns at once; the page re-checks the status. */
  async voiceStudioStart(): Promise<{ running: boolean; starting: boolean; message: string; url: string }> {
    const state = voiceProcState(this.s);
    const recent = state.starting && Date.now() - state.startedAt < STARTING_WINDOW_MS;
    // Claim the start before the first await, so two quick calls cannot both spawn.
    if (!recent) { state.starting = true; state.startedAt = Date.now(); }
    const st = await this.voiceStudioStatus();
    if (st.running) { state.starting = false; return { ...st, starting: false }; }
    if (recent) return { ...st, running: false, starting: true, message: "VoiceStudio is already starting. The first start takes about a minute." };
    try {
      state.pid = this.procs.spawnStart({ script: START_SCRIPT, dir: this.s.config.voiceStudio.dir, logFile: path.join(this.s.config.home, "runtime", "voicestudio.log") });
    } catch (e: any) {
      state.starting = false;
      throw new ProjectError("voicestudio_start_failed", `Could not start VoiceStudio: ${String(e?.message ?? e)}`);
    }
    return { running: false, starting: true, message: "Starting VoiceStudio. The first start takes about a minute.", url: st.url };
  }

  /** Stops VoiceStudio: whatever listens on its port, and the process this studio started. Nothing else is touched. */
  async voiceStudioStop(): Promise<{ stopped: boolean; message: string }> {
    const state = voiceProcState(this.s);
    const port = Number(new URL(this.s.config.voiceStudio.url).port) || 80;
    const pids = new Set<number>(await this.procs.listeningPids(port));
    // The spawned wrapper's PID is only trusted while its start is recent: after that Windows may have reused it.
    if (state.pid && state.starting && Date.now() - state.startedAt < STARTING_WINDOW_MS) pids.add(state.pid);
    state.starting = false;
    state.pid = undefined;
    if (!pids.size) return { stopped: false, message: "VoiceStudio wasn't running." };
    for (const pid of pids) await this.procs.killTree(pid);
    return { stopped: true, message: "VoiceStudio stopped." };
  }

  async narratorList() {
    return this.s.narrators.list();
  }

  /** Makes a narrator from one of the person's own takes (that take's audio and the words of its script line). */
  async narratorClone(projectId: string, i: { name: string; line: number; take: number }): Promise<Narrator> {
    this.personOnly("make a narrator from a voice");
    const name = String(i.name ?? "").trim();
    if (!name) throw new ProjectError("bad_narrator", "give the narrator a name");
    const p = await this.s.projects.get(projectId);
    const lines = await this.voiceScriptLines(projectId);
    const st = await this.s.voice.state(projectId, lines);
    const line = i.line === 0 ? st.whole : st.lines.find((l) => l.n === i.line);
    if (!line) throw new ProjectError("no_such_line", `the script has no voiceover line ${i.line}`);
    if (!line.takes.some((t) => t.k === i.take)) throw new ProjectError("no_such_take", `line ${i.line} has no take ${i.take}`);
    const language = voiceStudioLanguage(p.language);
    const profile = await this.s.voiceStudio.createClone({ name, language, refText: line.text, refFile: this.s.voice.takeFile(projectId, i.line, i.take) });
    return this.s.narrators.add({ name, profileId: profile.id, language });
  }

  /** Removes a narrator here and, if VoiceStudio is up, its voice there. Takes already made stay. */
  async narratorRemove(id: string) {
    this.personOnly("remove a narrator");
    const n = await this.s.narrators.remove(id);
    let note: string | undefined;
    try {
      await this.s.voiceStudio.deleteProfile(n.profileId);
    } catch {
      note = "The voice is still stored in VoiceStudio because it could not be reached.";
    }
    return { removed: n, note, ...(await this.s.narrators.list()) };
  }

  async narratorDefault(id: string | undefined) {
    this.personOnly("choose the default narrator");
    return this.s.narrators.setDefault(id);
  }

  private static synthesizing = new Set<string>();

  /**
   * Speaks script lines in a narrator's voice. Each result becomes the line's newest, picked take, so
   * calling this again for chosen lines with another narrator switches narrators line by line.
   */
  async voiceSynthesize(id: string, o: { narrator?: string; lines?: number[] }) {
    await this.guard(id);
    const narrator = o.narrator ? await this.s.narrators.get(o.narrator) : await this.defaultNarrator();
    const all = await this.voiceScriptLines(id);
    if (!all.length) throw new ProjectError("no_script", "this project has no script lines to speak yet");
    const wanted = o.lines?.length ? [...new Set(o.lines)].sort((a, b) => a - b) : all.map((l) => l.n);
    const targets = wanted.map((n) => {
      const l = all.find((x) => x.n === n);
      if (!l) throw new ProjectError("no_such_line", `the script has no voiceover line ${n}`);
      return l;
    });
    if (StudioApi.synthesizing.has(id)) throw new ProjectError("busy", "this video's voiceover is already being generated. Wait for it to finish.");
    StudioApi.synthesizing.add(id);
    const done: { line: number; take: number }[] = [];
    const failed: { line: number; error: string }[] = [];
    const dir = await fs.mkdtemp(path.join(tmpdir(), "studio-synth-"));
    try {
      await this.s.voiceStudio.health();
      await this.busy(`voiceover ${id}`, async () => {
        for (const l of targets) {
          try {
            const wav = await this.s.voiceStudio.speak({ text: l.text, profileId: narrator.profileId });
            const file = path.join(dir, `line-${l.n}.wav`);
            await fs.writeFile(file, wav);
            const take = await this.s.voice.add(id, l, file);
            done.push({ line: l.n, take: take.k });
          } catch (e: any) {
            failed.push({ line: l.n, error: String(e?.message ?? e) });
          }
        }
      });
    } finally {
      StudioApi.synthesizing.delete(id);
      await fs.rm(dir, { recursive: true, force: true });
    }
    if (done.length) {
      await this.s.projects.recordEvent(id, { actor: this.actor, verb: `generated voiceover with ${narrator.name}`, note: `line${done.length > 1 ? "s" : ""} ${done.map((d) => d.line).join(", ")}` });
    }
    return { narrator, done, failed, state: await this.s.voice.state(id, all) };
  }

  private async defaultNarrator(): Promise<Narrator> {
    const { defaultId } = await this.s.narrators.list();
    if (!defaultId) throw new ProjectError("no_narrator", "choose a narrator first (studio narrator list shows them)");
    return this.s.narrators.get(defaultId);
  }

  async transcribe(id: string): Promise<{ words: number; file: string }> {
    await this.guard(id);
    const words = await this.busy(`transcribe ${id}`, () => this.s.production.transcribe(id));
    return { words: words.length, file: path.join(this.s.projects.folder(id), "transcript.json") };
  }

  /** Defaults come from script.md: its hook becomes the title text, its style the style. */
  /** The words to show when a timeline has no music, or undefined when it is fine (or the person chose no music). */
  private musicWarning(t: Timeline, o: AssembleOptions): string | undefined {
    if (o.noMusic || t.music.length > 0) return undefined;
    return "No music was added: the library has no track with a publishable licence. Set a track's licence in Library (Licence), then build again.";
  }

  private async withWarnings(id: string, t: Timeline, o: AssembleOptions): Promise<Timeline & { warnings: string[] }> {
    const w = this.musicWarning(t, o);
    if (w) await this.s.projects.recordEvent(id, { actor: this.actor, verb: "warning", note: w });
    return Object.assign(t, { warnings: w ? [w] : [] });
  }

  async assemble(id: string, o: AssembleOptions = {}): Promise<Timeline & { warnings: string[] }> {
    await this.guard(id);
    const text = await this.s.docs.read(id, "script");
    const script = text ? parseScript(text) : undefined;
    const pickedHook = await this.s.taste.picked(id, "hook");
    return this.withWarnings(id, await this.s.production.assemble(id, { ...o, title: o.title ?? pickedHook ?? script?.hook, style: o.style ?? script?.style }), o);
  }

  /** The rough cut before the voice exists (silent scratch voice timed from script.md). Cuts, captions, music and the title are done; only the real voice is missing. */
  async assembleRough(id: string, o: AssembleOptions = {}): Promise<Timeline & { warnings: string[] }> {
    await this.guard(id);
    const lines = await this.voiceScriptLines(id);
    const text = await this.s.docs.read(id, "script");
    const script = text ? parseScript(text) : undefined;
    const pickedHook = await this.s.taste.picked(id, "hook");
    return this.withWarnings(id, await this.s.production.assembleRough(id, lines.map((l) => l.text), { ...o, title: o.title ?? pickedHook ?? script?.hook, style: o.style ?? script?.style }), o);
  }

  isRough(id: string): Promise<boolean> {
    return this.s.production.isRough(id);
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

  // ------------------------------------------------------------ storyboard & non-destructive overrides

  private storyboards(): StoryboardStore {
    return new StoryboardStore((id) => this.s.projects.folder(id));
  }

  async storyboardGet(id: string): Promise<Storyboard> {
    const p = await this.s.projects.get(id);
    const existing = await this.storyboards().readStoryboard(id);
    if (existing) return existing;
    return createEmptyStoryboard(id, p.format === "long" ? "long" : "short", this.s.clock.now().toISOString());
  }

  async storyboardPut(id: string, sb: Storyboard): Promise<{ file: string; scenes: number; shots: number }> {
    await this.guard(id);
    const now = this.s.clock.now().toISOString();
    const file = await this.storyboards().writeStoryboard(id, { ...sb, project: id, updatedAt: now });
    const shots = sb.scenes.reduce((acc, sc) => acc + sc.shots.length, 0);
    return { file, scenes: sb.scenes.length, shots };
  }

  async overridesGet(id: string): Promise<TimelineOverrides> {
    await this.s.projects.get(id);
    return this.storyboards().readOverrides(id, this.s.clock.now().toISOString());
  }

  async overrideSetShot(
    id: string,
    shotId: string,
    patch: Partial<Omit<ShotOverride, "shotId">>,
  ): Promise<{ file: string; override: ShotOverride }> {
    await this.guard(id);
    const now = this.s.clock.now().toISOString();
    const cur = await this.storyboards().readOverrides(id, now);
    const next = mergeShotOverride(cur, shotId, patch, now);
    const file = await this.storyboards().writeOverrides(id, next);
    return { file, override: next.shots[shotId] };
  }

  async screeningNoteAdd(
    id: string,
    shotId: string,
    note: { atMs: number; bbox?: [number, number, number, number]; text: string },
  ): Promise<{ file: string; note: ScreeningNote }> {
    await this.guard(id);
    const nowDate = this.s.clock.now();
    const now = nowDate.toISOString();
    const cur = await this.storyboards().readOverrides(id, now);
    const full: ScreeningNote = {
      id: `note_${nowDate.getTime().toString(36)}`,
      atMs: note.atMs,
      ...(note.bbox ? { bbox: note.bbox } : {}),
      text: note.text,
      author: this.actor,
      createdAt: now,
    };
    const next = addScreeningNote(cur, shotId, full, now);
    const file = await this.storyboards().writeOverrides(id, next);
    return { file, note: full };
  }

  /** Compile storyboard.json + non-destructive overrides.json -> timeline.json. */
  async storyboardCompile(id: string, o: { style?: string; title?: string } = {}): Promise<Timeline> {
    await this.guard(id);
    const p = await this.s.projects.get(id);
    const sb = await this.storyboards().readStoryboard(id);
    if (!sb) throw new ProjectError("no_storyboard", `no storyboard.json for project ${id}`);
    const overrides = await this.storyboards().readOverrides(id, this.s.clock.now().toISOString());
    const format = loadFormat(this.s.config.libraryDir, sb.format);
    const style = loadStyle(this.s.config.libraryDir, o.style ?? p.style ?? "devlog-punchy");
    const timeline = compileStoryboardToTimeline({
      storyboard: sb,
      overrides,
      format,
      style: renderStyle(style, format, p.language),
      title: o.title,
      titleDurationMs: style.title.durationMs,
    });
    const file = path.join(this.s.projects.folder(id), "timeline.json");
    await fs.writeFile(`${file}.tmp`, JSON.stringify(timeline, null, 2) + "\n", "utf8");
    await fs.rename(`${file}.tmp`, file);
    return timeline;
  }

  /** Render one `kind: "entro"` shot via Entro.Video and update storyboard.json (leaving overrides.json intact). */
  async shotRenderEntro(id: string, shotId: string, o: { backend?: "auto" | "webgpu" | "null" } = {}): Promise<{ shotId: string; src: string; outputPath: string }> {
    await this.guard(id);
    const sb = await this.storyboards().readStoryboard(id);
    if (!sb) throw new ProjectError("no_storyboard", `no storyboard.json for project ${id}`);
    const shot = sb.scenes.flatMap((sc) => sc.shots).find((sh) => sh.id === shotId);
    if (!shot) throw new ProjectError("not_found", `no shot ${shotId} in storyboard`);
    const format = loadFormat(this.s.config.libraryDir, sb.format);
    const cfg = defaultProvidersConfig().entro;
    const provider = new EntroShotProvider({ ...cfg, ...(o.backend ? { backend: o.backend } : {}) });
    const res = await provider.renderShot(shot, {
      projectId: id,
      projectDir: this.s.projects.folder(id),
      shotDir: this.storyboards().shotDir(id, shotId),
      width: format.width,
      height: format.height,
      fps: format.fps,
    });
    shot.source = { ...shot.source, kind: "entro", src: res.src };
    shot.status = "ready";
    await this.storyboards().writeStoryboard(id, { ...sb, updatedAt: this.s.clock.now().toISOString() });
    return { shotId, src: res.src, outputPath: res.outputPath };
  }

  /** Export timeline.json to a CMX 3600 EDL file for DaVinci Resolve / Premiere Pro. */
  async storyboardExportEdl(id: string): Promise<{ file: string; events: number }> {
    const t = await this.timelineGet(id);
    const edl = exportTimelineToEdl(t);
    const file = path.join(this.s.projects.folder(id), "renders", `${id}.edl`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(`${file}.tmp`, edl, "utf8");
    await fs.rename(`${file}.tmp`, file);
    return { file, events: t.video.length };
  }

  /** Run local Qwen4 (or configured OpenAI-compatible VLM) layout critique on a rendered keyframe PNG inside studio dirs. */
  async vlmCritiqueFrame(imagePath: string, rubricPrompt: string): Promise<FrameCritique> {
    const ext = path.extname(imagePath).toLowerCase();
    if (![".png", ".jpg", ".jpeg", ".webp"].includes(ext)) {
      throw new ProjectError("bad_path", "vlm_critique_frame only accepts .png, .jpg, .jpeg, or .webp files");
    }
    const resolved = path.resolve(imagePath);
    const allowedRoots = [this.s.config.projectsDir, this.s.config.libraryDir, defaultProvidersConfig().entro.repoDir]
      .filter(Boolean)
      .map((r) => path.resolve(r));
    if (!allowedRoots.some((root) => resolved.startsWith(root + path.sep))) {
      throw new ProjectError("bad_path", "imagePath must live inside the studio projects/library directory or ENTRO_REPO_DIR");
    }
    const cfg = defaultProvidersConfig().llm;
    const vlm = new OpenAiCompatProvider(cfg);
    return vlm.critiqueFrame(resolved, rubricPrompt);
  }

  /** Everything the video page shows: shots with frames, lanes, caption lines, waveform, checks, edit history. */
  async cockpit(id: string): Promise<Cockpit> {
    await this.s.projects.get(id);
    return buildCockpit(this.s, id);
  }

  /**
   * One simple edit of the cut (trim, drop, move a shot; fix captions; volumes; SFX; swap music).
   * The timeline it replaces is kept so `timelineUndo` can bring it back, and the edit is logged
   * with who made it. The caller then renders a preview (the web page does this by itself).
   */
  async timelineEdit(id: string, op: EditOp | { op: "musicSwap"; index: number; assetId: string; src?: string }): Promise<{ label: string; timeline: Timeline }> {
    await this.guard(id);
    let full = op as EditOp;
    if (op.op === "musicSwap" && !op.src) {
      const a = await this.s.library.get(String(op.assetId));
      if (!a || a.kind !== "music") throw new ProjectError("bad_edit", `${op.assetId} is not a music track in the library`);
      full = { op: "musicSwap", index: op.index, assetId: a.id, src: `library/${a.file}` };
    }
    const before = await this.s.production.timeline(id);
    let res;
    try {
      res = applyOp(before, full);
    } catch (e) {
      if (e instanceof EditError) throw new ProjectError("bad_edit", e.message);
      throw e;
    }
    await this.timelinePut(id, res.timeline);
    await recordEdit(this.s.projects.folder(id), before, { at: this.s.clock.now().toISOString(), actor: this.actor, label: res.label, op: full });
    await this.s.projects.recordEvent(id, { actor: this.actor, verb: "edited", note: res.label });
    return { label: res.label, timeline: res.timeline };
  }

  /** Take back the newest edit that is still in place. */
  async timelineUndo(id: string): Promise<{ label: string; timeline: Timeline }> {
    await this.guard(id);
    const folder = this.s.projects.folder(id);
    const last = await lastEdit(folder);
    if (!last) throw new ProjectError("nothing_to_undo", "there is nothing to undo");
    await this.timelinePut(id, last.before);
    await markUndone(folder, last.entry.n);
    await this.s.projects.recordEvent(id, { actor: this.actor, verb: "undid an edit", note: last.entry.label });
    return { label: last.entry.label, timeline: last.before };
  }

  timelineEdits(id: string) {
    return readLog(this.s.projects.folder(id));
  }

  /** A passing preview render while the project is at Preview finishes that stage. */
  async render(id: string, quality: "preview" | "final", onProgress?: (f: number) => void) {
    await this.guard(id);
    const res = await this.busy(`render ${id}`, () => this.s.production.render(id, quality, onProgress));
    const p = await this.s.projects.get(id);
    const cur = this.s.projects.current(p);
    if (quality === "preview" && res.report.pass && cur?.name === "preview" && cur.status === "active") {
      await this.s.projects.advance(id, "studio", "preview rendered and checks passed");
    }
    return res;
  }

  /**
   * Adopt an MP4 rendered outside the studio (e.g. Remotion) as the project's preview:
   * copies it to renders/preview.mp4, records preview.source.json (and optional preview.script.md),
   * runs output checks, and advances Preview if checks pass.
   */
  async adoptRender(id: string, file: string, o: { script?: string } = {}) {
    await this.guard(id);
    const src = path.resolve(file);
    if (path.extname(src).toLowerCase() !== ".mp4") {
      throw new ProjectError("bad_file", `preview must be an .mp4 file: ${file}`);
    }
    const stat = await fs.stat(src).catch(() => undefined);
    if (!stat?.isFile()) {
      throw new ProjectError("bad_file", `file not found: ${file}`);
    }
    const rendersDir = path.join(this.s.projects.folder(id), "renders");
    const dest = path.join(rendersDir, "preview.mp4");
    const sourceFile = path.join(rendersDir, "preview.source.json");
    const scriptFile = path.join(rendersDir, "preview.script.md");
    const hasScript = o.script !== undefined;

    const report = await this.busy(`adopt ${id}`, async () => {
      await fs.mkdir(rendersDir, { recursive: true });
      const sameFile = process.platform === "win32"
        ? path.resolve(dest).toLowerCase() === src.toLowerCase()
        : path.resolve(dest) === src;
      if (!sameFile) await fs.copyFile(src, dest);
      const source = {
        from: src,
        at: this.s.clock.now().toISOString(),
        by: this.actor,
        script: hasScript,
      };
      await fs.writeFile(`${sourceFile}.tmp`, JSON.stringify(source, null, 2) + "\n", "utf8");
      await fs.rename(`${sourceFile}.tmp`, sourceFile);
      if (hasScript) {
        await fs.writeFile(scriptFile, o.script!, "utf8");
      } else {
        await fs.rm(scriptFile, { force: true });
      }
      return this.s.production.checkAdoptedPreview(id);
    });

    await this.s.projects.recordEvent(id, { actor: this.actor, verb: "adopted a preview", note: path.basename(src) });
    const p = await this.s.projects.get(id);
    const cur = this.s.projects.current(p);
    if (report.pass && cur?.name === "preview" && cur.status === "active") {
      await this.s.projects.advance(id, "studio", "external preview adopted and checks passed");
    }
    return { file: dest, report };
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


  // ------------------------------------------------------------ pictures of the library

  private readonly visualJobs = limiter(3);

  private get visualDir(): string {
    return path.join(path.dirname(this.s.config.indexFile), "visual");
  }

  /**
   * What an asset looks or sounds like: a thumbnail (a real frame, a reference's still) and, for
   * audio, waveform peaks 0..1. Made once with ffmpeg and cached next to the library index.
   * Thumbnail paths are relative to the library folder.
   */
  async libVisual(id: string, buckets = 96): Promise<AssetVisual> {
    const a = await this.libShow(id);
    const lib = this.s.config.libraryDir;
    const safe = a.id.replace(/[^\w.-]/g, "_");
    const out: AssetVisual = { id: a.id, kind: a.kind, stills: await this.stillsOf(a) };
    const abs = path.join(lib, a.file);
    if (["music", "sfx", "voice"].includes(a.kind)) {
      out.peaks = await this.visualJobs(() => ensurePeaks(this.s.config.ffmpeg, abs, buckets, path.join(this.visualDir, `${safe}.${buckets}.peaks.json`)));
    } else if (/\.(mp4|mov|webm|mkv|m4v|png|jpe?g|webp|gif)$/i.test(a.file)) {
      const t = await this.visualJobs(() => ensureThumb(this.s.config.ffmpeg, abs, path.join(this.visualDir, `${safe}.jpg`), Math.min(1, (a.probe.durationMs ?? 2000) / 4000)));
      if (t) out.thumb = path.relative(lib, t).split(path.sep).join("/");
    }
    out.thumb ??= out.stills[0];
    return out;
  }

  /** Stills of a reference, or the stills of the references behind a hook or style. */
  private async stillsOf(a: Asset, depth = 0): Promise<string[]> {
    const d = (a.data ?? {}) as { media?: unknown; examples?: unknown; members?: unknown };
    const own = Array.isArray(d.media) ? d.media.map(String) : [];
    if (own.length || depth > 0) return own;
    const refs = [...(Array.isArray(d.examples) ? d.examples : []), ...(Array.isArray(d.members) ? d.members : [])].map(String);
    const out: string[] = [];
    for (const r of refs.slice(0, 4)) {
      const ra = await this.s.library.get(r);
      if (ra) out.push(...(await this.stillsOf(ra, depth + 1)).slice(0, 2));
    }
    return out;
  }

  // ------------------------------------------------------------ taste (stage 8)

  rubricGet(brand: string, format: string) {
    return loadRubric(this.s.config.libraryDir, brand, format);
  }

  rubricList() {
    return listRubrics(this.s.config.libraryDir);
  }

  /**
   * Build the review pack for the judge from the latest render (spec 5.2). The project should be
   * at Review with a passing preview; the pack lands in review/pack/.
   */
  reviewPack(id: string) {
    return this.busy(`review pack ${id}`, () => this.reviewPackNow(id));
  }

  private async reviewPackNow(id: string) {
    const p = await this.s.projects.get(id);
    const folder = this.s.projects.folder(id);
    const video = ["renders/preview.mp4", "renders/final.mp4"].map((f) => path.join(folder, f)).find((f) => existsSync(f));
    if (!video) throw new ProjectError("no_render", "render a preview first");
    let timeline: Timeline | undefined;
    try {
      timeline = await this.s.production.timeline(id);
    } catch (e: any) {
      if (!(await this.s.production.adoptedPreview(id)) || !/no timeline yet/.test(String(e?.message))) throw e;
    }
    const rubric = loadRubric(this.s.config.libraryDir, p.brand, p.format);
    const previous = await this.reviewsThisCycle(p);
    const checks = await readJson<{ pass: boolean; results: any[] }>(path.join(folder, "checks.json"));
    const previewScript = path.join(folder, "renders", "preview.script.md");
    const scriptText = existsSync(previewScript)
      ? await fs.readFile(previewScript, "utf8")
      : await this.s.docs.read(id, "script");
    return buildReviewPack({
      project: { id, title: p.title, brand: p.brand, format: p.format, language: p.language },
      round: previous.length + 1,
      maxRounds: this.s.config.maxReviseRounds,
      video,
      timeline,
      rubric,
      checks,
      scriptText,
      references: await this.closestReferences(p),
      picks: (await this.s.taste.picks(p.brand, 10)).map(({ topic, chosen, rejected, reason }) => ({ topic, chosen, rejected, reason })),
      lessons: await this.s.taste.lessons(p.brand),
      previous,
      outDir: path.join(folder, "review", "pack"),
      ffmpeg: this.s.config.ffmpeg,
      ffprobe: this.s.config.ffprobe,
    });
  }

  /**
   * The judge's verdict, checked against the rubric (see settleReview), saved as review.json, then acted on:
   * pass finishes Review (the brand's gate may pause it for the person), revise sends the project
   * back to the earliest stage the fixes name, ask_person stops it for the person.
   */
  async reviewSubmit(id: string, input: JudgeInput, by = "agent:judge"): Promise<{ review: Review; project: ProjectView }> {
    const p = await this.guard(id);
    const cur = this.s.projects.current(p);
    if (cur?.name !== "review") throw new ProjectError("not_at_review", `project is at ${cur?.name ?? "the end"}, not review`);
    const folder = this.s.projects.folder(id);
    const checks = await readJson<{ pass: boolean }>(path.join(folder, "checks.json"));
    const previous = await this.reviewsThisCycle(p);
    const review = settleReview(input, loadRubric(this.s.config.libraryDir, p.brand, p.format), {
      round: previous.length + 1,
      maxRounds: this.s.config.maxReviseRounds,
      hardChecksPass: checks?.pass ?? false,
      by,
      at: this.s.clock.now().toISOString(),
    });
    const all = await this.reviews(id);
    await fs.mkdir(path.join(folder, "review"), { recursive: true });
    await fs.writeFile(path.join(folder, "review", `${String(all.length + 1).padStart(2, "0")}.json`), JSON.stringify(review, null, 2) + "\n", "utf8");
    await fs.writeFile(path.join(folder, "review.json"), JSON.stringify(review, null, 2) + "\n", "utf8");

    const head = `judge round ${review.round}: ${review.verdict}, ${review.weighted}/5`;
    if (review.verdict === "pass") {
      await this.s.projects.advance(id, by, `${head}. ${review.summary}`);
    } else if (review.verdict === "revise") {
      const order = ["script", "record", "assemble"] as const;
      const stage = order.find((st) => review.fixes.some((f) => f.stage === st)) ?? "assemble";
      const fixes = [...review.fixes].sort((a, b) => a.priority - b.priority).map((f) => `[P${f.priority}${f.atS != null ? ` @${f.atS}s` : ""}] ${f.fix}`).join(" ");
      await this.s.projects.sendBack(id, stage, by, `${head}. ${fixes}`);
    } else {
      await this.s.projects.requestPerson(id, by, `${head}. ${review.summary}`);
    }
    return { review, project: await this.projectStatus(id) };
  }

  /** Tests swap this for a fake agy. */
  videoRunner?: Runner;

  /**
   * A judge that watches the real preview (and hears it) through the Antigravity CLI, then submits
   * its review exactly like the stills judge. If it can't run, nothing changes and the stills judge
   * (the studio-judge agent) can still review the project.
   */
  async reviewWatch(id: string): Promise<{ review: Review; project: ProjectView }> {
    const cfg = this.s.config.videoJudge;
    if (!cfg.enabled) throw new ProjectError("video_judge_off", "The video judge is switched off in studio.yaml (videoJudge.enabled).");
    const pack = await this.reviewPack(id);
    const p = await this.s.projects.get(id);
    const folder = this.s.projects.folder(id);
    const video = ["renders/preview.mp4", "renders/final.mp4"].map((f) => path.join(folder, f)).find((f) => existsSync(f));
    if (!video) throw new ProjectError("no_render", "render a preview first");
    let input: JudgeInput;
    try {
      const shown = await videoForJudge(video, pack.dir, this.s.config.ffmpeg, this.s.config.ffprobe);
      input = await judgeWithVideo({ bin: cfg.bin, model: cfg.model, timeoutMs: cfg.timeoutMinutes * 60_000 }, { packIndex: pack.index, video: shown, rubricName: `${p.brand}-${p.format}`, cwd: folder }, this.videoRunner);
    } catch (e) {
      throw new ProjectError("video_judge_failed", `${(e as Error).message}. The stills judge can still review this video.`);
    }
    return this.reviewSubmit(id, input, `agent:${cfg.model}`);
  }

  async reviews(id: string): Promise<Review[]> {
    const dir = path.join(this.s.projects.folder(id), "review");
    const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => /^\d+\.json$/.test(n)).sort();
    return Promise.all(names.map(async (n) => JSON.parse(await fs.readFile(path.join(dir, n), "utf8")) as Review));
  }

  async abCreate(id: string, c: { topic: string; question: string; options: { label: string; value: string }[] }) {
    await this.guard(id);
    return this.s.taste.abCreate(id, c, this.actor);
  }

  abList(id: string) {
    return this.s.taste.abList(id);
  }

  async abPick(id: string, n: number, key: string, reason?: string) {
    this.personOnly("make an A/B pick");
    const p = await this.s.projects.get(id);
    return this.s.taste.abPick(id, p.brand, n, key, reason);
  }


  /**
   * Taste as pictures: per brand how often the judge agreed with the person (with a trend line),
   * the judge's average score per rubric criterion, scores over time, and the person's recent A/B picks
   * with a picture of what was chosen and what was passed over.
   */
  async tasteOverview(brand?: string): Promise<TasteOverview> {
    const stats = await this.tasteStats();
    const log = await this.s.taste.agreementLog(brand);
    const brands = brand ? [brand] : [...new Set(log.map((r) => r.brand))].sort();
    const agreement = brands.map((b) => {
      const xs = log.filter((r) => r.brand === b);
      const trend = xs.map((_, i) => { const w = xs.slice(Math.max(0, i - 9), i + 1); return w.filter((r) => r.agreed).length / w.length; });
      const st = stats.find((s) => s.brand === b);
      return { brand: b, total: xs.length, agreed: xs.filter((r) => r.agreed).length, rate: st?.rate ?? null, last10Rate: st?.last10Rate ?? null, flag: !!st?.flag, trend };
    });
    const criteria = new Map<string, { sum: number; n: number }>();
    const scores: { at: string; weighted: number; brand: string }[] = [];
    for (const p of await this.s.projects.list()) {
      if (brand && p.brand !== brand) continue;
      const reviews = await this.reviews(p.id).catch(() => [] as Review[]);
      for (const r of reviews) {
        scores.push({ at: r.at, weighted: Number(r.weighted), brand: p.brand });
        for (const s of r.scores) { const c = criteria.get(s.criterion) ?? { sum: 0, n: 0 }; c.sum += s.score; c.n++; criteria.set(s.criterion, c); }
      }
    }
    scores.sort((x, y) => x.at.localeCompare(y.at));
    const titles = new Map<string, string>();
    for (const name of listRubrics(this.s.config.libraryDir)) {
      const [b, ...f] = name.split("-");
      try { for (const c of loadRubric(this.s.config.libraryDir, b, f.join("-")).criteria) titles.set(c.id, c.title); } catch { /* skip a broken rubric */ }
    }
    const picks = await Promise.all((await Promise.all((brand ? [brand] : Object.keys(this.s.config.brands)).map((b) => this.s.taste.picks(b, 8)))).flat()
      .sort((x, y) => y.at.localeCompare(x.at)).slice(0, 8).map(async (p) => ({
        ...p,
        poster: (await this.poster(p.project).catch((): PosterInfo => ({}))).file ? "poster.jpg" : undefined,
        chosenVisual: await this.pickVisual(p.chosen),
        rejectedVisual: await this.pickVisual(p.rejected[0]),
      })));
    return {
      agreement,
      criteria: [...criteria].map(([id, c]) => ({ id, title: titles.get(id) ?? id, average: c.sum / c.n, reviews: c.n })),
      scores: scores.slice(-30),
      picks,
    };
  }

  /** A picture for an A/B value when it names a library asset. */
  private async pickVisual(value?: string): Promise<string | undefined> {
    if (!value || !/^[a-z]{3}_[\w-]+$/.test(value)) return undefined;
    return (await this.libVisual(value).catch(() => undefined))?.thumb;
  }

  tasteStats() {
    return this.s.taste.agreement();
  }

  /** Raw material for the lessons file: hand edits, A/B picks, judge-person disagreements. */
  async tasteSignals(brand: string) {
    const projects = (await this.s.projects.list()).filter((p) => p.brand === brand).map((p) => p.id);
    return {
      handEdits: await this.s.taste.handEdits(projects),
      picks: await this.s.taste.picks(brand, 50),
      disagreements: await this.s.taste.disagreements(brand, 20),
      lessonsFile: this.s.taste.lessonsFile(brand),
      lessons: (await this.s.taste.lessons(brand)) ?? null,
    };
  }

  lessonsGet(brand: string) {
    return this.s.taste.lessons(brand);
  }

  lessonsWrite(brand: string, text: string) {
    if (!this.s.config.brands[brand]) throw new ProjectError("unknown_brand", `unknown brand ${brand}`);
    return this.s.taste.writeLessons(brand, text);
  }

  /** The person's rubric edit: weights, must-reach scores, pass mark, wording. Bumps the version, keeps the old file. */
  rubricSave(name: string, patch: RubricPatch) {
    this.personOnly("edit a rubric");
    if (!this.rubricList().includes(name)) throw new ProjectError("unknown_rubric", `no rubric ${name}`);
    try {
      return saveRubric(this.s.config.libraryDir, name, patch);
    } catch (e) {
      throw new ProjectError("bad_rubric", (e as Error).message);
    }
  }

  rubricProposals() {
    return listProposals(this.s.config.libraryDir);
  }

  rubricProposalDismiss(file: string) {
    this.personOnly("remove a rubric proposal");
    try {
      dismissProposal(this.s.config.libraryDir, file);
    } catch (e) {
      throw new ProjectError("not_found", (e as Error).message);
    }
  }

  async rubricPropose(rubric: string, title: string, body: string) {
    if (!this.rubricList().includes(rubric)) throw new ProjectError("unknown_rubric", `no rubric ${rubric}`);
    return this.s.taste.proposeRubricChange(rubric, title, body, this.actor);
  }

  /** Reviews since the person last acted on the project: the revise rounds of this cycle. */
  private async reviewsThisCycle(p: Project): Promise<Review[]> {
    const lastPerson = p.events.filter((e) => isPerson(e.actor)).at(-1)?.at ?? "";
    return (await this.reviews(p.id)).filter((r) => r.at > lastPerson);
  }

  /** When the person acts on a project the judge reviewed, log whether they agreed (spec 5.3). */
  private async recordAgreement(id: string, action: "approved" | "sent_back"): Promise<void> {
    if (!this.person) return;
    const p = await this.s.projects.get(id);
    const cur = this.s.projects.current(p);
    if (cur?.name !== "review" || cur.status !== "awaiting_person") return;
    const last = (await this.reviews(id)).at(-1);
    if (!last || (cur.startedAt && last.at < cur.startedAt)) return;
    await this.s.taste.recordAgreement({ project: id, brand: p.brand, round: last.round, judge: last.verdict, person: action });
  }

  /** Up to 3 rated references closest to this project: brand fit, format and style facets. */
  private closestReferences(p: Project): Promise<PackReference[]> {
    return pickClosestReferences(this.s.library, this.s.config.libraryDir, p);
  }

  // ------------------------------------------------------------ offline blind eval

  evalAdd(input: { file?: string; url?: string; brand: string; source?: EvalSource; note?: string }): Promise<EvalItem> {
    return this.s.eval.add({ ...input, by: this.actor });
  }

  evalVariant(itemId: string, kind: VariantKind): Promise<EvalItem> {
    return this.busy(`eval variant ${itemId}`, () => this.s.eval.variant(itemId, kind, this.actor));
  }

  /** Eval items with booleans only (never returns label verdicts or judge results). */
  evalList(): Promise<EvalListEntry[]> {
    return this.s.eval.list();
  }

  evalPack(itemId: string) {
    return this.busy(`eval pack ${itemId}`, () => this.s.eval.pack(itemId));
  }

  async evalPackAll() {
    const entries = await this.s.eval.list();
    const out: { item: string; dir: string; index: string; frames: number }[] = [];
    for (const e of entries) {
      const r = await this.evalPack(e.id);
      out.push({ item: e.id, dir: r.dir, index: r.index, frames: r.frames.length });
    }
    return out;
  }

  async evalLabel(itemId: string, verdict: EvalVerdict, reason?: string): Promise<EvalLabel> {
    this.personOnly("label eval clips");
    return this.s.eval.label(itemId, verdict, reason, this.actor);
  }

  async evalUndoLabel(): Promise<EvalLabel | null> {
    this.personOnly("undo an eval label");
    return this.s.eval.undoLabel();
  }

  async evalNextToLabel(opts: { skip?: string[] } = {}): Promise<EvalNext> {
    this.personOnly("label eval clips");
    return this.s.eval.nextToLabel(opts);
  }

  evalJudgeSubmit(itemId: string, input: JudgeInput, by = "agent:eval-judge"): Promise<EvalJudgeRecord> {
    return this.s.eval.judgeSubmit(itemId, input, by);
  }

  /** Counts only (never returns label verdicts or judge results). */
  evalStatus(): Promise<EvalStatus> {
    return this.s.eval.status();
  }

  async evalClipPath(itemId: string): Promise<string> {
    await this.s.eval.get(itemId);
    return this.s.eval.clipPath(itemId);
  }

  // ------------------------------------------------------------ references

  refList(q: SearchQuery & { by?: string }) {
    const { by, ...rest } = q;
    const query = { kind: "reference" as const, limit: 500, ...rest };
    return by ? this.s.library.groupBy(by, query) : this.s.library.search(query);
  }


  /**
   * Style groups as clusters: each style with its member references, a strip of frames drawn from
   * them, and the facets most of the members share. References without a style come last.
   */
  async styleGroups(): Promise<StyleGroup[]> {
    const refs = await Promise.all(this.s.library.search({ kind: "reference", limit: 500 }).map((h) => this.s.library.get(h.id)));
    const members = refs.filter((r): r is Asset => !!r);
    const styles = await Promise.all(this.s.library.search({ kind: "style", limit: 200 }).map((h) => this.s.library.get(h.id)));
    const groups: StyleGroup[] = [];
    const used = new Set<string>();
    const build = (id: string, title: string, description: string | undefined, own: Asset[], styleFacets: Record<string, string[]>): StyleGroup => {
      const rated = own.map((m) => (m.data as { verdict?: { rating?: number } } | undefined)?.verdict?.rating).filter((x): x is number => typeof x === "number");
      const share: Record<string, string[]> = {};
      const counts = new Map<string, number>();
      for (const m of own) for (const [k, vs] of Object.entries(m.facets ?? {})) for (const v of vs) counts.set(`${k}\u0000${v}`, (counts.get(`${k}\u0000${v}`) ?? 0) + 1);
      for (const [key, n] of [...counts].sort((x, y) => y[1] - x[1])) {
        const [k, v] = key.split("\u0000");
        if (k === "style" || n < Math.max(1, Math.ceil(own.length / 2))) continue;
        (share[k] ??= []).push(v);
      }
      const frames = own.flatMap((m) => ((m.data as { media?: string[] } | undefined)?.media ?? []).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).slice(0, 3));
      return {
        id, title, description, count: own.length, avgRating: rated.length ? rated.reduce((x, y) => x + y, 0) / rated.length : undefined,
        facets: Object.keys(styleFacets).length ? styleFacets : share, frames: frames.slice(0, 12),
        members: own.map((m) => ({ id: m.id, title: m.title, rating: (m.data as { verdict?: { rating?: number } } | undefined)?.verdict?.rating, still: ((m.data as { media?: string[] } | undefined)?.media ?? [])[0] })),
      };
    };
    for (const st of styles) {
      if (!st) continue;
      const own = members.filter((m) => m.facets?.style?.includes(st.id));
      own.forEach((m) => used.add(m.id));
      const f = Object.fromEntries(Object.entries(st.facets ?? {}).filter(([k]) => k !== "style" && k !== "fit"));
      groups.push(build(st.id, st.title, st.description, own, f));
    }
    const loose = members.filter((m) => !used.has(m.id));
    if (loose.length) groups.push(build("", "Not in a style group yet", undefined, loose, {}));
    return groups;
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

  /** Download a post with our own downloader and break it down; the video is deleted after analysis. */
  refAddUrl(url: string, o: { title?: string; slug?: string; transcribe?: boolean } = {}) {
    return this.s.references.addUrl(url, this.s.config.downloader.dir, { ...o, addedBy: this.actor });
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
    if (p.cancelledAt) throw new ProjectError("cancelled", "this project was cancelled by the person");
    if (p.lockedBy) throw new ProjectError("locked", "the person has taken over this project");
    const cur = this.s.projects.current(p);
    // A Go project waits at "record" for the person's voice, but the helper still builds the rough preview meanwhile.
    if (cur?.status === "awaiting_person" && !(p.go && (cur.name === "record" || cur.name === "preview"))) {
      throw new ProjectError("awaiting_person", `project is waiting for the person at ${cur.name}; nothing changes until they act`);
    }
    return p;
  }

  private personOnly(what: string): void {
    if (!this.person) throw new ProjectError("person_only", `only the person can ${what}. Do it in the studio web page, or in a normal PowerShell window (not inside Claude's terminal, which counts as a helper)`);
  }

  private docName(doc: string): DocName {
    if (!isDocName(doc)) throw new ProjectError("unknown_doc", `unknown document ${doc}; one of ${Object.keys(DOCS).join(", ")}`);
    return doc;
  }
}


export interface AssetVisual { id: string; kind: AssetKind; thumb?: string; stills: string[]; peaks?: number[] }
export interface StyleGroup {
  id: string; title: string; description?: string; count: number; avgRating?: number;
  facets: Record<string, string[]>; frames: string[];
  members: { id: string; title: string; rating?: number; still?: string }[];
}
export interface TasteOverview {
  agreement: { brand: string; total: number; agreed: number; rate: number | null; last10Rate: number | null; flag: boolean; trend: number[] }[];
  criteria: { id: string; title: string; average: number; reviews: number }[];
  scores: { at: string; weighted: number; brand: string }[];
  picks: { at: string; project: string; brand: string; topic: string; chosen: string; rejected: string[]; reason?: string; poster?: string; chosenVisual?: string; rejectedVisual?: string }[];
}

export type { AssetKind };

async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

/** The language name VoiceStudio expects. */
function voiceStudioLanguage(l: string | undefined): string {
  return l === "es" ? "Spanish" : l === "zh-Hant" || l === "zh-Hans" ? "Chinese" : "English";
}
