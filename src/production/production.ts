import { promises as fs } from "node:fs";
import path from "node:path";
import { assemble, type PickedAsset } from "../assemble/assemble.js";
import { blocking, checkOutput, checkTimeline, type CheckResult } from "../checks/checks.js";
import type { Library } from "../library/library.js";
import type { Asset, Prober } from "../library/types.js";
import { detectSilences } from "../media/silence.js";
import type { Projects } from "../projects/projects.js";
import type { Renderer } from "../render/renderer.js";
import { loadFormat, loadStyle } from "../styles/styles.js";
import type { CaptionWord, FormatName, Timeline } from "../timeline/types.js";
import type { Transcriber } from "../transcribe/transcriber.js";
import { slug } from "../util/ids.js";
import { scratchTiming } from "./rough.js";
import { runHidden } from "../util/proc.js";

const exec = runHidden;

export type MediaRole = "voice" | "capture";

export interface AssembleOptions {
  style?: string;
  /** Library id of the music; default: least used publishable track matching the style's moods. */
  music?: string;
  noMusic?: boolean;
  noSfx?: boolean;
  /** Hook text shown at the start. */
  title?: string;
}

export interface ChecksReport {
  at: string;
  quality?: "preview" | "final";
  results: CheckResult[];
  pass: boolean;
}

/**
 * Stages 5 to 7 for one project: raw media in, timeline out, rendered and checked.
 * Every step reads and writes files in the project folder, so an agent or the person
 * can redo any single step.
 */
export class Production {
  constructor(
    private readonly projectsDir: string,
    private readonly libraryDir: string,
    private readonly projects: Projects,
    private readonly library: Library,
    private readonly prober: Prober,
    private readonly transcriber: Transcriber,
    private readonly renderer: Renderer,
    private readonly ffmpeg: string,
  ) {}

  private dir(id: string) {
    return this.projects.folder(id);
  }

  /** Copy raw recordings into the project: voice.<ext> and capture-<n>-<name>.<ext>. */
  async addMedia(id: string, files: string[], role: MediaRole): Promise<string[]> {
    await this.projects.get(id);
    const raw = path.join(this.dir(id), "media", "raw");
    await fs.mkdir(raw, { recursive: true });
    // New media makes the old transcript (voice) and cut (either) out of date.
    if (role === "voice") await fs.rm(path.join(this.dir(id), "transcript.json"), { force: true });
    await fs.rm(path.join(this.dir(id), "timeline.json"), { force: true });
    const out: string[] = [];
    const existing = await fs.readdir(raw);
    let n = existing.filter((f) => f.startsWith("capture-")).length;
    for (const f of files) {
      const ext = path.extname(f).toLowerCase();
      let name: string;
      if (role === "voice") {
        if (files.length > 1) throw new Error("one voice file per project");
        for (const old of existing.filter((x) => x.startsWith("voice."))) await fs.rm(path.join(raw, old));
        name = `voice${ext}`;
      } else {
        n += 1;
        name = `capture-${String(n).padStart(2, "0")}-${slug(path.basename(f, ext)) || "clip"}${ext}`;
      }
      await fs.copyFile(f, path.join(raw, name));
      out.push(path.join(raw, name));
    }
    return out;
  }

  async rawMedia(id: string): Promise<{ voice?: string; captures: string[] }> {
    const raw = path.join(this.dir(id), "media", "raw");
    const files = (await fs.readdir(raw).catch(() => [] as string[])).filter((f) => !f.endsWith(".16k.wav")).sort();
    const voice = files.find((f) => f.startsWith("voice."));
    return {
      voice: voice ? path.join(raw, voice) : undefined,
      captures: files.filter((f) => f.startsWith("capture-")).map((f) => path.join(raw, f)),
    };
  }

  /** Words with timings for the voice file, saved as transcript.json. */
  async transcribe(id: string): Promise<CaptionWord[]> {
    const { voice } = await this.rawMedia(id);
    if (!voice) throw new Error("no voice file; add one with `studio media add <id> <file> --role voice`");
    const p = await this.projects.get(id);
    const words = await this.transcriber.transcribe(voice, { language: p.language });
    await writeJson(path.join(this.dir(id), "transcript.json"), { transcriber: this.transcriber.name, source: path.basename(voice), words });
    return words;
  }

  async assemble(id: string, o: AssembleOptions = {}): Promise<Timeline> {
    const p = await this.projects.get(id);
    if (p.format === "carousel") throw new Error("carousels are not video; they arrive in S6");
    const format = loadFormat(this.libraryDir, p.format as FormatName);
    const style = loadStyle(this.libraryDir, o.style ?? p.style ?? "devlog-punchy");
    const { voice, captures } = await this.rawMedia(id);
    if (!voice) throw new Error("no voice file; add one with `studio media add <id> <file> --role voice`");
    if (!captures.length) throw new Error("no capture footage; add some with `studio media add <id> <files> --role capture`");

    const transcript = await readJson<{ words: CaptionWord[] }>(path.join(this.dir(id), "transcript.json"));
    if (!transcript) throw new Error("no transcript yet; run `studio transcribe <id>` first");

    const voiceProbe = await this.prober.probe(voice);
    const captureProbes = await Promise.all(captures.map((c) => this.prober.probe(c)));
    const silences = await detectSilences(this.ffmpeg, voice, { minSilenceMs: style.pacing.minSilenceMs });

    const music = o.noMusic ? undefined : await this.pickMusic(o.music, style.music.moods);
    const sfx = o.noSfx || !style.sfx.onCut ? [] : this.pickSfx(style.sfx.onCut);

    const timeline = assemble({
      project: id,
      format,
      style,
      voice: { src: this.rel(voice), durationMs: voiceProbe.durationMs ?? 0 },
      captures: captures.map((c, k) => ({ src: this.rel(c), durationMs: captureProbes[k].durationMs ?? 0 })),
      words: transcript.words,
      silences,
      music,
      sfx,
      title: o.title,
      language: p.language,
    });
    await writeJson(path.join(this.dir(id), "timeline.json"), timeline);
    await fs.rm(path.join(this.dir(id), "rough.json"), { force: true });
    return timeline;
  }

  /**
   * The rough cut before any voice exists: a silent scratch voice with line timing estimated from the script,
   * so cuts, captions, music and the hook title are all in place. Recording the real voice and running
   * `assemble` replaces it. Writes timeline.json and rough.json (the marker that this is not the real cut).
   */
  async assembleRough(id: string, lines: string[], o: AssembleOptions = {}): Promise<Timeline> {
    const p = await this.projects.get(id);
    if (p.format === "carousel") throw new Error("carousels are not video");
    if (!lines.length) throw new Error("the script has no voiceover lines to time");
    const format = loadFormat(this.libraryDir, p.format as FormatName);
    const style = loadStyle(this.libraryDir, o.style ?? p.style ?? "devlog-punchy");
    const { captures } = await this.rawMedia(id);
    if (!captures.length) throw new Error("no capture footage; add some with `studio media add <id> <files> --role capture`");
    const scratch = scratchTiming(lines, p.language);
    const dir = path.join(this.dir(id), "media", "scratch");
    await fs.mkdir(dir, { recursive: true });
    const voice = path.join(dir, "voice.wav");
    await exec(this.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", String(scratch.totalMs / 1000), "-c:a", "pcm_s16le", voice], { windowsHide: true });
    const captureProbes = await Promise.all(captures.map((c) => this.prober.probe(c)));
    const music = o.noMusic ? undefined : await this.pickMusic(o.music, style.music.moods);
    const sfx = o.noSfx || !style.sfx.onCut ? [] : this.pickSfx(style.sfx.onCut);
    const timeline = assemble({
      project: id, format, style,
      voice: { src: this.rel(voice), durationMs: scratch.totalMs },
      captures: captures.map((c, k) => ({ src: this.rel(c), durationMs: captureProbes[k].durationMs ?? 0 })),
      words: scratch.words, silences: [], music, sfx, title: o.title, language: p.language,
    });
    await writeJson(path.join(this.dir(id), "timeline.json"), timeline);
    await writeJson(path.join(this.dir(id), "rough.json"), { at: new Date().toISOString(), lines: lines.length, scratchMs: scratch.totalMs });
    return timeline;
  }

  /** True while timeline.json is the rough cut from a scratch voice. */
  async isRough(id: string): Promise<boolean> {
    return !!(await readJson(path.join(this.dir(id), "rough.json")));
  }

  /** True when renders/preview.mp4 was adopted from outside the studio. */
  async adoptedPreview(id: string): Promise<boolean> {
    return exists(path.join(this.dir(id), "renders", "preview.source.json"));
  }

  async timeline(id: string): Promise<Timeline> {
    const t = await readJson<Timeline>(path.join(this.dir(id), "timeline.json"));
    if (!t) throw new Error("no timeline yet; run `studio assemble <id>` first");
    return t;
  }

  /** Render preview or final. Timeline checks run first; a blocking failure stops the render. */
  async render(id: string, quality: "preview" | "final", onProgress?: (f: number) => void): Promise<{ file: string; report: ChecksReport }> {
    const t = await this.timeline(id);
    const format = loadFormat(this.libraryDir, t.format);
    const pre = checkTimeline(t, format, await this.assetsOf(t));
    if (blocking(pre).length) {
      const report = await this.saveChecks(id, pre, quality);
      throw Object.assign(new Error(`checks failed: ${blocking(pre).map((r) => r.message).join("; ")}`), { report });
    }
    const file = path.join(this.dir(id), "renders", quality === "preview" ? "preview.mp4" : "final.mp4");
    await this.renderer.render(t, { quality, outFile: file, onProgress });
    // A studio render replaces any preview adopted from outside.
    if (quality === "preview") await fs.rm(path.join(this.dir(id), "renders", "preview.source.json"), { force: true });
    const post = checkOutput(await this.prober.probe(file), format, quality);
    const report = await this.saveChecks(id, [...pre, ...post], quality);
    if (quality === "final" && report.pass) {
      for (const assetId of new Set([...t.music, ...t.sfx].map((x) => x.assetId).filter(Boolean) as string[])) {
        await this.library.recordUse(assetId, id).catch(() => undefined);
      }
    }
    return { file, report };
  }

  /** Probe an externally rendered preview, run output checks (skipping timeline checks), and save checks.json. */
  async checkAdoptedPreview(id: string): Promise<ChecksReport> {
    const p = await this.projects.get(id);
    if (p.format === "carousel") throw new Error("carousels are not video");
    const format = loadFormat(this.libraryDir, p.format as FormatName);
    const file = path.join(this.dir(id), "renders", "preview.mp4");
    if (!(await exists(file))) throw new Error("no preview.mp4 yet");
    const probe = await this.prober.probe(file);
    const results: CheckResult[] = [
      { id: "timeline", pass: true, severity: "warn", message: "timeline checks skipped: preview was rendered outside the studio" },
      ...checkOutput(probe, format, "preview"),
    ];
    // The length warnings checkTimeline would give, from the rendered length instead.
    if (probe.durationMs !== undefined && format.minMs && probe.durationMs < format.minMs) {
      results.push({ id: "length-min", pass: false, severity: "warn", message: `shorter than the ${format.minMs / 1000} s minimum for ${format.name}` });
    }
    return this.saveChecks(id, results, "preview");
  }

  /** Re-run all checks without rendering (output checks use the latest render if present). */
  async check(id: string): Promise<ChecksReport> {
    const t = await readJson<Timeline>(path.join(this.dir(id), "timeline.json"));
    if (!t) {
      if (await this.adoptedPreview(id)) return this.checkAdoptedPreview(id);
      throw new Error("no timeline yet; run `studio assemble <id>` first");
    }
    const format = loadFormat(this.libraryDir, t.format);
    const results = checkTimeline(t, format, await this.assetsOf(t));
    for (const q of ["final", "preview"] as const) {
      const file = path.join(this.dir(id), "renders", `${q}.mp4`);
      if (await exists(file)) {
        results.push(...checkOutput(await this.prober.probe(file), format, q));
        return this.saveChecks(id, results, q);
      }
    }
    return this.saveChecks(id, results);
  }

  private async pickMusic(id: string | undefined, moods: string[]): Promise<PickedAsset | undefined> {
    if (id) {
      const a = await this.library.get(id);
      if (!a) throw new Error(`no music asset ${id}`);
      return this.picked(a);
    }
    // Prefer a track matching one of the style's moods; fall back to any publishable track.
    for (const mood of [...moods, undefined]) {
      const [hit] = this.library.search({ kind: "music", mood: mood ? [mood] : undefined, publishable: true, limit: 1 });
      if (hit) return { id: hit.id, src: this.libRel(hit.file), durationMs: hit.durationMs };
    }
    return undefined;
  }

  private pickSfx(tag: string): PickedAsset[] {
    return this.library
      .search({ kind: "sfx", tags: [tag], publishable: true, limit: 4 })
      .map((h) => ({ id: h.id, src: this.libRel(h.file), durationMs: h.durationMs }));
  }

  private picked(a: Asset): PickedAsset {
    return { id: a.id, src: this.libRel(a.file), durationMs: a.probe.durationMs };
  }

  private async assetsOf(t: Timeline): Promise<Map<string, Asset | undefined>> {
    const ids = new Set([...t.music, ...t.sfx, ...t.video].map((x) => x.assetId).filter(Boolean) as string[]);
    const m = new Map<string, Asset | undefined>();
    for (const id of ids) m.set(id, await this.library.get(id));
    return m;
  }

  private async saveChecks(id: string, results: CheckResult[], quality?: "preview" | "final"): Promise<ChecksReport> {
    const report: ChecksReport = { at: new Date().toISOString(), quality, results, pass: blocking(results).length === 0 };
    await writeJson(path.join(this.dir(id), "checks.json"), report);
    return report;
  }

  /** Media paths in a timeline start with their mount ("projects/..." or "library/..."). */
  private rel(abs: string): string {
    const r = path.relative(this.projectsDir, abs);
    if (r.startsWith("..") || path.isAbsolute(r)) throw new Error(`media must be inside the projects folder: ${abs}`);
    return `projects/${r.split(path.sep).join("/")}`;
  }

  private libRel(file: string): string {
    return `library/${file}`;
  }
}

async function writeJson(file: string, data: unknown): Promise<void> {
  await fs.writeFile(`${file}.tmp`, JSON.stringify(data, null, 2) + "\n", "utf8");
  await fs.rename(`${file}.tmp`, file);
}

async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T;
  } catch (e: any) {
    if (e.code === "ENOENT") return undefined;
    throw e;
  }
}

async function exists(p: string): Promise<boolean> {
  return fs.access(p).then(() => true, () => false);
}
