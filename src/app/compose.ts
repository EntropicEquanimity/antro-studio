// Composition root: the one place that picks concrete implementations.
// Swap the renderer, transcriber, index, prober or metadata format here without touching services.
import { existsSync } from "node:fs";
import path from "node:path";
import { loadConfig, type Config } from "../config/config.js";
import { SqliteIndex } from "../library/index-sqlite.js";
import { Library } from "../library/library.js";
import { FfmpegProber } from "../library/probe.js";
import { SidecarStore } from "../library/sidecar.js";
import { ProjectDocs } from "../docs/docs.js";
import { Ideas } from "../ideas/ideas.js";
import { Niche } from "../niche/niche.js";
import { EvalStore } from "../taste/eval.js";
import { TasteSignals } from "../taste/signals.js";
import { Production } from "../production/production.js";
import { Projects } from "../projects/projects.js";
import { FfmpegRenderer } from "../render/ffmpeg-renderer.js";
import { WhisperCppTranscriber } from "../transcribe/transcriber.js";
import { VoiceTakes } from "../voice/voice.js";
import { VoiceStudioClient } from "../voice/voicestudio.js";
import { NarratorStore } from "../voice/narrators.js";
import { Taxonomy } from "../library/taxonomy.js";
import { FfmpegAnalyzer } from "../references/analyzer.js";
import { ManualDownloader, type Downloader } from "../references/downloader.js";
import { BuiltinDownloader } from "../downloaders/downloader.js";
import { CookieJar } from "../downloaders/cookies.js";
import { Http } from "../downloaders/http.js";
import { InstagramExtractor } from "../downloaders/instagram.js";
import { FfmpegAudioAnalyzer } from "../references/audio.js";
import { References } from "../references/references.js";
import { systemClock, type Clock } from "../util/clock.js";
import { HttpAntro } from "../antro/client.js";
import { AntroLink } from "../antro/link.js";
import { readAntroToken } from "../antro/token.js";
import type { Antro } from "../antro/types.js";
import { promises as fsp } from "node:fs";

export interface Studio {
  config: Config;
  library: Library;
  projects: Projects;
  references: References;
  taxonomy: Taxonomy;
  production: Production;
  ideas: Ideas;
  niche: Niche;
  docs: ProjectDocs;
  /** The voiceover as takes (record in the web page, retake, pick, join). */
  voice: VoiceTakes;
  /** The local VoiceStudio speech server and the narrators made in it. */
  voiceStudio: VoiceStudioClient;
  narrators: NarratorStore;
  taste: TasteSignals;
  eval: EvalStore;
  /** Our own downloader, also used by `studio fetch` and its smoke test. */
  downloader: BuiltinDownloader;
  /** The antro link (S4): hand off, sync. */
  antro: AntroLink;
  clock: Clock;
  /** Rebuilds the search index from the sidecars when it was just created (fresh clone). Call once before use. */
  ready(): Promise<void>;
  close(): void;
}

export function compose(config: Config = loadConfig(), clock: Clock = systemClock, o: { antro?: Antro } = {}): Studio {
  const index = new SqliteIndex(config.indexFile);
  const prober = new FfmpegProber(config.ffprobe, config.ffmpeg);
  const library = new Library(config.libraryDir, new SidecarStore(config.libraryDir), index, prober, clock);
  const projects = new Projects(config.projectsDir, config.stages, config.brands, clock);
  const transcriber = new WhisperCppTranscriber({
    dir: config.toolsDir,
    version: config.whisper.version,
    model: config.whisper.model,
    multilingualModel: config.whisper.multilingualModel,
    ffmpeg: config.ffmpeg,
  });
  const builtin = new BuiltinDownloader({
    // One extractor per platform; YouTube stays manual for now (decided 2026-12-05).
    extractors: [new InstagramExtractor(config.downloader.instagram)],
    http: new Http({
      delayMs: config.downloader.delayMs,
      cookies: config.downloader.cookiesFile && existsSync(config.downloader.cookiesFile) ? CookieJar.fromNetscapeFile(config.downloader.cookiesFile) : undefined,
    }),
    ffmpeg: config.ffmpeg,
    dailyCap: config.downloader.dailyCap,
    stateFile: config.downloader.stateFile,
  });
  const downloader: Downloader = config.downloader.kind === "manual" ? new ManualDownloader() : builtin;
  const taxonomy = Taxonomy.load(path.join(config.libraryDir, "taxonomy.yaml"));
  const references = new References(
    library,
    taxonomy,
    new FfmpegAnalyzer(config.ffmpeg, config.ffprobe),
    downloader,
    new FfmpegAudioAnalyzer(config.ffmpeg),
    // References come in any language (English, Chinese, Spanish...), so a multilingual model with auto-detect.
    new WhisperCppTranscriber({
      dir: config.toolsDir,
      version: config.whisper.version,
      model: config.whisper.referenceModel,
      language: config.whisper.referenceLanguage,
      ffmpeg: config.ffmpeg,
    }),
  );
  const renderer = new FfmpegRenderer({
    mounts: { library: config.libraryDir, projects: config.projectsDir },
    ffmpeg: config.ffmpeg,
    loudnessLufs: -14,
    truePeakDb: -1.5,
  });
  const production = new Production(
    config.projectsDir, config.libraryDir, projects, library, prober, transcriber, renderer, config.ffmpeg,
  );
  const ideas = new Ideas(config.ideasDir, clock);
  const niche = new Niche(config.nicheDir, () => Object.keys(config.brands), clock);
  const docs = new ProjectDocs((id) => projects.folder(id), clock);
  const voice = new VoiceTakes({ ffmpeg: config.ffmpeg, folder: (id) => projects.folder(id) });
  const voiceStudio = new VoiceStudioClient({ url: config.voiceStudio.url, model: config.voiceStudio.model });
  const narrators = new NarratorStore({ libraryDir: config.libraryDir });
  const taste = new TasteSignals(config.libraryDir, (id) => projects.folder(id), clock);
  const evalStore = new EvalStore(config, { prober, downloader, library, taste, clock });
  const antro = new AntroLink({
    antro: o.antro ?? new HttpAntro({ url: config.antro.url, token: readAntroToken }),
    projects, docs, library, taste, config, clock,
    lastReview: async (id) => {
      const dir = path.join(projects.folder(id), "review");
      const names = (await fsp.readdir(dir).catch(() => [] as string[])).filter((n) => /^\d+\.json$/.test(n)).sort();
      return names.length ? JSON.parse(await fsp.readFile(path.join(dir, names.at(-1)!), "utf8")) : undefined;
    },
  });
  return { config, library, projects, references, taxonomy, production, ideas, niche, docs, voice, voiceStudio, narrators, taste, eval: evalStore, downloader: builtin, antro, clock,
    ready: async () => {
      if (index.created) await library.reindex();
    },
    close: () => index.close() };
}
