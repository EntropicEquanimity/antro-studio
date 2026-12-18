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
  /** Whether the rough preview waits for the person ("ask") or passes by itself after `vetoHours` unless vetoed ("auto"). */
  preview: { pass: "ask" | "auto"; vetoHours: number };
  /** Default language of the brand's projects; each project can override it. */
  language: Language;
  /** The antro brand (name or id) this brand hands off to; default: the brand's own name. */
  antro?: string;
  /** Only these antro accounts (id, handle or platform:handle); default: every account that takes the format. */
  accounts?: string[];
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
  /** Idea cards (stage 1 backlog), one markdown file each. */
  ideasDir: string;
  /** One niche profile per brand (src/niche). */
  nicheDir: string;
  /** Game project folders agents may read git history from (read-only). Active folders first. */
  gameDirs: { path: string; active: boolean }[];
  /** The antro link (S4): antro on this PC, and the note added when a video uses Flow music. */
  antro: { url: string; aiMusicNote: string; syncMinutes: number };
  /** Local LLM (Ollama) for cheap jobs: tagging, summaries. Empty model = off. */
  ollama: { url: string; model: string };
  /** VoiceStudio (local speech server) for narrator voices. Engine voxcpm2 is Apache-2.0; see docs/VOICESTUDIO.md. */
  voiceStudio: { url: string; model: string; dir: string };
  /** A judge that watches the real video through the Antigravity CLI (agy). The stills judge stays as the fallback. */
  videoJudge: { enabled: boolean; bin: string; model: string; timeoutMinutes: number };
  /** Self-update from this repo's own GitHub releases (docs/UPDATES.md). */
  update: {
    repo: string;
    /** Tag prefix before the version; empty for this repo's own tags (v0.2.0). */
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
  { name: "record", title: "Record and capture", doneBy: "agent", skipFor: ["carousel"] },
  { name: "assemble", title: "Assemble", doneBy: "agent" },
  { name: "preview", title: "Preview", doneBy: "studio" },
  { name: "review", title: "Review", doneBy: "agent" },
  { name: "package", title: "Package", doneBy: "agent" },
  { name: "handoff", title: "Hand off", doneBy: "agent" },
];

const DEFAULT_GATES: Record<string, Gate> = { preview: "pause", review: "pause" }; // only pause at rough preview & final review before handoff

export function loadConfig(start = process.env.STUDIO_HOME ?? process.cwd()): Config {
  const home = findHome(path.resolve(start));
  const raw = deepMerge(readYaml(path.join(home, "studio.yaml")), readYaml(path.join(home, "studio.local.yaml")));
  const rel = (p: string) => (path.isAbsolute(p) ? p : path.join(home, p));
  const libraryDir = rel(raw.libraryDir ?? "library");
  const brands: Record<string, BrandConfig> = {};
  const rawBrands = raw.brands ?? { EMG: {}, BLS: {} };
  for (const [name, b] of Object.entries<any>(rawBrands)) {
    brands[name] = {
      gates: { ...DEFAULT_GATES, ...(b?.gates ?? {}) },
      preview: { pass: (b?.preview?.pass ?? (name === "BLS" ? "auto" : "ask")) === "auto" ? "auto" : "ask", vetoHours: Math.max(1, Number(b?.preview?.vetoHours ?? 12)) },
      language: parseLanguage(b?.language),
      antro: b?.antro ? String(b.antro) : undefined,
      accounts: Array.isArray(b?.accounts) ? b.accounts.map(String) : undefined,
    };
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
    ideasDir: rel(raw.ideasDir ?? "ideas"),
    nicheDir: rel(raw.nicheDir ?? "niche"),
    gameDirs: (raw.gameDirs ?? []).map((g: any) =>
      typeof g === "string" ? { path: g, active: true } : { path: String(g.path), active: g.active !== false },
    ),
    antro: {
      url: String(raw.antro?.url ?? "http://127.0.0.1:7373"),
      aiMusicNote: String(raw.antro?.aiMusicNote ?? "Music: AI-generated with Google Flow."),
      syncMinutes: Number(raw.antro?.syncMinutes ?? 30),
    },
    ollama: {
      url: String(raw.ollama?.url ?? "http://127.0.0.1:11434"),
      model: String(raw.ollama?.model ?? "gemma2:9b"),
    },
    voiceStudio: {
      url: String(raw.voiceStudio?.url ?? "http://127.0.0.1:3900"),
      model: String(raw.voiceStudio?.model ?? "voxcpm2"),
      dir: String(raw.voiceStudio?.dir ?? "D:/VoiceStudio"),
    },
    videoJudge: {
      enabled: raw.videoJudge?.enabled === undefined ? true : Boolean(raw.videoJudge.enabled),
      bin: String(raw.videoJudge?.bin ?? "agy"),
      model: String(raw.videoJudge?.model ?? "gemini-4-neon-high"),
      timeoutMinutes: Number(raw.videoJudge?.timeoutMinutes ?? 10),
    },
    update: {
      ...legacyUpdateRepo(String(raw.update?.repo ?? "EntropicEquanimity/antro-studio"), String(raw.update?.tagPrefix ?? "")),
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

const isPlain = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);

/** Overlay `over` on `base`: objects merge key by key, anything else (lists, numbers, text) is replaced. */
export function deepMerge(base: any, over: any): any {
  if (!isPlain(base) || !isPlain(over)) return over === undefined ? base : over;
  const out: Record<string, any> = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in base ? deepMerge(base[k], v) : v;
  return out;
}

function readYaml(file: string): any {
  if (!existsSync(file)) return {};
  return YAML.parse(readFileSync(file, "utf8")) ?? {};
}

/** Homes installed before releases moved here may still name the old shared repo (studio- tags); read this repo's own releases instead. */
function legacyUpdateRepo(repo: string, tagPrefix: string): { repo: string; tagPrefix: string } {
  if (repo.toLowerCase() === "entropicequanimity/antro-releases") return { repo: "EntropicEquanimity/antro-studio", tagPrefix: "" };
  return { repo, tagPrefix };
}
