// Composition root: the one place that picks concrete implementations.
// Swap the renderer, index, prober or metadata format here without touching services.
import { loadConfig, type Config } from "../config/config.js";
import { SqliteIndex } from "../library/index-sqlite.js";
import { Library } from "../library/library.js";
import { FfmpegProber } from "../library/probe.js";
import { SidecarStore } from "../library/sidecar.js";
import { Projects } from "../projects/projects.js";
import { systemClock, type Clock } from "../util/clock.js";

export interface Studio {
  config: Config;
  library: Library;
  projects: Projects;
  close(): void;
}

export function compose(config: Config = loadConfig(), clock: Clock = systemClock): Studio {
  const index = new SqliteIndex(config.indexFile);
  const library = new Library(
    config.libraryDir,
    new SidecarStore(config.libraryDir),
    index,
    new FfmpegProber(config.ffprobe, config.ffmpeg),
    clock,
  );
  const projects = new Projects(config.projectsDir, config.stages, config.brands, clock);
  return { config, library, projects, close: () => index.close() };
}
