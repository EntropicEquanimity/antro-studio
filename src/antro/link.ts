import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Config } from "../config/config.js";
import type { ProjectDocs } from "../docs/docs.js";
import type { Library } from "../library/library.js";
import type { Project, Projects } from "../projects/projects.js";
import { ProjectError } from "../projects/projects.js";
import type { TasteSignals } from "../taste/signals.js";
import type { Clock } from "../util/clock.js";
import { parseFrontMatter, withFrontMatter } from "../util/frontmatter.js";
import { checkPackage, parsePackage, postText, type PackageCheck, type PackageDoc } from "./package.js";
import { isPlatform, PLATFORMS } from "./platforms.js";
import type { Antro, AntroAccount, AntroBrand, AntroContent, ContentInput, Platform, PostState } from "./types.js";
import { AntroError, EDITABLE_STATES, LIVE_STATES } from "./types.js";

/** projects/<id>/antro.json: what the studio sent and the last states it saw. */
export interface AntroRecord {
  contentId: string;
  sourceRef: string;
  sentAt: string;
  syncedAt?: string;
  videoSha: string;
  posts: SentPost[];
}

export interface SentPost {
  id: string;
  accountId: string;
  platform: string;
  handle: string;
  state: PostState;
  /** What the studio last sent; a difference later is the person's edit in antro. */
  title?: string;
  caption?: string;
  autoApproveAt?: string;
  permalink?: string;
  error?: string;
  vetoNote?: string;
  problems?: string[];
}

export interface HandoffPlan {
  project: string;
  sourceRef: string;
  brand?: AntroBrand;
  accounts: { account: AntroAccount; platform: Platform; title?: string; caption: string }[];
  content?: ContentInput;
  checks: PackageCheck[];
  pass: boolean;
}

export interface SyncChange {
  project: string;
  platform: string;
  handle: string;
  from: string;
  to: string;
  note?: string;
}

export interface AntroLinkDeps {
  antro: Antro;
  projects: Projects;
  docs: ProjectDocs;
  library: Library;
  taste: TasteSignals;
  config: Config;
  clock: Clock;
  /** Latest judge review of a project, for the agreement log when the person vetoes. */
  lastReview: (id: string) => Promise<{ round: number; verdict: any } | undefined>;
}

const norm = (s?: string) => s?.replace(/\r\n/g, "\n").trim();
const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

/**
 * The antro link (S4). The studio hands a finished short to antro as a draft content item with
 * one post per brand account that takes the format, submits the posts, and from then on antro's
 * release rules decide (Brand A: the person confirms; Brand B: veto window). Agents can't
 * confirm, approve or veto, and neither can the studio. Sync brings back what happened:
 * published, vetoed (back to Review with the note), the person's edits (a taste signal), failed.
 */
export class AntroLink {
  constructor(private readonly d: AntroLinkDeps) {}

  private recordFile(id: string) {
    return path.join(this.d.projects.folder(id), "antro.json");
  }

  async record(id: string): Promise<AntroRecord | undefined> {
    const f = this.recordFile(id);
    return existsSync(f) ? JSON.parse(await fs.readFile(f, "utf8")) : undefined;
  }

  private async saveRecord(id: string, r: AntroRecord): Promise<void> {
    const f = this.recordFile(id);
    await fs.writeFile(`${f}.tmp`, JSON.stringify(r, null, 2) + "\n", "utf8");
    await fs.rename(`${f}.tmp`, f);
  }

  /** Brands (with creative/channel profiles) from antro; returns [] if offline. */
  async brands(): Promise<AntroBrand[]> {
    return this.d.antro.brands().catch(() => []);
  }

  /** Connection check plus how studio brands map to antro brands and accounts. */
  async status() {
    const url = this.d.config.antro.url;
    try {
      const health = await this.d.antro.health();
      const [brands, accounts] = await Promise.all([this.d.antro.brands(), this.d.antro.accounts()]);
      return {
        url,
        connected: true,
        version: health.version,
        brands: Object.keys(this.d.config.brands).map((b) => {
          const ab = this.resolveBrand(b, brands);
          return {
            studioBrand: b,
            antroBrand: ab?.name,
            accounts: ab ? this.targetAccounts(b, ab, accounts, "short").map((a) => `${a.platform} @${a.handle} (${a.mode}, ${a.status})`) : [],
            problem: ab ? undefined : `no antro brand matches "${this.brandKey(b)}"; set brands.${b}.antro in studio.local.yaml to the antro brand's name (${brands.map((x) => x.name).join(", ") || "none yet"})`,
          };
        }),
      };
    } catch (e: any) {
      return { url, connected: false, error: e.message };
    }
  }

  private brandKey(b: string): string {
    return this.d.config.brands[b]?.antro ?? b;
  }

  private resolveBrand(b: string, brands: AntroBrand[]): AntroBrand | undefined {
    const key = this.brandKey(b).toLowerCase();
    return brands.find((x) => x.id.toLowerCase() === key || x.name.toLowerCase() === key || x.name.toLowerCase() === `brand ${key}`);
  }

  /** The brand's accounts that take this format (the person chose: all of them). */
  private targetAccounts(b: string, brand: AntroBrand, accounts: AntroAccount[], format: Project["format"]): AntroAccount[] {
    const only = this.d.config.brands[b]?.accounts;
    return accounts.filter((a) =>
      a.brand_id === brand.id
      && isPlatform(a.platform)
      && PLATFORMS[a.platform].formats.includes(format)
      && a.status !== "disabled"
      && (a.mode === "manual" || a.status !== "not_connected")
      && (!only?.length || only.includes(a.id) || only.includes(a.handle) || only.includes(`${a.platform}:${a.handle}`)),
    );
  }

  /** Everything a hand off would send, with the checks; nothing is sent. */
  async plan(id: string): Promise<HandoffPlan> {
    const p = await this.d.projects.get(id);
    const folder = this.d.projects.folder(id);
    const sourceRef = `studio:${id}`;
    const checks: PackageCheck[] = [];
    const text = await this.d.docs.read(id, "package");
    checks.push({ id: "package", pass: !!text, message: text ? "package.md present" : "write package.md first (stage Package)" });
    const pkg: PackageDoc = parsePackage(text ?? "");

    const video = path.join(folder, "renders", "final.mp4");
    checks.push({ id: "final-render", pass: existsSync(video), message: existsSync(video) ? "final render present" : "render the final version first: studio render <id> --final" });
    const report = existsSync(path.join(folder, "checks.json")) ? JSON.parse(readFileSync(path.join(folder, "checks.json"), "utf8")) : undefined;
    const finalOk = report?.quality === "final" && report.pass;
    checks.push({ id: "final-checks", pass: !!finalOk, message: finalOk ? "final render passed the hard checks" : "the latest hard checks are not a passing final render" });
    const thumb = pkg.thumbnail ? path.resolve(folder, pkg.thumbnail) : undefined;
    if (thumb) checks.push({ id: "thumbnail", pass: existsSync(thumb), message: existsSync(thumb) ? "thumbnail present" : `thumbnail ${pkg.thumbnail} not found` });

    const note = (await this.usesFlowMusic(id)) ? this.d.config.antro.aiMusicNote : undefined;

    let brand: AntroBrand | undefined;
    let accounts: AntroAccount[] = [];
    try {
      const [brands, all] = await Promise.all([this.d.antro.brands(), this.d.antro.accounts()]);
      brand = this.resolveBrand(p.brand, brands);
      checks.push({ id: "antro-brand", pass: !!brand, message: brand ? `antro brand ${brand.name}` : `no antro brand matches "${this.brandKey(p.brand)}"; set brands.${p.brand}.antro in studio.local.yaml` });
      if (brand) accounts = this.targetAccounts(p.brand, brand, all, p.format);
      checks.push({ id: "antro-accounts", pass: accounts.length > 0, message: accounts.length ? `${accounts.length} account(s): ${accounts.map((a) => `${a.platform} @${a.handle}`).join(", ")}` : `no ${p.brand} account in antro takes ${p.format}s` });
    } catch (e: any) {
      checks.push({ id: "antro", pass: false, message: e.message });
    }

    const platforms = accounts.map((a) => a.platform as Platform);
    if (text) checks.push(...checkPackage(pkg, platforms, note));
    const targets = accounts.map((account) => ({ account, platform: account.platform as Platform, ...postText(pkg, account.platform as Platform, note) }));
    const description = note && !pkg.description.toLowerCase().includes(note.toLowerCase()) ? `${pkg.description}\n\n${note}` : pkg.description;
    const content: ContentInput | undefined = brand
      ? {
          kind: p.format,
          title: pkg.title,
          description,
          tags: pkg.tags,
          brand_id: brand.id,
          source_ref: sourceRef,
          media: [{ path: video, role: "main" as const }, ...(thumb ? [{ path: thumb, role: "thumbnail" as const }] : [])],
          posts: targets.map((t) => ({ account_id: t.account.id, title: t.title, caption: t.caption, rationale: pkg.rationale || undefined })),
        }
      : undefined;
    return { project: id, sourceRef, brand, accounts: targets, content, checks, pass: checks.every((c) => c.pass) };
  }

  /** Does the edit use a Google Flow track? Then descriptions carry the AI-music note. */
  private async usesFlowMusic(id: string): Promise<boolean> {
    const f = path.join(this.d.projects.folder(id), "timeline.json");
    if (!existsSync(f)) return false;
    const t = JSON.parse(readFileSync(f, "utf8"));
    for (const m of t.music ?? []) {
      if (!m.assetId) continue;
      const a = await this.d.library.get(m.assetId);
      if (a?.license?.source === "google-flow") return true;
    }
    return false;
  }

  /**
   * Create (or update) the antro draft and submit its posts. Re-running finds the same item by
   * source_ref and updates it, so there is never a second draft. Posts the person already
   * approved can't be changed from here.
   */
  async handoff(id: string, actor: string, o: { dryRun?: boolean } = {}): Promise<{ plan: HandoffPlan; record?: AntroRecord }> {
    const p = await this.d.projects.get(id);
    const cur = this.d.projects.current(p);
    if (actor !== "person" && cur?.name !== "handoff") {
      throw new ProjectError("wrong_stage", `the project is at ${cur?.name ?? "the end"}; hand off happens at the Handoff stage`);
    }
    const plan = await this.plan(id);
    if (o.dryRun) return { plan };
    if (!plan.pass || !plan.content) {
      const failed = plan.checks.filter((c) => !c.pass).map((c) => c.message);
      throw Object.assign(new ProjectError("handoff_checks", `not handed off: ${failed.join("; ")}`), { report: { results: plan.checks.map((c) => ({ ...c, severity: "block" })) } });
    }
    const content = plan.content;
    const prev = await this.record(id);
    let item: AntroContent | undefined = prev ? await this.d.antro.getContent(prev.contentId).catch(() => undefined) : undefined;
    item ??= (await this.d.antro.findBySourceRef(plan.sourceRef))[0];
    const videoSha = sha256(content.media[0].path);

    if (!item) {
      item = await this.d.antro.createContent(content);
    } else {
      // Posts the person already approved (or that went out) stay as they are; the rest are updated.
      const isLocked = (x: { state: PostState }) => !EDITABLE_STATES.includes(x.state) && x.state !== "cancelled";
      const planned = item.posts.filter((x) => content.posts.some((np) => np.account_id === x.account_id));
      if (planned.length && planned.every(isLocked) && content.posts.every((np) => planned.some((x) => x.account_id === np.account_id))) {
        throw new ProjectError("already_approved", `already approved in antro (${planned.map((x) => x.state).join(", ")}); change it in antro`);
      }
      for (const x of item.posts) if (x.state === "awaiting_approval" || x.state === "veto_window") await this.d.antro.withdraw(x.id);
      // antro lets agents edit the item itself only while none of its posts is approved.
      if (!item.posts.some(isLocked)) {
        await this.d.antro.updateContent(item.id, { title: content.title, description: content.description, tags: content.tags });
        if (prev && prev.videoSha !== videoSha) await this.d.antro.addMedia(item.id, content.media);
      }
      const missing = content.posts.filter((np) => !item!.posts.some((x) => x.account_id === np.account_id));
      for (const np of content.posts) {
        const x = item.posts.find((y) => y.account_id === np.account_id);
        if (x && !isLocked(x)) await this.d.antro.updatePost(x.id, { title: np.title, caption: np.caption, rationale: np.rationale });
      }
      if (missing.length) await this.d.antro.addPosts(item.id, missing);
      item = await this.d.antro.getContent(item.id);
    }

    const posts: SentPost[] = [];
    for (const t of plan.accounts) {
      const x = item.posts.find((y) => y.account_id === t.account.id);
      if (!x) continue;
      if (!EDITABLE_STATES.includes(x.state)) {
        // Already approved or out: keep what antro has, including the text the person approved.
        const old = prev?.posts.find((y) => y.id === x.id);
        posts.push({ id: x.id, accountId: t.account.id, platform: t.platform, handle: t.account.handle, state: x.state, title: old?.title ?? x.title, caption: old?.caption ?? x.caption, permalink: x.permalink });
        continue;
      }
      const { problems } = await this.d.antro.validatePost(x.id).catch(() => ({ problems: [] as string[] }));
      let state = x.state;
      let autoApproveAt: string | undefined;
      let error: string | undefined;
      try {
        const r = await this.d.antro.submit(x.id);
        state = r.state;
        autoApproveAt = r.auto_approve_at;
      } catch (e: any) {
        if (!(e instanceof AntroError)) throw e;
        error = e.code === "agents_off" ? "agents are off for this account in antro; the person releases it by hand" : e.message;
      }
      posts.push({ id: x.id, accountId: t.account.id, platform: t.platform, handle: t.account.handle, state, title: t.title, caption: t.caption, autoApproveAt, error, problems: problems.length ? problems : undefined });
    }

    const now = this.d.clock.now().toISOString();
    const record: AntroRecord = { contentId: item.id, sourceRef: plan.sourceRef, sentAt: now, syncedAt: now, videoSha, posts };
    await this.saveRecord(id, record);
    const summary = posts.map((x) => `${x.platform} ${x.state.replace("_", " ")}${x.error ? ` (${x.error})` : ""}`).join(", ");
    await this.d.projects.recordEvent(id, { actor, verb: "handed_off", note: `antro ${item.id}: ${summary}` }, { antroDraftId: item.id });
    const after = await this.d.projects.get(id);
    if (this.d.projects.current(after)?.name === "handoff") await this.d.projects.advance(id, actor, `submitted to antro: ${summary}`);
    return { plan, record };
  }

  /**
   * Read back every handed-off project's posts from antro and act on what changed:
   * published/logged (permalink saved), vetoed (back to Review with the note; logged as a
   * disagreement for the judge), the person's edits to title or caption (saved into package.md
   * as a "person" version, the same hand-edit signal as script edits), failed (shown).
   */
  async sync(only?: string): Promise<SyncChange[]> {
    const changes: SyncChange[] = [];
    const projects = only ? [await this.d.projects.get(only)] : await this.d.projects.list();
    for (const p of projects) {
      try {
        await this.syncOne(p, changes);
      } catch (e: any) {
        if (only) throw e; // asked for one project: say what went wrong
        changes.push({ project: p.id, platform: "", handle: "", from: "sync", to: "failed", note: e.message }); // one bad project must not stop the rest
      }
    }
    return changes;
  }

  private async syncOne(p: Project, changes: SyncChange[]): Promise<void> {
    const rec = await this.record(p.id);
    if (!rec) return;
    const item = await this.d.antro.getContent(rec.contentId);
    const edits: Partial<Record<Platform, { title?: string; caption?: string }>> = {};
    for (const sent of rec.posts) {
      const live = item.posts.find((x) => x.id === sent.id);
      if (!live) continue;
      if ((live.caption !== undefined && norm(live.caption) !== norm(sent.caption)) || (live.title !== undefined && sent.title !== undefined && norm(live.title) !== norm(sent.title))) {
        if (isPlatform(sent.platform)) edits[sent.platform] = { title: live.title ?? sent.title, caption: live.caption ?? sent.caption };
        sent.title = live.title ?? sent.title;
        sent.caption = live.caption ?? sent.caption;
        changes.push({ project: p.id, platform: sent.platform, handle: sent.handle, from: "sent", to: "edited by the person" });
      }
      if (live.state === sent.state) continue;
      const from = sent.state;
      Object.assign(sent, { state: live.state, permalink: live.permalink ?? sent.permalink, error: live.error, vetoNote: live.veto_note, autoApproveAt: live.auto_approve_at });
      changes.push({ project: p.id, platform: sent.platform, handle: sent.handle, from, to: live.state, note: live.veto_note ?? live.error ?? live.permalink });
      await this.onState(p, sent, live.state);
    }
    if (Object.keys(edits).length) await this.saveEdits(p.id, edits);
    rec.syncedAt = this.d.clock.now().toISOString();
    await this.saveRecord(p.id, rec);
  }

  private async onState(p: Project, post: SentPost, state: PostState): Promise<void> {
    const where = `${post.platform} @${post.handle}`;
    if (LIVE_STATES.includes(state)) {
      await this.d.projects.recordEvent(p.id, { actor: "studio", verb: "published", note: `${where}${post.permalink ? `: ${post.permalink}` : ""}` });
    } else if (state === "vetoed") {
      const note = `Vetoed in antro (${where})${post.vetoNote ? `: ${post.vetoNote}` : ""}`;
      const last = await this.d.lastReview(p.id);
      if (last) await this.d.taste.recordAgreement({ project: p.id, brand: p.brand, round: last.round, judge: last.verdict, person: "sent_back" });
      const fresh = await this.d.projects.get(p.id);
      if (fresh.lockedBy) await this.d.projects.recordEvent(p.id, { actor: "studio", verb: "vetoed", note });
      else await this.d.projects.sendBack(p.id, "review", "studio", note);
    } else if (state === "failed") {
      await this.d.projects.recordEvent(p.id, { actor: "studio", verb: "antro_failed", note: `${where}: ${post.error ?? "failed"}` });
    } else if (state === "confirmed" || state === "cancelled") {
      await this.d.projects.recordEvent(p.id, { actor: "studio", verb: `antro_${state}`, note: where });
    }
  }

  /** Write the person's antro edits into package.md as per-platform overrides, as a person version. */
  private async saveEdits(id: string, edits: Partial<Record<Platform, { title?: string; caption?: string }>>): Promise<void> {
    const text = (await this.d.docs.read(id, "package")) ?? "";
    const { data, body } = parseFrontMatter<Record<string, any>>(text);
    for (const [platform, e] of Object.entries(edits)) {
      const lim = PLATFORMS[platform as Platform];
      data[platform] = { ...(data[platform] ?? {}), ...(lim.hasTitle && e!.title ? { title: e!.title } : {}), caption: e!.caption };
    }
    await this.d.docs.write(id, "package", withFrontMatter(data, body), "person");
  }
}
