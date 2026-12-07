// timeline.json: the edit of one project. Written by the assembler or an agent, edited by
// the person, rendered by the Renderer. Pure data with no Node imports.
//
// All times are milliseconds on the output timeline unless named `trim…`/`source…`.
// All `src` paths start with a mount: "library/<file in the library>" or
// "projects/<id>/media/raw/voice.wav"; the renderer turns them into URLs.

export type FormatName = "short" | "long";

export interface CaptionWord {
  /** Leading space included, e.g. " jump" (whisper's convention). */
  text: string;
  startMs: number;
  endMs: number;
  confidence: number | null;
}

export interface VideoClip {
  /** Optional stable shot id from storyboard.json (for non-destructive overrides & single-shot regen). */
  shotId?: string;
  src: string;
  assetId?: string;
  atMs: number;
  durationMs: number;
  /** Where in the source file this clip starts. */
  trimStartMs: number;
}

export interface AudioClip {
  /** Optional stable shot id from storyboard.json. */
  shotId?: string;
  src: string;
  assetId?: string;
  atMs: number;
  durationMs: number;
  trimStartMs: number;
  /** 0..1 */
  volume: number;
}

export interface MusicClip extends AudioClip {
  loop: boolean;
  fadeInMs: number;
  fadeOutMs: number;
  /** Lower the music while someone speaks. */
  duck: boolean;
}

export interface SfxCue {
  src: string;
  assetId?: string;
  atMs: number;
  volume: number;
}

export interface TitleOverlay {
  kind: "title";
  text: string;
  atMs: number;
  durationMs: number;
}

export type Overlay = TitleOverlay;

/** The style values the composition needs, copied in so a timeline renders on its own. */
export interface RenderStyle {
  name: string;
  fontFamily: string;
  fontWeight: number;
  captionSizePx: number;
  captionColor: string;
  captionHighlight: string;
  captionStroke: string;
  /** Vertical centre of the caption block, as a fraction of the frame height. */
  captionY: number;
  /** Words shown together on one caption page. */
  captionPageMs: number;
  captionUppercase: boolean;
  videoFit: "cover" | "blur-fill";
  background: string;
  musicVolume: number;
  musicDuckVolume: number;
  titleSizePx: number;
  /** Fonts behind fontFamily for glyphs it lacks (e.g. Noto Sans TC for Chinese). */
  fontFallbacks?: string[];
  /** Project language (en, es, zh-Hant, zh-Hans). */
  language?: string;
}

export interface Timeline {
  version: 1;
  project: string;
  format: FormatName;
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  style: RenderStyle;
  video: VideoClip[];
  voice: AudioClip[];
  music: MusicClip[];
  sfx: SfxCue[];
  captions: CaptionWord[];
  overlays: Overlay[];
}
