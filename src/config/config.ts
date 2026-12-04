import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { parseLanguage, type Language } from "../i18n/language.js";

export type Gate = "pause" | "continue";
export type Format = "long" | "short" | "carousel";

export interface StageDef {
  name: string;
  title: string;
  /** "person" = this stage is done by the person (recording, capture). */
  doneBy: "agent" | "person" | "studio";
  /** Formats that skip this stage. */
  skipFor?: Format[];
}

export interface BrandConfig {
  /** Gate after each stage. Stages not listed continue. */
  gates: Record<string, Gate>;
  /** Default language of the brand's projects; each project can override it. */
  language: Language;
}

export interface Config {
  /** Folder holding studio.yaml; relative paths below resolve against it. */
  home: string;
  libraryDir: string;
  projectsDir: string;
  indexFile: string;
  ffmpeg: string;
  ffprobe: string;
  port: number;
  stages: StageDef[];
  brands: Record<string, BrandConfig>;
  /** Upper limit of judge revise rounds before asking the person (spec Q8). */
  maxReviseRounds: number;
  /** whisper.cpp install and model (installed on first use into toolsDir). */
  whisper: {
    version: string;
    model: string;
    /** Model for Chinese and Spanish projects. */
    multilingualModel: string;
    language: string;
    /** For reference videos in any language: a multilingual model and auto-detected language. */
    referenceModel: string;
    referenceLanguage: string;
  };
  /** Our own reference downloader (src/downloaders). */
  downloader: {
    /** "builtin" = our extractors; "manual" = the person downloads files and runs `ref add <file>`. */
    kind: "builtin" | "manual";
    /** Netscape cookies.txt of a throwaway account, if signed-out access gets blocked. Never a brand account. */
    cookiesFile?: string;
    /** Most downloads in any 24 hours. */
    dailyCap: number;
    /** Gap between requests. */
    delayMs: number;
    /** Where downloads land before analysis (deleted after). */
    dir: string;
    /** Download history for the daily cap. */
    stateFile: string;
    /** Known public posts the weekly smoke test extracts (never downloads). */
    smokeUrls: string[];
    instagram: { appId?: string; docId?: string };
  };
  /** Downloaded tools (whisper.cpp, models). Git-ignored. */
  toolsDir: string;
  /** Chrome for rendering; empty = Remotion downloads its own headless shell. */
  browserExecutable?: string;
  /** Idea cards (stage 1 backlog), one markdown file each. */
  ideasDir: string;
  /** Game project folders agents may read git history from (read-only). Active folders first. */
  gameDirs: { path: string; active: boolean }[];
  /** Self-update from the shared public releases repo (docs/UPDATES.md). */
  update: {
    repo: string;
    /** This app's tags in the shared repo: studio-v0.2.0. */
    tagPrefix: string;
    asset: string;
    /** tell (show "Update ready"), auto (install when idle) or off. `studio update mode` overrides it. */
    mode: "tell" | "auto" | "off";
    checkHours: number;
    prerelease: boolean;
    apiBase: string;
  };
}

// Defaults in code, overrides in studio.yaml, then studio.local.yaml (not in git).
export const DEFAULT_STAGES: StageDef[] = [
  { name: "ideate", title: "Ideate", doneBy: "agent" },
  { name: "brief", title: "Brief", doneBy: "agent" },
  { name: "research", title: "Research", doneBy: "agent" },
  { name: "script", title: "Script", doneBy: "agent" },
  { name: "record", title: "Record and capture", doneBy: "person", skipFor: ["carousel"] },
  { name: "assemble", title: "Assemble", doneBy: "agent" },
  { name: "preview", title: "Preview", doneBy: "studio" },
  { name: "review", title: "Review", doneBy: "agent" },
  { name: "package", title: "Package", doneBy: "agent" },
  { name: "handoff", title: "Hand off", doneBy: "agent" },
];

const DEFAULT_GATES: Record<string, Gate> = { script: "pause", review: "pause" }; // spec Q4

export function loadConfig(start = process.env.STUDIO_HOME ?? process.cwd()): Config {
  const home = findHome(path.resolve(start));
  const raw = { ...readYaml(path.join(home, "studio.yaml")), ...readYaml(path.join(home, "studio.local.yaml")) };
  const rel = (p: string) => (path.isAbsolute(p) ? p : path.join(home, p));
  const libraryDir = rel(raw.libraryDir ?? "library");
  const brands: Record<string, BrandConfig> = {};
  const rawBrands = raw.brands ?? { A: {}, B: {} };
  for (const [name, b] of Object.entries<any>(rawBrands)) {
    brands[name] = { gates: { ...DEFAULT_GATES, ...(b?.gates ?? {}) }, language: parseLanguage(b?.language) };
  }
  return {
    home,
    libraryDir,
    projectsDir: rel(raw.projectsDir ?? "projects"),
    indexFile: rel(raw.indexFile ?? path.join(path.relative(home, libraryDir) || ".", ".index", "index.db")),
    ffmpeg: raw.ffmpeg ?? "ffmpeg",
    ffprobe: raw.ffprobe ?? "ffprobe",
    port: Number(raw.port ?? 7374),
    stages: raw.stages ?? DEFAULT_STAGES,
    brands,
    maxReviseRounds: Number(raw.maxReviseRounds ?? 3),
    whisper: {
      version: String(raw.whisper?.version ?? "1.7.6"),
      model: String(raw.whisper?.model ?? "medium.en"),
      multilingualModel: String(raw.whisper?.multilingualModel ?? "large-v3-turbo"),
      language: String(raw.whisper?.language ?? "en"),
      referenceModel: String(raw.whisper?.referenceModel ?? "small"),
      referenceLanguage: String(raw.whisper?.referenceLanguage ?? "auto"),
    },
    downloader: {
      kind: raw.downloader?.kind === "manual" ? "manual" : "builtin",
      cookiesFile: raw.downloader?.cookiesFile ? rel(String(raw.downloader.cookiesFile)) : undefined,
      dailyCap: Number(raw.downloader?.dailyCap ?? 20),
      delayMs: Number(raw.downloader?.delayMs ?? 3000),
      dir: rel(raw.downloader?.dir ?? ".cache/downloads"),
      stateFile: rel(raw.downloader?.stateFile ?? ".cache/downloader.json"),
      smokeUrls: (raw.downloader?.smokeUrls ?? []).map(String),
      instagram: {
        appId: raw.downloader?.instagram?.appId ? String(raw.downloader.instagram.appId) : undefined,
        docId: raw.downloader?.instagram?.docId ? String(raw.downloader.instagram.docId) : undefined,
      },
    },
    toolsDir: rel(raw.toolsDir ?? ".tools"),
    browserExecutable: raw.browserExecutable || process.env.STUDIO_BROWSER || undefined,
    ideasDir: rel(raw.ideasDir ?? "ideas"),
    gameDirs: (raw.gameDirs ?? []).map((g: any) =>
      typeof g === "string" ? { path: g, active: true } : { path: String(g.path), active: g.active !== false },
    ),
    update: {
      repo: String(raw.update?.repo ?? "EntropicEquanimity/antro-releases"),
      tagPrefix: String(raw.update?.tagPrefix ?? "studio-"),
      asset: String(raw.update?.asset ?? "antro-studio.tar.gz"),
      mode: (["tell", "auto", "off"].includes(raw.update?.mode) ? raw.update.mode : "tell") as "tell" | "auto" | "off",
      checkHours: Number(raw.update?.checkHours ?? 6),
      prerelease: Boolean(raw.update?.prerelease ?? false),
      apiBase: String(raw.update?.apiBase ?? "https://api.github.com"),
    },
  };
}

/** Walk up from start to the folder that has studio.yaml; fall back to start. */
function findHome(start: string): string {
  let dir = start;
  for (;;) {
    if (existsSync(path.join(dir, "studio.yaml"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return start;
    dir = up;
  }
}

function readYaml(file: string): any {
  if (!existsSync(file)) return {};
  return YAML.parse(readFileSync(file, "utf8")) ?? {};
}
