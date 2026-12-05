import path from "node:path";
import type { AssetKind } from "./types.js";

export interface KindInfo {
  kind: AssetKind;
  /** Folder under the library root. */
  folder: string;
  /** Prefix of asset ids, so an id says what it is at a glance. */
  prefix: string;
}

// Data, not logic: add a kind by adding a row (and the AssetKind union member).
export const KINDS: readonly KindInfo[] = [
  { kind: "music", folder: "music", prefix: "mus" },
  { kind: "sfx", folder: "sfx", prefix: "sfx" },
  { kind: "voice", folder: "voice", prefix: "vox" },
  { kind: "footage", folder: "footage", prefix: "ftg" },
  { kind: "image", folder: "images", prefix: "img" },
  { kind: "font", folder: "fonts", prefix: "fnt" },
  { kind: "motion", folder: "motion", prefix: "mot" },
  { kind: "transition", folder: "transitions", prefix: "trn" },
  { kind: "caption", folder: "captions", prefix: "cap" },
  { kind: "hook", folder: "hooks", prefix: "hok" },
  { kind: "style", folder: "styles", prefix: "sty" },
  { kind: "reference", folder: "references", prefix: "ref" },
  { kind: "rubric", folder: "rubrics", prefix: "rub" },
  { kind: "research", folder: "research", prefix: "rsh" },
];

export function kindInfo(kind: AssetKind): KindInfo {
  const k = KINDS.find((x) => x.kind === kind);
  if (!k) throw new Error(`unknown asset kind: ${kind}`);
  return k;
}

export function isKind(s: string): s is AssetKind {
  return KINDS.some((k) => k.kind === s);
}

const AUDIO = new Set([".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac"]);
const VIDEO = new Set([".mp4", ".mov", ".mkv", ".webm"]);
const IMAGE = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const FONT = new Set([".ttf", ".otf", ".woff", ".woff2"]);

export const MEDIA_EXTENSIONS = new Set([...AUDIO, ...VIDEO, ...IMAGE, ...FONT, ".json", ".lottie"]);

/** Best guess when the caller gives no kind. Audio defaults to music; pass --kind sfx for effects. */
export function guessKind(file: string): AssetKind | undefined {
  const ext = path.extname(file).toLowerCase();
  if (AUDIO.has(ext)) return "music";
  if (VIDEO.has(ext)) return "footage";
  if (IMAGE.has(ext)) return "image";
  if (FONT.has(ext)) return "font";
  if (ext === ".lottie") return "motion";
  return undefined;
}
