// Composition root: the one place that picks concrete implementations.
// Swap the renderer, index, prober or metadata format here without touching services.
import { loadConfig, type Config } from "../config/config.js";
import { SqliteIndex } from "../library/index-sqlite.js";
import { Library } from "../library/library.js";
import { FfmpegProber } from "../library/probe.js";
import { SidecarStore } from "../library/sidecar.js";
import { Taxonomy } from "../library/taxonomy.js";
import { Projects } from "../projects/projects.js";
import { FfmpegAnalyzer } from "../references/analyzer.js";
import { ManualDownloader } from "../references/downloader.js";
import { References } from "../references/references.js";
import path from "node:path";
import { systemClock, type Clock } from "../util/clock.js";

export interface Studio {
  config: Config;
  library: Library;
  projects: Projects;
  references: References;
  taxonomy: Taxonomy;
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
  const taxonomy = Taxonomy.load(path.join(config.libraryDir, "taxonomy.yaml"));
  const references = new References(
    library,
    taxonomy,
    new FfmpegAnalyzer(config.ffmpeg, config.ffprobe),
    new ManualDownloader(), // until the downloader decision is made (yt-dlp wrapper or our own)
  );
  return { config, library, projects, references, taxonomy, close: () => index.close() };
}
