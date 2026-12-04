import { keepRanges, mapThroughCuts, totalKept, type Range } from "../media/silence.js";
import type { FormatProfile, Style } from "../styles/styles.js";
import { renderStyle } from "../styles/styles.js";
import type { Language } from "../i18n/language.js";
import type { AudioClip, CaptionWord, MusicClip, SfxCue, Timeline, VideoClip } from "../timeline/types.js";

export interface SourceMedia {
  /** Path relative to the studio home. */
  src: string;
  durationMs: number;
}

export interface PickedAsset {
  id: string;
  src: string; // relative to the studio home
  durationMs?: number;
}

export interface AssembleInput {
  project: string;
  format: FormatProfile;
  style: Style;
  voice: SourceMedia;
  captures: SourceMedia[];
  /** Words in the voice file's own time. */
  words: CaptionWord[];
  /** Silent stretches of the voice file. */
  silences: Range[];
  music?: PickedAsset;
  sfx: PickedAsset[];
  title?: string;
  /** Project language: picks caption fallback fonts. */
  language?: Language;
}

/**
 * The deterministic first edit (S1): cut the voice's silences, lay captions on the cut
 * voice, cover it with capture clips that change at least every `maxClipMs`, put music
 * under it with ducking, add a whoosh on some cuts and the hook title at the start.
 * Agents refine the resulting timeline.json; the person can edit it by hand.
 */
export function assemble(i: AssembleInput): Timeline {
  const keep = keepRanges(i.voice.durationMs, i.silences, i.style.pacing.silencePadMs);
  const spoken = totalKept(keep);
  const tailMs = 400;
  const durationMs = Math.min(spoken + tailMs, i.format.maxMs);

  // Voice: one clip per kept range, back to back.
  const voice: AudioClip[] = [];
  let at = 0;
  for (const r of keep) {
    voice.push({ src: i.voice.src, atMs: at, durationMs: r.endMs - r.startMs, trimStartMs: r.startMs, volume: 1 });
    at += r.endMs - r.startMs;
  }

  // Captions follow the cut voice; words inside cut silences disappear.
  const captions: CaptionWord[] = [];
  for (const w of i.words) {
    const s = mapThroughCuts(w.startMs, keep);
    if (s === undefined) continue;
    const e = mapThroughCuts(w.endMs, keep) ?? s + (w.endMs - w.startMs);
    captions.push({ ...w, startMs: s, endMs: Math.max(e, s + 1) });
  }

  const video = coverWithCaptures(i.captures, durationMs, i.style.video.maxClipMs);

  const music: MusicClip[] = i.music
    ? [{
        src: i.music.src,
        assetId: i.music.id,
        atMs: 0,
        durationMs,
        trimStartMs: 0,
        volume: i.style.music.volume,
        loop: (i.music.durationMs ?? Infinity) < durationMs,
        fadeInMs: i.style.music.fadeInMs,
        fadeOutMs: i.style.music.fadeOutMs,
        duck: true,
      }]
    : [];

  const sfx: SfxCue[] = [];
  if (i.sfx.length) {
    const cuts = video.slice(1).map((c) => c.atMs);
    for (const [n, ms] of spread(cuts, i.style.sfx.maxPerVideo).entries()) {
      const s = i.sfx[n % i.sfx.length];
      sfx.push({ src: s.src, assetId: s.id, atMs: Math.max(0, ms - 150), volume: i.style.sfx.volume });
    }
  }

  return {
    version: 1,
    project: i.project,
    format: i.format.name,
    width: i.format.width,
    height: i.format.height,
    fps: i.format.fps,
    durationMs,
    style: renderStyle(i.style, i.format, i.language),
    video,
    voice,
    music,
    sfx,
    captions,
    overlays: i.title ? [{ kind: "title", text: i.title, atMs: 0, durationMs: i.style.title.durationMs }] : [],
  };
}

/** Capture clips, back to back, each at most maxClipMs, walking through every file in turn. */
export function coverWithCaptures(captures: SourceMedia[], durationMs: number, maxClipMs: number): VideoClip[] {
  const usable = captures.filter((c) => c.durationMs > 200);
  if (!usable.length) return [];
  const cursor = usable.map(() => 0);
  const out: VideoClip[] = [];
  let at = 0;
  let k = 0;
  while (at < durationMs - 1) {
    const fi = k % usable.length;
    const c = usable[fi];
    const len = Math.min(maxClipMs, durationMs - at, c.durationMs);
    // Step through each file so consecutive uses show different moments; wrap at the end.
    if (cursor[fi] + len > c.durationMs) cursor[fi] = 0;
    out.push({ src: c.src, atMs: at, durationMs: len, trimStartMs: cursor[fi] });
    cursor[fi] += len + Math.round(c.durationMs / 7);
    at += len;
    k++;
  }
  return out;
}

/** Up to n items spread evenly over xs. */
export function spread<T>(xs: T[], n: number): T[] {
  if (xs.length <= n) return xs;
  return Array.from({ length: n }, (_, j) => xs[Math.floor(((j + 0.5) * xs.length) / n)]);
}
