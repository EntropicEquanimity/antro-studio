import { execFile } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { Downloaded, Downloader } from "../references/downloader.js";
import type { Http } from "./http.js";
import { DownloadError, type Extractor, type MediaFormat, type MediaInfo } from "./types.js";

const run = promisify(execFile);

export interface BuiltinDownloaderOptions {
  extractors: Extractor[];
  http: Http;
  ffmpeg?: string;
  /** Most downloads in any 24 hours (default 20). Only flagged standouts get downloaded, never bulk. */
  dailyCap?: number;
  /** Where download times are remembered between runs, for the daily cap. */
  stateFile?: string;
  now?: () => number;
}

/**
 * Our own downloader: an extractor per platform finds the media, this picks the best
 * format, downloads it, and joins separate video and audio streams with ffmpeg.
 */
export class BuiltinDownloader implements Downloader {
  readonly name = "builtin";
  private readonly ffmpeg: string;
  private readonly dailyCap: number;
  private readonly now: () => number;

  constructor(private readonly o: BuiltinDownloaderOptions) {
    this.ffmpeg = o.ffmpeg ?? "ffmpeg";
    this.dailyCap = o.dailyCap ?? 20;
    this.now = o.now ?? Date.now;
  }

  /** The shared HTTP client (set http.trace to debug a platform). */
  get http(): Http {
    return this.o.http;
  }

  extractorFor(url: string): Extractor {
    const x = this.o.extractors.find((e) => e.match(url));
    if (!x) {
      const have = this.o.extractors.map((e) => e.platform).join(", ") || "none";
      throw new DownloadError("unsupported", `no extractor for ${url} (supported: ${have})`);
    }
    return x;
  }

  /** Metadata and formats only; nothing is downloaded and the daily cap is not used. */
  info(url: string): Promise<MediaInfo> {
    return this.extractorFor(url).extract(url, this.o.http);
  }

  async download(url: string, dir: string): Promise<Downloaded> {
    const extractor = this.extractorFor(url);
    const recent = await this.recentDownloads();
    if (recent.length >= this.dailyCap) {
      throw new DownloadError("daily-cap", `daily download cap reached (${this.dailyCap} in 24 hours; downloader.dailyCap in studio.yaml)`);
    }
    const info = await extractor.extract(url, this.o.http);
    const item = info.formats.length ? info : info.entries?.find((e) => e.formats.length);
    if (!item) throw new DownloadError("no-video", `no video in ${url}`);
    const pick = pickFormats(item.formats);
    if (!pick) throw new DownloadError("no-video", `no downloadable video in ${url}`);

    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${info.platform}-${safe(item.id)}.mp4`);
    const headers = info.headers ?? {};
    if (pick.audio) {
      const v = `${file}.video`;
      const a = `${file}.audio`;
      try {
        await this.o.http.download(pick.video.url, v, headers);
        await this.o.http.download(pick.audio.url, a, headers);
        await run(this.ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-i", v, "-i", a, "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-movflags", "+faststart", file]);
      } finally {
        await fs.rm(v, { force: true });
        await fs.rm(a, { force: true });
      }
    } else {
      await this.o.http.download(pick.video.url, file, headers);
    }
    await this.remember([...recent, this.now()]);
    const { formats: _f, entries: _e, headers: _h, ...meta } = info;
    return { file, info: { ...meta, id: item.id, durationS: item.durationS ?? info.durationS } };
  }

  private async recentDownloads(): Promise<number[]> {
    if (!this.o.stateFile || !existsSync(this.o.stateFile)) return [];
    try {
      const s = JSON.parse(await fs.readFile(this.o.stateFile, "utf8"));
      const dayAgo = this.now() - 24 * 3600_000;
      return (Array.isArray(s.downloads) ? s.downloads : []).filter((t: unknown) => typeof t === "number" && t > dayAgo);
    } catch {
      return [];
    }
  }

  private async remember(times: number[]): Promise<void> {
    if (!this.o.stateFile) return;
    await fs.mkdir(path.dirname(this.o.stateFile), { recursive: true });
    await fs.writeFile(this.o.stateFile, JSON.stringify({ downloads: times }, null, 2));
  }
}

/**
 * Best progressive file, unless separate streams give a taller picture: then the tallest
 * video stream plus the highest-bitrate audio stream.
 */
export function pickFormats(formats: MediaFormat[]): { video: MediaFormat; audio?: MediaFormat } | undefined {
  const size = (f: MediaFormat) => (f.height ?? 0) * 100_000 + (f.width ?? 0) + (f.bitrate ?? 0) / 1e9;
  const best = (list: MediaFormat[], by: (f: MediaFormat) => number) => [...list].sort((x, y) => by(y) - by(x))[0];
  const progressive = best(formats.filter((f) => f.kind === "progressive" && f.hasAudio !== false), size)
    ?? best(formats.filter((f) => f.kind === "progressive"), size);
  const video = best(formats.filter((f) => f.kind === "video"), size);
  const audio = best(formats.filter((f) => f.kind === "audio"), (f) => f.bitrate ?? 0);
  if (video && audio && (!progressive || (video.height ?? 0) > (progressive.height ?? 0))) return { video, audio };
  if (progressive) return { video: progressive };
  if (video) return { video };
  return undefined;
}

export interface SmokeResult {
  url: string;
  platform?: string;
  ok: boolean;
  formats?: number;
  error?: { code: string; message: string };
}

/**
 * The weekly check: extract (never download) a few known public posts per platform. A failure
 * with code "changed" means that platform's extractor needs a fix; until then, download by hand.
 */
export async function smokeTest(d: BuiltinDownloader, urls: string[]): Promise<SmokeResult[]> {
  const out: SmokeResult[] = [];
  for (const url of urls) {
    let platform: string | undefined;
    try {
      platform = d.extractorFor(url).platform;
      const info = await d.info(url);
      const formats = info.formats.length || info.entries?.reduce((n, e) => n + e.formats.length, 0) || 0;
      out.push({ url, platform, ok: formats > 0, formats, ...(formats ? {} : { error: { code: "no-video", message: "no formats found" } }) });
    } catch (e: any) {
      out.push({ url, platform, ok: false, error: { code: e.code ?? "error", message: e.message } });
    }
  }
  return out;
}

const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "_");
