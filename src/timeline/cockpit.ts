// Everything the video page draws, in one object: shots with frames, lanes, caption lines,
// waveform peaks, checks and the edit history. Built from timeline.json + cached ffmpeg stills.
// The web page, the CLI and MCP all read this (StudioApi.cockpit).
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Studio } from "../app/compose.js";
import type { CheckResult } from "../checks/checks.js";
import { ensureFrame, ensurePeaks } from "../media/frames.js";
import { parseScript } from "../script/script.js";
import { readLog, type EditEntry } from "./edits.js";
import type { Timeline } from "./types.js";

export interface CockpitShot {
  index: number;
  atMs: number;
  durationMs: number;
  trimStartMs: number;
  /** Source file name, for humans. */
  source: string;
  /** Still from the middle of the shot, as a /file/... path, or undefined if it could not be made. */
  frame?: string;
  /** What is said during the shot (caption words). */
  said: string;
  /** Title overlays shown during the shot. */
  text: string[];
}

export interface CaptionLine {
  from: number;
  to: number;
  text: string;
  startMs: number;
  endMs: number;
}

export interface Cockpit {
  hasTimeline: boolean;
  durationMs?: number;
  format?: string;
  shots: CockpitShot[];
  voice: { index: number; atMs: number; durationMs: number; volume: number; peaks?: number[] }[];
  music: { index: number; atMs: number; durationMs: number; volume: number; title: string; assetId?: string }[];
  sfx: { index: number; atMs: number; volume: number; title: string; assetId?: string }[];
  captions: CaptionLine[];
  checks?: { at: string; quality?: string; pass: boolean; results: CheckResult[] };
  loudness?: { lufs: number; target?: number };
  /** Beats of script.md when there is one, for the storyboard before anything is assembled. */
  script?: { hook?: string; beats: { title: string; vo: string[]; text: string[]; shots: string[] }[] };
  edits: EditEntry[];
  canUndo: boolean;
}

const BUCKETS = 240;

/** Group caption words into short lines the way a viewer reads them. */
export function captionLines(t: Pick<Timeline, "captions">): CaptionLine[] {
  const lines: CaptionLine[] = [];
  let cur: CaptionLine | undefined;
  let count = 0;
  t.captions.forEach((w, i) => {
    const gap = cur ? w.startMs - cur.endMs : 0;
    if (!cur || gap > 600 || count >= 7 || /[.!?。！？]\s*$/.test(t.captions[i - 1].text)) {
      cur = { from: i, to: i, text: w.text.trim(), startMs: w.startMs, endMs: w.endMs };
      lines.push(cur);
      count = 1;
    } else {
      cur.to = i;
      cur.endMs = w.endMs;
      cur.text += (/^\s/.test(w.text) || /[㐀-鿿]$/.test(cur.text) === false ? w.text : w.text);
      count++;
    }
  });
  for (const l of lines) l.text = l.text.replace(/\s+/g, " ").trim();
  return lines;
}

export function resolveSrc(s: Studio, src: string): string {
  const [mount, ...rest] = src.split("/");
  const root = mount === "library" ? s.config.libraryDir : mount === "projects" ? s.config.projectsDir : undefined;
  if (!root) return src;
  const file = path.resolve(root, ...rest);
  return file.startsWith(path.resolve(root) + path.sep) ? file : src;
}

async function title(s: Studio, assetId: string | undefined, src: string): Promise<string> {
  const a = assetId ? await s.library.get(assetId).catch(() => undefined) : undefined;
  return a?.title ?? path.basename(src);
}

export async function buildCockpit(s: Studio, id: string): Promise<Cockpit> {
  const folder = s.projects.folder(id);
  const edits = (await readLog(folder)).filter((e) => !e.undone).slice(-30).reverse();
  const out: Cockpit = { hasTimeline: false, shots: [], voice: [], music: [], sfx: [], captions: [], edits, canUndo: edits.length > 0 };

  const md = await s.docs.read(id, "script").catch(() => undefined);
  if (md) {
    const sc = parseScript(md);
    out.script = { hook: sc.hook, beats: sc.beats };
  }
  const checks = await fs.readFile(path.join(folder, "checks.json"), "utf8").then((x) => JSON.parse(x), () => undefined);
  if (checks) {
    out.checks = checks;
    const m = checks.results?.map((r: CheckResult) => /(-?\d+(?:\.\d+)?) LUFS(?: \(target (-?\d+(?:\.\d+)?))?/.exec(r.message)).find(Boolean);
    if (m) out.loudness = { lufs: Number(m[1]), target: m[2] ? Number(m[2]) : undefined };
  }

  let t: Timeline;
  try {
    t = await s.production.timeline(id);
  } catch {
    return out;
  }
  out.hasTimeline = true;
  out.durationMs = t.durationMs;
  out.format = t.format;
  out.captions = captionLines(t);
  const cache = path.join(folder, "cache", "frames");
  for (const [i, c] of t.video.entries()) {
    const at = c.trimStartMs + Math.min(500, c.durationMs / 2);
    const name = await ensureFrame(s.config.ffmpeg, resolveSrc(s, c.src), at, cache);
    out.shots.push({
      index: i, atMs: c.atMs, durationMs: c.durationMs, trimStartMs: c.trimStartMs, source: path.basename(c.src),
      frame: name ? `/file/project/${id}/cache/frames/${name}` : undefined,
      said: t.captions.filter((w) => w.startMs >= c.atMs && w.startMs < c.atMs + c.durationMs).map((w) => w.text).join("").trim(),
      text: t.overlays.filter((o) => o.atMs < c.atMs + c.durationMs && o.atMs + o.durationMs > c.atMs).map((o) => o.text),
    });
  }
  for (const [i, v] of t.voice.entries()) {
    const peaks = await ensurePeaks(s.config.ffmpeg, resolveSrc(s, v.src), BUCKETS, path.join(folder, "cache", `peaks-${i}.json`));
    out.voice.push({ index: i, atMs: v.atMs, durationMs: v.durationMs, volume: v.volume, peaks });
  }
  for (const [i, m] of t.music.entries()) out.music.push({ index: i, atMs: m.atMs, durationMs: m.durationMs, volume: m.volume, title: await title(s, m.assetId, m.src), assetId: m.assetId });
  for (const [i, x] of t.sfx.entries()) out.sfx.push({ index: i, atMs: x.atMs, volume: x.volume, title: await title(s, x.assetId, x.src), assetId: x.assetId });
  return out;
}
