// Deterministic compiler: storyboard.json + non-destructive overrides.json -> timeline.json.
// Because human edits live in overrides.json keyed by shotId, an agent can regenerate or
// update any single shot in storyboard.json and recompile without clobbering manual tweaks.

import type { FormatProfile } from "../styles/styles.js";
import type {
  AudioClip,
  CaptionWord,
  MusicClip,
  Overlay,
  RenderStyle,
  SfxCue,
  Timeline,
  VideoClip,
} from "../timeline/types.js";
import type { ScreeningNote, Shot, ShotOverride, Storyboard, TimelineOverrides } from "./types.js";

export interface CompileOptions {
  storyboard: Storyboard;
  overrides?: TimelineOverrides;
  format: FormatProfile;
  style: RenderStyle;
  music?: MusicClip[];
  title?: string;
  titleDurationMs?: number;
}

interface OrderedShot {
  shot: Shot;
  override?: ShotOverride;
  effectiveOrder: number;
  originalIndex: number;
}

export function compileStoryboardToTimeline(o: CompileOptions): Timeline {
  const shotMap = o.overrides?.shots ?? {};

  const flat: OrderedShot[] = [];
  let idx = 0;
  for (const scene of o.storyboard.scenes) {
    for (const shot of scene.shots) {
      const ov = shotMap[shot.id];
      if (ov?.disabled) {
        idx++;
        continue;
      }
      flat.push({
        shot,
        override: ov,
        effectiveOrder: ov?.order ?? idx,
        originalIndex: idx,
      });
      idx++;
    }
  }

  flat.sort((a, b) => a.effectiveOrder - b.effectiveOrder || a.originalIndex - b.originalIndex);

  const video: VideoClip[] = [];
  const voice: AudioClip[] = [];
  const captions: CaptionWord[] = [];
  const sfx: SfxCue[] = [];
  const overlays: Overlay[] = [];

  if (o.title) {
    overlays.push({ kind: "title", text: o.title, atMs: 0, durationMs: o.titleDurationMs ?? 2500 });
  }

  let cursorMs = 0;
  for (const { shot, override } of flat) {
    const durationMs = Math.max(1, Math.round(override?.durationMs ?? shot.targetDurationMs));
    const trimStartMs = Math.max(0, Math.round(override?.trimStartMs ?? 0));
    const src = override?.srcOverride ?? shot.source.src;

    if (src) {
      video.push({
        shotId: shot.id,
        src,
        assetId: override?.srcOverride ? undefined : shot.source.assetId,
        atMs: cursorMs,
        durationMs,
        trimStartMs,
      });
    }

    if (shot.audioSrc) {
      voice.push({
        shotId: shot.id,
        src: shot.audioSrc,
        atMs: cursorMs,
        durationMs,
        trimStartMs,
        volume: override?.voiceVolume ?? 1,
      });
    }

    if (shot.captions?.length) {
      for (let i = 0; i < shot.captions.length; i++) {
        const w = shot.captions[i];
        const shiftedStart = w.startMs - trimStartMs;
        const shiftedEnd = w.endMs - trimStartMs;
        if (shiftedEnd <= 0 || shiftedStart >= durationMs) continue;
        const clampedStart = Math.max(0, shiftedStart);
        const clampedEnd = Math.min(durationMs, Math.max(clampedStart + 1, shiftedEnd));
        const patchedText = override?.captionPatch?.[i];
        captions.push({
          ...w,
          text: patchedText !== undefined ? patchedText : w.text,
          startMs: cursorMs + clampedStart,
          endMs: cursorMs + clampedEnd,
        });
      }
    }

    if (shot.sfx?.length) {
      for (const cue of shot.sfx) {
        const localAt = cue.atMs - trimStartMs;
        if (localAt < 0 || localAt >= durationMs) continue;
        sfx.push({ ...cue, atMs: cursorMs + localAt });
      }
    }

    if (shot.onScreenText) {
      overlays.push({
        kind: "title",
        text: shot.onScreenText,
        atMs: cursorMs,
        durationMs: Math.min(durationMs, 3000),
      });
    }

    cursorMs += durationMs;
  }

  const durationMs = Math.max(cursorMs, 1);

  let music: MusicClip[] = [];
  if (!o.overrides?.musicOverride?.disabled && o.music?.length) {
    const volOverride = o.overrides?.musicOverride?.volume;
    music = o.music.map((m) => ({
      ...m,
      durationMs,
      volume: volOverride !== undefined ? volOverride : m.volume,
    }));
  }

  return {
    version: 1,
    project: o.storyboard.project,
    format: o.storyboard.format,
    width: o.format.width,
    height: o.format.height,
    fps: o.format.fps,
    durationMs,
    style: o.style,
    video,
    voice,
    music,
    sfx,
    captions,
    overlays,
  };
}

export function mergeShotOverride(
  overrides: TimelineOverrides,
  shotId: string,
  patch: Partial<Omit<ShotOverride, "shotId">>,
  nowIso: string,
): TimelineOverrides {
  const prev = overrides.shots[shotId] ?? { shotId };
  const merged: ShotOverride = {
    ...prev,
    ...patch,
    shotId,
    ...(patch.captionPatch
      ? { captionPatch: { ...(prev.captionPatch ?? {}), ...patch.captionPatch } }
      : {}),
    ...(patch.color ? { color: { ...(prev.color ?? {}), ...patch.color } } : {}),
  };
  return {
    ...overrides,
    shots: { ...overrides.shots, [shotId]: merged },
    updatedAt: nowIso,
  };
}

export function addScreeningNote(
  overrides: TimelineOverrides,
  shotId: string,
  note: ScreeningNote,
  nowIso: string,
): TimelineOverrides {
  const prev = overrides.shots[shotId] ?? { shotId };
  const notes = [...(prev.notes ?? []), note];
  return mergeShotOverride(overrides, shotId, { notes }, nowIso);
}
