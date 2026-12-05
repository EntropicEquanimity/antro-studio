// Simple edit operations on a timeline: the person's (or an agent's) hand edits.
// Pure functions, no Node imports: every edit is `applyOp(timeline, op) -> { timeline, label }`
// so the web page, the CLI and MCP share one set of rules and each edit can be undone by
// putting the previous timeline back (see src/timeline/edits.ts).
import type { CaptionWord, Timeline } from "./types.js";

export type EditOp =
  /** Show a different part of a shot: where in its source it starts and/or how long it plays. */
  | { op: "trim"; shot: number; startMs?: number; durationMs?: number }
  | { op: "drop"; shot: number }
  /** Move a shot to a new position (0-based, in the order shown). */
  | { op: "move"; shot: number; to: number }
  /** Replace the words from..to (inclusive caption word indexes) and/or move that block in time. */
  | { op: "caption"; from: number; to: number; text?: string; startMs?: number; endMs?: number }
  | { op: "volume"; lane: "voice" | "music" | "sfx"; index: number; volume: number }
  | { op: "sfxMove"; index: number; atMs: number }
  | { op: "sfxDelete"; index: number }
  /** Use another music track; `src` and `assetId` come from the library (resolved by StudioApi). */
  | { op: "musicSwap"; index: number; src: string; assetId?: string };

export const OP_NAMES = ["trim", "drop", "move", "caption", "volume", "sfxMove", "sfxDelete", "musicSwap"] as const;
export const MIN_SHOT_MS = 300;

export class EditError extends Error {
  constructor(message: string) {
    super(message);
  }
}

function int(v: unknown, what: string, min = 0): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min) throw new EditError(`${what} must be a number of at least ${min}`);
  return Math.round(n);
}

function at<T>(list: T[], i: unknown, what: string): number {
  const n = Number(i);
  if (!Number.isInteger(n) || n < 0 || n >= list.length) throw new EditError(`there is no ${what} number ${i} (0 to ${list.length - 1})`);
  return n;
}

/** Shots play one after another with no gaps: close any gap left by a drop, move or trim. */
function repack(t: Timeline, oldEnd: number): void {
  let cursor = 0;
  for (const c of t.video) {
    c.atMs = cursor;
    cursor += c.durationMs;
  }
  t.durationMs = Math.max(1000, t.durationMs + (cursor - oldEnd));
}

const end = (t: Timeline) => t.video.reduce((m, c) => Math.max(m, c.atMs + c.durationMs), 0);

/** The words of a caption block, spread over the block's time by how long each word is. */
function spread(text: string, startMs: number, endMs: number, confidence: number | null, lead: string): CaptionWord[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  // Chinese has no spaces: one word per character so timing still has something to hold on to.
  const parts = words.length === 1 && /[㐀-鿿]/.test(words[0]) ? [...words[0]] : words;
  if (!parts.length) throw new EditError("caption text cannot be empty; use drop to remove words");
  const cjk = parts.length > 1 && !/\s/.test(text.trim());
  const weights = parts.map((w) => Math.max(1, w.length));
  const total = weights.reduce((a, b) => a + b, 0);
  let cur = startMs;
  return parts.map((w, i) => {
    const span = i === parts.length - 1 ? endMs - cur : Math.round(((endMs - startMs) * weights[i]) / total);
    const word = { text: (i === 0 ? lead : cjk ? "" : " ") + w, startMs: cur, endMs: cur + span, confidence };
    cur += span;
    return word;
  });
}

/** Apply one edit to a copy of the timeline. Throws EditError when the edit makes no sense. */
export function applyOp(before: Timeline, op: EditOp): { timeline: Timeline; label: string } {
  const t: Timeline = structuredClone(before);
  const oldEnd = end(t);
  switch (op.op) {
    case "trim": {
      const i = at(t.video, op.shot, "shot");
      const c = t.video[i];
      if (op.startMs === undefined && op.durationMs === undefined) throw new EditError("trim needs startMs and/or durationMs");
      if (op.startMs !== undefined) c.trimStartMs = int(op.startMs, "startMs");
      if (op.durationMs !== undefined) c.durationMs = int(op.durationMs, "durationMs", MIN_SHOT_MS);
      repack(t, oldEnd);
      return { timeline: t, label: `Trimmed shot ${i + 1}` };
    }
    case "drop": {
      const i = at(t.video, op.shot, "shot");
      if (t.video.length === 1) throw new EditError("cannot drop the only shot");
      t.video.splice(i, 1);
      repack(t, oldEnd);
      return { timeline: t, label: `Dropped shot ${i + 1}` };
    }
    case "move": {
      const i = at(t.video, op.shot, "shot");
      const to = at(t.video, op.to, "position");
      if (i === to) throw new EditError("the shot is already there");
      const [c] = t.video.splice(i, 1);
      t.video.splice(to, 0, c);
      repack(t, oldEnd);
      return { timeline: t, label: `Moved shot ${i + 1} to position ${to + 1}` };
    }
    case "caption": {
      const from = at(t.captions, op.from, "caption word");
      const to = at(t.captions, op.to, "caption word");
      if (to < from) throw new EditError("`to` must not come before `from`");
      const block = t.captions.slice(from, to + 1);
      const start = op.startMs === undefined ? block[0].startMs : int(op.startMs, "startMs");
      const stop = op.endMs === undefined ? start + (block.at(-1)!.endMs - block[0].startMs) : int(op.endMs, "endMs");
      if (stop - start < 100) throw new EditError("a caption needs at least 100 ms on screen");
      if (op.text === undefined) {
        // timing only: keep the words and their relative timing, rescale into the new span
        const old0 = block[0].startMs, oldLen = Math.max(1, block.at(-1)!.endMs - old0);
        for (const w of block) {
          w.startMs = start + Math.round(((w.startMs - old0) * (stop - start)) / oldLen);
          w.endMs = start + Math.round(((w.endMs - old0) * (stop - start)) / oldLen);
        }
        t.captions.splice(from, to - from + 1, ...block);
      } else {
        t.captions.splice(from, to - from + 1, ...spread(op.text, start, stop, null, /^\s/.test(block[0].text) ? " " : ""));
      }
      return { timeline: t, label: op.text === undefined ? "Moved captions" : "Fixed caption text" };
    }
    case "volume": {
      const v = Number(op.volume);
      if (!Number.isFinite(v) || v < 0 || v > 1) throw new EditError("volume must be between 0 and 1");
      const list = op.lane === "voice" ? t.voice : op.lane === "music" ? t.music : op.lane === "sfx" ? t.sfx : undefined;
      if (!list) throw new EditError("lane must be voice, music or sfx");
      const i = at(list, op.index, `${op.lane} item`);
      list[i].volume = Math.round(v * 100) / 100;
      return { timeline: t, label: `Set ${op.lane} volume to ${Math.round(v * 100)}%` };
    }
    case "sfxMove": {
      const i = at(t.sfx, op.index, "sound effect");
      t.sfx[i].atMs = Math.min(int(op.atMs, "atMs"), Math.max(0, t.durationMs - 100));
      return { timeline: t, label: `Moved sound effect ${i + 1}` };
    }
    case "sfxDelete": {
      const i = at(t.sfx, op.index, "sound effect");
      t.sfx.splice(i, 1);
      return { timeline: t, label: `Removed sound effect ${i + 1}` };
    }
    case "musicSwap": {
      const i = at(t.music, op.index, "music clip");
      if (!op.src) throw new EditError("musicSwap needs a track");
      t.music[i].src = op.src;
      if (op.assetId) t.music[i].assetId = op.assetId;
      else delete t.music[i].assetId;
      t.music[i].trimStartMs = 0;
      return { timeline: t, label: "Swapped the music track" };
    }
    default:
      throw new EditError(`unknown edit "${(op as { op?: string }).op}"; known: ${OP_NAMES.join(", ")}`);
  }
}
