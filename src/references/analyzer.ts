import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** What the studio measures itself from a reference video, so pacing numbers are not guesses. */
export interface Measured {
  durationS: number;
  width?: number;
  height?: number;
  aspect?: string;
  /** Scene-change times in seconds (ffmpeg scene score > threshold). */
  cutTimesS: number[];
  cuts: number;
  avgShotS?: number;
  loudnessLufs?: number;
  /** Loudness range: low (~2-3 LU) is a steady music bed, higher suggests speech with pauses. */
  lra?: number;
  hasAudio: boolean;
}

export interface AnalysisResult {
  measured: Measured;
  /** Files written into outDir, relative to it: a contact sheet and key stills. */
  stills: string[];
}

/** Measures a video and keeps a few stills for humans. Swappable (e.g. a GPU or cloud analyzer later). */
export interface Analyzer {
  analyze(video: string, outDir: string): Promise<AnalysisResult>;
}

export class FfmpegAnalyzer implements Analyzer {
  constructor(
    private readonly ffmpeg = "ffmpeg",
    private readonly ffprobe = "ffprobe",
    private readonly sceneThreshold = 0.3,
  ) {}

  async analyze(video: string, outDir: string): Promise<AnalysisResult> {
    await fs.mkdir(outDir, { recursive: true });
    const info = JSON.parse((await run(this.ffprobe, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", video])).stdout);
    const streams: any[] = info.streams ?? [];
    const v = streams.find((s) => s.codec_type === "video");
    const hasAudio = streams.some((s) => s.codec_type === "audio");
    const durationS = round(Number(info.format?.duration) || 0, 2);

    const cutTimesS = await this.cuts(video);
    const measured: Measured = {
      durationS,
      ...(v ? { width: v.width, height: v.height, aspect: aspect(v.width, v.height) } : {}),
      cutTimesS,
      cuts: cutTimesS.length,
      ...(cutTimesS.length ? { avgShotS: round(durationS / (cutTimesS.length + 1), 2) } : {}),
      hasAudio,
      ...(hasAudio ? await this.loudness(video) : {}),
    };

    const stills: string[] = [];
    // Contact sheet: one frame per second, 8 columns, enough rows for the whole video.
    const rows = Math.max(1, Math.ceil(Math.max(1, Math.floor(durationS)) / 8));
    await run(this.ffmpeg, ["-v", "error", "-y", "-i", video, "-vf", `fps=1,scale=240:-2,tile=8x${rows}`, "-frames:v", "1", "-q:v", "4", path.join(outDir, "contact-sheet.jpg")]);
    stills.push("contact-sheet.jpg");
    for (const t of keyTimes(durationS, cutTimesS)) {
      const name = `frame-${t.toFixed(1).padStart(5, "0")}s.jpg`;
      await run(this.ffmpeg, ["-v", "error", "-y", "-ss", String(t), "-i", video, "-frames:v", "1", "-vf", "scale='if(gt(iw,ih),640,-2)':'if(gt(iw,ih),-2,640)'", "-q:v", "3", path.join(outDir, name)]);
      stills.push(name);
    }
    return { measured, stills };
  }

  private async cuts(video: string): Promise<number[]> {
    const { stderr } = await run(this.ffmpeg, ["-hide_banner", "-i", video, "-an", "-vf", `select='gt(scene,${this.sceneThreshold})',showinfo`, "-f", "null", "-"], { maxBuffer: 64 * 1024 * 1024 });
    return parseShowinfoTimes(stderr);
  }

  private async loudness(video: string): Promise<Pick<Measured, "loudnessLufs" | "lra">> {
    try {
      const { stderr } = await run(this.ffmpeg, ["-hide_banner", "-nostats", "-i", video, "-vn", "-af", "ebur128", "-f", "null", "-"], { maxBuffer: 64 * 1024 * 1024 });
      const summary = stderr.slice(stderr.lastIndexOf("Summary:"));
      const i = summary.match(/I:\s+(-?[\d.]+)\s+LUFS/);
      const lra = summary.match(/LRA:\s+([\d.]+)\s+LU/);
      return { ...(i ? { loudnessLufs: Number(i[1]) } : {}), ...(lra ? { lra: Number(lra[1]) } : {}) };
    } catch {
      return {};
    }
  }
}

export function parseShowinfoTimes(stderr: string): number[] {
  return [...stderr.matchAll(/pts_time:([\d.]+)/g)].map((m) => round(Number(m[1]), 2));
}

/** Stills worth keeping: the first frame (the hook), ~1.5 s in, then up to 4 spread over the rest, snapped to cuts. */
export function keyTimes(durationS: number, cuts: number[]): number[] {
  if (durationS <= 0) return [0];
  const end = Math.max(0, durationS - 0.3);
  const want = [0.3, 1.5, ...[0.25, 0.5, 0.75].map((f) => durationS * f), end];
  const snapped = want.map((t, i) => {
    if (i < 2 || !cuts.length) return t;
    const near = cuts.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a));
    return Math.abs(near - t) < durationS * 0.1 ? Math.min(end, near + 0.3) : t; // just after the cut
  });
  const out: number[] = [];
  for (const t of snapped.map((t) => round(Math.min(t, end), 1))) if (!out.some((x) => Math.abs(x - t) < 0.8)) out.push(t);
  return out;
}

function aspect(w: number, h: number): string {
  const g = gcd(w, h);
  const a = `${w / g}:${h / g}`;
  const common: Record<string, string> = { "9:16": "9:16", "16:9": "16:9", "1:1": "1:1", "4:3": "4:3", "3:4": "3:4", "4:5": "4:5" };
  return common[a] ?? `${round(w / h, 2)}:1`;
}

function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a;
}

function round(n: number, d: number): number {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}
