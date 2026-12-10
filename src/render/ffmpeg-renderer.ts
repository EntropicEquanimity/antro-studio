import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AudioClip, MusicClip, Timeline } from "../timeline/types.js";
import { buildAss } from "./ass.js";
import { fontsDir } from "./fonts.js";
import type { Renderer, RenderOptions } from "./renderer.js";
import { runHidden } from "../util/proc.js";

const run = runHidden;

export interface FfmpegRendererOptions {
  /** Media `src` paths start with a mount name: "library/..." or "projects/...". */
  mounts: Record<string, string>;
  ffmpeg: string;
  /** Integrated loudness target after rendering, LUFS. */
  loudnessLufs: number;
  truePeakDb: number;
}

const ENV_RATE = 4000;
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
const sec = (ms: number) => (ms / 1000).toFixed(3);

/** Escapes a path for use inside a filter option (Windows drive colons included). */
const filterPath = (p: string) => `'${p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'")}'`;

/**
 * Renders a timeline with ffmpeg alone: video clips, captions and titles (as an ASS file drawn by
 * libass), voice, music and sound effects, then normalises loudness. No browser involved.
 */
export class FfmpegRenderer implements Renderer {
  readonly name = "ffmpeg";

  constructor(private readonly o: FfmpegRendererOptions) {}

  /** "library/x.mp3" to the file on disk; refuses paths that leave the mount. */
  resolve(src: string): string {
    const [mount, ...rest] = src.split("/");
    const root = this.o.mounts[mount];
    if (!root) throw new Error(`unknown media location in ${src}`);
    const file = path.resolve(root, ...rest);
    if (path.relative(root, file).startsWith("..")) throw new Error(`media path ${src} leaves its folder`);
    return file;
  }

  async render(t: Timeline, opts: RenderOptions): Promise<void> {
    const scale = opts.quality === "preview" ? 0.5 : 1;
    const w = even(t.width * scale);
    const h = even(t.height * scale);
    const work = await fs.mkdtemp(path.join(tmpdir(), "studio-render-"));
    const raw = `${opts.outFile}.raw.mp4`;
    try {
      await fs.mkdir(path.dirname(opts.outFile), { recursive: true });
      const { args } = await this.plan(t, w, h, scale, work, raw, opts.quality);
      await this.exec(args, t.durationMs, opts.onProgress);
      await this.normalizeLoudness(raw, opts.outFile);
    } finally {
      await fs.rm(work, { recursive: true, force: true });
      await fs.rm(raw, { force: true });
    }
  }

  private flag?: Promise<string[]>;

  /**
   * How to hand ffmpeg the filter graph from a file. ffmpeg 7 added `-/filter_complex <file>` and ffmpeg 9
   * removed the old `-filter_complex_script`, so ask the installed ffmpeg which one it has.
   */
  graphFlag(): Promise<string[]> {
    this.flag ??= run(this.o.ffmpeg, ["-hide_banner", "-version"])
      .then(({ stdout }) => {
        const m = /version\s+n?(\d+)\./i.exec(stdout);
        return m && Number(m[1]) < 7 ? ["-filter_complex_script"] : ["-/filter_complex"];
      })
      .catch(() => ["-/filter_complex"]);
    return this.flag;
  }

  /** Builds the ffmpeg inputs and the filter graph. Exposed for tests. */
  async plan(t: Timeline, w: number, h: number, scale: number, work: string, out: string, quality: "preview" | "final") {
    const inputs: string[] = [];
    const addInput = (...a: string[]) => {
      inputs.push(...a);
      return inputs.filter((x) => x === "-i").length - 1;
    };
    const g: string[] = [];
    const dur = sec(t.durationMs);
    const hex = t.style.background.replace("#", "");
    const bg = /^[0-9a-f]{3}$/i.test(hex) ? `0x${[...hex].map((c) => c + c).join("")}` : /^[0-9a-f]{6}$/i.test(hex) ? `0x${hex}` : "black";
    g.push(`color=c=${bg}:s=${w}x${h}:r=${t.fps}:d=${dur}[b0]`);

    // Picture: each clip is laid onto the background at its time.
    let last = "b0";
    t.video.forEach((c, i) => {
      const n = addInput("-i", this.resolve(c.src));
      const pre = `[${n}:v]trim=start=${sec(c.trimStartMs)}:duration=${sec(c.durationMs)},setpts=PTS-STARTPTS,fps=${t.fps},setsar=1`;
      const place = `setpts=PTS+${sec(c.atMs)}/TB`;
      if (t.style.videoFit === "cover") {
        g.push(`${pre},scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},${place}[c${i}]`);
      } else {
        // Blurred, darkened copy fills the frame behind the clip (blurred small, then enlarged: much faster).
        const sw = even(w / 8);
        const sh = even(h / 8);
        g.push(`${pre},split[s${i}a][s${i}b]`);
        g.push(`[s${i}a]scale=${sw}:${sh}:force_original_aspect_ratio=increase,crop=${sw}:${sh},gblur=sigma=5,lutyuv=y=val*0.55,scale=${w}:${h}[s${i}bg]`);
        g.push(`[s${i}b]scale=${w}:${h}:force_original_aspect_ratio=decrease[s${i}fg]`);
        g.push(`[s${i}bg][s${i}fg]overlay=(W-w)/2:(H-h)/2,${place}[c${i}]`);
      }
      g.push(`[${last}][c${i}]overlay=eof_action=pass[b${i + 1}]`);
      last = `b${i + 1}`;
    });
    const assFile = path.join(work, "captions.ass");
    await fs.writeFile(assFile, buildAss(t, w, h, scale));
    g.push(`[${last}]ass=${filterPath(assFile)}:fontsdir=${filterPath(fontsDir)},format=yuv420p[outv]`);

    // Sound: everything padded to the full length, summed, then scaled back up (amix divides by the number of inputs).
    const mix: string[] = [];
    const voice = (c: AudioClip, label: string, durMs: number, extra = "") => {
      const n = addInput("-i", this.resolve(c.src));
      g.push(`[${n}:a]atrim=start=${sec(c.trimStartMs)}:duration=${sec(durMs)},asetpts=PTS-STARTPTS${extra},volume=${c.volume},${place(c.atMs)}[${label}]`);
      mix.push(label);
    };
    const place = (atMs: number) =>
      `aformat=sample_rates=48000:channel_layouts=stereo,adelay=${Math.round(atMs)}|${Math.round(atMs)},apad=whole_dur=${dur}`;
    t.voice.forEach((c, i) => voice(c, `v${i}`, c.durationMs));
    t.sfx.forEach((s, i) => voice({ ...s, durationMs: 2000, trimStartMs: 0 }, `x${i}`, 2000));
    for (const [i, m] of t.music.entries()) {
      const n = addInput("-i", this.resolve(m.src));
      const env = path.join(work, `music-${i}.f32`);
      await fs.writeFile(env, musicEnvelope(m, t));
      const e = addInput("-f", "f32le", "-ar", String(ENV_RATE), "-ac", "1", "-i", env);
      const loop = m.loop ? ",aloop=loop=-1:size=2147483647" : "";
      g.push(`[${n}:a]atrim=start=${sec(m.trimStartMs)},asetpts=PTS-STARTPTS${loop},atrim=duration=${sec(m.durationMs)},aformat=sample_rates=48000:channel_layouts=stereo[m${i}raw]`);
      g.push(`[${e}:a]aresample=48000,aformat=channel_layouts=stereo[m${i}env]`);
      g.push(`[m${i}raw][m${i}env]amultiply,${place(m.atMs)}[m${i}]`);
      mix.push(`m${i}`);
    }
    g.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${dur}[sil]`);
    mix.push("sil");
    g.push(`${mix.map((l) => `[${l}]`).join("")}amix=inputs=${mix.length}:duration=longest:dropout_transition=0,volume=${mix.length}[outa]`);

    const crf = quality === "preview" ? 28 : 18;
    const graph = g.join(";\n");
    await fs.writeFile(path.join(work, "graph.txt"), graph);
    const args = [
      "-hide_banner", "-nostats", "-y", ...inputs, ...(await this.graphFlag()), path.join(work, "graph.txt"),
      "-map", "[outv]", "-map", "[outa]", "-t", dur,
      "-c:v", "libx264", "-preset", quality === "preview" ? "veryfast" : "medium", "-crf", String(crf), "-pix_fmt", "yuv420p", "-r", String(t.fps),
      "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", out,
    ];
    return { args, graph };
  }

  private exec(args: string[], durationMs: number, onProgress?: (f: number) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const p = spawn(this.o.ffmpeg, [...args, "-progress", "pipe:1", "-loglevel", "error"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      let err = "";
      p.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
      p.stdout.on("data", (d: Buffer) => {
        const m = [...d.toString().matchAll(/out_time_(?:us|ms)=(\d+)/g)].at(-1);
        if (m && onProgress) onProgress(Math.min(1, Number(m[1]) / 1000 / durationMs));
      });
      p.on("error", reject);
      p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg could not render the video: ${err.trim() || `exit ${code}`}`))));
    });
  }

  /** Two-pass EBU R128 loudness normalisation; video is copied untouched. */
  private async normalizeLoudness(input: string, output: string): Promise<void> {
    const target = `I=${this.o.loudnessLufs}:TP=${this.o.truePeakDb}:LRA=11`;
    const { stderr } = await run(this.o.ffmpeg, [
      "-hide_banner", "-nostats", "-i", input, "-af", `loudnorm=${target}:print_format=json`, "-f", "null", "-",
    ], { maxBuffer: 64 * 1024 * 1024 });
    const json = stderr.slice(stderr.lastIndexOf("{"), stderr.lastIndexOf("}") + 1);
    let m: Record<string, string> | undefined;
    try {
      m = JSON.parse(json);
    } catch {
      m = undefined;
    }
    const silent = !m || !Number.isFinite(Number(m.input_i));
    const filter = silent
      ? "anull"
      : `loudnorm=${target}:measured_I=${m!.input_i}:measured_TP=${m!.input_tp}:measured_LRA=${m!.input_lra}:measured_thresh=${m!.input_thresh}:offset=${m!.target_offset}:linear=true`;
    await run(this.o.ffmpeg, [
      "-v", "error", "-y", "-i", input, "-c:v", "copy", "-af", filter, "-ar", "48000", "-c:a", "aac", "-b:a", "192k",
      "-movflags", "+faststart", output,
    ], { maxBuffer: 64 * 1024 * 1024 });
  }
}

type Span = { startMs: number; endMs: number };

/** Words merged into spans of continuous speech. */
export function speechRanges(t: Timeline): Span[] {
  const out: Span[] = [];
  for (const w of t.captions) {
    const last = out.at(-1);
    if (last && w.startMs - last.endMs < 400) last.endMs = Math.max(last.endMs, w.endMs);
    else out.push({ startMs: w.startMs, endMs: w.endMs });
  }
  return out;
}

export function distanceToSpeech(ms: number, spans: Span[]): number {
  let best = Infinity;
  for (const s of spans) {
    if (ms >= s.startMs && ms <= s.endMs) return 0;
    best = Math.min(best, Math.abs(ms - s.startMs), Math.abs(ms - s.endMs));
  }
  return best;
}

/** The music's loudness over time (volume x fades x ducking under speech), as raw float samples. */
export function musicEnvelope(clip: MusicClip, t: Timeline): Buffer {
  const spans = speechRanges(t);
  const n = Math.max(1, Math.ceil((clip.durationMs / 1000) * ENV_RATE));
  const out = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const local = (i / ENV_RATE) * 1000;
    const fadeIn = clip.fadeInMs ? Math.min(1, local / clip.fadeInMs) : 1;
    const fadeOut = clip.fadeOutMs ? Math.min(1, (clip.durationMs - local) / clip.fadeOutMs) : 1;
    let level = clip.volume;
    if (clip.duck) {
      // Full duck while speaking, easing back up over 250 ms after the voice stops.
      const k = Math.min(1, distanceToSpeech(clip.atMs + local, spans) / 250);
      level = t.style.musicDuckVolume + (clip.volume - t.style.musicDuckVolume) * k;
    }
    out.writeFloatLE(Math.max(0, level * Math.max(0, fadeIn) * Math.max(0, fadeOut)), i * 4);
  }
  return out;
}
