import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { Shot } from "../storyboard/types.js";
import type { ProvidersConfig, ShotProvider, ShotRenderContext, ShotRenderResult } from "./types.js";

const execFileAsync = promisify(execFile);

/**
 * Renders `shot.source.kind === "entro"` shots by invoking `entro video render` (and optionally
 * `entro video keyframes` for VLM layout critique) in the Entro engine repo.
 */
export class EntroShotProvider implements ShotProvider {
  readonly kind = "entro";

  constructor(private readonly cfg: ProvidersConfig["entro"]) {}

  async captureKeyframes(shot: Shot, ctx: ShotRenderContext, timesSec?: number[]): Promise<{ outputDir: string; keyframes: Array<{ timeSeconds: number; image: string; gridImage?: string }> }> {
    await fs.mkdir(ctx.shotDir, { recursive: true });
    const cuePath = await this.ensureCueSheet(shot, ctx);
    const outDir = path.join(ctx.shotDir, "keyframes");
    const args = [
      "video", "keyframes",
      "--project", this.cfg.projectDir ?? path.join(this.cfg.repoDir, "samples", "CityBlock"),
      "--cue", cuePath,
      "--size", `${ctx.width}x${ctx.height}`,
      "--fps", String(ctx.fps),
      "--grid",
      "--backend", this.cfg.backend ?? "auto",
      "--output", outDir,
      "--json",
    ];
    if (timesSec?.length) args.push("--times", timesSec.join(","));

    const stdout = await this.runEntro(args);
    const parsed = JSON.parse(stdout) as { outputDirectory: string; keyframes: Array<{ timeSeconds: number; image: string; gridImage?: string }> };
    return { outputDir: parsed.outputDirectory, keyframes: parsed.keyframes ?? [] };
  }

  async renderShot(shot: Shot, ctx: ShotRenderContext): Promise<ShotRenderResult> {
    await fs.mkdir(ctx.shotDir, { recursive: true });
    const cuePath = await this.ensureCueSheet(shot, ctx);
    const outPath = path.join(ctx.shotDir, "render.mp4");
    const durationSec = Math.max(0.5, shot.targetDurationMs / 1000);

    const args = [
      "video", "render",
      "--project", this.cfg.projectDir ?? path.join(this.cfg.repoDir, "samples", "CityBlock"),
      "--cue", cuePath,
      "--seconds", durationSec.toFixed(2),
      "--size", `${ctx.width}x${ctx.height}`,
      "--fps", String(ctx.fps),
      "--backend", this.cfg.backend ?? "auto",
      "--output", outPath,
      "--json",
    ];
    if (shot.audioSrc) {
      const absAudio = path.isAbsolute(shot.audioSrc) ? shot.audioSrc : path.resolve(ctx.projectDir, "..", "..", shot.audioSrc);
      args.push("--audio", absAudio);
    }

    await this.runEntro(args);
    return {
      src: `projects/${ctx.projectId}/shots/${shot.id}/render.mp4`,
      outputPath: outPath,
    };
  }

  private async ensureCueSheet(shot: Shot, ctx: ShotRenderContext): Promise<string> {
    const cuePath = path.join(ctx.shotDir, "video.json");
    try {
      await fs.access(cuePath);
      return cuePath;
    } catch {
      const dur = Math.max(0.5, shot.targetDurationMs / 1000);
      const sheet = {
        version: 1,
        width: ctx.width,
        height: ctx.height,
        fps: ctx.fps,
        beats: [
          {
            id: `${shot.id}_b1`,
            startSeconds: 0,
            endSeconds: dur,
            narration: shot.narration,
            title: shot.onScreenText ?? shot.visualPrompt.slice(0, 60),
            cameraPosition: [0, 2, 6],
            cameraLookAt: [0, 0, 0],
          },
        ],
      };
      await fs.writeFile(cuePath, JSON.stringify(sheet, null, 2) + "\n", "utf8");
      return cuePath;
    }
  }

  private async runEntro(entroArgs: string[]): Promise<string> {
    const dll = path.join(this.cfg.repoDir, "src", "Entro.Cli", "bin", "Debug", "net10.0", "entro.dll");
    const { stdout } = await execFileAsync(this.cfg.dotnetBin, [dll, ...entroArgs], {
      cwd: this.cfg.repoDir,
      maxBuffer: 10 * 1024 * 1024,
    });
    return stdout.trim();
  }
}
