import { execFile, spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** A small picture of a video or image file, cached as <cache>/<key>.jpg. Returns the file, or undefined if ffmpeg cannot read it. */
export async function ensureThumb(ffmpeg: string, source: string, cacheFile: string, atS = 1): Promise<string | undefined> {
  const st = await fs.stat(source).catch(() => undefined);
  if (!st) return undefined;
  const cached = await fs.stat(cacheFile).catch(() => undefined);
  if (cached && cached.mtimeMs >= st.mtimeMs) return cacheFile;
  await fs.mkdir(path.dirname(cacheFile), { recursive: true });
  const attempt = (seek: number) => run(ffmpeg, ["-v", "error", "-y", ...(seek ? ["-ss", String(seek)] : []), "-i", source, "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "5", cacheFile], { windowsHide: true });
  try {
    await attempt(atS);
    if (!(await fs.stat(cacheFile).catch(() => undefined))?.size) await attempt(0); // clip shorter than the seek point
  } catch {
    try { await attempt(0); } catch { return undefined; }
  }
  return (await fs.stat(cacheFile).catch(() => undefined))?.size ? cacheFile : undefined;
}

/** Loudness peaks of an audio file: `buckets` values from 0 to 1 for drawing a waveform. */
export async function ensurePeaks(ffmpeg: string, audio: string, buckets: number, cacheFile: string): Promise<number[] | undefined> {
  const st = await fs.stat(audio).catch(() => undefined);
  if (!st) return undefined;
  try {
    const c = JSON.parse(await fs.readFile(cacheFile, "utf8")) as { mtimeMs: number; peaks: number[] };
    if (c.mtimeMs === st.mtimeMs && c.peaks.length === buckets) return c.peaks;
  } catch { /* not cached yet */ }
  const pcm = await decode(ffmpeg, audio);
  if (!pcm || pcm.length < 2) return undefined;
  const n = Math.floor(pcm.length / 2);
  const peaks: number[] = [];
  for (let b = 0; b < buckets; b++) {
    const from = Math.floor((b * n) / buckets);
    const to = Math.max(from + 1, Math.floor(((b + 1) * n) / buckets));
    let m = 0;
    for (let i = from; i < to && i < n; i++) m = Math.max(m, Math.abs(pcm.readInt16LE(i * 2)));
    peaks.push(Math.round((m / 32768) * 100) / 100);
  }
  await fs.mkdir(path.dirname(cacheFile), { recursive: true });
  await fs.writeFile(cacheFile, JSON.stringify({ mtimeMs: st.mtimeMs, peaks }));
  return peaks;
}

/** Mono 4 kHz signed 16-bit samples: plenty for a picture of the loudness. */
function decode(ffmpeg: string, audio: string): Promise<Buffer | undefined> {
  return new Promise((resolve) => {
    const p = spawn(ffmpeg, ["-v", "error", "-i", audio, "-vn", "-ac", "1", "-ar", "4000", "-f", "s16le", "-"], { windowsHide: true });
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.on("error", () => resolve(undefined));
    p.on("close", (code) => resolve(code === 0 ? Buffer.concat(chunks) : undefined));
  });
}

/** Runs at most `n` jobs at once, so opening a big library page does not start dozens of ffmpeg processes. */
export function limiter(n: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(job: () => Promise<T>): Promise<T> => {
    if (active >= n) await new Promise<void>((r) => waiting.push(r));
    active++;
    try { return await job(); } finally { active--; waiting.shift()?.(); }
  };
}
