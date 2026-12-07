// storyboard.json & overrides.json: ViMax-inspired narrative hierarchy (characters, scenes,
// shots) paired with OpenFilm-inspired non-destructive per-shot human overrides.
// Pure data + Zod schemas (no Node imports).

import { z } from "zod";
import type { CaptionWord, FormatName, SfxCue } from "../timeline/types.js";

export type AspectRatio = "16:9" | "9:16";

export interface CharacterRef {
  id: string;
  name: string;
  description: string;
  traits: string[];
  /** Mount-relative path to canonical portrait/sheet (e.g. "library/chars/hero.png"). */
  portraitSrc?: string;
  voiceProfile?: string;
  notes?: string;
}

export type ShotSourceKind = "capture" | "library" | "generated" | "entro";

export interface ShotSource {
  kind: ShotSourceKind;
  /** Mount-relative path to the resolved video file once ready. */
  src?: string;
  assetId?: string;
  /** Provider name for generated/entro shots (e.g. "comfyui:wan", "veo", "kling", "entro"). */
  provider?: string;
  /** Generative prompt or Entro scene/cue identifier. */
  prompt?: string;
  entroScene?: string;
  /** ViMax-style first/last frame chaining for cross-shot visual continuity. */
  firstFrameSrc?: string;
  lastFrameSrc?: string;
}

export type ShotStatus = "planned" | "generating" | "ready" | "locked";

export interface Shot {
  /** Stable shot id (e.g. "s01_sh01"); used as the key in overrides.json and shots/<id>/. */
  id: string;
  sceneId: string;
  order: number;
  narration?: string;
  onScreenText?: string;
  visualPrompt: string;
  camera?: string;
  lighting?: string;
  mood?: string;
  /** Character IDs present in this shot (references Storyboard.characters[].id). */
  characters: string[];
  targetDurationMs: number;
  source: ShotSource;
  status: ShotStatus;
  /** Optional per-shot voiceover audio (mount-relative path). */
  audioSrc?: string;
  /** Word-level captions in shot-local time (0..durationMs). */
  captions?: CaptionWord[];
  /** SFX cues in shot-local time (0..durationMs). */
  sfx?: SfxCue[];
}

export interface Scene {
  id: string;
  title: string;
  summary?: string;
  setting?: string;
  shots: Shot[];
}

export interface Storyboard {
  version: 1;
  project: string;
  format: FormatName;
  aspectRatio: AspectRatio;
  characters: CharacterRef[];
  scenes: Scene[];
  updatedAt: string;
}

/** OpenFilm Screening-style spatial/temporal feedback pinned to a frame region. */
export interface ScreeningNote {
  id: string;
  /** Timestamp in shot-local milliseconds. */
  atMs: number;
  /** Normalized [x, y, width, height] in 0..1 frame coordinates (optional circle/box). */
  bbox?: [number, number, number, number];
  text: string;
  author: string;
  createdAt: string;
  resolved?: boolean;
}

export interface ColorOverride {
  exposure?: number;
  contrast?: number;
  saturation?: number;
  lut?: string;
}

/** Non-destructive human edits for one shot, preserved across agent shot regeneration. */
export interface ShotOverride {
  shotId: string;
  disabled?: boolean;
  trimStartMs?: number;
  durationMs?: number;
  order?: number;
  srcOverride?: string;
  voiceVolume?: number;
  /** Sparse map of word index -> replacement caption text. */
  captionPatch?: Record<number, string>;
  color?: ColorOverride;
  notes?: ScreeningNote[];
}

export interface MusicOverride {
  assetId?: string;
  volume?: number;
  disabled?: boolean;
}

export interface TimelineOverrides {
  version: 1;
  project: string;
  shots: Record<string, ShotOverride>;
  musicOverride?: MusicOverride;
  updatedAt: string;
}

// ------------------------------------------------------------------ Zod schemas

const captionWordSchema = z.object({
  text: z.string(),
  startMs: z.number().nonnegative(),
  endMs: z.number().nonnegative(),
  confidence: z.number().nullable(),
});

const sfxCueSchema = z.object({
  src: z.string(),
  assetId: z.string().optional(),
  atMs: z.number().nonnegative(),
  volume: z.number().min(0).max(2),
});

export const characterRefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  traits: z.array(z.string()).default([]),
  portraitSrc: z.string().optional(),
  voiceProfile: z.string().optional(),
  notes: z.string().optional(),
});

export const shotSourceSchema = z.object({
  kind: z.enum(["capture", "library", "generated", "entro"]),
  src: z.string().optional(),
  assetId: z.string().optional(),
  provider: z.string().optional(),
  prompt: z.string().optional(),
  entroScene: z.string().optional(),
  firstFrameSrc: z.string().optional(),
  lastFrameSrc: z.string().optional(),
});

export const shotSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "shot id must be 1-64 alphanumeric, dash, or underscore characters"),
  sceneId: z.string().min(1),
  order: z.number().int().nonnegative(),
  narration: z.string().optional(),
  onScreenText: z.string().optional(),
  visualPrompt: z.string(),
  camera: z.string().optional(),
  lighting: z.string().optional(),
  mood: z.string().optional(),
  characters: z.array(z.string()).default([]),
  targetDurationMs: z.number().positive(),
  source: shotSourceSchema,
  status: z.enum(["planned", "generating", "ready", "locked"]).default("planned"),
  audioSrc: z.string().optional(),
  captions: z.array(captionWordSchema).optional(),
  sfx: z.array(sfxCueSchema).optional(),
});

export const sceneSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  summary: z.string().optional(),
  setting: z.string().optional(),
  shots: z.array(shotSchema),
});

export const storyboardSchema = z.object({
  version: z.literal(1),
  project: z.string().min(1),
  format: z.enum(["short", "long"]),
  aspectRatio: z.enum(["16:9", "9:16"]),
  characters: z.array(characterRefSchema).default([]),
  scenes: z.array(sceneSchema),
  updatedAt: z.string(),
});

export const screeningNoteSchema = z.object({
  id: z.string().min(1),
  atMs: z.number().nonnegative(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
  text: z.string().min(1),
  author: z.string().min(1),
  createdAt: z.string(),
  resolved: z.boolean().optional(),
});

export const shotOverrideSchema = z.object({
  shotId: z.string().min(1),
  disabled: z.boolean().optional(),
  trimStartMs: z.number().nonnegative().optional(),
  durationMs: z.number().positive().optional(),
  order: z.number().int().nonnegative().optional(),
  srcOverride: z.string().optional(),
  voiceVolume: z.number().min(0).max(2).optional(),
  captionPatch: z.record(z.string(), z.string()).optional(),
  color: z
    .object({
      exposure: z.number().optional(),
      contrast: z.number().optional(),
      saturation: z.number().optional(),
      lut: z.string().optional(),
    })
    .optional(),
  notes: z.array(screeningNoteSchema).optional(),
});

export const timelineOverridesSchema = z.object({
  version: z.literal(1),
  project: z.string().min(1),
  shots: z.record(z.string(), shotOverrideSchema),
  musicOverride: z
    .object({
      assetId: z.string().optional(),
      volume: z.number().min(0).max(2).optional(),
      disabled: z.boolean().optional(),
    })
    .optional(),
  updatedAt: z.string(),
});
