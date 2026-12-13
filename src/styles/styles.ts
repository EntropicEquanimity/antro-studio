import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { languageInfo, type Language } from "../i18n/language.js";
import type { FormatName, RenderStyle } from "../timeline/types.js";

/** A style file from library/styles/<name>.yaml (spec 4.2). */
export interface Style {
  name: string;
  feel?: string;
  captions: {
    fontFamily: string;
    fontWeight: number;
    sizePx: number;
    color: string;
    highlight: string;
    stroke: string;
    y: number;
    pageMs: number;
    uppercase: boolean;
  };
  video: { fit: "cover" | "blur-fill"; background: string; maxClipMs: number };
  music: { moods: string[]; volume: number; duckVolume: number; fadeInMs: number; fadeOutMs: number };
  sfx: { onCut?: string; volume: number; maxPerVideo: number };
  title: { sizePx: number; durationMs: number };
  pacing: { silencePadMs: number; minSilenceMs: number };
}

export interface FormatProfile {
  name: FormatName;
  width: number;
  height: number;
  fps: number;
  maxMs: number;
  /** Shortest a finished video should be; shorter only warns. */
  minMs?: number;
  targetMs: number;
  loudnessLufs: number;
  loudnessToleranceLu: number;
  truePeakDb: number;
  safe: { top: number; bottom: number; left: number; right: number };
  hookTextWithinMs: number;
}

export function listStyles(libraryDir: string): string[] {
  const dir = path.join(libraryDir, "styles");
  if (!existsSync(dir)) return [];
  // *.meta.yaml are style groups learned from references (library sidecars), not render styles.
  return readdirSync(dir).filter((f) => f.endsWith(".yaml") && !f.endsWith(".meta.yaml")).map((f) => f.replace(/\.yaml$/, "")).sort();
}

export function loadStyle(libraryDir: string, name: string): Style {
  const file = path.join(libraryDir, "styles", `${name}.yaml`);
  if (!existsSync(file)) {
    throw new Error(`no style "${name}"; available: ${listStyles(libraryDir).join(", ") || "none"}`);
  }
  const s = YAML.parse(readFileSync(file, "utf8"));
  return { ...s, name: s.name ?? name };
}

export function loadFormat(libraryDir: string, name: FormatName): FormatProfile {
  const file = path.join(libraryDir, "formats", "formats.yaml");
  const all = YAML.parse(readFileSync(file, "utf8")) ?? {};
  if (!all[name]) throw new Error(`no format profile "${name}" in ${file}`);
  return { name, ...all[name] };
}

/** The subset of a style the composition needs, scaled to the output width. */
export function renderStyle(style: Style, format: FormatProfile, language?: Language): RenderStyle {
  const lang = languageInfo(language);
  const k = format.width / 1080; // style sizes are written for a 1080 px wide frame
  return {
    name: style.name,
    fontFamily: style.captions.fontFamily,
    fontWeight: style.captions.fontWeight,
    captionSizePx: Math.round(style.captions.sizePx * k),
    captionColor: style.captions.color,
    captionHighlight: style.captions.highlight,
    captionStroke: style.captions.stroke,
    captionY: style.captions.y,
    captionPageMs: style.captions.pageMs,
    captionUppercase: style.captions.uppercase,
    videoFit: style.video.fit,
    background: style.video.background,
    musicVolume: style.music.volume,
    musicDuckVolume: style.music.duckVolume,
    titleSizePx: Math.round(style.title.sizePx * k),
    language: lang.code,
    ...(lang.fallbackFont ? { fontFallbacks: [lang.fallbackFont] } : {}),
  };
}
