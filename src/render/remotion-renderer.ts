import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { EditProps, Timeline } from "../timeline/types.js";
import { startMediaServer } from "./media-server.js";
import type { Renderer, RenderOptions } from "./renderer.js";

const run = promisify(execFile);

export interface RemotionRendererOptions {
  /** Media `src` paths start with a mount name: "library/..." or "projects/...". */
  mounts: Record<string, string>;
  /** remotion/index.ts */
  entryPoint: string;
  ffmpeg: string;
  /** Optional Chrome path; otherwise Remotion downloads its own headless shell. */
  browserExecutable?: string;
  /** Integrated loudness target after rendering, LUFS. */
  loudnessLufs: number;
  truePeakDb: number;
}

/** Renders a timeline with Remotion, then normalises loudness with ffmpeg. */
export class RemotionRenderer implements Renderer {
  readonly name = "remotion";
  private serveUrl?: string;

  constructor(private readonly o: RemotionRendererOptions) {}

  private async bundle(): Promise<string> {
    if (this.serveUrl) return this.serveUrl;
    const { bundle } = await import("@remotion/bundler");
    this.serveUrl = await bundle({ entryPoint: this.o.entryPoint });
    return this.serveUrl;
  }

  async render(timeline: Timeline, opts: RenderOptions): Promise<void> {
    const { renderMedia, selectComposition } = await import("@remotion/renderer");
    const serveUrl = await this.bundle();
    const media = await startMediaServer(this.o.mounts);
    const raw = `${opts.outFile}.raw.mp4`;
    try {
      const inputProps: EditProps = {
        timeline,
        mediaBase: media.url,
        scale: opts.quality === "preview" ? 0.5 : 1,
      };
      const props = inputProps as unknown as Record<string, unknown>;
      const browserExecutable = this.o.browserExecutable ?? null;
      const composition = await selectComposition({ serveUrl, id: "Edit", inputProps: props, browserExecutable });
      await fs.mkdir(path.dirname(opts.outFile), { recursive: true });
      await renderMedia({
        composition,
        serveUrl,
        codec: "h264",
        outputLocation: raw,
        inputProps: props,
        browserExecutable,
        crf: opts.quality === "preview" ? 28 : 18,
        onProgress: ({ progress }) => opts.onProgress?.(progress),
      });
    } finally {
      await media.close();
    }
    await this.normalizeLoudness(raw, opts.outFile);
    await fs.rm(raw, { force: true });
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
