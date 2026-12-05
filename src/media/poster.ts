import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface PosterInfo {
  /** Path of the poster inside the project folder, or undefined when there is no video yet. */
  file?: string;
  /** Which video it came from, relative to the project folder. */
  source?: string;
  durationMs?: number;
  /** Why there is no poster (shown to agents; the UI falls back to a brand colour). */
  error?: string;
}

const VIDEO = /\.(mp4|mov|webm|mkv|m4v)$/i;

/** The newest, most finished video of a project: final, then preview, then the first raw clip. */
export async function pickSource(folder: string): Promise<string | undefined> {
  for (const f of ["renders/final.mp4", "renders/preview.mp4"]) {
    if (await fs.stat(path.join(folder, f)).then((s) => s.isFile(), () => false)) return f;
  }
  const raw = await fs.readdir(path.join(folder, "media", "raw")).catch(() => [] as string[]);
  const first = raw.filter((f) => VIDEO.test(f)).sort()[0];
  return first ? `media/raw/${first}` : undefined;
}

/**
 * A real frame of the project's video, cached next to it as poster.jpg (+ poster.json).
 * It is made again only when the video is newer than the poster.
 */
export async function ensurePoster(folder: string, tools: { ffmpeg: string; ffprobe: string }): Promise<PosterInfo> {
  const source = await pickSource(folder);
  if (!source) return {};
  const video = path.join(folder, source);
  const out = path.join(folder, "poster.jpg");
  const meta = path.join(folder, "poster.json");
  const vs = await fs.stat(video);
  const cached = await fs.readFile(meta, "utf8").then((t) => JSON.parse(t) as { source: string; mtimeMs: number; durationMs?: number }, () => undefined);
  if (cached && cached.source === source && cached.mtimeMs === vs.mtimeMs && (await fs.stat(out).then(() => true, () => false))) {
    return { file: "poster.jpg", source, durationMs: cached.durationMs };
  }
  try {
    const durationMs = await duration(tools.ffprobe, video);
    // A frame a fifth of the way in avoids the black or title-less first frame.
    const at = durationMs ? Math.min(durationMs / 5000, 8) : 0.5;
    await run(tools.ffmpeg, ["-v", "error", "-y", "-ss", at.toFixed(2), "-i", video, "-frames:v", "1", "-vf", "scale=-2:480", "-q:v", "4", out], { windowsHide: true });
    await fs.writeFile(meta, JSON.stringify({ source, mtimeMs: vs.mtimeMs, durationMs }));
    return { file: "poster.jpg", source, durationMs };
  } catch (e: any) {
    return { source, error: `could not make a poster: ${String(e.message ?? e).split("\n")[0]}` };
  }
}

async function duration(ffprobe: string, file: string): Promise<number | undefined> {
  try {
    const { stdout } = await run(ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { windowsHide: true });
    const s = Number(stdout.trim());
    return Number.isFinite(s) && s > 0 ? Math.round(s * 1000) : undefined;
  } catch {
    return undefined;
  }
}
