import type { Timeline } from "../timeline/types.js";

export interface RenderOptions {
  /** "preview" renders fast at reduced size; "final" at full size. */
  quality: "preview" | "final";
  outFile: string;
  onProgress?: (fraction: number) => void;
}

/** Turns a timeline into a video file. Swappable (spec 8.2): Remotion today. */
export interface Renderer {
  readonly name: string;
  render(timeline: Timeline, opts: RenderOptions): Promise<void>;
}
