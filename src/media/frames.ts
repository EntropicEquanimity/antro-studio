import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** One small still from a video at a moment, cached under `cacheDir`; returns its file name, or undefined if ffmpeg could not. */
export async function ensureFrame(ffmpeg: string, video: string, atMs: number, cacheDir: string): Promise<string | undefined> {
  const st = await fs.stat(video).catch(() => undefined);
  if (!st) return undefined;
  const key = createHash("sha1").update(`${video}|${st.mtimeMs}|${Math.round(atMs / 100)}`).digest("hex").slice(0, 16);
  const name = `${key}.jpg`;
  const out = path.join(cacheDir, name);
  if (await fs.stat(out).then(() => true, () => false)) return name;
  await fs.mkdir(cacheDir, { recursive: true });
  try {
    await run(ffmpeg, ["-v", "error", "-y", "-ss", (atMs / 1000).toFixed(2), "-i", video, "-frames:v", "1", "-vf", "scale=-2:270", "-q:v", "5", out], { windowsHide: true });
    return name;
  } catch {
    return undefined;
  }
}

/** Loudness peaks of an audio file: `buckets` values 0..1, for drawing a waveform. Cached next to the project. */
export async function ensurePeaks(ffmpeg: string, audio: string, buckets: number, cacheFile: string): Promise<number[] | undefined> {
  const st = await fs.stat(audio).catch(() => undefined);
  if (!st) return undefined;
  try {
    const c = JSON.parse(await fs.readFile(cacheFile, "utf8"));
    if (c.mtimeMs === st.mtimeMs && c.audio === audio && c.peaks?.length === buckets) return c.peaks;
  } catch { /* make it */ }
  try {
    const { stdout } = await run(ffmpeg, ["-v", "error", "-i", audio, "-ac", "1", "-ar", "4000", "-f", "s16le", "-"], { encoding: "buffer", maxBuffer: 1 << 30, windowsHide: true });
    const buf = stdout as unknown as Buffer;
    const n = Math.floor(buf.length / 2);
    if (!n) return undefined;
    const peaks: number[] = [];
    for (let b = 0; b < buckets; b++) {
      let m = 0;
      for (let i = Math.floor((b * n) / buckets); i < Math.floor(((b + 1) * n) / buckets); i++) m = Math.max(m, Math.abs(buf.readInt16LE(i * 2)));
      peaks.push(Math.round((m / 32768) * 100) / 100);
    }
    await fs.writeFile(cacheFile, JSON.stringify({ mtimeMs: st.mtimeMs, audio, peaks }));
    return peaks;
  } catch {
    return undefined;
  }
}
