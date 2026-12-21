import { createHash, randomBytes } from "node:crypto";
import { existsSync, promises as fs, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkOutput } from "../checks/checks.js";
import type { Config } from "../config/config.js";
import type { Library } from "../library/library.js";
import { FfmpegProber } from "../library/probe.js";
import type { Prober } from "../library/types.js";
import { ProjectError } from "../projects/projects.js";
import type { Downloader } from "../references/downloader.js";
import { fontsDir } from "../render/fonts.js";
import { loadFormat } from "../styles/styles.js";
import { systemClock, type Clock } from "../util/clock.js";
import { slug } from "../util/ids.js";
import { runHidden } from "../util/proc.js";
import { buildReviewPack, closestReferences, type PackRunner } from "./pack.js";
import { loadRubric, settleReview, type JudgeInput, type Verdict } from "./rubric.js";
import type { TasteSignals } from "./signals.js";

export type EvalSource = "own" | "public" | "variant";
export type VariantKind = "cut-hook" | "quiet" | "frozen" | "placeholder";
export const VARIANT_KINDS: readonly VariantKind[] = ["cut-hook", "quiet", "frozen", "placeholder"] as const;
export type EvalVerdict = "pass" | "send_back";

export interface EvalItem {
  id: string;
  brand: string;
  format: "short";
  source: EvalSource;
  origin: string;
  parent?: string;
  variant?: VariantKind;
  note?: string;
  addedAt: string;
  addedBy: string;
}

export interface EvalListEntry extends EvalItem {
  hasPack: boolean;
  hasLabel: boolean;
  hasJudge: boolean;
}

export interface EvalLabel {
  item: string;
  verdict: EvalVerdict;
  reason?: string;
  at: string;
  by: string;
}

export interface EvalJudgeRecord {
  item: string;
  rubric: string;
  rubricVersion: number;
  verdict: Verdict;
  rawVerdict: Verdict;
  weighted: number;
  scores: JudgeInput["scores"];
  at: string;
  by: string;
}

export interface EvalNext {
  item: EvalItem | null;
  progress: { done: number; total: number };
  canUndo: boolean;
}

export interface EvalStatus {
  total: number;
  packed: number;
  labelled: number;
  judged: number;
  both: number;
  labelledNotJudged: number;
  judgedNotLabelled: number;
  byBrand: Record<string, { total: number; packed: number; labelled: number; judged: number }>;
}

export interface VariantArgsInput {
  kind: VariantKind;
  input: string;
  output: string;
  durationS: number;
  width?: number;
  height?: number;
  fontFile?: string;
}

export interface EvalStoreDeps {
  clock?: Clock;
  prober?: Prober;
  downloader?: Downloader;
  library?: Library;
  taste?: TasteSignals;
  runner?: PackRunner;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const filterPath = (p: string) => `'${p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'")}'`;

/**
 * Pure builder for ffmpeg args for each deliberate-flaw variant kind.
 * Exported so tests can inspect the exact filter graphs without invoking ffmpeg.
 */
export function variantFfmpegArgs(i: VariantArgsInput): string[] {
  if (!Number.isFinite(i.durationS) || i.durationS <= 0) {
    throw new ProjectError("bad_clip", `clip duration must be positive, got ${i.durationS}`);
  }
  switch (i.kind) {
    case "cut-hook": {
      if (i.durationS <= 3) {
        throw new ProjectError("too_short", `clip is too short for cut-hook (${i.durationS.toFixed(1)} s; needs > 3 s)`);
      }
      return [
        "-v", "error", "-y",
        "-ss", "3",
        "-i", i.input,
        "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-c:a", "aac",
        "-movflags", "+faststart",
        i.output,
      ];
    }
    case "quiet": {
      return [
        "-v", "error", "-y",
        "-i", i.input,
        "-c:v", "copy",
        "-af", "volume=-25dB",
        "-c:a", "aac",
        "-movflags", "+faststart",
        i.output,
      ];
    }
    case "frozen": {
      const start = round2(i.durationS * 0.3);
      const end = round2(i.durationS * 0.7);
      const graph = `[0:v]split=2[base][snap];[snap]trim=start=${start},trim=end_frame=1,setpts=PTS-STARTPTS[still];[base][still]overlay=0:0:eof_action=repeat:enable='between(t,${start},${end})'[v]`;
      return [
        "-v", "error", "-y",
        "-i", i.input,
        "-filter_complex", graph,
        "-map", "[v]", "-map", "0:a?",
        "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-c:a", "copy",
        "-movflags", "+faststart",
        i.output,
      ];
    }
    case "placeholder": {
      const start = round2(i.durationS * 0.35);
      const end = round2(i.durationS * 0.65);
      const font = i.fontFile ? `fontfile=${filterPath(i.fontFile)}:` : "";
      const vf =
        `drawbox=x=0:y=0:w=iw:h=ih:color=gray@1:t=fill:enable='between(t,${start},${end})',` +
        `drawtext=${font}text='FOOTAGE NEEDED':fontcolor=white:fontsize='max(18,min(w,h)/14)':x=(w-text_w)/2:y=(h-text_h)/2:enable='between(t,${start},${end})'`;
      return [
        "-v", "error", "-y",
        "-i", i.input,
        "-vf", vf,
        "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-c:a", "copy",
        "-movflags", "+faststart",
        i.output,
      ];
    }
    default: {
      const bad: never = i.kind;
      throw new ProjectError("bad_variant", `unknown variant kind ${String(bad)}; expected one of ${VARIANT_KINDS.join(", ")}`);
    }
  }
}

/**
 * Deterministic shuffle seeded by item id hash that interleaves brands and variants
 * and avoids placing a parent and its variants (or sibling variants) adjacent where avoidable.
 */
export function evalShuffleOrder(items: readonly EvalItem[]): EvalItem[] {
  const hash = (id: string) => createHash("sha256").update(id).digest("hex");
  const family = (x: EvalItem) => x.parent ?? x.id;
  const remaining = [...items].sort((a, b) => hash(a.id).localeCompare(hash(b.id)) || a.id.localeCompare(b.id));
  const out: EvalItem[] = [];
  while (remaining.length) {
    const prev = out.at(-1);
    if (!prev) {
      out.push(remaining.shift()!);
      continue;
    }
    let bestIdx = 0;
    let bestPenalty = Infinity;
    for (let k = 0; k < remaining.length; k++) {
      const c = remaining[k];
      let penalty = 0;
      if (family(c) === family(prev)) penalty += 100;
      if (c.brand === prev.brand) penalty += 10;
      if (c.source === prev.source) penalty += 4;
      if (penalty < bestPenalty) {
        bestPenalty = penalty;
        bestIdx = k;
        if (penalty === 0) break;
      }
    }
    out.push(remaining.splice(bestIdx, 1)[0]);
  }
  return out;
}

/**
 * Offline blind eval store under `<libraryDir>/eval/`:
 * holds short clips, their review packs, the owner's blind labels, and the judge's blind submissions.
 */
export class EvalStore {
  private readonly clock: Clock;
  private readonly prober: Prober;
  private readonly downloader?: Downloader;
  private readonly library?: Library;
  private readonly taste?: TasteSignals;
  private readonly runner?: PackRunner;

  constructor(private readonly config: Config, deps: EvalStoreDeps = {}) {
    this.clock = deps.clock ?? systemClock;
    this.prober = deps.prober ?? new FfmpegProber(config.ffprobe, config.ffmpeg);
    this.downloader = deps.downloader;
    this.library = deps.library;
    this.taste = deps.taste;
    this.runner = deps.runner;
  }

  get dir(): string {
    return path.join(this.config.libraryDir, "eval");
  }

  get itemsDir(): string {
    return path.join(this.dir, "items");
  }

  get labelsFile(): string {
    return path.join(this.dir, "labels.jsonl");
  }

  get judgeFile(): string {
    return path.join(this.dir, "judge.jsonl");
  }

  itemDir(id: string): string {
    if (!/^[\w-]+$/.test(id)) throw new ProjectError("bad_id", `invalid eval item id ${id}`);
    return path.join(this.itemsDir, id);
  }

  clipPath(id: string): string {
    return path.join(this.itemDir(id), "clip.mp4");
  }

  packDir(id: string): string {
    return path.join(this.itemDir(id), "pack");
  }

  private exec(file: string, args: readonly string[], opts?: object): Promise<{ stdout: string; stderr: string }> {
    if (this.runner) return this.runner(file, args, opts);
    return runHidden(file, args, opts) as Promise<{ stdout: string; stderr: string }>;
  }

  async get(id: string): Promise<EvalItem> {
    try {
      const raw = await fs.readFile(path.join(this.itemDir(id), "item.json"), "utf8");
      return JSON.parse(raw) as EvalItem;
    } catch (e: any) {
      if (e?.code === "ENOENT") throw new ProjectError("not_found", `no eval item ${id}`);
      throw e;
    }
  }

  async add(input: {
    file?: string;
    url?: string;
    brand: string;
    source?: EvalSource;
    note?: string;
    by: string;
  }): Promise<EvalItem> {
    if (!this.config.brands[input.brand]) {
      throw new ProjectError("unknown_brand", `unknown brand ${input.brand}; known: ${Object.keys(this.config.brands).join(", ")}`);
    }
    const hasFile = Boolean(input.file?.trim());
    const hasUrl = Boolean(input.url?.trim());
    if (hasFile === hasUrl) {
      throw new ProjectError("bad_input", "give either a file path or a URL");
    }
    const source: EvalSource = input.source ?? (hasUrl ? "public" : "own");
    if (!["own", "public", "variant"].includes(source)) {
      throw new ProjectError("bad_input", `invalid source ${source}; expected own or public`);
    }

    let origin: string;
    let hint: string;
    let srcFile: string;
    let cleanupDir: string | undefined;

    if (hasFile) {
      const resolved = path.resolve(input.file!);
      if (path.extname(resolved).toLowerCase() !== ".mp4") {
        throw new ProjectError("bad_file", `eval clip must be an .mp4 file: ${input.file}`);
      }
      const stat = await fs.stat(resolved).catch(() => undefined);
      if (!stat?.isFile()) {
        throw new ProjectError("bad_file", `file not found: ${input.file}`);
      }
      srcFile = resolved;
      origin = resolved;
      hint = input.note?.trim() || path.basename(resolved, path.extname(resolved));
    } else {
      const url = input.url!.trim();
      if (!/^https?:\/\//i.test(url)) {
        throw new ProjectError("bad_input", `not a valid http(s) URL: ${url}`);
      }
      if (!this.downloader) {
        throw new ProjectError("unsupported_url", `cannot download ${url}: no downloader configured; download the .mp4 manually and pass the file instead`);
      }
      cleanupDir = await fs.mkdtemp(path.join(tmpdir(), "studio-eval-dl-"));
      try {
        const dl = await this.downloader.download(url, cleanupDir);
        srcFile = dl.file;
        origin = url;
        hint = input.note?.trim() || String(dl.info?.title || dl.info?.id || "clip");
      } catch (e: any) {
        await fs.rm(cleanupDir, { recursive: true, force: true });
        if (e?.code === "unsupported") {
          throw new ProjectError("unsupported_url", `${e.message}. Download the .mp4 manually and add the file instead.`);
        }
        throw new ProjectError("download_failed", `could not download ${url}: ${e?.message ?? e}`);
      }
    }

    const now = this.clock.now();
    const id = this.makeId(now, hint);
    const folder = this.itemDir(id);
    try {
      await fs.mkdir(folder, { recursive: true });
      await fs.copyFile(srcFile, path.join(folder, "clip.mp4"));
      const item: EvalItem = {
        id,
        brand: input.brand,
        format: "short",
        source,
        origin,
        ...(input.note?.trim() ? { note: input.note.trim() } : {}),
        addedAt: now.toISOString(),
        addedBy: input.by,
      };
      await writeJsonAtomic(path.join(folder, "item.json"), item);
      return item;
    } catch (e) {
      await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined);
      throw e;
    } finally {
      if (cleanupDir) await fs.rm(cleanupDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async variant(itemId: string, kind: VariantKind, by: string): Promise<EvalItem> {
    if (!VARIANT_KINDS.includes(kind)) {
      throw new ProjectError("bad_variant", `unknown variant kind ${String(kind)}; expected one of ${VARIANT_KINDS.join(", ")}`);
    }
    const parent = await this.get(itemId);
    const parentClip = this.clipPath(itemId);
    if (!existsSync(parentClip)) {
      throw new ProjectError("not_found", `clip missing for eval item ${itemId}`);
    }
    const probe = await this.prober.probe(parentClip);
    if (!probe.durationMs || probe.durationMs <= 0) {
      throw new ProjectError("bad_clip", `could not measure duration of ${itemId}`);
    }

    const now = this.clock.now();
    const id = this.makeId(now, `${kind}`);
    const folder = this.itemDir(id);
    const destClip = path.join(folder, "clip.mp4");
    const fontFile = kind === "placeholder" ? defaultFontFile() : undefined;
    const args = variantFfmpegArgs({
      kind,
      input: parentClip,
      output: destClip,
      durationS: probe.durationMs / 1000,
      width: probe.width,
      height: probe.height,
      fontFile,
    });

    try {
      await fs.mkdir(folder, { recursive: true });
      await this.exec(this.config.ffmpeg, args);
      const item: EvalItem = {
        id,
        brand: parent.brand,
        format: parent.format,
        source: "variant",
        origin: parentClip,
        parent: parent.id,
        variant: kind,
        note: parent.note ? `${parent.note} (${kind})` : `${parent.id} (${kind})`,
        addedAt: now.toISOString(),
        addedBy: by,
      };
      await writeJsonAtomic(path.join(folder, "item.json"), item);
      return item;
    } catch (e) {
      await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined);
      throw e;
    }
  }

  /** Items with booleans only (never returns label verdicts or judge results). */
  async list(): Promise<EvalListEntry[]> {
    const items = await this.allItems();
    const labelled = new Set((await this.latestLabels()).keys());
    const judged = new Set((await this.latestJudges()).keys());
    return items.map((item) => ({
      ...item,
      hasPack: existsSync(path.join(this.packDir(item.id), "pack.md")),
      hasLabel: labelled.has(item.id),
      hasJudge: judged.has(item.id),
    }));
  }

  async pack(itemId: string) {
    const item = await this.get(itemId);
    const video = this.clipPath(itemId);
    if (!existsSync(video)) {
      throw new ProjectError("not_found", `clip missing for eval item ${itemId}`);
    }
    const rubric = loadRubric(this.config.libraryDir, item.brand, item.format);
    const formatProfile = loadFormat(this.config.libraryDir, item.format);
    const probe = await this.prober.probe(video).catch(() => ({}));
    const results = checkOutput(probe, formatProfile, "preview");
    const checks = {
      pass: !results.some((r) => !r.pass && r.severity === "block"),
      results,
    };
    const references = this.library
      ? await closestReferences(this.library, this.config.libraryDir, { brand: item.brand, format: item.format })
      : [];
    const picks = this.taste
      ? (await this.taste.picks(item.brand, 10)).map(({ topic, chosen, rejected, reason }) => ({ topic, chosen, rejected, reason }))
      : [];
    const lessons = this.taste ? await this.taste.lessons(item.brand) : undefined;

    return buildReviewPack({
      project: {
        id: item.id,
        title: item.note || item.id,
        brand: item.brand,
        format: item.format,
        language: this.config.brands[item.brand]?.language,
      },
      round: 1,
      maxRounds: 1,
      video,
      rubric,
      checks,
      references,
      picks,
      lessons,
      previous: [],
      outDir: this.packDir(item.id),
      ffmpeg: this.config.ffmpeg,
      ffprobe: this.config.ffprobe,
      ...(this.runner ? { runner: this.runner } : {}),
    });
  }

  async label(itemId: string, verdict: EvalVerdict, reason?: string, by = "person"): Promise<EvalLabel> {
    await this.get(itemId);
    if (verdict !== "pass" && verdict !== "send_back") {
      throw new ProjectError("bad_verdict", `verdict must be pass or send_back, got ${String(verdict)}`);
    }
    const rec: EvalLabel = {
      item: itemId,
      verdict,
      ...(reason?.trim() ? { reason: reason.trim() } : {}),
      at: this.clock.now().toISOString(),
      by,
    };
    await fs.mkdir(this.dir, { recursive: true });
    await fs.appendFile(this.labelsFile, JSON.stringify(rec) + "\n", "utf8");
    return rec;
  }

  async undoLabel(): Promise<EvalLabel | null> {
    const lines = await readJsonlLines<EvalLabel>(this.labelsFile);
    if (!lines.length) return null;
    const removed = lines.pop()!;
    const body = lines.map((l) => JSON.stringify(l)).join("\n") + (lines.length ? "\n" : "");
    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(`${this.labelsFile}.tmp`, body, "utf8");
    await fs.rename(`${this.labelsFile}.tmp`, this.labelsFile);
    return removed;
  }

  /**
   * Next unlabelled item in a deterministic shuffled order, without any judge data.
   */
  async nextToLabel(opts: { skip?: string[] } = {}): Promise<EvalNext> {
    const items = await this.allItems();
    const rawLabels = await readJsonlLines<EvalLabel>(this.labelsFile);
    const labelled = new Set(rawLabels.map((l) => l.item));
    const ordered = evalShuffleOrder(items);
    const unlabelled = ordered.filter((x) => !labelled.has(x.id));
    const skip = new Set(opts.skip ?? []);
    const picked = unlabelled.find((x) => !skip.has(x.id)) ?? unlabelled[0] ?? null;
    // Copy only EvalItem fields explicitly so judge data can never leak here.
    const safeItem: EvalItem | null = picked
      ? {
          id: picked.id,
          brand: picked.brand,
          format: picked.format,
          source: picked.source,
          origin: picked.origin,
          ...(picked.parent ? { parent: picked.parent } : {}),
          ...(picked.variant ? { variant: picked.variant } : {}),
          ...(picked.note ? { note: picked.note } : {}),
          addedAt: picked.addedAt,
          addedBy: picked.addedBy,
        }
      : null;
    return {
      item: safeItem,
      progress: {
        done: items.filter((x) => labelled.has(x.id)).length,
        total: items.length,
      },
      canUndo: rawLabels.length > 0,
    };
  }

  async judgeSubmit(itemId: string, input: JudgeInput, by: string): Promise<EvalJudgeRecord> {
    const item = await this.get(itemId);
    const rubric = loadRubric(this.config.libraryDir, item.brand, item.format);
    const review = settleReview(input, rubric, {
      round: 1,
      maxRounds: 1,
      hardChecksPass: true,
      by,
      at: this.clock.now().toISOString(),
    });
    const record: EvalJudgeRecord = {
      item: item.id,
      rubric: rubric.name,
      rubricVersion: rubric.version,
      verdict: review.verdict,
      rawVerdict: input.verdict,
      weighted: review.weighted,
      scores: review.scores,
      at: review.at,
      by: review.by,
    };
    await fs.mkdir(this.dir, { recursive: true });
    await fs.appendFile(this.judgeFile, JSON.stringify(record) + "\n", "utf8");
    return record;
  }

  /** Counts only (safe for agents and CLI status). */
  async status(): Promise<EvalStatus> {
    const entries = await this.list();
    let packed = 0;
    let labelled = 0;
    let judged = 0;
    let both = 0;
    let labelledNotJudged = 0;
    let judgedNotLabelled = 0;
    const byBrand: EvalStatus["byBrand"] = {};
    for (const e of entries) {
      if (e.hasPack) packed++;
      if (e.hasLabel) labelled++;
      if (e.hasJudge) judged++;
      if (e.hasLabel && e.hasJudge) both++;
      else if (e.hasLabel) labelledNotJudged++;
      else if (e.hasJudge) judgedNotLabelled++;
      const b = (byBrand[e.brand] ??= { total: 0, packed: 0, labelled: 0, judged: 0 });
      b.total++;
      if (e.hasPack) b.packed++;
      if (e.hasLabel) b.labelled++;
      if (e.hasJudge) b.judged++;
    }
    return {
      total: entries.length,
      packed,
      labelled,
      judged,
      both,
      labelledNotJudged,
      judgedNotLabelled,
      byBrand,
    };
  }

  private async allItems(): Promise<EvalItem[]> {
    let names: string[] = [];
    try {
      names = await fs.readdir(this.itemsDir);
    } catch (e: any) {
      if (e?.code !== "ENOENT") throw e;
    }
    const out: EvalItem[] = [];
    for (const n of names.sort()) {
      try {
        const raw = await fs.readFile(path.join(this.itemsDir, n, "item.json"), "utf8");
        out.push(JSON.parse(raw) as EvalItem);
      } catch {
        // skip non-item folders
      }
    }
    return out.sort((a, b) => a.addedAt.localeCompare(b.addedAt) || a.id.localeCompare(b.id));
  }

  private async latestLabels(): Promise<Map<string, EvalLabel>> {
    const m = new Map<string, EvalLabel>();
    for (const rec of await readJsonlLines<EvalLabel>(this.labelsFile)) {
      m.set(rec.item, rec);
    }
    return m;
  }

  private async latestJudges(): Promise<Map<string, EvalJudgeRecord>> {
    const m = new Map<string, EvalJudgeRecord>();
    for (const rec of await readJsonlLines<EvalJudgeRecord>(this.judgeFile)) {
      m.set(rec.item, rec);
    }
    return m;
  }

  private makeId(now: Date, hint: string): string {
    const day = now.toISOString().slice(0, 10).replaceAll("-", "");
    const part = slug(hint).slice(0, 16).replace(/-+$/, "");
    for (let k = 0; k < 32; k++) {
      const hex = randomBytes(2).toString("hex");
      const id = part ? `e_${day}_${part}_${hex}` : `e_${day}_${hex}`;
      if (!existsSync(path.join(this.itemsDir, id))) return id;
    }
    return `e_${day}_${randomBytes(4).toString("hex")}`;
  }
}

async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await fs.writeFile(`${file}.tmp`, JSON.stringify(data, null, 2) + "\n", "utf8");
  await fs.rename(`${file}.tmp`, file);
}

async function readJsonlLines<T>(file: string): Promise<T[]> {
  const text = await fs.readFile(file, "utf8").catch(() => "");
  return text
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as T);
}

function defaultFontFile(): string | undefined {
  try {
    if (!existsSync(fontsDir)) return undefined;
    const f = readdirSync(fontsDir).find((name) => /\.(ttf|otf)$/i.test(name));
    return f ? path.join(fontsDir, f) : undefined;
  } catch {
    return undefined;
  }
}
