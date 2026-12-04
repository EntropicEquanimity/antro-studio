import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Probe, Prober } from "./types.js";

const run = promisify(execFile);

/** Reads technical facts with ffprobe, and loudness with ffmpeg's EBU R128 filter. */
export class FfmpegProber implements Prober {
  constructor(
    private readonly ffprobe = "ffprobe",
    private readonly ffmpeg = "ffmpeg",
  ) {}

  async probe(absPath: string): Promise<Probe> {
    const out: Probe = {};
    const { stdout } = await run(this.ffprobe, [
      "-v", "error", "-print_format", "json", "-show_format", "-show_streams", absPath,
    ], { maxBuffer: 16 * 1024 * 1024 });
    const info = JSON.parse(stdout);
    const streams: any[] = info.streams ?? [];
    const video = streams.find((s) => s.codec_type === "video" && s.disposition?.attached_pic !== 1);
    const audio = streams.find((s) => s.codec_type === "audio");

    const dur = Number(info.format?.duration);
    if (Number.isFinite(dur) && dur > 0) out.durationMs = Math.round(dur * 1000);
    if (video) {
      out.width = video.width;
      out.height = video.height;
      out.codec = video.codec_name;
      const fps = ratio(video.avg_frame_rate);
      if (fps && fps < 1000) out.fps = Math.round(fps * 100) / 100;
    } else if (audio) {
      out.codec = audio.codec_name;
    }
    if (audio) {
      out.sampleRate = Number(audio.sample_rate) || undefined;
      out.channels = audio.channels;
      Object.assign(out, await this.loudness(absPath));
    }
    return out;
  }

  /** Integrated loudness and true peak. Failures are not fatal: the fields stay empty. */
  async loudness(absPath: string): Promise<Pick<Probe, "loudnessLufs" | "truePeakDb">> {
    try {
      const { stderr } = await run(this.ffmpeg, [
        "-hide_banner", "-nostats", "-i", absPath, "-vn", "-af", "ebur128=peak=true", "-f", "null", "-",
      ], { maxBuffer: 64 * 1024 * 1024 });
      return parseEbur128(stderr);
    } catch {
      return {};
    }
  }
}

/** Parses the summary block ffmpeg prints at the end of an ebur128 run. */
export function parseEbur128(stderr: string): Pick<Probe, "loudnessLufs" | "truePeakDb"> {
  const summary = stderr.slice(stderr.lastIndexOf("Summary:"));
  const i = summary.match(/I:\s+(-?[\d.]+|-inf)\s+LUFS/);
  const p = summary.match(/Peak:\s+(-?[\d.]+|-inf)\s+dBFS/);
  const out: Pick<Probe, "loudnessLufs" | "truePeakDb"> = {};
  if (i && i[1] !== "-inf") out.loudnessLufs = Number(i[1]);
  if (p && p[1] !== "-inf") out.truePeakDb = Number(p[1]);
  return out;
}

function ratio(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const [a, b] = s.split("/").map(Number);
  if (!b) return undefined;
  return a / b;
}
