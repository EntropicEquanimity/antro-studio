// Standard CMX 3600 EDL exporter (OpenFilm-inspired) so long-form antro-studio timelines
// can be opened directly in DaVinci Resolve, Premiere Pro, or Final Cut Pro.

import path from "node:path";
import type { Timeline } from "../timeline/types.js";

/** Formats milliseconds into non-drop-frame SMPTE timecode HH:MM:SS:FF. */
export function msToTimecode(ms: number, fps: number): string {
  const safeFps = Math.max(1, Math.round(fps));
  const totalFrames = Math.max(0, Math.round((ms / 1000) * safeFps));
  const ff = totalFrames % safeFps;
  const totalSeconds = Math.floor(totalFrames / safeFps);
  const ss = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const mm = totalMinutes % 60;
  const hh = Math.floor(totalMinutes / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

/** Exports a Timeline's video track to CMX 3600 EDL text. */
export function exportTimelineToEdl(timeline: Timeline, title?: string): string {
  const safeTitle = (title ?? timeline.project).replace(/[^A-Za-z0-9 _-]/g, "").slice(0, 64) || "ANTRO_EDIT";
  const lines: string[] = [
    `TITLE: ${safeTitle}`,
    "FCM: NON-DROP FRAME",
    "",
  ];

  const fps = timeline.fps || 30;
  for (let i = 0; i < timeline.video.length; i++) {
    const clip = timeline.video[i];
    const eventNum = String(i + 1).padStart(3, "0");
    const reel = (clip.shotId ?? `AX${eventNum}`).replace(/[^A-Za-z0-9_]/g, "").slice(0, 8).padEnd(8, " ");
    const srcIn = msToTimecode(clip.trimStartMs, fps);
    const srcOut = msToTimecode(clip.trimStartMs + clip.durationMs, fps);
    const recIn = msToTimecode(clip.atMs, fps);
    const recOut = msToTimecode(clip.atMs + clip.durationMs, fps);

    lines.push(`${eventNum}  ${reel} V     C        ${srcIn} ${srcOut} ${recIn} ${recOut}`);
    lines.push(`* FROM CLIP NAME: ${path.basename(clip.src)}`);
    if (clip.shotId) lines.push(`* COMMENT: SHOT_ID=${clip.shotId}`);
    lines.push("");
  }

  return lines.join("\n");
}
